import { createHash } from 'node:crypto'
import { aggregateReplyStats, express, journeyStats, z } from './runtime.mjs'
import { dashboardAccess } from './dashboard-source.mjs'

const id = z.string().regex(/^[A-Za-z0-9_.:@-]{1,128}$/)
const count = z.number().int().min(0).max(2147483647)
const date = z.string().datetime().optional()
const iso = value => value ? new Date(value).toISOString() : ''
const scope = actor => [actor.teamId,actor.id]
const missing = () => Object.assign(Error('未找到此账号的邮件记录'),{status:404})
const address = value => (value || '').trim().toLowerCase()

/** Only delivery metadata can accompany a sent record. */
export const mailFacts = z.object({
  sender: z.string().email().max(254).optional(),
  entityType: z.string().regex(/^[a-z_]{1,32}$/).optional(),
  subject: z.string().max(500).optional(),
  company:z.string().max(200).optional(),converted:z.enum(['lead','customer']).optional(),
  campaign: z.string().regex(/^(?:plan|batch):[A-Za-z0-9_.@-]{1,100}$/).optional(),
  opened: count, clicked: count, firstOpen:date, lastOpen:date, lastClick:date,
}).strict()

/** Delivery counters exclude templates, recipient lists, message steps and drafts. */
export const runStats = z.object({
  id, kind:z.enum(['plan','batch']), name:z.string().max(120),
  status:z.string().regex(/^[a-z_]{1,30}$/), updatedAt:z.string().datetime(),
  progress:z.object({
    total:count, sent:count, failed:count, stopped:count, skipped:count, inProgress:count,
    converted:count, sentSteps:count, pendingSteps:count, failedSteps:count, targetCap:count, frozen:count,
  }).strict(),
}).strict()

