import { workbenchPermission, writeWorkbenchResponse } from '../company-workbench.mjs'
import { randomUUID } from 'node:crypto'
import {
  express,
  loadIamCapabilitySnapshot,
  profileData,
  rateLimit,
  writeCompanyProfiles,
  z,
} from './runtime.mjs'
import { collectCompanies } from './collect.mjs'
import { buildWorkbenchSummary } from '../workbench-summary.mjs'
import { buildDailyDashboard, dashboardWindow } from '../daily-dashboard.mjs'
import { emailAddresses } from '../email-verification.mjs'
import { dashboardAccess, dashboardMessage, dashboardReplyIds, sendDashboardReply, syncedDashboardSends } from './dashboard-source.mjs'
import { dashboardQuestion } from '../dashboard-assistant.mjs'
import { respondTradeAssistant } from '../assistant-chat.mjs'
import { matchWritingCustomer } from '../assistant-customer.mjs'

const runningWindow = 'INTERVAL 2 MINUTE'
const customer = z.object({
  company: z.string().trim().min(1).max(200),
  country: z.string().trim().max(80).default(''),
  email: z.union([z.string().trim().email().max(160), z.literal('')]).default(''),
})
const stages = ['待跟进', '沟通中', '已成交', '不合适']
const visibleScopes = ['self', 'tenant', 'org_unit', 'org_subtree']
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

const customerId = (req) => z.string().min(1).max(64).parse(req.params.id)
const customerFields = `r.id,r.company,r.country,r.website,r.email,r.phone,r.stage,
  r.contact_remark AS note,u.name AS owner,r.customer_source AS source,r.next_reminder AS nextReminder`
const localReminderFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',
})
const nextReminderInput = z.string().refine(value=>{
  if (!/^\d{4}-\d{2}-\d{2}T[0-2]\d:[0-5]\d$/.test(value)) return false
  const at = Date.parse(value+':00+08:00')
  return Number.isFinite(at) && localReminderFormat.format(at).replace(' ','T') === value
})

function allowedFilter(actor, permissions, permission) {
  return permits(permissions, permission, visibleScopes) ? dataFilter(actor, permissions, permission) : null
}

async function listDashboard(pool, {actor,permissions,access,source,desktopSync}, {customerOnly = false} = {}) {
  const customerScope = allowedFilter(actor,permissions,'customer.read')
  const acquisitionScope = allowedFilter(actor,permissions,'prospect.read')
  const now = new Date()
  const [customers, runs] = await Promise.all([
    customerScope && pool.execute(`SELECT r.id,r.company,r.country,r.website,r.email,r.stage,r.next_reminder AS nextReminder,
      UNIX_TIMESTAMP(r.created_at) AS createdEpoch,
      EXISTS(SELECT 1 FROM trade_web_customer_domains d WHERE d.team_id=r.team_id AND d.customer_id=r.id) AS captured
      FROM customers r WHERE ${customerScope.sql}`,customerScope.params),
    !customerOnly && acquisitionScope && pool.execute(`SELECT r.id,r.target,r.status,r.finished_at AS finishedAt
      FROM trade_web_acquisition_runs r WHERE ${acquisitionScope.sql} AND r.status IN ('completed','failed')
      AND r.finished_at BETWEEN UTC_TIMESTAMP(3) - INTERVAL 7 DAY AND UTC_TIMESTAMP(3)
      ORDER BY r.finished_at DESC,r.id DESC LIMIT 20`,acquisitionScope.params),
  ])
  const rows = (customers?.[0] || []).map(row=>({
    id:row.id, customerId:row.id, company:row.company, country:row.country, website:row.website, nextReminder:row.nextReminder,
    emails:emailAddresses(row.email), captured:Boolean(row.captured),
    created:row.createdEpoch ? new Date(Number(row.createdEpoch)*1000).toISOString() : null,
    salesStage:['已成交','不合适'].includes(row.stage) ? 'unsuitable' : undefined,
    history:row.createdEpoch ? [{kind:'created',at:new Date(Number(row.createdEpoch)*1000).toISOString()}] : [],
  }))
  const summary = buildWorkbenchSummary(rows,actor.id,{enrollments:[],humanReplies:[],reviews:[]},now,{visibleFollowups:true})
  const window = dashboardWindow(now)
  const includeSends = !customerOnly && desktopSync && customerScope && permits(permissions,'communication.read',visibleScopes)
  const [syncedSends,recordedReplies] = await Promise.all([
    includeSends ? syncedDashboardSends(pool,actor,window) : undefined,
    !customerOnly && access && source ? dashboardReplyIds(pool,access) : undefined,
  ])
  const imported = access && source && await source.read(access.sourceOwner,access.sourceTeam,{
    window,enterprise:rows,mailboxId:access.mailboxId,customerOnly,recordedReplies,syncedSends,
  })
  summary.daily = imported || buildDailyDashboard({
    profiles:rows,collected:customerScope ? rows.filter(row=>row.captured) : null,sends:syncedSends,
  },window)
  summary.metrics.reply = null
  summary.metrics.automation = null
  summary.metricHints = {reply:'mailUnavailable',automation:'automationUnavailable'}
  if (!customerScope) {
    Object.assign(summary.metrics,{today:null,overdue:null})
    Object.assign(summary.metricHints,{today:'customerUnavailable',overdue:'customerUnavailable'})
  }
  for (const run of runs?.[0] || []) {
    summary.activity.push({
      id:'acquisition:'+run.id, kind:run.status==='completed'?'acquisitionCompleted':'acquisitionFailed',
      company:run.target, at:new Date(run.finishedAt).toISOString(), target:{type:'acquisition'},
    })
  }
  summary.activity.sort((a,b)=>b.at.localeCompare(a.at))
  summary.activity = summary.activity.slice(0,20)
  return summary
}

