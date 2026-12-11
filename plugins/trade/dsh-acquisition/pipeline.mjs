import { emailAddresses as emails, emailVerificationRecords } from './email-verification.mjs'
import { mailDeliveryStatus } from './customer-status.mjs'
import { readRemoteGeeksendOpens } from './geeksend-opens.mjs'
function contacts(json) {
  return Array.isArray(json) ? json.flatMap(person => person.emails || []) : []
}
function latest(a, b) { return a && a > b ? a : b || a }
function taskSent(item) {
  return (item.steps || []).filter(step => step.status === 'sent').reduce((date, step) => latest(date, step.sentAt), item.sentAt || '')
}
function stamp(date) { return date ? new Date(date).toISOString() : null }
const deliveryPriority={sent:0,read:1,failed:2,bounced:3}
function latestDelivery(a,b){
  if(!a)return b
  if(!b)return a
  return a.at>b.at || a.at===b.at && deliveryPriority[a.status]>deliveryPriority[b.status]?a:b
}

/** Project candidate, task and delivery records for one owner. Terminal sales stages take precedence. */
export function project(candidates, tasks, deliveries, saved, flowDrafts = [], mailEntities = []) {
  const overrides = new Map(saved.map(row => [row.candidate_id,row]))
  const rows = candidates.map(c => ({
    candidate:!c.synthetic, customerStage:c.customerStage, poolStatus:c.pool_status || null, assignee:c.assignee, ownerName:c.owner_name, ownershipVersion:c.ownership_version || 0,
    nextReminder:c.next_reminder || "", candidateOwner:c.owner_id, contactEmail:c.customer_email || "", phone:c.phone || "",
    updatedAt:stamp(c.status_changed_at || c.created_at), description:c.description || "", originalContact:c.contact_info || "", people:c.extracted_contacts_json || [],
    history:[], mailHistory:[], replied:null, mailDelivery:null,
    id:c.id, company:c.company, country:c.country, website:c.website, contact:c.contact,
    contactInfo:c.contact_info, business:c.business, source:c.source_label || c.source, created:stamp(c.created_epoch ? Number(c.created_epoch)*1000 : c.created_at),
    emails:emails([c.customer_email,c.contact_info,...contacts(c.extracted_contacts_json),c.lead_email,
      ...contacts(c.customer_contacts),c.last_development_email_to].join(' ')),
    leadId:c.lead_id, customerId:c.customer_id, queued:false, taskSent:null, manualSent:null,
    sent:stamp(c.last_development_email_at), registered:null, grade:null, revision:0,
  }))
  const byEntity = new Map(), byEmail = new Map()
  function index(map,key,row) {
    if (!key) return
    const previous=map.get(key)
    if (!map.has(key)) map.set(key,row)
    else if(previous!==row && (!row.customerId || previous?.customerId!==row.customerId)) map.set(key,null)
  }
  for (const row of rows) {
    index(byEntity,'candidate:'+row.id,row)
    if (row.leadId) index(byEntity,'lead:'+row.leadId,row)
    if (row.customerId) index(byEntity,'customer:'+row.customerId,row)
    for (const addr of row.emails) index(byEmail,addr,row)
  }
  const mailMatches = new Map()
  for (const entity of mailEntities) {
    const matches = new Set(emails([entity.address,...contacts(entity.contacts)].join(' ')).map(e => byEmail.get(e)).filter(Boolean))
    if (matches.size === 1) mailMatches.set(entity.kind+':'+entity.id,[...matches][0])
  }
  for (const draft of flowDrafts) {
    const row = byEntity.get('candidate:'+draft.id)
    if (row) row.queued = true
  }
  for (const task of tasks) {
    const identities = task.otherDb ? mailMatches : byEntity
    const seen = new Set()
    for (const item of task.items_json || []) {
      const type = item.entityType || (item.leadId && !item.candidateId ? 'lead' : 'candidate')
      const id = type === 'lead' ? item.leadId || item.candidateId : item.candidateId
      const key = type+':'+id
      seen.add(key)
      const row = identities.get(key) || (task.otherDb && byEmail.get(String(item.recipient || '').trim().toLowerCase()))
      if (!row) continue
      const delivered = taskSent(item)
      if (delivered) row.taskSent = latest(row.taskSent,stamp(delivered))
      if (task.active && ['ready','sending'].includes(item.status)) row.queued = true
    }
    if (task.active && task.target_json?.mode === 'manual') {
      for (const entry of task.target_json.entries || []) {
        const key = entry.entityType+':'+entry.entityId
        const row = identities.get(key)
        if (row && !seen.has(key)) row.queued = true
      }
    }
  }
  for (const log of deliveries) {
    const dispatch=log.dispatch_status || 'sent'
    const at=stamp(log.sent_at)
    const status=mailDeliveryStatus(dispatch,{bounced:!!log.bounced_at,opened:log.open_count>0})
    if (!status || !at) continue
    const entityKey = (['prospect','prospect_candidate'].includes(log.entity_type) ? 'candidate' : log.entity_type)+':'+log.entity_id
    const linked = (log.sameSource ? byEntity : mailMatches).get(entityKey)
    const matched = linked ? [linked] : log.entityOnly ? [] : emails(log.recipient).map(addr => byEmail.get(addr)).filter(Boolean)
    const automated = /batch|sequence|auto.flow|outreach.plan|marketing/i.test((log.request_id || '')+' '+log.source)
    for (const row of new Set(matched)) {
      row.mailDelivery=latestDelivery(row.mailDelivery,{status,at})
      row.mailHistory.push({kind:'mail',source:automated?'自动化':'手动',messageId:log.message_id||'',recipient:log.recipient||'',subject:log.subject||'',status,at,openedAt:stamp(log.geeksend_opened_at),content:log.subject||(dispatch==='failed'?'发送失败':'已发送邮件')})
      if(dispatch!=='sent')continue
      row.replied = latest(row.replied,stamp(log.replied_at))
      if(log.replied_at)row.mailHistory.push({kind:'reply',source:'客户',at:stamp(log.replied_at),content:'收到客户回复'+(log.subject?' · '+log.subject:'')})
      const field = automated ? 'taskSent' : 'manualSent'
      row[field] = latest(row[field],at)
    }
  }
  for (const row of rows) {
    const canonical=row.customerId && overrides.get("customer:"+row.customerId)
    const s = canonical || overrides.get(row.id)
    row.registered = stamp(s?.manual_sent_at)
    if(row.registered && (!row.mailDelivery || row.registered>row.mailDelivery.at)){
      row.mailDelivery={status:'sent',at:row.registered}
    }
    row.sent = [row.manualSent,row.taskSent,row.registered].reduce(latest,row.sent)
    row.stage = s?.stage || (row.queued ? 'queued' : row.sent ? 'sent' : 'collected')
    row.grade = s?.grade || null
    row.revision = (row.customerId ? canonical : s)?.revision || 0
  }
  return rows
}

