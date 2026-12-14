import { desktopApi, desktopSession } from '../dsh-acquisition/desktop-settings.mjs'

import { companyMailRoute } from '../dsh-acquisition/company-mail.mjs'
import { personalizeMail } from './company-personalize.mjs'
import { companyMailStatistics } from './company-statistics.mjs'

const boxKey = "SHA2(LOWER(TRIM(b.email)),256)"
const mailKey = `SHA2(JSON_ARRAY(${boxKey},m.folder,m.uid_validity,m.uid),256)`
const cloudPrefix = 'cloud-'
const isCloud = value => /^cloud-[a-f0-9]{64}$/.test(value || '')
const iso = value => value ? new Date(value).toISOString() : null
const labels = {inbox:'收件箱',sent:'已发送',trash:'垃圾箱',junk:'垃圾邮件',drafts:'草稿',other:'其他'}
const noAccount = '此邮箱尚未在本机配置，请先填写本机邮箱授权码'
const fail = (status,message) => Object.assign(Error(message),{status})

async function inbox(settings, path, options={}) {
  const session = desktopSession(settings.home)
  if (!session) throw fail(401,'请先登录公司账号')
  const {json} = await desktopApi(settings,'desktop-sync/inbox/'+path,{...options,token:session.token})
  return json
}

async function bindings(pool, config, id) {
  const [rows] = await pool.execute(`SELECT ${boxKey} AS \`key\`,b.id,b.email,b.label,b.from_name AS fromName,
    b.sync_enabled AS syncEnabled,b.sync_interval_minutes AS syncIntervalMinutes
    FROM sender_mailboxes b WHERE b.owner_id=? AND b.team_id=? ${id ? 'AND b.id=?' : ''}
    ORDER BY b.id LIMIT 30`,id ? [config.owner,config.team,id] : [config.owner,config.team])
  return rows
}

function bindingFields({key,email,label,fromName,syncEnabled,syncIntervalMinutes}) {
  return {key,email:email.trim().toLowerCase(),label,fromName,syncEnabled:Boolean(syncEnabled),syncIntervalMinutes}
}

async function uploadBindings(settings, pool, config, id, signal) {
  const rows = await bindings(pool,config,id)
  if (rows.length) await inbox(settings,'import',{
    signal, body:{mailboxes:rows.map(bindingFields),editBinding:Boolean(id)},
  })
  return rows
}

/** Make a bounded, retryable projection of local incoming headers to company storage. */
export function createInboxProjection(settings,pool,config) {
  let updated = '1970-01-01 00:00:00.000'
  let id = ''
  return async signal => {
    const local = await uploadBindings(settings,pool,config,undefined,signal)
    if (!local.length) return
    for (let page=0;page<4 && !signal.aborted;page++) {
      const [rows] = await pool.execute(`SELECT m.id,${mailKey} AS \`key\`,${boxKey} AS mailbox,
        m.folder_kind AS folder,m.subject,m.from_address AS fromAddress,m.from_name AS fromName,
        m.sent_at AS sentAt,m.has_attachments AS hasAttachments,m.read_at AS readAt,
        SHA2(NULLIF(m.thread_key,''),256) AS threadKey,
        SHA2(NULLIF(LOWER(TRIM(BOTH '>' FROM TRIM(BOTH '<' FROM m.message_id))),''),256) AS messageKey,
        IF(m.direction='outbound' AND JSON_VALID(m.to_addresses),
          LEFT(JSON_UNQUOTE(JSON_EXTRACT(m.to_addresses,'$[0]')),254),'') AS recipient,
        m.entity_type AS entityType,m.entity_id AS entityId,
        DATE_FORMAT(m.updated_at,'%Y-%m-%d %H:%i:%s.%f') AS changed
        FROM mail_center_messages m JOIN sender_mailboxes b
          ON b.id=m.mailbox_id AND b.owner_id=m.owner_id AND b.team_id=m.team_id
        WHERE m.owner_id=? AND m.team_id=? AND ((m.direction='inbound' AND m.folder_kind<>'sent')
          OR (m.direction='outbound' AND m.folder_kind='sent'))
          AND (m.updated_at>? OR (m.updated_at=? AND m.id>?))
        ORDER BY m.updated_at,m.id LIMIT 60`,[config.owner,config.team,updated,updated,id])
      if (!rows.length) break
      const headers = rows.map(({key,mailbox,folder,subject,fromAddress,fromName,sentAt,hasAttachments,readAt,
        threadKey,messageKey,recipient,entityType,entityId}) =>
        ({key,mailbox,folder:Object.hasOwn(labels,folder) ? folder : 'other',subject,fromAddress,fromName,
          link:{threadKey,messageKey,recipient:recipient || '',entityType:['lead','customer'].includes(entityType)?entityType:'',entityId},
          sentAt:iso(sentAt),hasAttachments:Boolean(hasAttachments),readAt:iso(readAt)}))
      await inbox(settings,'import',{signal,body:{headers}})
      updated = rows.at(-1).changed
      id = rows.at(-1).id
      if (rows.length<60) break
    }
  }
}