/** Add analytics storage without modifying historical dispatch or callback rows. */
export async function ensureMailStatisticsSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS trade_mail_facts (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    origin VARCHAR(16) NOT NULL, send_id VARCHAR(128) NOT NULL,
    company VARCHAR(200), converted VARCHAR(16), sender VARCHAR(254), entity_type VARCHAR(32), subject VARCHAR(500), campaign VARCHAR(110),
    opened INT NOT NULL, clicked INT NOT NULL, first_open DATETIME(3), last_open DATETIME(3), last_click DATETIME(3),
    PRIMARY KEY (team_id,owner_id,origin,send_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_mail_signals (
    team_id VARCHAR(64) NOT NULL, event_key VARCHAR(255) NOT NULL,
    kind ENUM('clicked','replied','bounced') NOT NULL, occurred_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,event_key,kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_mail_stop_signals (
    team_id VARCHAR(64) NOT NULL, event_key VARCHAR(255) NOT NULL,
    kind ENUM('unsubscribed','complained') NOT NULL, occurred_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,event_key,kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_mail_runs (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    kind VARCHAR(8) NOT NULL, run_id VARCHAR(128) NOT NULL,
    name VARCHAR(120) NOT NULL, status VARCHAR(30) NOT NULL, progress JSON NOT NULL, updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,owner_id,kind,run_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
}

/** Merge observations from polling, local ledgers and replayed batches in the send transaction. */
export async function writeMailStatistics(db,owner,{sends,runs}) {
  for (const {origin,id,facts:f} of sends) {
    if (!f) continue
    await db.execute(`INSERT INTO trade_mail_facts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE company=COALESCE(VALUES(company),company),converted=COALESCE(VALUES(converted),converted),
      sender=COALESCE(VALUES(sender),sender),entity_type=COALESCE(VALUES(entity_type),entity_type),
      subject=COALESCE(VALUES(subject),subject),campaign=COALESCE(VALUES(campaign),campaign),
      opened=GREATEST(opened,VALUES(opened)),clicked=GREATEST(clicked,VALUES(clicked)),
      first_open=COALESCE(LEAST(first_open,VALUES(first_open)),first_open,VALUES(first_open)),
      last_open=COALESCE(GREATEST(last_open,VALUES(last_open)),last_open,VALUES(last_open)),
      last_click=COALESCE(GREATEST(last_click,VALUES(last_click)),last_click,VALUES(last_click))`,
    [...owner,origin,id,f.company || null,f.converted || null,f.sender || null,f.entityType || null,f.subject || null,f.campaign || null,f.opened,f.clicked,
      ...[f.firstOpen,f.lastOpen,f.lastClick].map(value=>value ? new Date(value) : null)])
  }
  for (const row of runs) {
    await db.execute(`INSERT INTO trade_mail_runs VALUES (?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE name=IF(VALUES(updated_at)>=updated_at,VALUES(name),name),
      status=IF(VALUES(updated_at)>=updated_at,VALUES(status),status),
      progress=IF(VALUES(updated_at)>=updated_at,VALUES(progress),progress),updated_at=GREATEST(updated_at,VALUES(updated_at))`,
    [...owner,row.kind,row.id,row.name,row.status,JSON.stringify(row.progress),new Date(row.updatedAt)])
  }
}

function signal(kind) {
  const table = kind==='unsubscribed' || kind==='complained' ? 'trade_mail_stop_signals' : 'trade_mail_signals'
  return `(SELECT MIN(e.occurred_at) FROM ${table} e
    WHERE e.team_id=s.team_id AND e.event_key IN (s.open_key,s.task_key) AND e.kind='${kind}')`
}

/** Message-specific timestamps for a trade_desktop_sends row aliased as s. */
export const deliveryEventTimes = `
  COALESCE(s.replied_at,${signal('replied')}) AS repliedAt,
  COALESCE(s.bounced_at,${signal('bounced')}) AS bouncedAt,
  (SELECT MIN(o.opened_at) FROM trade_desktop_opens o WHERE o.team_id=s.team_id
    AND o.event_key IN (s.open_key,s.task_key)) AS openedAt,
  ${signal('clicked')} AS clickedAt,
  ${signal('unsubscribed')} AS unsubscribedAt,
  ${signal('complained')} AS complainedAt`

async function deliveries(pool,actor,{since,team,legacy}) {
  const args = team ? [actor.teamId] : scope(actor)
  if (since) args.push(since)
  const [rows] = await pool.execute(`SELECT s.message_id AS messageId,s.recipient AS recipient,s.customer_id AS entityId,
    s.sent_at AS sentAt,stop.reason AS stopReason,${deliveryEventTimes},
    f.company,f.converted,f.sender AS senderEmail,f.entity_type AS entityType,f.subject,f.campaign,f.opened AS openCount,f.clicked AS clickCount,
    f.first_open AS firstOpenedAt,f.last_open AS lastOpenedAt,f.last_click AS lastClickedAt
    FROM trade_desktop_sends s LEFT JOIN trade_mail_facts f USING(team_id,owner_id,origin,send_id)
    LEFT JOIN trade_desktop_suppressions stop ON stop.team_id=s.team_id AND stop.recipient=s.recipient
    WHERE s.team_id=? ${team?'':'AND s.owner_id=?'} AND s.status='sent' ${since?'AND s.sent_at>=?':''}`,args)
  const unique = new Map()
  for (const row of [...rows,...legacy]) {
    const key = JSON.stringify([row.messageId,address(row.recipient)])
    const previous = unique.get(key)
    const log = previous || {
      entityName:row.company || '',converted:row.converted,
      messageId:row.messageId,to:address(row.recipient),subject:row.subject || '',senderEmail:row.senderEmail || '',
      entityType:row.entityType || 'unknown',entityId:row.entityId || '',campaign:row.campaign || '',
      sentAt:iso(row.sentAt),openCount:0,clickCount:0,
    }
    if (previous) {
      log.entityName ||= row.company || ''
      log.entityId ||= row.entityId || ''
      if (log.entityType==='unknown' && row.entityType) log.entityType=row.entityType
      log.senderEmail ||= row.senderEmail || ''
      log.subject ||= row.subject || ''
      log.campaign ||= row.campaign || ''
      log.converted ||= row.converted
    }
    log.repliedAt ||= iso(row.repliedAt)
    log.bouncedAt ||= iso(row.bouncedAt)
    log.unsubscribedAt ||= iso(row.unsubscribedAt)
    log.complainedAt ||= iso(row.complainedAt)
    log.stopReason ||= row.stopReason || ''
    log.firstOpenedAt ||= iso(row.firstOpenedAt || row.openedAt)
    log.lastOpenedAt ||= iso(row.lastOpenedAt || row.openedAt)
    log.lastClickedAt ||= iso(row.lastClickedAt || row.clickedAt)
    log.openCount = Math.max(log.openCount,row.openCount || 0,Number(Boolean(log.firstOpenedAt)))
    log.clickCount = Math.max(log.clickCount,row.clickCount || 0,Number(Boolean(log.lastClickedAt)))
    unique.set(key,log)
  }
  const compare=(a,b)=>a<b?-1:a>b?1:0
  return [...unique.values()].sort((a,b)=>compare(b.sentAt,a.sentAt) ||
    compare(a.messageId,b.messageId) || compare(a.to,b.to))
}

function engagement(logs) {
  const total = {sent:logs.length,opened:0,clicked:0,replied:0,bounced:0}
  for (const log of logs) {
    if (log.openCount) total.opened++
    if (log.clickCount) total.clicked++
    if (log.repliedAt) total.replied++
    if (log.bouncedAt) total.bounced++
  }
  return {...total,openRate:total.sent ? Math.round(1000*total.opened/total.sent)/10 : 0}
}

function timeline(log) {
  return [['send',log.sentAt],['open',log.firstOpenedAt],['click',log.lastClickedAt],
    ['reply',log.repliedAt],['bounce',log.bouncedAt],['unsubscribed',log.unsubscribedAt],
    ['complained',log.complainedAt]].filter(([,at])=>at)
    .map(([eventType,occurredAt])=>({eventType,occurredAt,subject:log.subject}))
    .sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))
}

function overview(logs,progress) {
  const people = new Map()
  const byStage = {}
  const follow = new Map()
  for (const row of progress) if (!follow.has(row.customer_id)) follow.set(row.customer_id,row)
  for (const log of logs) {
    const entityId = log.entityId || createHash('sha256').update(log.to).digest('hex')
    const entityType = log.entityType === 'unknown' ? 'customer' : log.entityType
    const key = entityType+':'+entityId
    const person = people.get(key) || {
      entityType,entityId,email:log.to,company:log.entityName || log.to,contact:'',country:'',ownerName:'',
      lastSentAt:log.sentAt,lastSubject:log.subject,converted:false,convertedTo:'',researchScore:null,researchAt:'',
      outboundCount:0,bounceCount:0,replyCount:0,clickCount:0,openCount:0,lastReplyAt:'',lastBounceAt:'',
      nextFollowAt:iso(follow.get(log.entityId)?.next_send_at),
    }
    person.outboundCount++
    person.openCount+=log.openCount
    person.clickCount+=log.clickCount
    if (log.converted) {
      person.converted=true
      person.convertedTo=log.converted==='customer'?'客户档案':'正式线索'
    }
    if (log.bouncedAt) {
      person.bounceCount++
      if (log.bouncedAt>person.lastBounceAt) person.lastBounceAt=log.bouncedAt
    }
    if (log.repliedAt) {
      person.replyCount++
      if (log.repliedAt>person.lastReplyAt) person.lastReplyAt=log.repliedAt
    }
    people.set(key,person)
  }
  const items = [...people.values()]
  for (const row of items) {
    const status = follow.get(row.entityId)?.status
    const [stageKey,stageLabel,stageTone] = row.lastBounceAt>row.lastReplyAt ? ['bounced','联系方式退信','red']
      : ['unsubscribed','complained','replied_negative'].includes(status) ? ['replied_negative','已停止跟进','red']
      : row.replyCount ? ['replied_interested','已回复','green']
      : row.converted ? ['converted','已转线索 / 客户','blue']
      : row.outboundCount>1 ? ['following_up','跟进中','blue'] : ['first_touch_sent','已发首触','blue']
    Object.assign(row,{stageKey,stageLabel,stageTone,lastReplyLabel:row.replyCount?'已回复':''})
    byStage[stageKey]=(byStage[stageKey] || 0)+1
  }
  return {items,summary:{total:items.length,byStage,replied:items.filter(r=>r.replyCount).length,
    converted:items.filter(r=>r.converted).length,bounced:items.filter(r=>r.bounceCount).length}}
}

function outreachProfile(logs,query,progress) {
  const person=overview(logs,progress).items.find(row=>row.entityType===query.entityType && row.entityId===query.entityId)
  if (!person) throw missing()
  const history=logs.filter(row=>(row.entityId || digest(row.to))===person.entityId &&
    (row.entityType==='unknown'?'customer':row.entityType)===person.entityType).reverse()
  const labels={send:'已发送',reply:'已回复',bounce:'退信',open:'打开',click:'点击',unsubscribed:'已退订',complained:'已投诉'}
  const events=history.flatMap(log=>timeline(log)).sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))
  const replies=events.filter(e=>e.eventType==='reply' || e.eventType==='bounce')
  return {
    entity:person,stage:{label:person.stageLabel,tone:person.stageTone,key:person.stageKey,
      description:person.stageLabel,canSend:false,nextStepLabel:'请在原发信设备上继续跟进',blockReason:'当前设备仅显示云端统计'},
    emails:history.map((row,index)=>({...row,index:index+1,recipient:row.to,dispatchStatus:'sent',sourceLabel:'发信记录'})),
    replies:replies.map(row=>({...row,classificationLabel:labels[row.eventType],contactValue:person.email,content:''})),
    timeline:events.map(row=>({title:labels[row.eventType],at:row.occurredAt,detail:row.subject,tone:'gray'})),
    research:{latest:null,history:[],links:[],coverage:{total:history.length,linked:0,verified:0}},batches:[],
    stats:{...person,firstSentAt:history[0].sentAt,lastEventAt:events.at(-1).occurredAt,
      lastOpenedAt:history.map(row=>row.lastOpenedAt).filter(Boolean).sort().at(-1) || ''},
  }
}

