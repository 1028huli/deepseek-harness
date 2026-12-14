/** Device-owned outreach queue. Only the company API supplies enterprise customer records. */
import { createHash, randomUUID } from 'node:crypto'
import { desktopSession } from './desktop-settings.mjs'
import { companyReceipts,companyRead,writeCompanyMail } from './company-mail.mjs'
import { requestLetterMail } from './letter-mail.mjs'
import { emailVerificationMessages,emailVerificationRecords } from './email-verification.mjs'
import { preferredGeeksendAccount } from './geeksend-sending.mjs'
import { draftMatchesRound } from './marketing-drafts.mjs'
import { readPipeline } from './pipeline.mjs'

const initial = {enabled:false,automatic:false,timed:false,silent:false,reply:false,rounds:2,days:2,revision:0}
const problem = (status,message) => Object.assign(Error(message),{status})
const rejected = new Set(['unsuitable','regular','negotiating'])
const address = row => (row.recipientEmail || row.emails[0] || '').trim().toLowerCase()
const terminal = new Set(['unsubscribed','complained','bounced_hard','unsuitable','send_uncertain','send_failed','manual_takeover','sending'])

/** A queue has one local owner. Its rules cannot be edited through the campaign editor. */
export function isLetterQueue(config) {
  return config.id.startsWith('letters_')
}

/** Resolve the visible list using the active company session, without persisting the customer directory. */
export function letterSource(pool,desktop,owner,team,configured) {
  return {
    owner,team,configured,enterprise:!!desktop,
    profileIdentity(){
      const actor=desktopSession(desktop.home)?.actor
      if (!actor?.id || !actor.teamId || actor.role==='super_admin') throw problem(401,'请先登录公司业务账号')
      return [desktop.server,actor.teamId,actor.id]
    },
    session:desktop ? ()=>desktopSession(desktop.home)?.token : undefined,
    receipts:options=>companyReceipts(desktop,options),
    history:desktop ? ()=>companyReceipts(desktop) : undefined,
    mail:request=>requestLetterMail(process,request),
    write:prompt=>writeCompanyMail(desktop,prompt),
    async read(){
      if (!desktop) return {owner,team,rows:await readPipeline(pool,owner,team)}
      const session=desktopSession(desktop.home)
      if (!session || session.actor?.role==='super_admin') throw problem(401,'请先登录公司业务账号')
      const json=await companyRead(desktop,'business/workbench/pipeline')
      if (!json.owner || !json.team || !Array.isArray(json.rows) || json.rows.some(row=>
        typeof row.id!=='string' || !Array.isArray(row.emails) || row.emails.some(email=>typeof email!=='string'))) {
        throw problem(502,'公司客户列表格式异常，已暂停发信')
      }
      return json
    },
    async contacted(){
      const [rows]=await pool.execute(`SELECT DISTINCT LOWER(recipient) AS email FROM mail_center.outbound_email_logs
        WHERE team_id=? AND owner_id=? AND COALESCE(dispatch_status,'sent')<>'failed'`,[team,owner])
      return new Set(rows.map(r=>r.email))
    },
    verification:()=>emailVerificationRecords(pool,team),
    async latestReply(configId,email){
      const [[row]]=await pool.execute(`SELECT m.message_id,m.sent_at,m.subject,m.snippet
        FROM outbound_email_logs l JOIN mail_center.mail_center_messages m
          ON m.team_id=l.team_id AND m.owner_id=l.owner_id AND LOWER(m.from_address)=LOWER(l.recipient)
          AND LOWER(TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM m.in_reply_to)))=LOWER(TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM l.message_id)))
        WHERE l.team_id=? AND l.owner_id=? AND l.sequence_id=? AND l.recipient=? AND l.dispatch_status='sent'
          AND l.message_id<>'' AND m.direction='inbound' AND m.folder_kind='inbox'
        ORDER BY m.sent_at DESC LIMIT 1`,[team,owner,configId,email])
      if(!row)return null
      const at=new Date(row.sent_at).toISOString()
      return {key:createHash('sha256').update(JSON.stringify([team,owner,configId,email,row.message_id,at])).digest('hex'),
        subject:row.subject || '',content:row.snippet || '',at}
    },
    async senderReady(){
      const [[row]]=await pool.execute("SELECT 1 FROM dsh_geeksend_accounts WHERE owner_id=? AND team_id=? AND status='ready' LIMIT 1",[owner,team])
      return !!row
    },
    async localAccounts(){
      const [rows]=await pool.execute("SELECT id,email,status FROM dsh_geeksend_accounts WHERE owner_id=? AND team_id=? AND status='ready' ORDER BY email,id",[owner,team])
      return rows
    },
  }
}