async function findLocalMessage(pool,config,value) {
  const cloud = isCloud(value)
  const [[row]] = await pool.execute(`SELECT m.id,${mailKey} AS \`key\`,m.direction
    FROM mail_center_messages m JOIN sender_mailboxes b
      ON b.id=m.mailbox_id AND b.owner_id=m.owner_id AND b.team_id=m.team_id
    WHERE m.owner_id=? AND m.team_id=? AND ${cloud ? mailKey : 'm.id'}=? LIMIT 1`,
  [config.owner,config.team,cloud ? value.slice(cloudPrefix.length) : value])
  return row
}

function cloudMessage(row,account) {
  return {id:cloudPrefix+row.key,mailboxId:account?.id || cloudPrefix+row.mailbox,
    mailboxEmail:account?.email || '',direction:row.folder==='sent'?'outbound':'inbound',folderKind:row.folder,
    subject:row.subject,fromAddress:row.fromAddress,fromName:row.fromName,sentAt:row.sentAt || '',
    readAt:row.readAt || '',hasAttachments:Boolean(row.hasAttachments),snippet:'',bodyText:'',
    toAddresses:row.recipient?[row.recipient]:[],ccAddresses:[],sizeBytes:0,entityType:'',entityId:'',matchSource:'',localBodyAvailable:false}
}