async function readRuns(pool,actor,logs,kind) {
  const [runs] = await pool.execute(`SELECT run_id AS id,name,status,progress,updated_at AS updatedAt
    FROM trade_mail_runs WHERE team_id=? AND owner_id=? AND kind=? ORDER BY updated_at DESC`,[...scope(actor),kind])
  const groups = new Map()
  const included = logs.filter(row=>row.campaign.startsWith(kind+':'))
  for (const row of included) {
    const key = row.campaign.slice(kind.length+1)
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(row)
  }
  return {runs:runs.map(run=>({...run,engagement:engagement(groups.get(run.id) || [])})),summary:engagement(included)}
}

const digest = text => createHash('sha256').update(text).digest('hex')
const normalizeId = value => (value || '').replace(/^<|>$/g,'').toLowerCase()

async function correspondence(pool,actor,logs) {
  const [headers] = await pool.execute(`SELECT h.mail_key AS mailKey,h.subject,h.from_address AS sender,h.from_name AS senderName,
    h.sent_at AS sentAt,h.folder,l.recipient,l.thread_key AS threadKey,l.message_key AS messageKey,
    l.entity_type AS entityType,l.entity_id AS entityId FROM trade_inbox_headers h
    LEFT JOIN trade_mail_links l USING(team_id,owner_id,mail_key)
    WHERE h.team_id=? AND h.owner_id=? AND h.sent_at IS NOT NULL ORDER BY h.sent_at DESC`,scope(actor))
  const linked = new Map()
  const messages = new Map()
  const contacts = new Map()
  for (const log of logs) {
    if (log.entityId && !contacts.has(log.to)) contacts.set(log.to,log)
  }
  const replies = new Map()
  for (const row of headers) {
    const outbound = row.folder==='sent'
    const email = address(outbound ? row.recipient : row.sender)
    if (!outbound) {
      if (!replies.has(email)) replies.set(email,new Set())
      replies.get(email).add(Math.floor(new Date(row.sentAt).getTime()/60000))
    }
    const contact = contacts.get(email)
    const type = row.entityType || contact?.entityType
    const entityId = row.entityId || contact?.entityId || digest(email)
    const event = {id:'cloud-'+row.mailKey,mailId:'cloud-'+row.mailKey,email,subject:row.subject,
      entityType:type==='lead'?'lead':'customer',entityId,threadKey:row.threadKey,
      direction:outbound?'outbound':'inbound',kind:outbound?'outbound':'inbound',at:iso(row.sentAt),
      title:outbound?'已发送':'收到邮件',detail:email,preview:'',channel:'email',source:'mail_center',
      fromName:row.senderName || ''}
    messages.set(event.id,event)
    if (outbound && row.messageKey) linked.set(row.messageKey,event)
  }
  for (const log of logs) {
    const key = digest(normalizeId(log.messageId))
    const id='send-'+digest(log.messageId+'\n'+log.to)
    const event = linked.get(key) || {id,at:log.sentAt,kind:'outbound',direction:'outbound',
      channel:'email',title:'已发送',subject:log.subject,detail:log.to,email:log.to,
      company:log.entityName,entityType:log.entityType==='lead'?'lead':'customer',entityId:log.entityId || digest(log.to),
      preview:'',source:'outbound',messageId:log.messageId}
    Object.assign(event,{openCount:log.openCount,clickCount:log.clickCount,repliedAt:log.repliedAt,bouncedAt:log.bouncedAt})
    messages.set(event.id,event)
    if (log.repliedAt && !replies.get(log.to)?.has(Math.floor(new Date(log.repliedAt).getTime()/60000))) {
      messages.set(id+'-reply',{...event,id:id+'-reply',mailId:'',at:log.repliedAt,
        direction:'inbound',kind:'inbound',title:'客户回复'})
    }
    if (log.bouncedAt) messages.set(id+'-bounce',{...event,id:id+'-bounce',mailId:'',at:log.bouncedAt,
      direction:'inbound',kind:'bounce',title:'退信'})
  }
  return [...messages.values()].sort((a,b)=>a.at.localeCompare(b.at))
}