// Direct reply headers identify a reply to this recipient even before tracking updates its log.
function deliveriesSql(other,withTracking=true) {
  const db=other?'mail_center.':''
  return `SELECT l.message_id,l.recipient,l.subject,l.entity_type,l.entity_id,l.source,l.dispatch_status,l.sent_at,l.request_id,l.owner_id,
    ${withTracking?'l.bounced_at,GREATEST(COALESCE(l.open_count,0),g.opened_at IS NOT NULL) AS open_count':'NULL AS bounced_at,g.opened_at IS NOT NULL AS open_count'},
    g.opened_at AS geeksend_opened_at,
    COALESCE(l.replied_at,(SELECT MAX(m.sent_at) FROM ${db}mail_center_messages m
      WHERE m.team_id=l.team_id AND m.owner_id=l.owner_id AND m.direction='inbound' AND m.folder_kind='inbox'
      AND m.in_reply_to<>'' AND l.message_id<>'' AND TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM m.in_reply_to))=TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM l.message_id))
      AND LOWER(m.from_address)=LOWER(l.recipient))) AS replied_at,
    ${other?0:1} AS sameSource, l.owner_id<>? AS entityOnly
    FROM ${db}outbound_email_logs l LEFT JOIN dsh_geeksend_opens g ON g.team_id=l.team_id COLLATE utf8mb4_bin
      AND g.owner_id=l.owner_id COLLATE utf8mb4_bin AND g.message_id=l.message_id COLLATE utf8mb4_bin
    WHERE l.team_id=? AND COALESCE(l.dispatch_status,'sent') IN ('sent','failed')
    ${other?'AND l.owner_id=?':''}`
}