/** Mounts tenant CRM routes after the administration session middleware. */
export function businessRoutes(pool, dashboard = () => undefined, sources = {}) {
  const router = express.Router()
  router.use((req, res, next) => {
    const actor = res.locals.actor
    if (actor.role === 'super_admin') return next(bad(403, '请使用公司员工账号访问业务工作台'))
    loadIamCapabilitySnapshot(pool, actor).then((snapshot) => {
      res.locals.permissions = snapshot
      next()
    }, next)
  })

  const dashboardFor = res => {
    const {actor,permissions} = res.locals
    return {actor,permissions,desktopSync:sources.desktopSync,access:dashboardAccess(sources.binding,actor,permissions),source:sources.acquisition?.()}
  }
  router.use('/workbench',route(async (req,res)=>{
    const path=req.path.slice(1)
    const permission=workbenchPermission(req.method,path)
    if (!permission) throw bad(404,'此操作不在企业获客接口范围内')
    const {permissions,access,source}=dashboardFor(res)
    const required=permission==='customer.pool.claim' ? 'public_pool' : 'tenant'
    if (!access || !source?.workbench || !permits(permissions,permission,[required]))
      throw bad(403,'公司账号没有此获客数据的访问权限')
    const lifetime=new AbortController()
    res.once('close',()=>lifetime.abort())
    const headers={}
    for (const name of ['accept','idempotency-key','last-event-id']) {
      const value=req.get(name)
      if (value) headers[name]=value
    }
    const url=new URL(req.url,'http://local.invalid')
    const body=path==='ai-engine/acquire' ? Object.fromEntries(
      ['goal','productKeywords','countries','industry','customerType','excludeKeywords','limit']
        .filter(key=>Object.hasOwn(req.body || {},key)).map(key=>[key,req.body[key]])) : req.body
    const response=await source.workbench(access.sourceOwner,access.sourceTeam,
      path,req.method,url.search,body,headers,lifetime.signal)
    if (!response) throw bad(404,'云端获客数据未绑定')
    if(response.ok && path==='customers/reply-reviews'){
      const {replies}=await response.json()
      res.json({replies:replies.map(({customerId,status,review})=>({customerId,status,
        review:review && {key:review.key,subject:review.subject,at:review.at}}))})
      return
    }
    await writeWorkbenchResponse(response,res,lifetime.signal)
  }))
  router.get('/dashboard',route(async (_req,res)=>{
    if (!dashboard()) throw bad(404, '业务看板插件未启用')
    res.json(await listDashboard(pool,dashboardFor(res)))
  }))
  router.post('/dashboard/assistant',rateLimit({
    windowMs:60_000,limit:20,keyGenerator:(_req,res)=>res.locals.actor.id,
    standardHeaders:true,legacyHeaders:false,message:{message:'提问次数较多，请稍后再试'},
  }),route(async (req,res)=>{
    if (!dashboard()) throw bad(404,'业务看板插件未启用')
    const input = dashboardQuestion(req.body)
    if (!input) throw bad(400,'请输入 1 到 2000 字的问题')
    const context = dashboardFor(res)
    const {actor,permissions,access,source} = context
    const lifetime = new AbortController()
    res.once('close',()=>lifetime.abort())
    const knowledge = permits(permissions,'training.read',visibleScopes) && sources.knowledge?.()
    const localModel = access || (knowledge && actor.teamId===sources.binding?.tenantId && sources.binding)
    const result = await respondTradeAssistant(input,{
      readSummary:async options=>(await listDashboard(pool,context,options)).daily,
      findCustomer:async query=>{
        const filter = allowedFilter(actor,permissions,'customer.read')
        if (!filter) return null
        if (access && source?.findCustomer) {
          const match = await source.findCustomer(access.sourceOwner,access.sourceTeam,query,access.mailboxId)
          if (match) return match
        }
        const [rows] = await pool.execute(`SELECT r.id,r.company,r.country,r.website,r.contact,r.email
          FROM customers r WHERE ${filter.sql}`,filter.params)
        return matchWritingCustomer(rows,query)
      },
      readSkill:access && source?.skill && (kind=>source.skill(access.sourceOwner,access.sourceTeam,kind)),
      complete:async messages=>{
        const completed = input.model==='codebuddy' ? undefined : await sources.complete?.(actor,messages,lifetime.signal).catch(()=>undefined)
        if (completed || !localModel || lifetime.signal.aborted) return completed
        return source?.complete?.(localModel.sourceOwner,localModel.sourceTeam,messages,lifetime.signal)?.catch(()=>undefined)
      },
      searchKnowledge:knowledge && (query=>knowledge.search({kind:'enterprise',actor,permissions},query,{limit:4,signal:lifetime.signal})),
    })
    if (!lifetime.signal.aborted) res.json({...result,canSave:input.mode==='write' && Boolean(knowledge)})
  }))
  async function linkedMessage(req,res) {
    const context = dashboardFor(res)
    const {actor,access,source} = context
    const mail = sources.mail?.()
    if (!dashboard() || !access || !source || !mail) throw bad(404,'邮件不存在或无权查看')
    const {daily} = await listDashboard(pool,context)
    return {actor,access,mail,message:await dashboardMessage(req,access,daily,mail)}
  }
  router.get('/dashboard/mails/:id',route(async (req,res)=>{
    const {message:{sender,subject,at,content,mailboxEmail,pending,canReply}} = await linkedMessage(req,res)
    res.json({sender,subject,at,content,mailboxEmail,pending,canReply})
  }))
  router.post('/dashboard/mails/:id/reply',route(async (req,res)=>{
    const {actor,access,message,mail} = await linkedMessage(req,res)
    await sendDashboardReply(req,pool,actor,access,message,mail)
    res.json({ok:true})
  }))

  router.get(
    '/customers',
    route(async (_req, res) => {
      const filter = dataFilter(res.locals.actor, res.locals.permissions, 'customer.read')
      const [rows] = await pool.execute(
        `SELECT ${customerFields} FROM customers r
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
  router.get('/customers/:id',route(async (req,res)=>{
    const {actor, permissions} = res.locals
    const read = dataFilter(actor, permissions, 'customer.read')
    const id = customerId(req)
    const [[row]] = await pool.execute(
      `SELECT ${customerFields} FROM customers r JOIN users u ON u.id=r.owner_id AND u.team_id=r.team_id
        WHERE r.id=? AND ${read.sql}`,[id,...read.params],
    )
    if (!row) throw bad(404,'客户不存在')
    const update = allowedFilter(actor,permissions,'customer.update')
    const permitted = update && (await pool.execute(
      `SELECT 1 FROM customers r WHERE r.id=? AND ${update.sql}`,[id,...update.params],
    ))[0].length > 0
    res.json({row,canUpdate:Boolean(permitted)})
  }))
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
        .object({
          stage: z.enum(stages), note: z.string().trim().max(500),
          nextReminder: z.union([nextReminderInput,z.literal('')]).optional(),
        })
        .parse(req.body)
      const { actor, permissions, digest } = res.locals
      const filter = dataFilter(actor, permissions, 'customer.update')
      const id = customerId(req)
      await transaction(pool, async (db) => {
        await lockActiveActor(db, actor, digest)
        const [[row]] = await db.execute(
          `SELECT r.id FROM customers r WHERE r.id=? AND ${filter.sql} FOR UPDATE`,
          [id, ...filter.params],
        )
        if (!row) throw bad(404, '客户不存在')
        const reminder = input.nextReminder
        await db.execute('UPDATE customers SET stage=?,contact_remark=?,next_reminder=COALESCE(?,next_reminder) WHERE id=? AND team_id=?', [
          input.stage,
          input.note,
          reminder ? reminder+':00+08:00' : reminder ?? null,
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