function contactsFor(events) {
  const people = new Map()
  for (const e of events) {
    if (e.kind==='bounce' || !e.email) continue
    const key = e.entityType+':'+e.entityId
    const person = people.get(key) || {entityType:e.entityType,entityId:e.entityId,email:e.email,
      company:e.email,contact:'',ownerName:'',stage:'',mailTotal:0,mailInbound:0,lastReplyAt:''}
    if (e.company) person.company=e.company
    person.mailTotal++
    if (e.kind==='inbound') {
      person.mailInbound++
      person.lastReplyAt=e.at
      if (e.fromName) person.contact=e.fromName
    }
    person.lastMailAt=e.at
    people.set(key,person)
  }
  return [...people.values()].sort((a,b)=>b.lastMailAt.localeCompare(a.lastMailAt))
}

function journey(events,query) {
  const anchor = query.mail && events.find(e=>e.mailId==='cloud-'+query.mail)
  if (query.mail && !anchor) throw missing()
  const thread = anchor && query.view==='thread'
  const selected = events.filter(e=>anchor
    ? thread ? (anchor.threadKey && e.threadKey===anchor.threadKey || e===anchor) : (e===anchor || anchor.email && e.email===anchor.email)
    : e.entityId===query.entityId && e.entityType===query.entityType)
  const person = contactsFor(selected)[0]
  if (!person && !anchor) throw missing()
  const email = anchor?.email || person.email
  const stats = journeyStats(selected)
  const latest = selected.filter(e=>e.kind==='inbound').at(-1)
  const endpoint=e=>({at:e.at,direction:e.direction,subject:e.subject,mailId:e.mailId || '',eventId:e.id})
  return {entity:person,entityType:person?.entityType,entityId:person?.entityId,company:person?.company || email,email,
    source:thread?'thread':anchor?'person':'entity',matched:Boolean(person),counterpart:email,
    anchorMailId:anchor?.mailId,anchorEventId:anchor?.id,anchorSubject:anchor?.subject,anchorAt:anchor?.at,
    anchorDirection:anchor?.direction,counterpartName:person?.contact || '',
    thread:thread ? {count:selected.length,origin:endpoint(selected[0]),end:endpoint(selected.at(-1))} : undefined,
    events:selected,stats:{...stats,lastReplyAt:latest?.at || '',lastMessageAt:stats.lastAt}}
}

