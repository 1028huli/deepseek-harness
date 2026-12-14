import { createHmac, timingSafeEqual } from 'node:crypto'
import { express, loadIamCapabilitySnapshot, rateLimit, z } from './runtime.mjs'
import { geeksendMessageId } from '../geeksend-sending.mjs'
import { companyInboxRoutes, ensureCompanyInboxSchema } from './company-inbox.mjs'
import { geeksendTaskOpenId } from '../geeksend-opens.mjs'

import { deliveryEventTimes, ensureMailStatisticsSchema, mailFacts, mailStatisticsRoutes, runStats, writeMailStatistics } from './mail-statistics.mjs'

const bad = (status, message) => Object.assign(new Error(message), { status })
const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next)
const identifier = z.string().regex(/^[A-Za-z0-9_.:@-]{1,128}$/)
const email = z.string().trim().toLowerCase().email().max(254)
const time = z.string().datetime()
const send = z.object({
  id: identifier, origin: z.enum(['mail', 'acquisition']), messageId: z.string().min(1).max(255),
  requestId: identifier.optional(), taskId: z.string().regex(/^[1-9][0-9]{0,31}$/).optional(),
  recipient: email, customerId: identifier.optional(), status: z.string().regex(/^[a-z_]{1,30}$/),
  facts: mailFacts.optional(), sentAt: time, bouncedAt: time.optional(), repliedAt: time.optional(),
}).strict()
const progress = z.object({
  id: identifier, campaignId: identifier, customerId: identifier, recipient: email,
  status: z.string().regex(/^[a-z_]{1,32}$/), touchCount: z.number().int().min(0).max(10000),
  lastSentAt: time.optional(), nextSendAt: time.optional(), updatedAt: time,
}).strict()
const batch = z.object({
  runs: z.array(runStats).max(50).default([]),
  sends: z.array(send).max(100).default([]), progress: z.array(progress).max(100).default([]),
  watch: z.array(z.object({ id: identifier, origin: send.shape.origin }).strict()).max(100).default([]),
}).strict()
const hookPayload = z.object({
  event_object: z.string().optional(), event_action: z.string().optional(), type: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
}).passthrough()

function hookToken(key, tenant) {
  return createHmac('sha256', key).update('trade-desktop-geeksend-v1:' + tenant).digest('hex')
}

function hookPath(key, tenant) {
  return '/trade-admin/desktop-hooks/geeksend/' + encodeURIComponent(tenant) + '/' + hookToken(key, tenant)
}

function capability(snapshot, name) {
  return snapshot.permissions[name]?.length > 0
}

function toDate(value) {
  return value ? new Date(value) : null
}