async function mailActivity(query,owner,team) {
  const [exists]=await query("SELECT COUNT(*) AS available FROM information_schema.tables WHERE table_schema='mail_center' AND table_name IN ('leads','customers','website_opportunities','prospect_outreach_batches','prospect_outreach_plans','outbound_email_logs')",[])
  if(Number(exists.available)!==6) return {tasks:[],deliveries:[],entities:[]}
  const [batches,plans,deliveries,entities]=await Promise.all([
    query("SELECT batch_status IN ('draft','approved','paused') AS active,items_json,1 AS otherDb FROM mail_center.prospect_outreach_batches WHERE owner_id=? AND team_id=?"),
    query("SELECT plan_status IN ('running','paused') AS active,items_json,target_json,1 AS otherDb FROM mail_center.prospect_outreach_plans WHERE owner_id=? AND team_id=?"),
    query(deliveriesSql(true),[owner,team,owner]).catch(error=>{
      if(error.code!=='ER_COLUMNACCESS_DENIED_ERROR')throw error
      return query(deliveriesSql(true,false),[owner,team,owner])
    }),
    query("SELECT 'customer' AS kind,id,email AS address,acquisition_contacts_json AS contacts FROM mail_center.customers WHERE owner_id=? AND team_id=? UNION ALL SELECT 'lead',id,email,NULL FROM mail_center.leads WHERE owner_id=? AND team_id=? UNION ALL SELECT 'candidate',id,contact_info,extracted_contacts_json FROM mail_center.website_opportunities WHERE owner_id=? AND team_id=?",[owner,team,owner,team,owner,team])
  ])
  return {tasks:[...batches,...plans],deliveries,entities}
}