const querySchema = z.object({
  days:z.coerce.number().int().min(7).max(365).default(90),
  limit:z.coerce.number().int().min(1).max(1000).default(200),
  entityType:z.string().regex(/^[a-z_]{1,32}$/).optional(),entityId:id.optional(),
  messageId:z.string().min(1).max(255).optional(),mail:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  view:z.enum(['thread','person']).optional(),scope:z.enum(['self','team']).default('self'),
  q:z.string().trim().max(200).default(''),
}).strict()
const logsQuerySchema = querySchema.extend({
  offset:z.string().regex(/^\d+$/).default('0').transform(Number).refine(Number.isSafeInteger),
})

/** Authenticated reporting uses server-held identity, independent of which computer issued the request. */
export function mailStatisticsRoutes(pool,{binding,source}={}) {
  const router = express.Router()
  router.get('/:report',async (req,res,next)=>{
    try {
      const {actor,desktopPermissions:permissions} = res.locals
      const {report} = req.params
      const query = (report==='logs' ? logsQuerySchema : querySchema).parse(req.query)
      const team = (report==='overview' || report==='profile') && query.scope==='team'
      if (team && !permissions.permissions['communication.read']?.includes('tenant')) {
        return res.status(403).json({message:'当前账号没有全公司邮件统计权限'})
      }
      const access = dashboardAccess(binding,actor,permissions)
      const since = report==='reply-stats' ? new Date(Date.now()-query.days*86400000) : null
      const legacy = access ? await source().mailHistory(access.sourceOwner,access.sourceTeam,since) : []
      const logs = await deliveries(pool,actor,{since,team,legacy})
      res.set('Cache-Control','private, no-store')
      switch (report) {
        case 'reply-stats': return res.json(aggregateReplyStats(logs,query.days))
        case 'logs': {
          const filtered = query.entityType ? logs.filter(log=>log.entityType===query.entityType) : logs
          const page = filtered.slice(query.offset,query.offset+query.limit)
          const nextOffset = query.offset+page.length
          return res.json({logs:page,total:filtered.length,totals:engagement(filtered),
            nextOffset:nextOffset<filtered.length ? nextOffset : undefined})
        }
        case 'detail': {
          const log = logs.find(row=>row.messageId===query.messageId)
          if (!log) throw missing()
          return res.json({log,touchpoints:timeline(log)})
        }
        case 'profile':
        case 'overview': {
          const [progress] = await pool.execute(`SELECT customer_id,status,next_send_at FROM trade_desktop_marketing
            WHERE team_id=? ${team?'':'AND owner_id=?'} ORDER BY updated_at DESC`,team?[actor.teamId]:scope(actor))
          return res.json(report==='profile'?outreachProfile(logs,query,progress):overview(logs,progress))
        }
        case 'batch':
        case 'plan': return res.json(await readRuns(pool,actor,logs,report))
        case 'contacts': {
          const items=contactsFor(await correspondence(pool,actor,logs)).filter(row=>
            [row.email,row.company,row.contact].some(value=>value.toLowerCase().includes(query.q.toLowerCase())))
          return res.json({items:items.slice(0,40),total:items.length})
        }
        case 'journey': {
          if (!query.mail && !(query.entityType && query.entityId)) throw missing()
          return res.json(journey(await correspondence(pool,actor,logs),query))
        }
        default: throw missing()
      }
    } catch (error) { next(error) }
  })
  return router
}