function preferences(config){
  return config ? JSON.parse(config.configJson).letters : initial
}

function campaignSender(rules,previous,settings,senders){
  return rules.senderEmail || previous?.sender || settings.sender || (senders.length===1 ? senders[0] : '')
}

function customerIndex(rows){
  const index=new Map(rows.map(row=>[row.id,row]))
  for(const row of rows)if(row.customerId && !index.has('customer:'+row.customerId))index.set('customer:'+row.customerId,row)
  return index
}

/** Keep each task's authority separate from the device's automatic queue settings. */
function queueSources(store,user,auto,proof,state,accounts){
  const sources=new Map()
  const preferred=accounts && preferredGeeksendAccount(accounts,[
    store.marketingSettings?.find(setting=>setting.teamId===user.teamId)?.senderEmail,
    store.users?.find(member=>member.id===user.id && member.teamId===user.teamId)?.outboundEmail,
  ])
  for(const config of store.marketingConfigs){
    if(config.teamId!==user.teamId || config.ownerId!==user.id)continue
    const automatic=isLetterQueue(config)
    if(automatic && config!==auto)continue
    const rules=JSON.parse(config.configJson)
    const scope=automatic ? rules.letters : rules.companyScope
    if(state.enterprise && (!scope || scope.owner!==proof.owner || scope.team!==proof.team))continue
    let sender
    if(state.enterprise)sender=scope.sender || (automatic?'':campaignSender(rules,scope,state.settings,state.senders))
    else if(accounts)sender=(rules.geeksendAccountId?accounts.find(item=>item.id===rules.geeksendAccountId):preferred)?.email || ''
    else sender=rules.senderEmail || ''
    sources.set(config.id,{configId:config.id,source:automatic?'auto':'task',
      taskName:automatic?'自动开发信':config.name,taskStatus:config.status,sender,
      senderReady:state.enterprise?state.senders.includes(sender):accounts?!!sender:state.senderReady})
  }
  return sources
}

const recipientKey=(identity,email)=>JSON.stringify([identity,email.trim().toLowerCase()])

/** A message may have several recipients. Only the matching recipient's cloud receipt confirms a delivery. */
async function queueDeliveries(source,store,user,sources,rows,directory){
  const logs=new Map()
  for(const log of store.outboundEmailLogs){
    if(log.teamId!==user.teamId || log.ownerId!==user.id || !sources.has(log.sequenceId) || !log.messageId || !log.to)continue
    if(directory && !directory.get(log.entityId)?.emails.includes(log.to.toLowerCase()))continue
    if(!source.enterprise && log.dispatchStatus!=='sent')continue
    logs.set(recipientKey(log.messageId,log.to),log)
  }
  const receipts=new Map()
  if(source.enterprise && logs.size){
    const targets=[...logs.values()].map(({messageId,to})=>({messageId,to}))
    const records=await source.receipts({targets})
    for(const item of records){
      if(item.status==='sent' && item.recipients.length===1)receipts.set(recipientKey(item.id,item.recipients[0]),item)
    }
  }
  const enrollments=new Map(rows.map(row=>[recipientKey([row.configId,row.entityId],row.email),row]))
  const sent=[],customers=new Map()
  let missing=0
  for(const [key,log] of logs){
    const record=source.enterprise ? receipts.get(key) : log
    if(!record){
      if(log.dispatchStatus==='sent')missing++
      continue
    }
    if(directory){
      const id=directory.get(log.entityId).id,email=log.to.toLowerCase()
      const key=recipientKey(id,email)
      const info=customers.get(key) || {id,email,count:0}
      info.count++
      if(!info.at || record.createdAt>info.at)info.at=record.createdAt
      customers.set(key,info)
      continue
    }
    const row=enrollments.get(recipientKey([log.sequenceId,log.entityId],log.to))
    const openedAt=record.openedAt || record.firstOpenedAt || record.lastOpenedAt
    const clickedAt=record.clickedAt || record.lastClickedAt
    sent.push({...sources.get(log.sequenceId),id:row?.id,company:record.company || row?.company || '',
      messageId:log.messageId,email:log.to,at:source.enterprise ? record.createdAt : log.sentAt,
      sender:record.sender || log.senderEmail || '',subject:record.subject || log.subject || '',
      openedAt,clickedAt,openCount:record.openCount ?? Number(!!openedAt),clickCount:record.clickCount ?? Number(!!clickedAt),
      repliedAt:record.repliedAt,bouncedAt:record.bouncedAt,unsubscribedAt:record.unsubscribedAt,
      complainedAt:record.complainedAt,stopReason:record.stopReason})
  }
  if(directory)return {deliveries:[...customers.values()],missing}
  sent.sort((a,b)=>String(b.at).localeCompare(String(a.at)))
  return {sent,sentNotice:missing?'有 '+missing+' 封邮件尚未匹配到云端回执，请到邮件中心查看完整记录':''}
}

