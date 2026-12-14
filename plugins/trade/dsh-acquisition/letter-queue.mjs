/** Device-owned outreach queue. Only the company API supplies enterprise customer records. */
import { createHash, randomUUID } from 'node:crypto'
import { desktopApi, desktopSession } from './desktop-settings.mjs'
import { companyReceipts,companyRead } from './company-mail.mjs'
import { requestLetterMail } from './letter-mail.mjs'
import { emailVerificationMessages,emailVerificationRecords } from './email-verification.mjs'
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
    receipts:options=>companyReceipts(desktop,options),
    history:desktop ? ()=>companyReceipts(desktop) : undefined,
    mail:request=>requestLetterMail(process,request),
    async write(prompt){
      const session=desktopSession(desktop.home)
      if(!session?.actor?.id || session.actor.role==='super_admin')throw problem(401,'请重新登录公司账号')
      const options={token:session.token,modelOwner:session.actor.id}
      const {json}=await desktopApi(desktop,'models',options)
      if(json.owner!==session.actor.id || json.platform || !Array.isArray(json.rows))throw problem(403,'公司模型权限已变化')
      const available=json.rows.filter(row=>row.enabled && row.scope==='company')
      const model=available.find(row=>row.isDefault) || (available.length===1 && available[0])
      if(!model)throw problem(409,'请联系管理员设置公司默认模型')
      if(desktopSession(desktop.home)?.token!==session.token)throw problem(401,'请重新登录公司账号')
      const result=await desktopApi(desktop,'model-chat',{...options,timeoutMs:57_000,
        body:{modelId:model.id,request:{messages:[{role:'user',content:prompt}]}}})
      const text=result.json?.choices?.[0]?.message?.content
      if(typeof text!=='string' || desktopSession(desktop.home)?.token!==session.token)throw problem(502,'未取得公司模型写信结果')
      return text
    },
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
  }
}

function preferences(config){
  return config ? JSON.parse(config.configJson).letters : initial
}

function owned(row,owner) {
  return row.candidate && row.candidateOwner===owner && row.poolStatus!=='public' &&
    (!row.customerId || row.assignee===owner) && !rejected.has(row.salesStage || row.stage) &&
    !['unsubscribed','complained','bounced_hard','unsuitable'].includes(row.marketingStatus) &&
    !['rejected','unsubscribed','bounced'].includes(row.replyClassification)
}

function otherWork(store,config){
  const ids=new Set(),emails=new Set()
  for(const task of store.marketingConfigs){
    if(task.teamId!==config.teamId || task.id===config.id || !['running','paused'].includes(task.status)) continue
    for(const id of JSON.parse(task.configJson).candidateIds || [])ids.add(id)
  }
  for(const item of store.marketingEnrollments){
    if(item.teamId!==config.teamId || item.configId===config.id)continue
    ids.add(item.entityId)
    emails.add(item.email.toLowerCase())
  }
  return row=>ids.has(row.id) || ids.has('customer:'+row.customerId) || emails.has(address(row))
}