/** Initialize the private server-side metadata and provider callback tables. */
export async function ensureDesktopSyncSchema(db) {
  await ensureCompanyInboxSchema(db)
  await ensureMailStatisticsSchema(db)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_desktop_sends (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    origin ENUM('mail','acquisition') NOT NULL, send_id VARCHAR(128) NOT NULL,
    message_id VARCHAR(255) NOT NULL, open_key VARCHAR(100), task_key VARCHAR(100),
    recipient VARCHAR(254) NOT NULL, customer_id VARCHAR(128), status VARCHAR(30) NOT NULL,
    sent_at DATETIME(3) NOT NULL, bounced_at DATETIME(3), replied_at DATETIME(3),
    PRIMARY KEY (team_id,owner_id,origin,send_id),
    KEY desktop_sends_recipient (team_id,owner_id,recipient)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_desktop_marketing (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, enrollment_id VARCHAR(128) NOT NULL,
    campaign_id VARCHAR(128) NOT NULL, customer_id VARCHAR(128) NOT NULL, recipient VARCHAR(254) NOT NULL,
    status VARCHAR(32) NOT NULL, touch_count INT NOT NULL, last_sent_at DATETIME(3), next_send_at DATETIME(3),
    updated_at DATETIME(3) NOT NULL, PRIMARY KEY (team_id,owner_id,enrollment_id),
    KEY desktop_marketing_updated (team_id,owner_id,updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_desktop_opens (
    team_id VARCHAR(64) NOT NULL, event_key VARCHAR(255) NOT NULL, opened_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,event_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_desktop_suppressions (
    team_id VARCHAR(64) NOT NULL, recipient VARCHAR(254) NOT NULL,
    reason ENUM('unsubscribed','complained') NOT NULL, recorded_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,recipient)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
}

/** Record the first callback per message and event. Address suppression also applies without a message ID.
 * @param db Company database.
 * @param tenant Company ID authenticated by the callback URL.
 * @param input Provider callback fields.
 */
export async function recordDesktopMailEvent(db, tenant, input) {
  const payload = hookPayload.parse(input)
  const fields = payload.data || payload
  const object = payload.event_object || fields.event_object
  const action = payload.event_action || fields.event_action || fields.type || payload.type
  if (object && object !== 'campaign_email') return
  if (!['opened', 'unsubscribed', 'complained', 'clicked', 'replied', 'bounced'].includes(action)) return
  const recipient = email.parse(fields.to_email ?? fields.email ?? fields.recipient ??
    (action === 'replied' ? fields.from_email : undefined))
  const stop = action === 'unsubscribed' || action === 'complained'
  if (stop) {
    // Keep the address blocked even if message attribution is missing or fails.
    await db.execute(`INSERT INTO trade_desktop_suppressions VALUES (?,?,?,UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE reason=IF(reason='complained','complained',VALUES(reason))`, [tenant,recipient,action])
  }
  const task = fields.task_id
  if (!stop && typeof task === 'number' && !Number.isSafeInteger(task)) throw bad(422, '任务编号必须使用字符串')
  const key = (typeof task === 'string' || Number.isSafeInteger(task)) && /^[1-9][0-9]{0,31}$/.test(String(task))
    ? geeksendTaskOpenId(String(task),recipient)
    : fields.flag && identifier.safeParse(fields.flag).success && geeksendMessageId(fields.flag,recipient)
  if (stop) {
    if (key) await db.execute(`INSERT INTO trade_mail_stop_signals VALUES (?,?,?,UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE occurred_at=occurred_at`,[tenant,key,action])
    return
  }
  if (!key) throw bad(422, '邮件事件缺少发件编号')
  if (action !== 'opened') {
    await db.execute(`INSERT INTO trade_mail_signals VALUES (?,?,?,UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE occurred_at=occurred_at`,[tenant,key,action])
    return
  }
  await db.execute(`INSERT INTO trade_desktop_opens VALUES (?,?,UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE opened_at=opened_at`, [tenant,key])
}

/** Accept tenant-specific callbacks without a client cookie. The URL token is checked before any write. */
export function desktopHookRoutes(db, key) {
  const router = express.Router()
  router.use(express.json({ limit: '16kb' }), express.urlencoded({ extended: false, limit: '16kb' }))
  router.all('/geeksend/:tenant/:token', handle(async (req,res) => {
    const { tenant, token } = req.params
    if (!identifier.safeParse(tenant).success || !/^[0-9a-f]{64}$/.test(token) ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(hookToken(key,tenant)))) return res.sendStatus(404)
    const [[company]] = await db.execute("SELECT id FROM tenants WHERE id=? AND status IN ('active','trial')",[tenant])
    if (!company) return res.sendStatus(404)
    if (req.method === 'GET' || req.method === 'HEAD') return res.sendStatus(200)
    if (req.method !== 'POST') return res.set('Allow','GET, HEAD, POST').sendStatus(405)
    await recordDesktopMailEvent(db, tenant, req.body)
    res.sendStatus(204)
  }))
  return router
}

async function syncRecords(pool, actor, data) {
  const db = await pool.getConnection()
  const scope = [actor.teamId,actor.id]
  try {
    await db.beginTransaction()
    for (const row of data.sends) {
      const taskKey = row.taskId ? geeksendTaskOpenId(row.taskId,row.recipient) : null
      const messageId = row.requestId && row.messageId===geeksendMessageId(row.requestId,row.recipient) ? row.messageId : null
      await db.execute(`INSERT INTO trade_desktop_sends
        (team_id,owner_id,origin,send_id,message_id,open_key,task_key,recipient,customer_id,status,sent_at,bounced_at,replied_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE
        sent_at=IF(VALUES(status)='sent',VALUES(sent_at),sent_at),
        status=IF(status IN ('sent','failed') AND VALUES(status) NOT IN ('sent','failed'),status,VALUES(status)),
        task_key=COALESCE(task_key,VALUES(task_key)),
        customer_id=COALESCE(VALUES(customer_id),customer_id),
        bounced_at=COALESCE(bounced_at,VALUES(bounced_at)),replied_at=COALESCE(replied_at,VALUES(replied_at))`,
      [...scope,row.origin,row.id,row.messageId,messageId,taskKey,row.recipient,row.customerId ?? null,row.status,
        toDate(row.sentAt),toDate(row.bouncedAt),toDate(row.repliedAt)])
    }
    await writeMailStatistics(db,scope,data)
    for (const row of data.progress) {
      await db.execute(`INSERT INTO trade_desktop_marketing VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE status=IF(VALUES(updated_at)>=updated_at,VALUES(status),status),
        touch_count=IF(VALUES(updated_at)>=updated_at,VALUES(touch_count),touch_count),
        last_sent_at=IF(VALUES(updated_at)>=updated_at,VALUES(last_sent_at),last_sent_at),
        next_send_at=IF(VALUES(updated_at)>=updated_at,VALUES(next_send_at),next_send_at),
        updated_at=GREATEST(VALUES(updated_at),updated_at)`,
      [...scope,row.id,row.campaignId,row.customerId,row.recipient,row.status,row.touchCount,
        toDate(row.lastSentAt),toDate(row.nextSendAt),toDate(row.updatedAt)])
    }
    const [opens] = await db.execute(`SELECT s.message_id AS messageId,
      MIN(o.opened_at) AS openedAt FROM trade_desktop_sends s
      JOIN JSON_TABLE(?, '$[*]' COLUMNS(origin VARCHAR(16) PATH '$.origin', id VARCHAR(128) PATH '$.id')) w
        ON s.origin=w.origin AND s.send_id=w.id COLLATE utf8mb4_bin
      JOIN trade_desktop_opens o ON o.team_id=s.team_id AND (o.event_key=s.open_key OR o.event_key=s.task_key)
      WHERE s.team_id=? AND s.owner_id=? GROUP BY s.message_id`,[JSON.stringify(data.watch),...scope])
    await db.commit()
    return opens
  } catch (error) {
    await db.rollback()
    throw error
  } finally {
    db.release()
  }
}

/** Serve company-authenticated metadata APIs. Tenant and owner always come from the session. */
export function desktopSyncRoutes(pool, key, history) {
  const router = express.Router()
  router.use(rateLimit({ windowMs:60000, limit:240, keyGenerator:(_req,res)=>res.locals.actor.id,
    standardHeaders:true,legacyHeaders:false,message:{message:'同步过于频繁，请稍后再试'} }))
  router.use(handle(async (req,res,next) => {
    const actor = res.locals.actor
    if (actor.role === 'super_admin') {
      if (req.method === 'GET' && req.path === '/session') return next()
      throw bad(403, '请使用所属公司的员工账号')
    }
    const snapshot = await loadIamCapabilitySnapshot(pool, actor)
    if (!capability(snapshot,'communication.read')) throw bad(403, '当前角色无权读取邮件同步数据')
    res.locals.desktopPermissions = snapshot
    next()
  }))
  router.use('/inbox',companyInboxRoutes(pool,actor=>{
    const binding=history?.binding
    if(binding && binding.tenantId!==actor.teamId)return null
    return history?.source?.()?.mailboxProvider?.(binding?.sourceTeam || actor.teamId)
  }))
  router.use('/statistics',mailStatisticsRoutes(pool,history))
  router.get('/session',handle(async (_req,res) => {
    const { id,teamId,name,role }=res.locals.actor
    res.json({ id,teamId,name,role, webhookPath:role==='admin' ? hookPath(key,teamId) : undefined })
  }))
  router.post('/records',handle(async (req,res) => {
    const data=batch.parse(req.body)
    if ((data.sends.length || data.progress.length || data.runs.length) && !capability(res.locals.desktopPermissions,'communication.send'))
      throw bad(403, '当前角色无权同步发信记录')
    res.json({ opens:await syncRecords(pool,res.locals.actor,data) })
  }))
  router.post('/suppressions',handle(async (req,res) => {
    if(req.body?.beforeSend && !capability(res.locals.desktopPermissions,'communication.send'))
      throw bad(403,'当前角色无权发信')
    const addresses=z.array(email).max(200).parse(req.body?.addresses)
    const [items]=addresses.length ? await pool.execute(`SELECT recipient,reason,recorded_at AS recordedAt
      FROM trade_desktop_suppressions WHERE team_id=? AND recipient IN (${addresses.map(()=>'?').join(',')})`,
    [res.locals.actor.teamId,...addresses]) : [[]]
    res.json({ items })
  }))
  router.get('/state',handle(async (_req,res) => {
    const actor=res.locals.actor
    const scope=[actor.teamId,actor.id]
    const [[sends],[progress]]=await Promise.all([
      pool.execute(`SELECT s.message_id AS messageId,s.recipient,s.status,s.sent_at AS sentAt,
        stop.reason AS stopReason,${deliveryEventTimes}
        FROM trade_desktop_sends s
        LEFT JOIN trade_desktop_suppressions stop ON stop.team_id=s.team_id AND stop.recipient=s.recipient
        WHERE s.team_id=? AND s.owner_id=? ORDER BY s.sent_at DESC LIMIT 100`,scope),
      pool.execute(`SELECT campaign_id AS campaignId,customer_id AS customerId,recipient,status,touch_count AS touchCount,
        last_sent_at AS lastSentAt,next_send_at AS nextSendAt,updated_at AS updatedAt
        FROM trade_desktop_marketing WHERE team_id=? AND owner_id=? ORDER BY updated_at DESC LIMIT 100`,scope),
    ])
    res.json({sends,progress})
  }))
  return router
}