/** Read customer follow-up and optionally include the public server's Geeksend opens. */
export async function readPipeline(pool,owner,team,opensPool) {
  const query = async (sql,params=[owner,team]) => (await pool.execute(sql,params))[0]
  const [candidates,profiles,batches,plans,deliveries,saved,flowDrafts,mail,events,ownership,activities,verification] = await Promise.all([
    query(`SELECT c.id,c.owner_id,c.company,c.country,c.website,c.contact,c.business,c.contact_info,c.extracted_contacts_json,
      c.source,c.source_label,c.created_at,UNIX_TIMESTAMP(c.created_at) AS created_epoch,c.status_changed_at,c.description,c.lead_id,
      COALESCE(NULLIF(c.customer_id,''),l.converted_customer_id) AS customer_id,c.last_development_email_at,c.last_development_email_to,l.email AS lead_email
      FROM website_opportunities c LEFT JOIN leads l ON l.id=c.lead_id AND l.team_id=c.team_id
      LEFT JOIN customers u ON u.id=COALESCE(NULLIF(c.customer_id,''),l.converted_customer_id) AND u.team_id=c.team_id
      WHERE c.team_id=? AND ((u.id IS NULL AND c.owner_id=?) OR u.owner_id=? OR u.pool_status='public')
      ORDER BY c.created_at DESC,c.id`,[team,owner,owner]),
    query(`SELECT c.*,u.name AS owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id
      WHERE c.team_id=? AND (c.owner_id=? OR c.pool_status='public') ORDER BY c.created_at DESC`,[team,owner]),
    query("SELECT batch_status IN ('draft','approved','paused') AS active,items_json FROM prospect_outreach_batches WHERE owner_id=? AND team_id=?"),
    query("SELECT plan_status IN ('running','paused') AS active,items_json,target_json FROM prospect_outreach_plans WHERE owner_id=? AND team_id=?"),
    query(deliveriesSql(false)),
    query('SELECT candidate_id,stage,grade,manual_sent_at,recipient_email,revision FROM customer_followup WHERE team_id=?',[team]),
    query(`SELECT draft.id FROM auto_flow_tasks f JOIN JSON_TABLE(f.snapshot, '$.state.artifacts.drafts[*]'
      COLUMNS(id VARCHAR(120) PATH '$.prospectId',recipient VARCHAR(254) PATH '$.to')) AS draft
      WHERE f.owner_id=? AND f.deleted=0 AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.snapshot,'$.state.status.send')),'idle')<>'done'
      AND NOT EXISTS (SELECT 1 FROM JSON_TABLE(f.snapshot,'$.state.artifacts.sent[*]'
        COLUMNS(recipient VARCHAR(254) PATH '$.to',ok BOOL PATH '$.ok')) delivery WHERE delivery.recipient=draft.recipient AND delivery.ok)`,[owner]),
    mailActivity(query,owner,team),
    query("SELECT e.*,u.name AS actor FROM dsh_followup_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.team_id=? ORDER BY e.id DESC",[team]),
    query("SELECT e.*,UNIX_TIMESTAMP(e.created_at) AS event_epoch,u.name AS actor FROM customer_ownership_events e LEFT JOIN users u ON u.id=e.operator_id WHERE e.team_id=? ORDER BY e.created_at DESC",[team]),
    query("SELECT a.*,UNIX_TIMESTAMP(a.created_at) AS event_epoch,u.name AS actor FROM customer_activities a JOIN customers c ON c.id=a.customer_id LEFT JOIN users u ON u.id=a.operator_id WHERE c.team_id=? AND (c.owner_id=? OR c.pool_status='public') ORDER BY a.created_at DESC",[team,owner]),
    emailVerificationRecords(pool,team)
  ])
  const linked = new Set(candidates.map(row=>row.customer_id))
  const byId = new Map(profiles.map(profile=>[profile.id,profile]))
  for (const p of profiles) if (!linked.has(p.id)) candidates.push({id:'customer:'+p.id,customer_id:p.id,synthetic:true,created_at:p.created_at,source_label:p.customer_source})
  for (const row of candidates) {
    const p=byId.get(row.customer_id)
    if (!p) continue
    Object.assign(row,{company:p.company,country:p.country,website:p.website,contact:p.contact,phone:p.phone,customer_email:p.email,
      customer_contacts:p.acquisition_contacts_json,assignee:p.owner_id,owner_name:p.owner_name,pool_status:p.pool_status || 'owned',
      ownership_version:p.ownership_version,next_reminder:p.next_reminder,customerStage:p.stage})
  }
  const allDeliveries=[...deliveries,...mail.deliveries]
  if (opensPool) await readRemoteGeeksendOpens(pool,opensPool,owner,team,allDeliveries)
  const rows=project(candidates,[...batches,...plans,...mail.tasks],allDeliveries,saved,flowDrafts,mail.entities)
  const enrollItems=await query("SELECT e.id, e.config_id, e.entity_id, e.status, e.updated_at, e.last_error, e.failure_count, e.reply_classification FROM marketing_enrollments e JOIN marketing_config c ON c.id=e.config_id WHERE c.owner_id=? AND c.team_id=? ORDER BY e.updated_at DESC, e.id DESC",[owner,team])
  const latestEnrollment=new Map()
  for (const [order,item] of enrollItems.entries()) {
    const previous=latestEnrollment.get(item.entity_id)
    if (!previous || (item.status==='reply_pending' && previous.item.status!=='reply_pending')) {
      latestEnrollment.set(item.entity_id,{item,order})
    }
  }
  const timeline=new Map()
  function add(id,item) { if (!timeline.has(id)) timeline.set(id,[]);timeline.get(id).push(item) }
  for(const e of events) add(e.record_id,{kind:e.kind,source:'手动',content:e.content,actor:e.actor,at:stamp(e.created_at),next:stamp(e.next_at)})
  for(const e of ownership){const automated=String(e.reason||'').startsWith('自动化');add('customer:'+e.customer_id,{kind:'ownership',source:automated?'自动化':'手动',content:e.event_type==='claim' || e.event_type==='claimed'?'加入我的客户':'移入公海池'+(e.reason?' · '+e.reason:''),actor:automated?'':e.actor,at:stamp(Number(e.event_epoch)*1000)})}
  for(const e of activities){const automated=String(e.content||'').startsWith('自动化');add('customer:'+e.customer_id,{kind:'activity',source:automated?'自动化':'手动',content:e.content,actor:automated?'':e.actor,at:stamp(Number(e.event_epoch)*1000),next:e.next_reminder})}
  const byCustomer=new Map()
  for(const row of rows) if(row.customerId){
    if(!byCustomer.has(row.customerId))byCustomer.set(row.customerId,[])
    byCustomer.get(row.customerId).push(row)
  }
  const canonical=new Map(saved.map(s=>[s.candidate_id,s]))
  for(const group of new Set(rows.map(row=>row.customerId?byCustomer.get(row.customerId):[row]))) {
    const keys=new Set(group.map(row=>row.id))
    const profile=group[0].customerId
    if(profile)keys.add('customer:'+profile)
    const history=[...group.flatMap(r=>r.mailHistory),...[...keys].flatMap(k=>timeline.get(k)||[])].sort((a,b)=>b.at.localeCompare(a.at))
    const last=history.find(e=>e.kind==='note'||(e.kind==='activity' && e.next))
    const explicit=(profile && canonical.get('customer:'+profile)) || group.map(r=>canonical.get(r.id)).find(s=>s?.stage)
    const max=key=>group.reduce((at,row)=>latest(at,row[key]),null)
    const mailDelivery=group.reduce((latest,row)=>latestDelivery(latest,row.mailDelivery),null)
    const shared={history,queued:group.some(r=>r.queued),sent:max('sent'),manualSent:max('manualSent'),taskSent:max('taskSent'),registered:max('registered'),replied:max('replied'),mailDelivery}
    const relatedEnrollments=[...keys].map(id=>latestEnrollment.get(id)).filter(Boolean).sort((a,b)=>a.order-b.order)
    const enrollment=(relatedEnrollments.find(entry=>entry.item.status==='reply_pending') || relatedEnrollments[0])?.item
    for(const row of group){
      Object.assign(row,shared)
      row.marketingStatus=enrollment?.status || null
      row.marketingConfigId=enrollment?.config_id || null
      row.marketingEnrollmentId=enrollment?.id || null
      row.marketingError=enrollment?.last_error || ''
      row.marketingFailureCount=Number(enrollment?.failure_count || 0)
      row.replyClassification=enrollment?.reply_classification || null
      row.queued ||= ['pending','retrying','sending'].includes(row.marketingStatus)
      row.mailStatus=['reply_pending','auto_reply'].includes(row.marketingStatus) ? row.marketingStatus
        : row.replied || row.marketingStatus==='replied' ? 'replied' : row.sent ? 'sent' : 'collected'
      const latestManualStage=history.find(e=>e.kind==='stage')
      const setTalkingByReply=row.marketingStatus==='replied' && row.customerStage==='沟通中' &&
        (!latestManualStage || latestManualStage.at < (stamp(enrollment.updated_at) || ''))
      row.salesStage=setTalkingByReply ? 'talking' : explicit?.stage || ({'沟通中':'talking','成交中':'negotiating','不合适':'unsuitable','熟客':'regular'})[row.customerStage] || null
      row.stage=row.salesStage || (row.mailStatus==='replied'?'sent':row.mailStatus)
      row.followupStage=explicit?.stage || null
      row.grade=explicit?.grade || null
      row.recipientEmail=explicit?.recipient_email || group.map(r=>canonical.get(r.id)?.recipient_email).find(Boolean) || ''
      row.emailVerification=Object.fromEntries(row.emails.flatMap(email=>{
        const evidence=verification.get(email)
        return evidence?[[email,{status:evidence.status,checkedAt:stamp(evidence.checked_at),note:evidence.note}]]:[]
      }))
      if(last){
        row.nextReminder=last.next || ''
        row.reminderRecordedAt=last.at
      }
      if(!row.ownerName)row.ownerName=row.poolStatus==='public'?'待领取':''
    }
  }
  return rows
}