function owned(row,owner) {
  return row.candidate && row.candidateOwner===owner && row.poolStatus!=='public' &&
    (!row.customerId || row.assignee===owner) && !rejected.has(row.salesStage || row.stage) &&
    !['unsubscribed','complained','bounced_hard','unsuitable'].includes(row.marketingStatus) &&
    !['rejected','unsubscribed','bounced'].includes(row.replyClassification)
}

// Each manual submission links only the same customer's address in the same account.
function sharedCampaigns(store,config,data,index){
  const shared=new Map(),campaigns=new Map(),entries=new Map(),selections=new Map()
  for(const task of store.marketingConfigs){
    if(task.teamId!==config.teamId || task.ownerId!==config.ownerId)continue
    const rules=JSON.parse(task.configJson)
    const scope=isLetterQueue(task)?rules.letters:rules.companyScope
    if(!scope || scope.owner!==data.owner || scope.team!==data.team)continue
    campaigns.set(task.id,rules)
    if(rules.mode!=='manual')continue
    for(const target of rules.candidateIds || []){
      const row=index.get(target)
      if(!row)continue
      const email=rules.recipientOverrides?.[target]?.trim().toLowerCase() || address(row)
      if(email && row.emails.includes(email))selections.set(recipientKey(task.id,email),row)
    }
  }
  for(const entry of store.marketingEnrollments){
    if(entry.teamId!==config.teamId || !campaigns.has(entry.configId))continue
    entries.set(recipientKey(entry.configId,entry.email),entry)
  }
  for(const [id,rules] of campaigns){
    if(id.startsWith('letters_') || rules.mode!=='manual')continue
    for(const {id:target,email,previous} of rules.repeatRecipients || []){
      const row=index.get(target)
      if(!row?.emails.includes(email) || !rules.candidateIds.includes(target) ||
        (rules.recipientOverrides?.[target]?.toLowerCase() || address(row))!==email)continue
      const current=entries.get(recipientKey(id,email))
      if(current && (current.entityId!==target || !['waiting','completed','cancelled','pending','retrying','sending'].includes(current.status)))continue
      for(const prior of previous){
        if(id!==config.id && prior!==config.id)continue
        const key=recipientKey(prior,email)
        const earlier=entries.get(key)
        if(earlier && !['pending','retrying','sending','waiting','completed','cancelled'].includes(earlier.status))continue
        const original=earlier ? index.get(earlier.entityId) : selections.get(key)
        if(!original || (original!==row && (!row.customerId || row.customerId!==original.customerId)))continue
        if(!shared.has(email))shared.set(email,new Set())
        shared.get(email).add(id===config.id?prior:id)
      }
    }
  }
  return shared
}

