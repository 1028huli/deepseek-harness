/** Company-owned Geeksend mailbox identities. Only the explicit save request carries credentials. */
import { createHash,randomUUID } from 'node:crypto'
import { z } from './http-dependencies.mjs'
import { mailboxSettings } from '../geeksend-sending.mjs'
import { deriveImapHost } from './runtime.mjs'

class MailboxError extends Error {}
const fail=(status,message)=>Object.assign(new MailboxError(message),{status})
const busy=()=>fail(409,'该邮箱正在同步，请稍后刷新')
const uncertain=()=>fail(502,'即刻达创建结果待核对，请稍后重新保存以查询原记录')
const conflict=()=>fail(409,'邮箱已有其他绑定，请联系管理员核对即刻达账号')
const host=z.string().trim().max(253).regex(/^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+$/i)
const input=z.object({
  key:z.string().regex(/^[a-f0-9]{64}$/),
  smtpHost:host,smtpPort:z.number().int().min(1).max(65535),smtpSecure:z.boolean(),
  imapHost:z.union([host,z.literal('')]),password:z.string().min(1).max(400).optional()
}).strict()

/** Store only account references, check status and an expiring write reservation. */
export async function ensureGeeksendMailboxes(db){
  await db.query(`CREATE TABLE IF NOT EXISTS trade_geeksend_mailboxes (
    team_id VARCHAR(64) NOT NULL,owner_id VARCHAR(64) NOT NULL,mailbox_key CHAR(64) NOT NULL,
    provider_key CHAR(64) NOT NULL,provider_id VARCHAR(31),status VARCHAR(24) NOT NULL,
    lease CHAR(36),lease_until DATETIME(3),
    PRIMARY KEY(team_id,owner_id,mailbox_key),
    UNIQUE KEY geeksend_address(provider_key,mailbox_key),
    UNIQUE KEY geeksend_identity(provider_key,provider_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
}

function identifier(value){
  if(typeof value==='number' && !Number.isSafeInteger(value))return null
  return /^[1-9][0-9]{0,30}$/.test(String(value)) ? String(value) : null
}

// Geeksend's query is a substring search. Never select the first partial match.
async function lookup(client,email){
  let found
  for(let page=1; ;page++){
    const result=await client.mailboxes(email,page)
    if(result?.success!==true || !Array.isArray(result.list))throw fail(502,'即刻达查询失败')
    for(const row of result.list){
      if(row.email?.trim().toLowerCase()!==email)continue
      const id=identifier(row.id)
      if(!id || found && found!==id)throw conflict()
      found=id
    }
    if((result.total===undefined && result.list.length<10) || page*10>=Number(result.total))return found
    if(!result.list.length || page>=10)throw fail(502,'即刻达查询结果不完整，请联系管理员')
  }
}

/** Match the signed-in employee's binding and recheck the provider ID before changing it. */
export async function saveGeeksendMailbox(pool,provider,actor,payload){
  const parsed=input.safeParse(payload)
  if(!parsed.success)throw fail(400,'请检查邮箱服务器、端口和授权码')
  if(!provider)throw fail(503,'公司尚未启用即刻达邮箱同步')
  const data=parsed.data
  const {client,providerKey}=provider
  const owner=[actor.teamId,actor.id,data.key]
  const [[box]]=await pool.execute(`SELECT email,label,from_name AS fromName FROM trade_inbox_bindings
    WHERE team_id=? AND owner_id=? AND mailbox_key=?`,owner)
  if(!box)throw fail(404,'请先保存属于当前账号的邮箱')
  const email=box.email.trim().toLowerCase()
  if(createHash('sha256').update(email).digest('hex')!==data.key)throw conflict()
  const [[previous]]=await pool.execute(`SELECT provider_id AS id,provider_key AS account FROM trade_geeksend_mailboxes
    WHERE team_id=? AND owner_id=? AND mailbox_key=?`,owner)
  if(previous && previous.account!==providerKey)throw conflict()
  if(!previous && !data.password)throw fail(409,'首次同步到即刻达需要填写邮箱授权码')
  let match
  try{match=await lookup(client,email)}
  catch(error){if(error.status===409)throw conflict();throw fail(502,'暂时无法查询即刻达邮箱，请稍后重试')}
  if((!previous && match) || (previous?.id && previous.id!==match))throw conflict()
  if(previous && !previous.id && !match)throw uncertain()

  const lease=randomUUID()
  const [reserved]=previous
    ? await pool.execute(`UPDATE trade_geeksend_mailboxes SET lease=?,lease_until=UTC_TIMESTAMP(3)+INTERVAL 3 MINUTE
        WHERE team_id=? AND owner_id=? AND mailbox_key=? AND provider_key=? AND provider_id <=> ?
        AND (lease IS NULL OR lease_until<UTC_TIMESTAMP(3))`,[lease,...owner,providerKey,previous.id])
    : await pool.execute(`INSERT IGNORE INTO trade_geeksend_mailboxes
        (team_id,owner_id,mailbox_key,provider_key,status,lease,lease_until)
        VALUES (?,?,?,?,'pending',?,UTC_TIMESTAMP(3)+INTERVAL 3 MINUTE)`,[...owner,providerKey,lease])
  if(!reserved.affectedRows)throw (previous ? busy() : conflict())
  const scope=[...owner,lease]
  const where='team_id=? AND owner_id=? AND mailbox_key=? AND lease=?'
  let id=match,status='pending'
  try{
    const imapHost=data.imapHost || deriveImapHost(data.smtpHost,email)
    const settings=data.password ? mailboxSettings({...box,email,smtpHost:data.smtpHost,smtpPort:data.smtpPort,
      smtpSecure:data.smtpSecure,smtpUser:email,smtpPassword:data.password,imapHost})
      : {smtp_name:box.fromName || box.label || email}
    if(!previous){
      let created
      try{created=await client.bindMailbox(settings)}
      catch(error){if(!error.rejected)throw uncertain();created={success:false}}
      if(created?.success===false && !created.id){
        await pool.execute('DELETE FROM trade_geeksend_mailboxes WHERE '+where,scope)
        throw fail(422,'即刻达未接受邮箱，请检查 SMTP 和 IMAP 设置及授权码')
      }
      if(created?.success!==true || !identifier(created.id))throw uncertain()
      id=identifier(created.id)
    }
    const [saved]=await pool.execute('UPDATE trade_geeksend_mailboxes SET provider_id=?,status=\'pending\' WHERE '+where,[id,...scope])
    if(!saved.affectedRows)throw busy()
    status='failed'
    if(previous){
      const changed=await client.modifyMailbox(id,settings)
      if(changed?.success!==true || identifier(changed.id)!==id || changed.change!==true)
        throw fail(502,'即刻达未确认修改，请检查邮箱设置后重新保存')
    }
    const checked=await client.checkMailbox(id)
    if(checked?.success!==true)throw fail(502,'即刻达尚未确认邮箱状态，请重新保存')
    status=Number(checked.smtp_status)!==1 ? 'smtp_error' :
      Number(checked.imap_status)!==1 ? 'imap_error' : 'ready'
    return {status}
  }catch(error){
    if(error instanceof MailboxError)throw error
    throw fail(502,'即刻达同步未确认，请稍后重新保存')
  }finally{
    await pool.execute('UPDATE trade_geeksend_mailboxes SET status=?,lease=NULL,lease_until=NULL WHERE '+where,[status,...scope])
  }
}
