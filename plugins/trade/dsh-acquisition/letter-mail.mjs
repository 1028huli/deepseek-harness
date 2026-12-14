/** Local IPC between the acquisition scheduler and the mailbox owner. No public delivery route. */
import { randomUUID } from 'node:crypto'
import { desktopMailStops, desktopSession } from './desktop-settings.mjs'
import { companyBindings } from './company-mail.mjs'
import { formatMarketingEmail, MARKETING_OPT_OUT } from './marketing-email-format.mjs'

const channel='trade:outbox'
const unavailable=()=>Error('邮件中心未确认操作，请检查本机邮箱及投递记录')

/** Wait for one matching response. A lost acknowledgement never triggers a second submission. */
export function requestLetterMail(peer,request){
  return new Promise((resolve,reject)=>{
    const id=randomUUID()
    const timeout=setTimeout(failed,100_000)
    function finish(){
      clearTimeout(timeout)
      peer.off('message',receive)
      peer.off('disconnect',failed)
    }
    function failed(){finish();reject(unavailable())}
    function receive(message){
      if(message?.channel!==channel || message.response!==id)return
      finish()
      if(message.ok)resolve(message.value)
      else reject(unavailable())
    }
    peer.on('message',receive)
    peer.once('disconnect',failed)
    try{peer.send({channel,id,request},error=>{if(error)failed()})}
    catch(error){finish();reject(error)}
  })
}

/** Forward only mailbox operations. Keep provider errors and credentials inside the mail worker. */
export function handleLetterMail(peer,handler){
  async function receive(message){
    if(message?.channel!==channel || !message.id || !['list','send'].includes(message.request?.action))return
    const response={channel,response:message.id,ok:false}
    try{
      response.value=await handler(message.request)
      response.ok=true
    }catch(error){
      console.warn('[outbox] mailbox operation failed:',error.code || error.name)
    }
    if(peer.connected)peer.send(response,error=>{
      if(error)console.warn('[outbox] mailbox response unavailable:',error.code || error.name)
    })
  }
  peer.on('message',receive)
  return ()=>peer.off('message',receive)
}

/** Only the mail worker reads SMTP credentials. Verify the selected account and cloud stops again before delivery. */
export async function localLetterMail(request,{desktop,user,mailboxes,overrides,send}){
  const session=desktop && desktopSession(desktop.home)
  if(!session?.actor?.id || session.actor.role==='super_admin' || !user || user.status!=='active')throw unavailable()
  const bound=new Set((await companyBindings(desktop)).map(box=>box.email))
  const ready=box=>desktopSession(desktop.home)?.token===session.token && box?.enabled && bound.has(box.email.toLowerCase()) && box.smtpHost && box.smtpUser && box.smtpPassword
  if(request.action==='list'){
    const rows=await mailboxes.list(user.id,user.teamId)
    return rows.filter(ready).map(({email,fromName,dailyLimit})=>({email,label:fromName || '',dailyLimit}))
  }
  const {sender,senderName='',to,body,subject,messageId}=request
  if(typeof senderName!=='string' || senderName.length>120 || /[<>@"\\\p{Cc}\p{Zl}\p{Zp}]/u.test(senderName))throw unavailable()
  if(request.action!=='send' || !/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i.test(to) ||
    typeof subject!=='string' || !subject.trim() || /[\r\n]/.test(subject) || !body?.trim() ||
    !/^[\w.-]+@[\w.-]+$/.test(messageId))throw unavailable()
  const box=(await mailboxes.list(user.id,user.teamId)).find(row=>row.email===sender)
  if(!ready(box))return {blocked:true}
  const stops=await desktopMailStops(desktop,[to],undefined,true).catch(error=>{
    console.warn('[outbox] company delivery check failed:',error.status || error.name)
    return null
  })
  if(!Array.isArray(stops) || desktopSession(desktop.home)?.token!==session.token)return {blocked:true}
  if(stops.length)return {blocked:true,reason:stops[0]?.reason}
  const content=body.trim()+'\n\n'+MARKETING_OPT_OUT
  const info=await send({...user,...overrides(box),emailSenderName:senderName.trim() || box.fromName || box.email},{to,subject,body:content,html:formatMarketingEmail(content),
    messageId:'<'+messageId+'>',htmlAlways:true,appendOptOut:false})
  if(!info.accepted?.some(value=>String(value).toLowerCase()===to))throw unavailable()
  return {sent:true}
}