function otherWork(store,config,shared,index){
  const ids=new Set(),emails=new Set(),linked=new Set()
  for(const item of store.marketingEnrollments){
    if(item.teamId!==config.teamId || item.configId===config.id)continue
    const email=item.email.toLowerCase()
    if(shared?.get(email)?.has(item.configId)){
      linked.add(JSON.stringify([item.configId,item.entityId]))
      continue
    }
    ids.add(item.entityId)
    emails.add(email)
  }
  for(const task of store.marketingConfigs){
    if(task.teamId!==config.teamId || task.id===config.id || !['running','paused'].includes(task.status))continue
    const rules=JSON.parse(task.configJson)
    for(const id of rules.candidateIds || []){
      const row=index?.get(id)
      const email=rules.recipientOverrides?.[id]?.toLowerCase() || (row && address(row))
      if(linked.has(JSON.stringify([task.id,id])) || (email && shared?.get(email)?.has(task.id)))continue
      ids.add(id)
      if(email)emails.add(email)
    }
  }
  return (row,email=address(row))=>ids.has(row.id) || ids.has('customer:'+row.customerId) || emails.has(email)
}

function priorContact(store,config,item,shared) {
  return store.outboundEmailLogs.some(log=>log.teamId===config.teamId && log.sequenceId!==config.id &&
    log.dispatchStatus!=='failed' && (log.to || '').toLowerCase()===item.email &&
    !(log.ownerId===config.ownerId && log.dispatchStatus==='sent' && !log.bouncedAt && !log.repliedAt &&
      shared?.get(item.email)?.has(log.sequenceId)))
}

function reservedByOther(row,config,related){
  return (row.queued || row.marketingConfigId) && row.marketingConfigId!==config.id && !related?.has(row.marketingConfigId)
}

/** Pick one first letter per customer and address, never enrolling public or previously contacted records. */
export function newLetterTargets(store,config,directory){
  const used=new Set(),people=new Set(),targets=[]
  const busy=otherWork(store,config)
  const index=new Map(directory.rows.map(row=>[row.id,row]))
  for(const entry of store.marketingEnrollments){
    if(entry.configId!==config.id)continue
    used.add(entry.email)
    people.add(entry.entityId)
    const profile=index.get(entry.entityId)?.customerId
    if(profile)people.add(profile)
  }
  for(const row of directory.rows){
    const email=address(row)
    if(directory.index?.get(row.id)?.replied || directory.contacted?.has(email) || !owned(row,directory.owner) || !email || !row.emails.includes(email) || row.queued || row.sent || row.replied ||
        row.mailStatus==='reply_pending' || row.marketingStatus || busy(row) || used.has(email) ||
        people.has(row.id) || people.has(row.customerId) || priorContact(store,config,{email}))continue
    if(row.id.length>64 || email.length>200)continue
    targets.push({id:row.id,company:row.company,country:row.country || '',email})
    used.add(email)
    people.add(row.customerId || row.id)
  }
  return targets
}

/** Decide whether the current local round may proceed, including the post-writing recheck. */
export function letterPlan(settings,entry,row,reply,verdict) {
  if(!settings.enabled || entry.status==='cancelled' || terminal.has(entry.status))return {hold:'已暂停'}
  if(!row || entry.email!==address(row) || !row.emails.includes(entry.email))return {hold:'客户或默认邮箱已变化'}
  if(!entry.touchCount){
    if(row.sent || row.replied || row.mailStatus==='reply_pending')return {hold:'客户已有发信或回复记录'}
    return {kind:'first',automatic:settings.automatic && Date.parse(row.created)>Date.parse(settings.autoSince)}
  }
  if(reply || row.replied || row.mailStatus==='reply_pending'){
    if(verdict!=='human' || /unsubscribe|opt.out|remove me|stop sending|not interested|no[, ]+thanks|do not contact|退订|不要再发|拒绝|不需要|不用了|没兴趣|不感兴趣/iu.test(reply?.content || '') || !reply?.content?.trim() || !settings.reply ||
      !(Date.parse(reply.at)>Math.max(Date.parse(entry.lastSentAt),Date.parse(settings.replySince))) ||
      ['rejected','unsubscribed','bounced','no_current_demand'].includes(reply.classification)){
      return {hold:'已收到回复，停止未回复跟进'}
    }
    return {kind:'reply',automatic:true,key:reply.key}
  }
  if(!settings.silent || entry.touchCount>settings.rounds)return {hold:'未开启跟进或已达跟进上限'}
  const due=Date.parse(entry.lastSentAt)+settings.days*86400000
  return Date.now()>=due ? {kind:'silent',automatic:true} : {hold:'等待下次跟进',due}
}

