import { createHash } from 'node:crypto'
import { knownAutomaticReply } from './reply-judgment.mjs'

const normalizedAddress = value => String(value || '').trim().toLowerCase()
const normalizedId = value => normalizedAddress(value).replace(/^<|>$/g,'')
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')

function linkedReply(log, touchpoint) {
  const at = touchpoint?.occurredAt || log.repliedAt
  return {
    key:digest([log.teamId,log.ownerId,normalizedId(log.messageId)||log.id,touchpoint?.requestId||at]),
    classification:touchpoint?.replyClassification,
    requestId:touchpoint?.requestId,
    at,
    subject:touchpoint?.subject || '',
    content:touchpoint?.content || ''
  }
}

/** Resolve replies already linked to a sent message and exclude reports from unrelated addresses. */
export function outboundReplies(log,touchpoints) {
  if (log.dispatchStatus && log.dispatchStatus!=='sent') return []
  const messageId=normalizedId(log.messageId)
  const sender=normalizedAddress(log.to)
  const matches=messageId ? touchpoints.filter(item=>item.teamId===log.teamId && item.ownerId===log.ownerId &&
    item.direction==='inbound' && item.eventType!=='bounce' && item.replyClassification!=='bounced' && normalizedId(item.messageId)===messageId &&
    normalizedAddress(item.contactValue)===sender && item.occurredAt).map(item=>linkedReply(log,item)) : []
  if (!matches.length && log.repliedAt) matches.push(linkedReply(log))
  return matches.sort((a,b)=>b.at.localeCompare(a.at))
}

/** Preserve decisions saved by task versions that included the enrollment ID in the key. */
export function taskReplyKey(enrollment,log,reply) {
  return digest([enrollment.id,log.id,reply.requestId||log.repliedAt])
}

function inputAddresses(customer) {
  const values = [customer.email,...(customer.acquisitionContacts || []).flatMap(person=>person.emails || [])]
  return new Set(values.flatMap(value=>String(value || '').toLowerCase().match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/g) || []))
}

function targetCustomer(store,log) {
  if (log.entityType==='customer') return log.entityId
  if (log.entityType==='lead') return store.leads.find(item=>item.id===log.entityId && item.teamId===log.teamId)?.convertedCustomerId
  if (log.entityType==='prospect_candidate') {
    const candidate = store.websiteOpportunities.find(item=>item.id===log.entityId && item.teamId===log.teamId)
    return candidate?.customerId || store.leads.find(item=>item.id===candidate?.leadId && item.teamId===log.teamId)?.convertedCustomerId
  }
}

/** Group replies by canonical customer. An owner scope also includes their existing customers. */
export function collectPublicReplies(store,external=[],handledThrough=()=>undefined,scope) {
  const inScope = entry => !scope || (entry.teamId === scope.teamId && entry.ownerId === scope.ownerId)
  const customers = new Map(store.customers.map(customer=>[JSON.stringify([customer.teamId,customer.id]),customer]))
  const localMessages = new Set(store.outboundEmailLogs.map(log=>JSON.stringify([log.teamId,log.ownerId,normalizedId(log.messageId)])))
  const touchpoints = new Map()
  for (const item of store.prospectTouchpoints) {
    if(!inScope(item) || item.direction!=='inbound' || !item.messageId) continue
    const key=JSON.stringify([item.teamId,item.ownerId,normalizedId(item.messageId)])
    if (!touchpoints.has(key)) touchpoints.set(key,[])
    touchpoints.get(key).push(item)
  }
  const groups = new Map()
  for (const log of store.outboundEmailLogs) {
    if (!inScope(log)) continue
    const key=JSON.stringify([log.teamId,log.ownerId,normalizedId(log.messageId)])
    if(log.repliedAt || touchpoints.has(key)) add(log,outboundReplies(log,touchpoints.get(key)||[]),false)
  }
  for (const {log,reply} of external) {
    if (!inScope(log)) continue
    const key=JSON.stringify([log.teamId,log.ownerId,normalizedId(log.messageId)])
    if (!localMessages.has(key)) add(log,[reply],true)
  }
  return groups

  function add(log,replies,externalLog) {
    if (!replies.length || !store.users.some(user=>user.id===log.ownerId && user.teamId===log.teamId && user.status==='active')) return
    const customerId=targetCustomer(store,log)
    let customer=customers.get(JSON.stringify([log.teamId,customerId]))
    if (!customer && (externalLog || log.entityType==='unknown')) {
      const matches=store.customers.filter(item=>item.teamId===log.teamId && inputAddresses(item).has(normalizedAddress(log.to)))
      if (matches.length===1) customer=matches[0]
    }
    if (!customer || (customer.poolStatus!=='public' && (!scope || customer.ownerId!==scope.ownerId))) return
    const through=handledThrough(customer.id)
    const eligible=replies.filter(reply=>!through || reply.at>through)
    if (!eligible.length) return
    if (!groups.has(customer.id)) groups.set(customer.id,[])
    groups.get(customer.id).push(...eligible.map(reply=>({log,reply,customer})))
  }
}

