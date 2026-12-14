import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from './runtime.mjs'

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const settings = z.object({
  tenantId:identifier, memberIds:z.array(identifier).min(1),
  sourceOwner:identifier, sourceTeam:identifier, mailboxId:identifier,
}).strict()
const error = (status,message) => Object.assign(new Error(message),{status})

/** Loads the optional, explicit owner-to-enterprise dashboard binding. */
export async function loadDashboardBinding(home,pool) {
  let raw
  try { raw = readFileSync(join(home,'dashboard-source.json'),'utf8') }
  catch (err) { if (err.code==='ENOENT') return null; throw err }
  const binding = settings.parse(JSON.parse(raw))
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_web_dashboard_replies (
    tenant_id VARCHAR(64) NOT NULL, mailbox_id VARCHAR(80) NOT NULL, original_id VARCHAR(80) NOT NULL,
    actor_id VARCHAR(64) NOT NULL, sent_at DATETIME(3),
    PRIMARY KEY (tenant_id,mailbox_id,original_id)
  )`)
  return binding
}

/** Restricts imported business data to named members with tenant-wide read permissions. */
export function dashboardAccess(binding,actor,permissions) {
  if (!binding || actor.teamId!==binding.tenantId || !binding.memberIds.includes(actor.id)) return null
  const tenantScope = permission=>permissions.permissions[permission]?.includes('tenant')
  if (!tenantScope('customer.read') || !tenantScope('communication.read')) return null
  return {...binding,canSend:Boolean(tenantScope('communication.send'))}
}

/**
 * Resolve operating figures for a named company member with the relevant tenant read scopes.
 * @param {object|null} binding - Configured acquisition owner-to-tenant binding.
 * @param {object} actor - Signed-in company account.
 * @param {object} snapshot - Effective IAM permissions.
 * @returns Scoped access rules or null for an unbound account.
 */
export function operationsProgressAccess(binding, actor, snapshot) {
  if (!binding || actor.teamId !== binding.tenantId || !binding.memberIds.includes(actor.id)) return null
  const tenant = (code) => Boolean(snapshot.permissions[code]?.includes('tenant'))
  return {
    owner: binding.sourceOwner, team: binding.sourceTeam,
    allow: { orders: tenant('order.read'), suppliers: tenant('supplier.read'), documents: tenant('document.read') },
  }
}

/** Read every confirmed delivery for this member, across devices and within the dashboard window.
 * @param pool Company database with UTC timestamps.
 * @param actor Authenticated member.
 * @param window Inclusive reporting interval.
 * @returns Delivery identifiers and recipient references without message contents.
 */
export async function syncedDashboardSends(pool,actor,{since,end}) {
  const [rows]=await pool.execute(`SELECT message_id AS messageId,customer_id AS entityId,recipient,sent_at AS at
    FROM trade_desktop_sends WHERE team_id=? AND owner_id=? AND status='sent' AND sent_at BETWEEN ? AND ?`,
  [actor.teamId,actor.id,new Date(since),new Date(end)])
  return rows.map(row=>({...row,native:true}))
}

/** Supplies locally confirmed replies while IMAP indexes the sent folder. */
export async function dashboardReplyIds(pool,{tenantId,mailboxId}) {
  const [rows] = await pool.execute(`SELECT original_id AS id FROM trade_web_dashboard_replies
    WHERE tenant_id=? AND mailbox_id=? AND sent_at IS NOT NULL`,[tenantId,mailboxId])
  return new Set(rows.map(row=>row.id))
}

/** Verifies and loads a message listed in the member's dashboard. */
export async function dashboardMessage(req,access,daily,mail) {
  if (!access || !mail || !daily?.inbox) throw error(404,'邮件不存在或无权查看')
  const id = identifier.parse(req.params.id)
  const pending = daily.inbox.pending.some(row=>row.id===id)
  if (!pending && !daily.inbox.answered.some(row=>row.id===id)) throw error(404,'邮件不存在或无权查看')
  const message = await mail.readMessage(access.sourceOwner,access.sourceTeam,access.mailboxId,id)
  if (!message) throw error(404,'邮件不存在或无权查看')
  const validAddress = z.string().email().safeParse(message.sender).success
  return {...message,id,pending,canReply:Boolean(pending && access.canSend && message.canReply && validAddress)}
}

const messageId = value => {
  const id = String(value || '').trim().replace(/^<|>$/g,'')
  return /^[^<>\s\x00-\x1f@]+@[^<>\s\x00-\x1f@]+$/.test(id) ? `<${id}>` : ''
}

/** Sends a plain-text reply to the original sender via the bound Mail Center mailbox. */
export async function sendDashboardReply(req,pool,actor,access,message,mail) {
  if (!access.canSend) throw error(403,'没有发送邮件权限')
  if (!message.pending) throw error(409,'该邮件已回复，请刷新看板')
  if (!message.canReply) throw error(422,'该邮件无法从看板回复')
  const {content} = z.object({content:z.string().trim().min(1).max(60000)}).strict().parse(req.body)
  const ids = [access.tenantId,access.mailboxId,message.id]
  try {
    await pool.execute(`INSERT INTO trade_web_dashboard_replies (tenant_id,mailbox_id,original_id,actor_id)
      VALUES (?,?,?,?)`,[...ids,actor.id])
  } catch (err) {
    if (err.code!=='ER_DUP_ENTRY') throw err
    throw error(409,'已提交过回复，请刷新看板或到邮件中心核对发送结果')
  }
  const originalSubject = String(message.subject || '').replace(/[\r\n]+/g,' ').trim()
  const inReplyTo = messageId(message.messageId)
  const references = [...new Set([messageId(message.inReplyTo),inReplyTo].filter(Boolean))].join(' ')
  try {
    await mail.sendReply(access.sourceOwner,access.sourceTeam,{
      mailboxId:access.mailboxId,to:message.sender,content,inReplyTo,references,
      subject:(/^re:/i.test(originalSubject) ? originalSubject : 'Re: '+(originalSubject || '邮件回复')).slice(0,300),
    })
    await pool.execute(`UPDATE trade_web_dashboard_replies SET sent_at=UTC_TIMESTAMP(3)
      WHERE tenant_id=? AND mailbox_id=? AND original_id=?`,ids)
  } catch {
    throw error(502,'回复结果待核对，请到邮件中心检查发送记录')
  }
}