function priorContact(store,config,item) {
  return store.outboundEmailLogs.some(log=>log.teamId===config.teamId && log.sequenceId!==config.id &&
    log.dispatchStatus!=='failed' && (log.to || '').toLowerCase()===item.email)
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
  if(!settings.enabled || terminal.has(entry.status))return {hold:'已暂停'}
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
    return {verificationConfigured:data.verificationConfigured,index:new Map(data.rows.map(row=>[row.id,row]))}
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
    const replies=new Set()
    if(history){
      const own=new Set(store.outboundEmailLogs.filter(log=>log.teamId===config.teamId && log.ownerId===config.ownerId &&
        log.sequenceId===config.id && log.dispatchStatus==='sent').map(log=>log.messageId))
      for(const record of history){
        const email=record.recipients[0].toLowerCase()
        if(record.repliedAt)replies.add(email)
        if(record.bouncedAt || record.stopReason || (record.status!=='failed' && !own.has(record.id)))contacted.add(email)
      }
    }
    const index=new Map(data.rows.map(row=>[row.id,row]))
    for(const row of data.rows)if(row.customerId && !index.has('customer:'+row.customerId))index.set('customer:'+row.customerId,row)
    for(const [id,row] of index)if(row.emails.some(email=>replies.has(email)))index.set(id,{...row,replied:true})
    return {...data,contacted,index}
  }
  return {
    enterprise,write:enterprise ? source.write : undefined,
    async campaignScope(store,user,rules,previous,required){
      assertUser(user)
      const [data,boxes]=await Promise.all([source.read(),senders()])
      if(previous && (data.owner!==previous.owner || data.team!==previous.team))throw problem(403,'请使用创建任务的公司账号')
      const selected=rules.senderEmail || previous?.sender || preferences(find(store)).sender
      const sender=selected || (boxes.length===1 ? boxes[0].email : '')
      if((required || sender) && !boxes.some(box=>box.email===sender))throw problem(409,'请绑定邮箱，多个邮箱时请在开发信配置中选择发件邮箱')
      return {owner:data.owner,team:data.team,sender}
    },
    async campaignScan(store,config){
      if(config.ownerId!==source.owner || config.teamId!==source.team)throw problem(403,'任务负责人已变化')
      const data=await directory(store,config)
      const rules=JSON.parse(config.configJson)
      const manual=rules.mode==='manual'
      const ids=manual ? rules.candidateIds : data.rows.filter(row=>rules.pool==='public'
        ? row.customerId && row.poolStatus==='public' : row.candidate && !row.customerId)
        .map(row=>rules.pool==='public'?'customer:'+row.customerId:row.id)
      const targets=[],used=new Set(),busy=otherWork(store,config)
      for(const id of new Set(ids)){
        const row=data.index.get(id)
        if(!row || (row.poolStatus!=='public' && (row.customerId ? row.assignee!==data.owner : row.candidateOwner!==data.owner)))continue
        const email=rules.recipientOverrides?.[id]?.trim().toLowerCase() || address(row)
        if(!email || id.length>64 || email.length>200 || !row.emails.includes(email) || used.has(email) ||
          busy(row) || data.contacted.has(email) || priorContact(store,config,{email}) ||
          row.replied || row.mailStatus==='reply_pending' || rejected.has(row.salesStage || row.stage) ||
          terminal.has(row.marketingStatus) || ['rejected','unsubscribed','bounced'].includes(row.replyClassification) ||
          (row.queued || row.marketingConfigId) && row.marketingConfigId!==config.id)continue
        const entry=store.marketingEnrollments.find(e=>e.configId===config.id && e.entityId===id)
        if(row.sent && !entry?.touchCount)continue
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
    async view(store,user,drafts,summary=false){
      assertUser(user)
      const config=find(store)
      const settings=preferences(config)
      const [proof,boxes]=await Promise.all([evidence(config),senders()])
      const senderReady=enterprise ? boxes.some(box=>box.email===settings.sender) : await source.senderReady()
      const state={settings,enterprise,senders:boxes.map(box=>box.email),configured:enterprise ? proof.verificationConfigured===true : proof.configured,senderReady}
      if(summary)return state
      const rows=store.marketingEnrollments.filter(e=>config && e.configId===config.id && e.teamId===user.teamId).map(e=>{
        const draft=drafts.get(e.id)
        return {...e,verification:verified(proof,e),
          draft:draft && {subject:draft.subject,body:draft.body,status:draft.status,revision:draft.revision,round:draft.round}}
      })
      const sent=enterprise ? (config ? await this.receipts(store,config) : []).filter(row=>row.status==='sent')
        .map(row=>({subject:row.subject,email:row.recipients[0],at:row.createdAt})) : store.outboundEmailLogs.filter(log=>config && log.sequenceId===config.id && log.teamId===user.teamId &&
        log.ownerId===user.id && log.dispatchStatus==='sent').map(log=>({subject:log.subject,email:log.to,at:log.sentAt}))
      return {...state,id:config?.id,issue,rows,sent}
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
      if(!row || data.contacted.has(entry.email) || !owned(row,data.owner) || otherWork(store,config)(row) || priorContact(store,config,entry) ||
        (row.queued && row.marketingConfigId!==config.id) || (row.marketingConfigId && row.marketingConfigId!==config.id))return
      if(!snapshot && enterprise && verified(data,entry)!=='valid')return
      return row
    },
  }
}
