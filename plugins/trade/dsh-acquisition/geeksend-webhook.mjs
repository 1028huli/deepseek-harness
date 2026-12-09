import { createHash, timingSafeEqual } from 'node:crypto'
import { emailAddresses } from './email-verification.mjs'
import { geeksendMessageId } from './geeksend-sending.mjs'

const problem=(status,message)=>Object.assign(new Error(message),{status})
const digest=value=>createHash('sha256').update(value).digest()

/** Correlate an opened callback with one local send and one of its original recipients. */
export async function recordGeeksendOpen(pool,owner,payload){
  if(!payload || typeof payload!=='object' || Array.isArray(payload))throw problem(400,'无效的回调格式')
  const event=payload.data && typeof payload.data==='object' && !Array.isArray(payload.data) ? payload.data : payload
  const object=payload.event_object || event.event_object
  const action=payload.event_action || event.event_action
  if((object && object!=='campaign_email') || (action && action!=='opened'))return
  const email=String(event.email ?? event.recipient ?? '').trim().toLowerCase()
  if(!email || emailAddresses(email)[0]!==email)throw problem(422,'回调缺少收件邮箱')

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
  if(!lookup.length)throw problem(422,'回调缺少发件编号')
  const [matches]=await pool.execute(`SELECT request_id FROM dsh_geeksend_sends
    WHERE team_id=? AND owner_id=? AND ${lookup.join(' AND ')}
      AND status IN ('sending','sent','partial','uncertain') AND JSON_CONTAINS(recipients,JSON_QUOTE(?))
    LIMIT 2`,[owner.teamId,owner.id,...values,email])
  if(matches.length!==1)throw problem(422,'回调无法关联到唯一的收件记录')
  await pool.execute(`INSERT INTO dsh_geeksend_opens (team_id,owner_id,message_id,opened_at)
    VALUES (?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE opened_at=opened_at`,
    [owner.teamId,owner.id,geeksendMessageId(matches[0].request_id,email)])
}

/** Expose only the configured callback path. Geeksend supplies the secret as part of the URL. */
export function geeksendOpenWebhook({pool,owner,path,secret,ready,logError}){
  const expected=digest(secret)
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store')
    try{
      const pathname=new URL(req.url,'http://local.invalid').pathname
      if(!pathname.startsWith(path+'/') || !timingSafeEqual(digest(pathname.slice(path.length+1)),expected)){
        res.writeHead(404).end();return
      }
      if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'}).end();return}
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
      await recordGeeksendOpen(pool,owner,payload)
      res.writeHead(204).end()
    }catch(error){
      if(!error.status)logError(error.code || error.name)
      res.writeHead(error.status || 503,{'Content-Type':'application/json; charset=utf-8'})
        .end(JSON.stringify({message:error.status?error.message:'暂时无法保存 Geeksend 回调'}))
    }
  }
}
