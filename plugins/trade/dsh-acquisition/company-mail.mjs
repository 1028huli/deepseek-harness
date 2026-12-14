/** Enterprise reads use the employee's company session. SMTP credentials never enter these requests. */
import { desktopApi, desktopSession } from './desktop-settings.mjs'
import { geeksendMessageId } from './geeksend-sending.mjs'

const failure=(status,message)=>Object.assign(Error(message),{status})

/** Read employee-scoped metadata and reject responses after a session change. */
export async function companyRead(settings,path){
  const session=desktopSession(settings.home)
  if(!session?.actor?.id || session.actor.role==='super_admin')throw failure(401,'请先登录公司账号')
  const {json}=await desktopApi(settings,path,{token:session.token})
  if(desktopSession(settings.home)?.token!==session.token)throw failure(401,'公司会话已变化，请刷新')
  return json
}

/** Generate text through the employee's assigned company model, keeping the initiating session pinned. */
export async function writeCompanyMail(settings,prompt,session=desktopSession(settings.home)){
  if(!session?.actor?.id || session.actor.role==='super_admin')throw failure(401,'请重新登录公司账号')
  const checkSession=()=>{
    if(desktopSession(settings.home)?.token!==session.token)throw failure(401,'公司会话已变化，请重新登录')
  }
  checkSession()
  const options={token:session.token,modelOwner:session.actor.id}
  const {json}=await desktopApi(settings,'models',options)
  if(json.owner!==session.actor.id || json.platform || !Array.isArray(json.rows))throw failure(403,'公司模型权限已变化')
  const available=json.rows.filter(row=>row.enabled && row.scope==='company')
  const model=available.find(row=>row.isDefault) || (available.length===1 && available[0])
  if(!model)throw failure(409,'请联系管理员设置公司默认模型')
  checkSession()
  const result=await desktopApi(settings,'model-chat',{...options,timeoutMs:57_000,
    body:{modelId:model.id,request:{messages:[{role:'user',content:prompt}]}}})
  checkSession()
  const text=result.json?.choices?.[0]?.message?.content
  if(typeof text!=='string' || !text.trim())throw failure(502,'未取得公司模型写信结果')
  return text
}

/** The company binding grants visibility. Only the mail worker can establish local sendability. */
export async function companyBindings(settings){
  const {accounts}=await companyRead(settings,'desktop-sync/inbox/bindings')
  if(!Array.isArray(accounts) || accounts.some(row=>typeof row.email!=='string'))throw failure(502,'公司邮箱绑定数据异常')
  return accounts.map(({key,email,fromName,label,geeksendStatus})=>({id:key,email:email.toLowerCase(),label:fromName || label || '',status:geeksendStatus || 'unlinked'}))
}

/** Delivery timeline includes callback clicks, opens, replies and bounces. */
export async function companyDetail(settings,id){
  const result=await companyRead(settings,'desktop-sync/statistics/detail?'+new URLSearchParams({messageId:id}))
  if(result.log?.messageId!==id || !Array.isArray(result.touchpoints))throw failure(502,'云端发信详情不匹配')
  return result
}

function receipt(row,log){
  const email=row.recipient || log?.to
  const status=row.status==='pending'?'submitting':row.status
  return {id:row.messageId,status,recipients:[email],results:{[email]:status==='sent'?'success':status},
    subject:log?.subject || '',sender:log?.senderEmail || '',createdAt:row.sentAt,
    stopReason:row.stopReason,bouncedAt:row.bouncedAt || log?.bouncedAt,repliedAt:row.repliedAt || log?.repliedAt,
    note:row.bouncedAt || log?.bouncedAt ? '已退信' : '',canRefresh:['sending','uncertain','submitting'].includes(status)}
}

/** Re-reading receipts never resubmits mail. Task lookups are restricted to their own message IDs. */
export async function companyReceipts(settings,{messages,requestId,recentOnly=false}={}){
  const [{sends},{logs}]=await Promise.all([companyRead(settings,'desktop-sync/state'),
    companyRead(settings,'desktop-sync/statistics/logs?limit=100')])
  if(!Array.isArray(sends) || !Array.isArray(logs) ||
    sends.some(row=>!row?.messageId || !row.recipient || !row.status) || logs.some(log=>!log?.messageId || !log.to))throw failure(502,'公司发信记录格式异常')
  const sent=new Map(logs.map(log=>[log.messageId,log]))
  const byId=new Map(sends.map(row=>[row.messageId,row]))
  for(const log of logs)if(!byId.has(log.messageId))byId.set(log.messageId,{messageId:log.messageId,recipient:log.to,status:'sent',sentAt:log.sentAt})
  if(messages && !recentOnly){
    for(const id of new Set(messages)){
      if(byId.has(id))continue
      try{
        const {log}=await companyDetail(settings,id)
        sent.set(id,log)
        byId.set(id,{messageId:id,recipient:log.to,status:'sent',sentAt:log.sentAt})
      }catch(error){
        if(error.status!==404)throw error
      }
    }
  }
  const allowed=messages && new Set(messages)
  return [...byId.values()].filter(row=>(!allowed || allowed.has(row.messageId)) &&
      (!requestId || row.messageId===requestId || row.messageId===geeksendMessageId(requestId,row.recipient)))
    .map(row=>receipt(row,sent.get(row.messageId))).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
}

/** The enterprise mailbox dialog lists cloud bindings and delivery reports. No provider binding is performed here. */
export async function companyMailRoute(settings,method,path){
  if(path==='/accounts' && method==='GET'){
    const boxes=await companyBindings(settings)
    return {enterprise:true,configured:true,mailboxes:boxes,accounts:boxes}
  }
  if(path==='/results' && method==='GET')return {enterprise:true,sends:await companyReceipts(settings)}
  const match=/^\/results\/([^/]+)(\/refresh)?$/.exec(path)
  if(match && method===(match[2]?'POST':'GET')){
    const sends=await companyReceipts(settings,{requestId:decodeURIComponent(match[1])})
    if(!sends.length)throw failure(404,'未找到这条云端发信记录，请检查同步状态')
    return {enterprise:true,send:sends[0]}
  }
  throw failure(409,'企业版请在邮件中心绑定邮箱，使用本机 SMTP 发信')
}
