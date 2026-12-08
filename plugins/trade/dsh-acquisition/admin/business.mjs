import { randomUUID } from 'node:crypto'
import {
  express,
  loadIamCapabilitySnapshot,
  profileData,
  writeCompanyProfiles,
  z,
} from './runtime.mjs'
import { collectCompanies } from './collect.mjs'

const runningWindow = 'INTERVAL 2 MINUTE'
const customer = z.object({
  company: z.string().trim().min(1).max(200),
  country: z.string().trim().max(80).default(''),
  email: z.union([z.string().trim().email().max(160), z.literal('')]).default(''),
})
const stages = ['待跟进', '沟通中', '已成交', '不合适']
const bad = (status, message) => Object.assign(new Error(message), { status })
const route = (fn) => (req, res, next) => fn(req, res).catch(next)

function permits(snapshot, permission, allowed) {
  return snapshot.permissions[permission]?.some((scope) => allowed.includes(scope))
}

function dataFilter(actor, snapshot, permission) {
  const tenant = permits(snapshot, permission, ['tenant'])
  if (tenant) return { sql: 'r.team_id=?', params: [actor.teamId] }
  const scoped = permits(snapshot, permission, ['org_unit', 'org_subtree'])
  if (scoped) {
    const branch = permits(snapshot, permission, ['org_subtree'])
      ? 'LEFT(target_org.path,CHAR_LENGTH(own_org.path))=own_org.path'
      : 'target_org.id=own_org.id'
    return {
      sql: `r.team_id=? AND (r.owner_id=? OR EXISTS (
      SELECT 1 FROM tenant_memberships own
      JOIN organization_units own_org ON own_org.tenant_id=own.tenant_id AND own_org.id=own.primary_org_unit_id
      JOIN tenant_memberships target ON target.tenant_id=own.tenant_id AND target.user_id=r.owner_id
      JOIN organization_units target_org ON target_org.tenant_id=target.tenant_id AND target_org.id=target.primary_org_unit_id
      WHERE own.tenant_id=r.team_id AND own.user_id=? AND own.status='active' AND ${branch}
    ))`,
      params: [actor.teamId, actor.id, actor.id],
    }
  }
  if (!permits(snapshot, permission, ['self'])) throw bad(403, '当前角色无权访问此业务')
  return { sql: 'r.team_id=? AND r.owner_id=?', params: [actor.teamId, actor.id] }
}

async function transaction(pool, fn) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const value = await fn(conn)
    await conn.commit()
    return value
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
  }
}

async function lockActiveActor(db, actor, session) {
  const [[tenant]] = await db.execute('SELECT status FROM tenants WHERE id=? FOR UPDATE', [
    actor.teamId,
  ])
  const [[active]] = await db.execute(
    `SELECT u.id FROM trade_web_sessions s
    JOIN users u ON u.id=s.user_id AND u.auth_version=s.auth_version
    JOIN tenant_memberships m ON m.user_id=u.id AND m.tenant_id=u.team_id AND m.status='active'
    WHERE s.digest=? AND u.id=? AND u.team_id=? AND u.status='active' AND s.expires_at>UTC_TIMESTAMP()
    FOR UPDATE`,
    [session, actor.id, actor.teamId],
  )
  if (!active || !['trial', 'active'].includes(tenant?.status)) throw bad(401, '登录已失效')
}