const error = (status,message) => Object.assign(new Error(message),{status})

async function applyFollowup(pool,owner,team,input) {
  const { id, stage, grade, revision } = input || {}
  const action=typeof input?.action==='string'?input.action.trim():''
  if (typeof id !== 'string' || !Number.isSafeInteger(revision) || revision < 0) throw error(400,'客户参数无效')
  const row = (await readPipeline(pool,owner,team)).find(r => r.id === id)
  if (!row) throw error(404,'没有找到该客户')
  if (row.revision !== revision) throw error(409,'客户已更新，请刷新后重试')
  // 公海客户可改默认收件邮箱，也允许登记系统外已发生的发信。
  const publicAllowedAction=['recipient','manual'].includes(action)
  if (!publicAllowedAction && (row.poolStatus==='public' || (row.assignee && row.assignee!==owner))) throw error(403,'请先领取客户再跟进')
  const recordId=row.customerId?'customer:'+row.customerId:id
  const recordOwner=row.customerId?'__profile__':owner
  let content
  let nextAt=null
  let nextStage = ['regular','unsuitable','negotiating'].includes(row.stage) ? row.stage : null
  let nextGrade = row.grade
  let nextRecipient = row.recipientEmail || null
  if (action === 'note') {
    content=typeof input.content==='string' && input.content.trim()
    if(!content || content.length>2000)throw error(400,'请填写 1 至 2000 字的跟进记录')
    if(input.nextAt){ nextAt=new Date(input.nextAt); if(!Number.isFinite(nextAt.getTime()))throw error(400,'跟进时间无效') }
  } else if (action === 'manual') {
    content='记录外部邮件发送'
    if (row.registered) return
  } else if (action === 'grade') {
    const selectedGrade=typeof grade==='string'?grade.trim():''
    if(selectedGrade&&!['S','A','B','C'].includes(selectedGrade))throw error(400,'客户等级无效')
    nextGrade=selectedGrade||null
    if(nextGrade===row.grade)return
    nextStage=row.followupStage
    content=`手动将客户等级${nextGrade?'设为「'+nextGrade+'」':'清除'}`
  } else if (action === 'stage' && [null,'regular','unsuitable','negotiating'].includes(stage)) {
    if (stage && stage !== 'unsuitable' && !row.sent) throw error(422,'请先完成发信或登记已手动发信')
    const previous={collected:'待发信',queued:'已加入任务',sent:'已发信',talking:'沟通中',regular:'熟客',negotiating:'成交中',unsuitable:'不合适'}[row.stage]||row.stage
    const current={regular:'熟客',negotiating:'成交中',unsuitable:'不合适'}[stage] || (row.sent?'沟通中':row.queued?'已加入任务':'待发信')
    content=`手动将跟进状态从「${previous}」改为「${current}」`
    nextStage = stage
  } else if (action === 'recipient') {
    const recipientEmail=typeof input.recipientEmail==='string'?input.recipientEmail.trim().toLowerCase():''
    if(!recipientEmail || !row.emails.some(email=>email.toLowerCase()===recipientEmail))throw error(400,'请选择该客户已有的有效收件邮箱')
    if((row.recipientEmail||row.emails[0]||'').toLowerCase()===recipientEmail)return
    nextRecipient=recipientEmail
    content=`手动将默认收件邮箱改为 ${recipientEmail}`
  } else throw error(400,'跟进操作无效')
  if (!revision) {
    try {
      await pool.execute('INSERT INTO customer_followup(owner_id,team_id,candidate_id,stage,grade,manual_sent_at,recipient_email,revision) VALUES (?,?,?,?,?,IF(?,UTC_TIMESTAMP(3),?),?,1)',
        [recordOwner,team,recordId,nextStage,nextGrade,action==='manual',row.registered?new Date(row.registered):null,nextRecipient])
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw error(409,'客户已更新，请刷新后重试'); throw e }
  } else {
    const [r] = await pool.execute('UPDATE customer_followup SET stage=?,grade=?,manual_sent_at=IF(?,COALESCE(manual_sent_at,UTC_TIMESTAMP(3)),manual_sent_at),recipient_email=?,revision=revision+1 WHERE owner_id=? AND team_id=? AND candidate_id=? AND revision=?',
      [nextStage,nextGrade,action==='manual',nextRecipient,recordOwner,team,recordId,revision])
    if (!r.affectedRows) throw error(409,'客户已更新，请刷新后重试')
  }
  await pool.execute("INSERT INTO dsh_followup_events(team_id,record_id,actor_id,kind,content,next_at,created_at) VALUES(?,?,?,?,?,?,UTC_TIMESTAMP(3))",[team,recordId,owner,action,content,nextAt,])
}

export async function updateFollowup(pool,owner,team,input) {
  const tx=await pool.getConnection()
  try {
    await tx.beginTransaction()
    // Serialize a follow-up with claim/release when the candidate is already filed.
    if(typeof input?.id==='string') {
      const customer=input.id.startsWith('customer:')?input.id.slice(9):null
      if(customer) await tx.execute('SELECT id FROM customers WHERE team_id=? AND id=? FOR UPDATE',[team,customer])
      else await tx.execute('SELECT u.id FROM website_opportunities c JOIN customers u ON u.id=c.customer_id AND u.team_id=c.team_id WHERE c.id=? AND c.team_id=? FOR UPDATE',[input.id,team])
    }
    await applyFollowup(tx,owner,team,input)
    await tx.commit()
  } catch(err){await tx.rollback();throw err} finally{tx.release()}
}