/** Own the settings, customer reads and verification display for one acquisition worker. */
export function createLetterQueue(source) {
  let issue='',saving=false
  const {enterprise}=source
  async function senders(){
    if(!enterprise)return []
    const boxes=await source.mail({action:'list'})
    if(!Array.isArray(boxes))throw problem(503,'邮件中心暂不可用')
    return boxes
  }
  async function evidence(config){
    if(!enterprise)return {configured:source.configured,records:await source.verification()}
    const data=await source.read(),settings=preferences(config)
    if(settings.owner && (settings.owner!==data.owner || settings.team!==data.team))throw problem(403,'请使用原公司账号')
    return {owner:data.owner,team:data.team,verificationConfigured:data.verificationConfigured,index:customerIndex(data.rows)}
  }
  function verified(data,entry){
    if(!(enterprise ? data.verificationConfigured===true : data.configured))return 'unconfigured'
    const row=data.index?.get(entry.entityId)
    const record=enterprise ? row?.emails.includes(entry.email) && row.emailVerification?.[entry.email] : data.records.get(entry.email)
    return Object.hasOwn(emailVerificationMessages,record?.status) ? record.status : 'queued'
  }
  const find=store=>store.marketingConfigs.find(c=>isLetterQueue(c) && c.ownerId===source.owner && c.teamId===source.team)
  function assertUser(user){
    if(user.id!==source.owner || user.teamId!==source.team)throw problem(403,'无权访问此设备的发信队列')
  }
  async function directory(store,config){
    const data=await source.read()
    const settings=isLetterQueue(config) ? preferences(config) : JSON.parse(config.configJson).companyScope
    if(!settings)throw problem(409,'请先保存原任务，确认公司与发件邮箱')
    if(data.owner!==settings.owner || data.team!==settings.team)throw problem(409,'客户数据归属变化，请重新配置发信队列')
    const [contacted,history]=await Promise.all([source.contacted(),source.history?.()])
    const index=customerIndex(data.rows)
    const shared=sharedCampaigns(store,config,data,index)
    const replies=new Set()
    if(history){
      const own=new Set(store.outboundEmailLogs.filter(log=>log.teamId===config.teamId && log.ownerId===config.ownerId &&
        log.dispatchStatus==='sent' && (log.sequenceId===config.id || shared.get(log.to?.toLowerCase())?.has(log.sequenceId)))
        .map(log=>recipientKey(log.messageId,log.to)))
      for(const record of history){
        const email=record.recipients[0].toLowerCase()
        if(record.repliedAt)replies.add(email)
        if(record.bouncedAt || record.stopReason || record.complainedAt || record.unsubscribedAt ||
          (record.status!=='failed' && (record.status!=='sent' || !own.has(recipientKey(record.id,email)))))contacted.add(email)
      }
    }
    for(const [id,row] of index)if(row.emails.some(email=>replies.has(email)))index.set(id,{...row,replied:true})
    return {...data,contacted,index,shared}
  }
  return {
    enterprise,write:enterprise ? source.write : undefined,
    senderProfileKey(user){
      assertUser(user)
      return JSON.stringify([user.teamId,user.id,...(enterprise ? source.profileIdentity() : [])])
    },
    async campaignScope(store,user,rules,previous,required){
      return (await this.campaignSetup(store,user,rules,previous,required)).scope
    },
    async campaignSetup(store,user,rules,previous,required){
      assertUser(user)
      const [data,boxes]=await Promise.all([source.read(),senders()])
      if(previous && (data.owner!==previous.owner || data.team!==previous.team))throw problem(403,'请使用创建任务的公司账号')
      const sender=campaignSender(rules,previous,preferences(find(store)),boxes.map(box=>box.email))
      if((required || sender) && !boxes.some(box=>box.email===sender))throw problem(409,'请绑定邮箱，多个邮箱时请在开发信配置中选择发件邮箱')
      return {scope:{owner:data.owner,team:data.team,sender},rows:data.rows}
    },
    async campaignScan(store,config){
      if(config.ownerId!==source.owner || config.teamId!==source.team)throw problem(403,'任务负责人已变化')
      const data=await directory(store,config)
      const rules=JSON.parse(config.configJson)
      const manual=rules.mode==='manual'
      const ids=manual ? rules.candidateIds : data.rows.filter(row=>rules.pool==='public'
        ? row.customerId && row.poolStatus==='public' : row.candidate && !row.customerId)
        .map(row=>rules.pool==='public'?'customer:'+row.customerId:row.id)
      const targets=[],used=new Set(),busy=otherWork(store,config,data.shared,data.index)
      for(const id of new Set(ids)){
        const row=data.index.get(id)
        if(!row || (row.poolStatus!=='public' && (row.customerId ? row.assignee!==data.owner : row.candidateOwner!==data.owner)))continue
        const email=rules.recipientOverrides?.[id]?.trim().toLowerCase() || address(row)
        const related=data.shared.get(email)
        if(!email || id.length>64 || email.length>200 || !row.emails.includes(email) || used.has(email) ||
          busy(row,email) || data.contacted.has(email) || priorContact(store,config,{email},data.shared) ||
          row.replied || ['replied','reply_pending','auto_reply'].includes(row.mailStatus) || row.mailDelivery?.status==='bounced' ||
          rejected.has(row.salesStage || row.stage) ||
          terminal.has(row.marketingStatus) || ['rejected','unsubscribed','bounced'].includes(row.replyClassification) ||
          reservedByOther(row,config,related))continue
        const entry=store.marketingEnrollments.find(e=>e.configId===config.id && e.entityId===id)
        if(row.sent && !entry?.touchCount && !related)continue
        if(related && source.latestReply){
          let replied=false
          for(const sequence of related){
            if(await source.latestReply(sequence,email)){replied=true;break}
          }
          if(replied)continue
        }
        targets.push({id,email,company:row.company,contact:row.contact || '',country:row.country || ''})
        used.add(email)
      }
      return {data,targets}
    },
    async receipts(store,config,entry,requestId){
      const messages=store.outboundEmailLogs.filter(log=>log.teamId===config.teamId && log.ownerId===config.ownerId &&
        log.sequenceId===config.id && log.messageId && (!entry || (log.entityId===entry.entityId && log.to===entry.email)) &&
        (!requestId || log.messageId===requestId || log.requestId===requestId)).map(log=>log.messageId)
      return messages.length ? source.receipts({messages,requestId,recentOnly:!entry && !requestId}) : []
    },
    async sender(config){
      const email=isLetterQueue(config) ? preferences(config).sender : JSON.parse(config.configJson).companyScope?.sender
      return (await senders()).find(box=>box.email===email)
    },
    deliver:request=>source.mail({...request,action:'send'}),
    verify(entry,data){
      if(!enterprise)return undefined
      const status=verified(data,entry)
      return {status,message:emailVerificationMessages[status]}
    },
    async save(store,user,input){
      assertUser(user)
      if(saving)throw problem(409,'配置正在保存，请稍后重试')
      const current=find(store),previous=preferences(current)
      if(previous.revision!==input.revision)throw problem(409,'配置已更新，请重新打开')
      saving=true
      try{
        const scope=input.enabled ? await source.read() : previous
        if(input.enabled && previous.owner && (scope.owner!==previous.owner || scope.team!==previous.team)){
          throw problem(409,'客户归属已发生变化，不能复用此设备原有的发信队列')
        }
        if(enterprise && input.enabled && input.sender && !(await senders()).some(box=>box.email===input.sender)){
          throw problem(409,'所选邮箱已不可用，请重新选择发件邮箱')
        }
        const now=new Date().toISOString()
        const letters={...input,revision:previous.revision+1,owner:scope.owner,team:scope.team,
          autoSince:input.automatic && input.enabled ? previous.autoSince || now : null,
          replySince:input.reply && input.enabled ? previous.replySince || now : null}
        const config=current || {id:'letters_'+randomUUID(),name:'待发列表',teamId:user.teamId,ownerId:user.id,createdAt:now}
        const original={...config}
        const rules={mode:'manual',taskType:'outreach',candidateIds:[],reviewFirst:true,manualTakeoverPause:false,
          sendTime:input.timed?'verified_business':'immediate',followUp:input.silent,followUpRounds:input.rounds,
          followUpDays:Array(input.rounds).fill(input.days),behaviorAware:false,letters}
        Object.assign(config,{configJson:JSON.stringify(rules),updatedAt:now,status:input.enabled?'running':'paused'})
        if(!current)store.marketingConfigs.push(config)
        try{await store.persist()}
        catch(error){
          if(current)Object.assign(current,original)
          else store.marketingConfigs.splice(store.marketingConfigs.indexOf(config),1)
          throw error
        }
        issue=''
        return letters
      }finally{saving=false}
    },
    async approval(store,config,entries){
      if(config.status!=='running')return false
      if(enterprise ? !await this.sender(config) : !source.configured || !await source.senderReady())return false
      if(!isLetterQueue(config)){
        const {data,targets}=await this.campaignScan(store,config)
        return entries.every(entry=>targets.some(t=>t.id===entry.entityId && t.email===entry.email) && verified(data,entry)==='valid')
      }
      const data=await directory(store,config)
      const proof=enterprise ? data : await evidence(config)
      for(const entry of entries){
        const row=await this.check(store,config,entry,data)
        if(!row || !letterPlan(preferences(config),entry,row).kind || verified(proof,entry)!=='valid')return false
      }
      return true
    },
    async latestReply(config,entry,local){
      const inbox=await source.latestReply(config.id,entry.email)
      return inbox && (!local || inbox.at>local.at || (inbox.at===local.at && !local.content)) ? inbox : local
    },
    async cancel(store,user,drafts,input,processing){
      assertUser(user)
      const session=source.session?.()
      const proof=enterprise ? await source.read() : null
      if(source.session?.()!==session)throw problem(401,'公司会话已变化，请刷新')
      const config=store.marketingConfigs.find(c=>c.id===input.configId && c.ownerId===user.id && c.teamId===user.teamId)
      const entry=store.marketingEnrollments.find(e=>e.id===input.id && e.configId===config?.id && e.teamId===user.teamId)
      if(!config || !entry)throw problem(404,'未找到这封邮件，请刷新队列')
      const rules=JSON.parse(config.configJson)
      const scope=isLetterQueue(config)?rules.letters:rules.companyScope
      if(enterprise && (!scope || scope.owner!==proof.owner || scope.team!==proof.team))throw problem(403,'请使用创建任务的公司账号')
      // A worker holds this enrollment through the entire send, including the receipt write.
      const prefix='mk_'+entry.id+'_'+(entry.touchCount+1)+'_try'
      if(processing.has(entry.id) || entry.status==='sending' || entry.status==='send_uncertain' ||
        store.outboundEmailLogs.some(log=>log.teamId===user.teamId && log.ownerId===user.id &&
          log.requestId?.startsWith(prefix) && log.dispatchStatus!=='failed')){
        throw problem(409,'邮件正在处理或已有投递记录，请刷新核对结果')
      }
      const draft=drafts.get(entry.id)
      const current=draftMatchesRound(draft,entry)
      if(!['running','paused'].includes(config.status) || !['pending','retrying','waiting','auto_reply','no_current_demand'].includes(entry.status) ||
        entry.email!==input.email || entry.touchCount!==input.touchCount ||
        (current ? draft.status!=='queued' || draft.revision!==input.revision : !entry.touchCount || input.revision!==0)){
        throw problem(409,'这封邮件已变化，请刷新后重新确认')
      }
      const updatedAt=new Date().toISOString()
      Object.assign(entry,{status:'cancelled',nextSendAt:'',lastError:'',updatedAt})
      if(!isLetterQueue(config) && rules.mode==='manual' && rules.candidateIds?.length){
        const members=store.marketingEnrollments.filter(e=>e.configId===config.id && e.teamId===user.teamId)
        const cancelled=new Set(members.filter(e=>e.status==='cancelled').map(e=>e.entityId))
        if(members.every(e=>e.status==='cancelled') && rules.candidateIds.every(id=>cancelled.has(id))){
          Object.assign(config,{status:'cancelled',updatedAt})
        }
      }
      try{await store.persist()}
      catch(error){
        console.warn('[letters] cancellation persistence failed',error.name)
        throw problem(503,'未能保存取消状态，请暂停任务并核对本机存储')
      }
      if(current){
        try{drafts.removeQueued(entry,input.revision)}
        catch(error){
          console.warn('[letters] cancelled draft cleanup failed',error.name)
          throw problem(500,'已停止发送，但未能清理本机草稿，请检查本机存储')
        }
      }
      return {ok:true}
    },
    async view(store,user,drafts,summary=false){
      assertUser(user)
      const session=source.session?.()
      const config=find(store)
      const settings=preferences(config)
      const [proof,boxes,accounts]=await Promise.all([evidence(config),senders(),!enterprise && !summary ? source.localAccounts?.() : undefined])
      const senderReady=enterprise ? boxes.some(box=>box.email===settings.sender) : accounts ? !!accounts.length : await source.senderReady()
      const state={settings,enterprise,senders:boxes.map(box=>box.email),configured:enterprise ? proof.verificationConfigured===true : proof.configured,senderReady}
      if(source.session?.()!==session)throw problem(401,'公司会话已变化，请刷新')
      const sources=queueSources(store,user,config,proof,state,accounts)
      if(summary==='customers'){
        if(!enterprise)return state
        const report=await queueDeliveries(source,store,user,sources,[],proof.index)
        if(source.session?.()!==session)throw problem(401,'公司会话已变化，请刷新')
        return {...state,owner:proof.owner,team:proof.team,...report}
      }
      if(summary){
        const priorRecipients=new Set(),pendingRecipients=new Set()
        for(const entry of store.marketingEnrollments){
          const task=sources.get(entry.configId)
          if(entry.teamId!==user.teamId || !task)continue
          if(enterprise && !proof.index.get(entry.entityId)?.emails.includes(entry.email))continue
          const email=entry.email.toLowerCase()
          if(entry.touchCount){
            priorRecipients.add(email)
            continue
          }
          if(['running','paused'].includes(task.taskStatus) && ['pending','retrying','sending'].includes(entry.status)){
            pendingRecipients.add(email)
          }
        }
        return {...state,priorRecipients:[...priorRecipients],pendingRecipients:[...pendingRecipients]}
      }
      const rows=store.marketingEnrollments.filter(e=>sources.has(e.configId) && e.teamId===user.teamId).map(e=>{
        const draft=drafts.get(e.id)
        return {...e,...sources.get(e.configId),verification:verified(proof,e),
          draft:draft && draft.recipient===e.email ? {id:draft.id,recipient:draft.recipient,subject:draft.subject,body:draft.body,
            status:draft.status,revision:draft.revision,round:draft.round,requiresAddressReview:draft.requiresAddressReview} : undefined}
      })
      const deliveries=await queueDeliveries(source,store,user,sources,rows)
      if(source.session?.()!==session)throw problem(401,'公司会话已变化，请刷新')
      return {...state,id:config?.id,issue,sources:[...sources.values()],rows,...deliveries}
    },
    async scan(store,config){
      if(saving || config!==find(store))return
      try{
        const data=await directory(store,config)
        issue=''
        return {data,targets:newLetterTargets(store,config,data)}
      }catch(error){
        issue=error.status===401?'请重新登录公司账号，队列已暂停':'无法核对客户归属，队列暂停投递，请检查公司连接与权限'
        return null
      }
    },
    async check(store,config,entry,snapshot){
      if(saving || config.status!=='running' || config!==find(store))return
      const data=snapshot || await directory(store,config)
      const row=data.index.get(entry.entityId)
      const shared=data.shared
      if(!row || data.contacted.has(entry.email) || !owned(row,data.owner) || otherWork(store,config,shared,data.index)(row) ||
        priorContact(store,config,entry,shared) || reservedByOther(row,config,shared?.get(entry.email)))return
      if(!snapshot && enterprise && verified(data,entry)!=='valid')return
      return row
    },
  }
}