async function executeCollection(pool, actor, session, mode, target) {
  const id = randomUUID()
  await transaction(pool, async (db) => {
    await lockActiveActor(db, actor, session)
    await db.execute(
      `UPDATE trade_web_acquisition_runs SET status='failed',result=JSON_OBJECT('message','上次任务中断，请重新运行'),finished_at=UTC_TIMESTAMP(3)
      WHERE team_id=? AND owner_id=? AND status='running' AND created_at < UTC_TIMESTAMP(3) - ${runningWindow}`,
      [actor.teamId, actor.id],
    )
    const [[running]] = await db.execute(
      "SELECT id FROM trade_web_acquisition_runs WHERE team_id=? AND owner_id=? AND status='running' LIMIT 1",
      [actor.teamId, actor.id],
    )
    if (running) throw bad(409, '已有采集任务在运行，请稍后刷新')
    await db.execute(
      `INSERT INTO trade_web_acquisition_runs (id,team_id,owner_id,target,mode,status,created_at)
      VALUES (?,?,?,?,?,'running',UTC_TIMESTAMP(3))`,
      [id, actor.teamId, actor.id, target, mode],
    )
  })
  try {
    const { profiles, failures } = await collectCompanies(mode, target)
    return await transaction(pool, async (db) => {
      await lockActiveActor(db, actor, session)
      const [[task]] = await db.execute(
        "SELECT id FROM trade_web_acquisition_runs WHERE id=? AND status='running' AND created_at >= UTC_TIMESTAMP(3) - " +
          runningWindow +
          ' FOR UPDATE',
        [id],
      )
      if (!task) throw bad(409, '采集任务已超时，请重新运行')
      const result = { captured: 0, duplicates: 0, failures }
      const accepted = []
      for (const profile of profiles) {
        const [[existing]] = await db.execute(
          'SELECT customer_id FROM trade_web_customer_domains WHERE team_id=? AND domain=?',
          [actor.teamId, profile.domain],
        )
        if (existing) {
          result.duplicates++
          continue
        }
        const customerId = randomUUID()
        await db.execute(
          `INSERT INTO customers (id,team_id,owner_id,company,country,website,email,phone,stage,customer_source)
          VALUES (?,?,?,?,?,?,?,?,'待跟进',?)`,
          [
            customerId,
            actor.teamId,
            actor.id,
            profile.company,
            profile.country,
            profile.website,
            (profile.emails[0] || '').slice(0, 160),
            (profile.phones[0] || '').slice(0, 40),
            profile.source,
          ],
        )
        await db.execute('INSERT INTO trade_web_customer_domains VALUES (?,?,?)', [
          actor.teamId,
          profile.domain,
          customerId,
        ])
        accepted.push(profile)
        result.captured++
      }
      await writeCompanyProfiles(db, actor, accepted)
      await db.execute(
        "UPDATE trade_web_acquisition_runs SET status='completed',result=?,finished_at=UTC_TIMESTAMP(3) WHERE id=?",
        [JSON.stringify(result), id],
      )
      return { id, ...result }
    })
  } catch (error) {
    const message =
      (error.status && error.status < 500) || error.status === 502
        ? error.message
        : '采集未能保存，请重试'
    await pool.execute(
      "UPDATE trade_web_acquisition_runs SET status='failed',result=?,finished_at=UTC_TIMESTAMP(3) WHERE id=? AND status='running'",
      [JSON.stringify({ message }), id],
    )
    throw error
  }
}

function recordId(req) {
  return z.string().uuid().parse(req.params.id)
}