/** Prefer a confirmed human reply over a pending decision or automatic reply. */
export function selectPublicReply(entries, decisionFor) {
  const priority = {human:2,needs_review:1,automatic:0}
  return entries.map(entry=>({...entry,verdict:decisionFor(entry) || (knownAutomaticReply(entry.reply)?'automatic':'needs_review')}))
    .sort((a,b)=>priority[b.verdict]-priority[a.verdict] || b.reply.at.localeCompare(a.reply.at))[0]
}

/** Read replies from the separate Mail Center database using matching headers or a delivery ledger match. */
export async function readMailCenterReplies(pool,teamId) {
  const query = async preview => (await pool.execute(`SELECT l.team_id,l.owner_id,l.entity_id,l.entity_type,l.message_id,
    l.recipient,l.replied_at,m.sent_at AS inbound_at${preview!== 'none' ? ',m.message_id AS inbound_id,m.subject AS inbound_subject,' +
      (preview==='body' ? "COALESCE(NULLIF(LEFT(m.body_text,4000),''),m.snippet)" : 'm.snippet') + ' AS inbound_excerpt' : ''}
    FROM mail_center.outbound_email_logs l
    LEFT JOIN mail_center.mail_center_messages m ON m.team_id=l.team_id AND m.owner_id=l.owner_id
      AND m.direction='inbound' AND m.folder_kind='inbox' AND LOWER(m.from_address)=LOWER(l.recipient)
      AND (LOWER(TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM m.in_reply_to)))=LOWER(TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM l.message_id)))
        OR m.sent_at=l.replied_at)
    WHERE l.team_id=? AND l.message_id<>'' AND COALESCE(l.dispatch_status,'sent')='sent'
      AND (l.replied_at IS NOT NULL OR m.sent_at IS NOT NULL)`,[teamId]))[0]
  let rows
  try { rows=await query('body') }
  catch (error) {
    if (error.code==='ER_NO_SUCH_TABLE') return []
    if (error.code!=='ER_COLUMNACCESS_DENIED_ERROR') throw error
    try { rows=await query('snippet') }
    catch (fallbackError) {
      if (fallbackError.code!=='ER_COLUMNACCESS_DENIED_ERROR') throw fallbackError
      rows=await query('none')
    }
  }
  return rows.map(row=>{
    const log={teamId:row.team_id,ownerId:row.owner_id,entityId:row.entity_id,entityType:row.entity_type,
      messageId:row.message_id,to:row.recipient,repliedAt:new Date(row.replied_at || row.inbound_at).toISOString()}
    const inbound=row.inbound_at && {occurredAt:new Date(row.inbound_at).toISOString(),
      requestId:row.inbound_id?`imap:${normalizedId(row.inbound_id)}`:undefined,subject:row.inbound_subject,content:row.inbound_excerpt}
    return {log,reply:linkedReply(log,inbound)}
  })
}
