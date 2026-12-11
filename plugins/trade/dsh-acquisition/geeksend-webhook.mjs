import { createHash, timingSafeEqual } from 'node:crypto'
import { emailAddresses } from './email-verification.mjs'
import { geeksendMessageId } from './geeksend-sending.mjs'
import { geeksendTaskOpenId } from './geeksend-opens.mjs'

const problem=(status,message)=>Object.assign(new Error(message),{status})
const digest=value=>createHash('sha256').update(value).digest()
const eventTypes={opened:'open',clicked:'click',unsubscribed:'unsubscribed',complained:'complained',replied:'reply'}

/** Record a callback for a local send or an opted-in remote open. */
export async function recordGeeksendEvent(pool,owner,payload,{acceptRemoteOpens=false}={}){
  if(!payload || typeof payload!=='object' || Array.isArray(payload))throw problem(400,'无效的回调格式')
  const event=payload.data && typeof payload.data==='object' && !Array.isArray(payload.data) ? payload.data : payload
  const object=payload.event_object || event.event_object
  const action=payload.event_action || event.event_action || event.type || payload.type
  if((object && object!=='campaign_email') || typeof action!=='string' || !Object.hasOwn(eventTypes,action))return
  const kind=eventTypes[action]
  const replyAddresses=kind==='reply'
    ? emailAddresses([event.to_email,event.email,event.recipient,event.from_email].filter(Boolean).join(' '))
    : []
  const email=String(event.to_email ?? event.email ?? event.recipient ?? '').trim().toLowerCase()
  if(kind==='reply' ? !replyAddresses.length : !email || emailAddresses(email)[0]!==email)throw problem(422,'回调缺少收件邮箱')

  const lookup=[]
  const values=[]
  for(const [column,value,pattern] of [
    ['task_id',event.task_id,/^[1-9][0-9]{0,31}$/],
    ['request_id',event.flag,/^[\w.-]{1,128}$/],
    ['provider_request_id',event.task_id || event.flag ? undefined : event.request_id,/^[\w.-]{1,128}$/]
  ]){
    if(value==null || value==='')continue
    if(typeof value==='number' && !Number.isSafeInteger(value)){
      throw problem(422,'回调任务编号应以字符串传递')
    }
    if(!pattern.test(String(value)))throw problem(422,'无效的回调发件编号')
    lookup.push(column+'=?')
    values.push(String(value))
  }
  const addressOnly=lookup.length===0
  if(addressOnly && ['open','click','reply'].includes(kind))throw problem(422,'回调缺少发件编号')
  if(kind==='reply'){
    const [matches]=await pool.execute(`SELECT request_id,source,recipients FROM dsh_geeksend_sends
      WHERE team_id=? AND owner_id=? AND ${lookup.join(' AND ')}
      AND status IN ('sending','sent','partial','uncertain') AND JSON_OVERLAPS(recipients,CAST(? AS JSON)) LIMIT 2`,
    [owner.teamId,owner.id,...values,JSON.stringify(replyAddresses)])
    const [send]=matches
    const matched=send?.recipients.filter(address=>replyAddresses.includes(address))
    if(matches.length!==1 || matched.length!==1)throw problem(422,'回信无法关联到唯一的收件记录')
    const [recipient]=matched
    const table=send.source==='mail-center'?'mail_center.outbound_email_logs':'outbound_email_logs'
    const [updated]=await pool.execute(`UPDATE ${table} SET replied_at=COALESCE(replied_at,UTC_TIMESTAMP(3))
      WHERE team_id=? AND owner_id=? AND message_id=? AND recipient=?`,
    [owner.teamId,owner.id,geeksendMessageId(send.request_id,recipient),recipient])
    if(!updated.affectedRows)throw problem(503,'发信记录尚未就绪，请稍后重试回调')
    return
  }
  const [matches]=await pool.execute(`SELECT request_id,context FROM dsh_geeksend_sends
    WHERE team_id=? AND owner_id=? ${addressOnly?'':'AND '+lookup.join(' AND ')}
      AND status IN ('sending','sent','partial','uncertain') AND JSON_CONTAINS(recipients,JSON_QUOTE(?))
    LIMIT ${addressOnly?1:2}`,[owner.teamId,owner.id,...values,email])
  const remoteOpen=matches.length===0 && kind==='open' && acceptRemoteOpens &&
    (event.task_id ? geeksendTaskOpenId(String(event.task_id),email) : event.flag && geeksendMessageId(event.flag,email))
  if(matches.length!==1 && !remoteOpen)throw problem(422,'回调无法关联到唯一的收件记录')
  const [match]=matches
  const messageId=remoteOpen || (addressOnly?'':geeksendMessageId(match.request_id,email))
  if(kind==='open'){
    await pool.execute(`INSERT INTO dsh_geeksend_opens (team_id,owner_id,message_id,opened_at)
      VALUES (?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE opened_at=opened_at`,[owner.teamId,owner.id,messageId])
    return
  }
  const eventKey=digest(JSON.stringify([kind,messageId,Object.entries(event).sort(([a],[b])=>a.localeCompare(b))])).toString('hex')
  const rawLink=event.url ?? event.link_url ?? event.link ?? event.clicked_url ?? event.target_url
  const link=kind==='click' && typeof rawLink==='string' && /^https?:\/\//i.test(rawLink) ? rawLink.slice(0,2048) : ''
  await pool.execute(`INSERT INTO dsh_geeksend_events
    (team_id,owner_id,message_id,recipient,entity_id,event_type,event_key,content,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE occurred_at=occurred_at`,
    [owner.teamId,owner.id,messageId,email,addressOnly?'':match.context?.entityId || '',kind,eventKey,link])
}

/** Verify the callback URL secret before answering reachability checks or handling an event. */
export function geeksendWebhook({pool,owner,path,secret,ready,logError,acceptRemoteOpens}){
  const expected=digest(secret)
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store')
    try{
      const pathname=new URL(req.url,'http://local.invalid').pathname
      if(!pathname.startsWith(path+'/') || !timingSafeEqual(digest(pathname.slice(path.length+1)),expected)){
        res.writeHead(404).end();return
      }
      if(req.method==='GET' || req.method==='HEAD'){
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end(req.method==='GET'?'OK':undefined);return
      }
      if(req.method!=='POST'){res.writeHead(405,{Allow:'GET, HEAD, POST'}).end();return}
      const type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()
      if(type!=='application/json' && type!=='application/x-www-form-urlencoded')throw problem(415,'不支持的回调格式')
      let bytes=0
      const parts=[]
      for await(const part of req){
        bytes+=part.length
        if(bytes>16384)throw problem(413,'回调内容过大')
        parts.push(part)
      }
      const body=Buffer.concat(parts).toString('utf8')
      let payload
      try{payload=type==='application/json'?JSON.parse(body):Object.fromEntries(new URLSearchParams(body))}
      catch(error){throw problem(400,error instanceof SyntaxError?'无效的回调内容':'回调解析失败')}
      await ready()
      await recordGeeksendEvent(pool,owner,payload,{acceptRemoteOpens})
      res.writeHead(204).end()
    }catch(error){
      if(!error.status)logError(error.code || error.name)
      res.writeHead(error.status || 503,{'Content-Type':'application/json; charset=utf-8'})
        .end(JSON.stringify({message:error.status?error.message:'暂时无法保存 Geeksend 回调'}))
    }
  }
}