/** Mounts tenant CRM routes after the administration session middleware. */
export function businessRoutes(pool) {
  const router = express.Router()
  router.use((req, res, next) => {
    const actor = res.locals.actor
    if (actor.role === 'super_admin') return next(bad(403, '请使用公司员工账号访问业务工作台'))
    loadIamCapabilitySnapshot(pool, actor).then((snapshot) => {
      res.locals.permissions = snapshot
      next()
    }, next)
  })

  router.get(
    '/customers',
    route(async (_req, res) => {
      const filter = dataFilter(res.locals.actor, res.locals.permissions, 'customer.read')
      const [rows] = await pool.execute(
        `SELECT r.id,r.company,r.country,r.website,r.email,r.phone,r.stage,
      r.contact_remark AS note,u.name AS owner,r.customer_source AS source FROM customers r
      JOIN users u ON u.id=r.owner_id AND u.team_id=r.team_id
      WHERE ${filter.sql} ORDER BY r.created_at DESC, r.id DESC LIMIT 100`,
        filter.params,
      )
      res.json({
        rows,
        canCreate: permits(res.locals.permissions, 'customer.create', [
          'self',
          'tenant',
          'org_unit',
          'org_subtree',
        ]),
      })
    }),
  )
  router.post(
    '/customers',
    route(async (req, res) => {
      const { actor, permissions, digest } = res.locals
      dataFilter(actor, permissions, 'customer.create')
      const input = customer.parse(req.body)
      const id = randomUUID()
      await transaction(pool, async (db) => {
        await lockActiveActor(db, actor, digest)
        await db.execute(
          "INSERT INTO customers (id,team_id,owner_id,company,country,email,stage,customer_source) VALUES (?,?,?,?,?,?,'待跟进','手动添加')",
          [id, actor.teamId, actor.id, input.company, input.country, input.email],
        )
      })
      res.status(201).json({ id })
    }),
  )
  router.patch(
    '/customers/:id',
    route(async (req, res) => {
      const input = z
        .object({ stage: z.enum(stages), note: z.string().trim().max(500) })
        .parse(req.body)
      const { actor, permissions, digest } = res.locals
      const filter = dataFilter(actor, permissions, 'customer.update')
      const id = recordId(req)
      await transaction(pool, async (db) => {
        await lockActiveActor(db, actor, digest)
        const [[row]] = await db.execute(
          `SELECT r.id FROM customers r WHERE r.id=? AND ${filter.sql} FOR UPDATE`,
          [id, ...filter.params],
        )
        if (!row) throw bad(404, '客户不存在')
        await db.execute('UPDATE customers SET stage=?,contact_remark=? WHERE id=? AND team_id=?', [
          input.stage,
          input.note,
          id,
          actor.teamId,
        ])
      })
      res.json({ ok: true })
    }),
  )
  router.get(
    '/directory',
    route(async (_req, res) => {
      const filter = dataFilter(res.locals.actor, res.locals.permissions, 'customer.read')
      const [rows] = await pool.execute(
        `SELECT r.id,r.profile,r.notes,u.name AS owner
      FROM acquisition_company_directory r JOIN users u ON u.id=r.owner_id AND u.team_id=r.team_id
      WHERE ${filter.sql} ORDER BY JSON_UNQUOTE(JSON_EXTRACT(r.profile,'$.lastSeen')) DESC,r.id DESC LIMIT 100`,
        filter.params,
      )
      res.json({
        rows: rows.map((row) => ({
          id: row.id,
          owner: row.owner,
          notes: row.notes,
          ...profileData(row),
        })),
      })
    }),
  )
  router.patch(
    '/directory/:id',
    route(async (req, res) => {
      const notes = z.string().trim().max(2000).parse(req.body.notes)
      const { actor, permissions, digest } = res.locals
      const filter = dataFilter(actor, permissions, 'customer.update')
      const id = recordId(req)
      await transaction(pool, async (db) => {
        await lockActiveActor(db, actor, digest)
        const [[row]] = await db.execute(
          `SELECT r.id FROM acquisition_company_directory r WHERE r.id=? AND ${filter.sql} FOR UPDATE`,
          [id, ...filter.params],
        )
        if (!row) throw bad(404, '公司资料不存在')
        await db.execute(
          'UPDATE acquisition_company_directory SET notes=?,notes_revision=notes_revision+1 WHERE id=? AND team_id=?',
          [notes, id, actor.teamId],
        )
      })
      res.json({ ok: true })
    }),
  )
  router.get(
    '/runs',
    route(async (_req, res) => {
      const filter = dataFilter(res.locals.actor, res.locals.permissions, 'prospect.read')
      const [rows] = await pool.execute(
        `SELECT r.id,r.target,r.mode,r.result,u.name AS owner,
      CASE WHEN r.status='running' AND r.created_at < UTC_TIMESTAMP(3) - ${runningWindow} THEN 'failed' ELSE r.status END AS status,
      r.created_at AS createdAt FROM trade_web_acquisition_runs r
      JOIN users u ON u.id=r.owner_id AND u.team_id=r.team_id
      WHERE ${filter.sql} ORDER BY r.created_at DESC, r.id DESC LIMIT 100`,
        filter.params,
      )
      res.json({ rows })
    }),
  )
  router.post(
    '/runs',
    route(async (req, res) => {
      const { actor, permissions, digest } = res.locals
      dataFilter(actor, permissions, 'prospect.execute')
      dataFilter(actor, permissions, 'customer.create')
      const { mode, target } = z
        .object({ mode: z.enum(['keyword', 'website']), target: z.string().trim().min(2).max(500) })
        .strict()
        .parse(req.body)
      if (mode === 'website') {
        const parsed = z.string().url().safeParse(target)
        if (!parsed.success || !target.startsWith('https://'))
          throw bad(400, '请填写以 https:// 开头的公开公司官网')
        const website = new URL(target)
        if (website.username || website.password) throw bad(400, '官网地址不能包含账号密码')
      }
      res.status(201).json(await executeCollection(pool, actor, digest, mode, target))
    }),
  )
  return router
}