async function readBody(req,limit=32768) {
  let size=0
  const chunks=[]
  for await (const chunk of req) {
    size+=chunk.length
    if(size>limit) throw fail(413,'提交的内容过长')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch (error) { throw fail(400,'提交的内容格式错误') }
}

/** Relay only the newly entered credential, never a credential read from storage. */
async function syncGeeksend(settings,session,box,payload){
  if(!session || desktopSession(settings.home)?.token!==session.token)
    throw fail(401,'公司登录已变化，请重新保存邮箱')
  const {json}=await desktopApi(settings,'desktop-sync/inbox/geeksend',{
    token:session.token,timeoutMs:90_000,
    body:{key:box.key,smtpHost:payload.smtpHost,smtpPort:payload.smtpPort,smtpSecure:payload.smtpSecure,
      imapHost:payload.imapHost || '',password:payload.smtpPassword || undefined},
  })
  if(desktopSession(settings.home)?.token!==session.token)throw fail(401,'公司登录已变化')
  if(!['ready','smtp_error','imap_error'].includes(json.status))throw fail(502,'即刻达未确认邮箱状态')
  return json.status
}

/** Keep routine inbox synchronization and the interactive mailbox save separate. */
export function companyMailboxApi(settings,pool,config,service) {
  async function accounts(local) {
    const data=await inbox(settings,'bindings')
    const byKey=new Map(local.map(row=>[row.key,row]))
    return data.accounts.map(row=>({...row,id:byKey.get(row.key)?.id || cloudPrefix+row.key,
      syncEnabled:Boolean(row.syncEnabled),localAvailable:byKey.has(row.key)}))
  }
  const send = (res,data,status=200) => {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data))
    return true
  }
  const statistics=companyMailStatistics(settings,service,send,async id=>
    isCloud(id)?id.slice(cloudPrefix.length):(await findLocalMessage(pool,config,id))?.key)
  return async function route(req,res,url,path) {
    if(path==='/api/mail-center/personalize'){
      if(req.method!=='POST')throw fail(405,'请使用写邮件面板生成邮件')
      res.setHeader('Cache-Control','no-store')
      const draft=await personalizeMail(settings,await readBody(req,384*1024))
      return send(res,draft)
    }
    const provider='/api/mail-center/geeksend'
    if(path===provider || path.startsWith(provider+'/')){
      const data=await companyMailRoute(settings,req.method,path.slice(provider.length))
      return send(res,data)
    }
    if (await statistics(req,res,url,path)) return true
    const {method}=req
    if (method==='GET' && path==='/api/mail-center/accounts') {
      const local=await service.json('GET',path)
      if (local.status!==200) return send(res,local.data,local.status)
      const linked=await uploadBindings(settings,pool,config)
      const byId=new Map(local.data.accounts.map(row=>[row.id,row]))
      const shared=await accounts(linked)
      return send(res,{...local.data,enterprise:true,accounts:shared.map(row=>({...byId.get(row.id),...row}))})
    }
    const binding = path.match(/^\/api\/sender-mailboxes(?:\/([A-Za-z0-9_.:@-]{1,80}))?$/)
    const settingsPath=path.match(/^\/api\/mail-center\/accounts\/([A-Za-z0-9_.:@-]{1,80})\/sync$/)
    if ((binding && ['POST','PUT'].includes(method)) || (settingsPath && method==='PATCH')) {
      const id=binding?.[1] || settingsPath?.[1]
      if (isCloud(id)) throw fail(409,noAccount)
      const session=desktopSession(settings.home)
      if(!session)throw fail(401,'请重新登录公司账号')
      const {geeksendConsent,...payload}=await readBody(req)
      if(binding && method==='PUT'){
        const [existing]=await bindings(pool,config,id)
        if(!existing || existing.email.trim().toLowerCase()!==payload.email?.trim().toLowerCase())
          throw fail(409,'更换邮箱地址请新增邮箱，原邮箱保留原有记录')
      }
      const known=method==='POST' && typeof payload?.email==='string'
        ? (await bindings(pool,config)).find(row=>row.email.toLowerCase()===payload.email.trim().toLowerCase()) : undefined
      const local=known
        ? await service.json('PUT',path+'/'+encodeURIComponent(known.id),payload)
        : await service.json(method,path,payload)
      const changed=id || local.data.mailbox?.id || known?.id
      if (local.status>=200 && local.status<300 && changed) {
        if(desktopSession(settings.home)?.token!==session.token)throw fail(401,'邮箱已保存，登录已变化，请重新登录后核对')
        const [box]=await uploadBindings(settings,pool,config,changed)
        if(binding && geeksendConsent===true && box){
          try{
            local.data.geeksendStatus=await syncGeeksend(settings,session,box,payload)
          }catch(error){
            local.data.geeksendStatus='failed'
            local.data.geeksendNotice=({
              401:'请重新登录公司账号后保存',
              403:'当前账号没有发件邮箱同步权限',
              404:'请管理员更新公司服务并开放即刻达邮箱接口',
              409:'请核对邮箱归属和绑定状态，首次同步需要输入授权码',
              422:'请检查收发服务器和邮箱授权码后重新保存',
              503:'请联系公司管理员检查即刻达配置',
            })[error.status] || '即刻达未确认结果，请稍后编辑邮箱并重新保存'
          }
        }
      }
      return send(res,local.data,local.status)
    }
    if (method==='GET' && ['/api/mail-center/messages','/api/mail-center/folders'].includes(path)) {
      const {searchParams}=url
      const box=searchParams.get('mailboxId')
      const isFolders=path.endsWith('/folders')
      const linked=await bindings(pool,config)
      const params=new URLSearchParams()
      if (box) {
        const key=isCloud(box) ? box.slice(cloudPrefix.length) : linked.find(row=>row.id===box)?.key
        if (!key) return send(res,isFolders ? {folders:[]} : {messages:[],total:0})
        params.set('mailbox',key)
      }
      if (isFolders) {
        const shared=await inbox(settings,'folders?'+params)
        const counts=new Map(shared.folders.map(row=>[row.kind,row]))
        return send(res,{folders:Object.entries(labels).map(([kind,label])=>({total:0,unread:0,...counts.get(kind),kind,label}))})
      }
      for (const name of ['folder','q','limit','offset']) if(searchParams.has(name)) params.set(name,searchParams.get(name))
      if (searchParams.get('direction')==='outbound') params.set('folder','sent')
      if (searchParams.get('direction')==='inbound') params.set('direction','inbound')
      const focus=searchParams.get('focusId')
      if (focus) {
        const found=isCloud(focus) ? focus.slice(cloudPrefix.length) : (await findLocalMessage(pool,config,focus))?.key
        if(found) params.set('focus',found)
      }
      const [shared,boxes]=await Promise.all([inbox(settings,'messages?'+params),accounts(linked)])
      const byKey=new Map(boxes.map(row=>[row.key,row]))
      return send(res,{...shared,messages:shared.messages.map(row=>cloudMessage(row,byKey.get(row.mailbox)))})
    }
    const message=path.match(/^\/api\/mail-center\/messages\/([A-Za-z0-9_.:@-]{1,80})(?:\/(read|unread))?$/)
    if (!message) return false
    const [,id,action]=message
    const local=await findLocalMessage(pool,config,id)
    if (!isCloud(id) && (!local || local.direction!=='inbound')) return false
    const key=isCloud(id) ? id.slice(cloudPrefix.length) : local.key
    if (method==='GET' && !action && isCloud(id)) {
      const {message:header}=await inbox(settings,'messages/'+key)
      if (local) {
        const body=await service.json('GET','/api/mail-center/messages/'+encodeURIComponent(local.id))
        if (body.status===200) return send(res,{message:{...body.data.message,id,readAt:header.readAt || ''}})
        if (body.status!==404) return send(res,body.data,body.status)
      }
      const boxes=await accounts(await bindings(pool,config))
      return send(res,{message:cloudMessage(header,boxes.find(row=>row.key===header.mailbox))})
    }
    if (method==='POST' && action) {
      const result=await inbox(settings,'messages/'+key+'/read',{body:{read:action==='read'}})
      if (local) await service.json(method,'/api/mail-center/messages/'+encodeURIComponent(local.id)+'/'+action,{})
      return send(res,result)
    }
    return false
  }
}
