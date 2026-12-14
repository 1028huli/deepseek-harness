import {createHash,randomUUID} from 'node:crypto'
import {formatMarketingEmail} from './marketing-email-format.mjs'
import {desktopMailStops,ensureDesktopMailStops} from './desktop-settings.mjs'

const problem=(status,message)=>Object.assign(new Error(message),{status})
export const geeksendStopLabels={unsubscribed:'客户已退订，已停止发信',complained:'客户已投诉，已停止发信'}

export function geeksendMessageId(requestId,recipient) {
  return createHash('sha256').update(JSON.stringify([requestId,recipient])).digest('hex')+'@geeksend.local.invalid'
}

function externalId(value) {
  const text=String(value ?? '')
  return /^[1-9][0-9]{0,30}$/.test(text) ? text : null
}

/** Map an SMTP and IMAP account to the credential fields accepted by Geeksend. */
export function mailboxSettings(mailbox) {
  const account={
    smtp_email:mailbox.email,smtp_name:mailbox.fromName || mailbox.label || mailbox.email,
    smtp_username:mailbox.smtpUser,smtp_password:mailbox.smtpPassword,
    smtp_host:mailbox.smtpHost,smtp_port:mailbox.smtpPort,
    smtp_secure:mailbox.smtpSecure ? 'ssl' : 'tls'
  }
  if(mailbox.imapHost)Object.assign(account,{
    imap_host:mailbox.imapHost,imap_port:mailbox.imapPort || 993,
    imap_username:mailbox.imapUser || mailbox.smtpUser,
    imap_password:mailbox.imapPassword || mailbox.smtpPassword,
    imap_secure:mailbox.imapSecure===false ? 'tls' : 'ssl'
  })
  return account
}

export function sendingOutcome(recipients,data) {
  const byAddress=new Map(Object.entries(data || {}).map(([address,state])=>[address.trim().toLowerCase(),state]))
  const results=Object.fromEntries(recipients.map(address=>{
    const state=byAddress.get(address)
    return [address,['success','failed','unsend','sending'].includes(state)?state:'sending']
  }))
  const states=Object.values(results)
  if(states.some(state=>state==='unsend' || state==='sending'))return {status:'sending',results}
  return {status:states.includes('success')?(states.includes('failed')?'partial':'sent'):'failed',results}
}

export function geeksendReceipt(row) {
  return {
    id:row.request_id,taskId:row.task_id,sender:row.sender,subject:row.subject,
    recipients:row.recipients,results:row.results,status:row.status,note:row.note,
    round:row.context?.round,createdAt:row.created_at,checkedAt:row.checked_at,
    nextCheckAt:row.next_at,canRefresh:!!row.task_id && ['sending','uncertain'].includes(row.status)
  }
}

/** Choose the ready account that matches the configured sender, with a stable fallback. */
export function preferredGeeksendAccount(accounts, preferredEmails=[]) {
  const ready=accounts.filter(account=>account.status==='ready')
  for(const email of preferredEmails){
    const wanted=email?.trim().toLowerCase()
    const match=wanted && ready.find(account=>account.email.trim().toLowerCase()===wanted)
    if(match)return match
  }
  return ready[0] || null
}

let sending
export function geeksendSending(){return sending}

export async function configureGeeksendSending(pool,client,desktop) {
  await pool.query(`CREATE TABLE IF NOT EXISTS dsh_geeksend_accounts (
    id CHAR(36) NOT NULL PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, mailbox_id VARCHAR(64) NOT NULL,
    email VARCHAR(254) NOT NULL, label VARCHAR(160) NOT NULL, provider_id VARCHAR(32),
    status ENUM('binding','ready','uncertain') NOT NULL,
    UNIQUE KEY by_mailbox(team_id,owner_id,mailbox_id,email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await pool.query(`CREATE TABLE IF NOT EXISTS dsh_geeksend_sends (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, request_id VARCHAR(128) NOT NULL,
    source ENUM('mail-center','marketing') NOT NULL,
    account_id CHAR(36) NOT NULL, sender VARCHAR(254) NOT NULL, subject VARCHAR(300) NOT NULL,
    recipients JSON NOT NULL, results JSON, context JSON NOT NULL, payload_hash CHAR(64) NOT NULL,
    task_id VARCHAR(32), provider_request_id VARCHAR(128),
    status ENUM('submitting','sending','sent','partial','failed','uncertain') NOT NULL,
    note VARCHAR(200) NOT NULL DEFAULT '',
    created_at DATETIME(3) NOT NULL, checked_at DATETIME(3), next_at DATETIME(3), applied TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY(team_id,owner_id,request_id),
    KEY by_queue(team_id,source,status,next_at), KEY by_completion(team_id,source,applied,status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await pool.query(`CREATE TABLE IF NOT EXISTS dsh_geeksend_events (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    message_id VARCHAR(255) NOT NULL, recipient VARCHAR(254) NOT NULL, entity_id VARCHAR(120) NOT NULL DEFAULT '',
    event_type ENUM('click','unsubscribed','complained') NOT NULL, event_key CHAR(64) NOT NULL,
    content VARCHAR(2048) NOT NULL DEFAULT '', occurred_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id,owner_id,event_key), KEY by_message (team_id,owner_id,message_id,occurred_at),
    KEY by_stop (team_id,event_type,recipient,entity_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  if (desktop) await ensureDesktopMailStops(pool)
  sending=createSendingRepository(pool,client,desktop)
  return sending
}

function createSendingRepository(pool,client,desktop) {
  async function listAccounts(owner) {
    const [rows]=await pool.execute(
      'SELECT id,mailbox_id AS mailboxId,email,label,status FROM dsh_geeksend_accounts WHERE team_id=? AND owner_id=? ORDER BY email,id',
      [owner.teamId,owner.id])
    return rows
  }

  async function account(owner,id) {
    const [[row]]=await pool.execute(
      "SELECT id,mailbox_id AS mailboxId,email,label,status FROM dsh_geeksend_accounts WHERE team_id=? AND owner_id=? AND id=? AND status='ready'",
      [owner.teamId,owner.id,id])
    return row || null
  }

  async function bind(owner,mailbox) {
    if(!client)throw problem(503,'请先配置 Geeksend API 凭据')
    if(!mailbox || mailbox.enabled===false || !mailbox.smtpHost || !mailbox.smtpUser || !mailbox.smtpPassword)throw problem(400,'请先配置并启用该邮箱的 SMTP 发信')
    const email=mailbox.email.trim().toLowerCase()
    const current=(await listAccounts(owner)).find(row=>row.mailboxId===mailbox.id && row.email===email)
    if(current?.status==='ready')return current
    let existing
    try { existing=await client.mailboxes(email) }
    catch { throw problem(502,'暂时无法查询 Geeksend 邮箱，请核对 API 凭据后重试') }
    if(existing?.success!==true || !Array.isArray(existing.list))throw problem(502,'Geeksend 未返回邮箱绑定状态')
    const providerMatch=existing.list.find(row=>row.email?.trim().toLowerCase()===email && externalId(row.id))
    const id=current?.id || randomUUID()
    if(!current){
      const [reserved]=await pool.execute(
        "INSERT IGNORE INTO dsh_geeksend_accounts (id,team_id,owner_id,mailbox_id,email,label,status) VALUES (?,?,?,?,?,?,'binding')",
        [id,owner.teamId,owner.id,mailbox.id,email,(mailbox.label || email).slice(0,160)])
      if(!reserved.affectedRows)throw problem(409,'该邮箱的绑定正在处理')
    }
    if(providerMatch){
      await pool.execute("UPDATE dsh_geeksend_accounts SET provider_id=?, status='ready' WHERE id=?",[externalId(providerMatch.id),id])
      return account(owner,id)
    }
    if(current)throw problem(409,'Geeksend 尚未查到该邮箱，请核对账户绑定状态')
    let result
    try { result=await client.bindMailbox(mailboxSettings(mailbox)) }
    catch(error) {
      if(error.rejected)await pool.execute("DELETE FROM dsh_geeksend_accounts WHERE id=? AND status='binding'",[id])
      else await pool.execute("UPDATE dsh_geeksend_accounts SET status='uncertain' WHERE id=?",[id])
      throw problem(error.rejected?400:502,error.rejected?'Geeksend 拒绝绑定，请检查凭据和邮箱配置':'绑定结果待核对，请在 Geeksend 检查该账号')
    }
    const providerId=externalId(result?.id)
    if(result?.success===false && !providerId){
      await pool.execute("DELETE FROM dsh_geeksend_accounts WHERE id=? AND status='binding'",[id])
      throw problem(400,'Geeksend 未能连接邮箱，请检查 SMTP/IMAP 设置')
    }
    if(result?.success!==true || !providerId){
      await pool.execute("UPDATE dsh_geeksend_accounts SET status='uncertain' WHERE id=?",[id])
      throw problem(502,'绑定结果待核对，请在 Geeksend 检查该账号')
    }
    await pool.execute("UPDATE dsh_geeksend_accounts SET provider_id=?, status='ready' WHERE id=?",[providerId,id])
    return account(owner,id)
  }

  async function load(owner,requestId) {
    const [[row]]=await pool.execute('SELECT * FROM dsh_geeksend_sends WHERE team_id=? AND owner_id=? AND request_id=?',
      [owner.teamId,owner.id,requestId])
    return row || null
  }

  async function result(owner,requestId,source,configId) {
    const row=await load(owner,requestId)
    if(row?.source!==source || configId && row.context?.configId!==configId)return null
    return row
  }

  async function stopReason(teamId,recipients,entityId='') {
    if(!recipients.length)return null
    const [rows]=await pool.execute(`SELECT event_type FROM dsh_geeksend_events
      WHERE team_id=? AND event_type IN ('unsubscribed','complained')
      AND (recipient IN (${recipients.map(()=>'?').join(',')}) OR (?<>'' AND entity_id=?))
      ORDER BY (event_type='complained') DESC LIMIT 1`,
    [teamId,...recipients.map(email=>email.trim().toLowerCase()),entityId,entityId])
    return rows[0]?.event_type || null
  }

  async function marketingStops(teamId){
    const [rows]=await pool.execute(`SELECT DISTINCT recipient,entity_id,event_type FROM dsh_geeksend_events
      WHERE team_id=? AND event_type IN ('unsubscribed','complained')`,[teamId])
    if (desktop) {
      const [shared]=await pool.execute("SELECT recipient,'' AS entity_id,reason AS event_type FROM dsh_desktop_mail_stops WHERE team_id=?",[teamId])
      rows.push(...shared)
    }
    const addresses=new Map(),entities=new Map()
    for(const row of rows){
      if(row.event_type==='complained' || !addresses.has(row.recipient))addresses.set(row.recipient,row.event_type)
      if(row.entity_id && (row.event_type==='complained' || !entities.has(row.entity_id)))entities.set(row.entity_id,row.event_type)
    }
    return (email,entityId)=>{
      const address=addresses.get(email.trim().toLowerCase()),entity=entities.get(entityId)
      return address==='complained' || entity==='complained'?'complained':address || entity || null
    }
  }

  async function submit(owner,{requestId,source,sender,recipients,subject,body,replyEmail,context={}}) {
    if(!client)throw problem(503,'请先配置 Geeksend API 凭据')
    if(!recipients.length || recipients.length>10)throw problem(400,'Geeksend 每封邮件支持 1 至 10 个收件地址')
    const payloadHash=createHash('sha256').update(JSON.stringify([source,sender.id,recipients,subject,body,replyEmail,context])).digest('hex')
    const key=[owner.teamId,owner.id,requestId]
    const [reserved]=await pool.execute(`INSERT IGNORE INTO dsh_geeksend_sends
      (team_id,owner_id,request_id,source,account_id,sender,subject,recipients,context,payload_hash,status,created_at,next_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'submitting',UTC_TIMESTAMP(3),TIMESTAMPADD(MINUTE,2,UTC_TIMESTAMP(3)))`,
      [...key,source,sender.id,sender.email,subject,JSON.stringify(recipients),JSON.stringify(context),payloadHash])
    if(!reserved.affectedRows){
      const prior=await load(owner,requestId)
      if(prior?.payload_hash!==payloadHash)throw problem(409,'该发件编号已用于其他内容，请在发件结果中核对')
      return prior
    }
    let stopped
    try {
      stopped=await stopReason(owner.teamId,recipients,context.entityId)
      if (!stopped && desktop) {
        const shared=await desktopMailStops(desktop,recipients)
        stopped=shared.find(item=>item.reason==='complained')?.reason || shared[0]?.reason
      }
    }
    catch(error){
      await pool.execute("DELETE FROM dsh_geeksend_sends WHERE team_id=? AND owner_id=? AND request_id=? AND status='submitting'",key)
      throw error
    }
    if(stopped){
      await pool.execute("DELETE FROM dsh_geeksend_sends WHERE team_id=? AND owner_id=? AND request_id=? AND status='submitting'",key)
      throw Object.assign(problem(409,geeksendStopLabels[stopped]),{stopReason:stopped})
    }
    const reject=(status,note)=>pool.execute(
      'UPDATE dsh_geeksend_sends SET status=?,note=?,next_at=NULL WHERE team_id=? AND owner_id=? AND request_id=?',
      [status,note,...key])
    let result
    try {
      const content=source==='marketing'?formatMarketingEmail(body):body
      result=await client.sendMail({emails:recipients,subject,content,sender:sender.email,
        reply_email:replyEmail || sender.email,flag:requestId,is_trace_open:1,is_trace_link:1})
    } catch(error) {
      await reject(error.rejected?'failed':'uncertain',error.rejected?'Geeksend 拒绝发送请求':'提交结果待核对，系统已暂停重发')
      return load(owner,requestId)
    }
    const taskId=externalId(result?.results?.task_id)
    if(result?.success===true && taskId) {
      await pool.execute(`UPDATE dsh_geeksend_sends SET status='sending',task_id=?,provider_request_id=?,
        next_at=TIMESTAMPADD(SECOND,5,UTC_TIMESTAMP(3)) WHERE team_id=? AND owner_id=? AND request_id=?`,
        [taskId,String(result.results.request_id || '').slice(0,128),...key])
    } else {
      await reject(result?.success===false && !taskId?'failed':'uncertain',result?.success===false && !taskId
        ?'Geeksend 拒绝发送请求，请检查发件账号权限和积分':'Geeksend 未返回可用的任务编号，系统已暂停重发')
    }
    return load(owner,requestId)
  }

  async function queryResult(row) {
    if(!client || !geeksendReceipt(row).canRefresh)return true
    const key=[row.team_id,row.owner_id,row.request_id,row.status]
    const [claimed]=await pool.execute(`UPDATE dsh_geeksend_sends SET next_at=TIMESTAMPADD(SECOND,30,UTC_TIMESTAMP(3))
      WHERE team_id=? AND owner_id=? AND request_id=? AND status=? AND (next_at IS NULL OR next_at<=UTC_TIMESTAMP(3))`,key)
    if(!claimed.affectedRows)return true
    const invalidResultNote='Geeksend 暂未返回该任务的有效结果'
    let result
    try {result=await client.sendResult(row.task_id)}
    catch(error){
      await pool.execute(`UPDATE dsh_geeksend_sends SET next_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)),
        note='暂时无法查询 Geeksend 发送结果' WHERE team_id=? AND owner_id=? AND request_id=? AND status=?`,
        [error.waitSeconds || 60,...key])
      return false
    }
    const results=result?.results?.data
    if(result?.success!==true || externalId(result?.results?.task_id)!==row.task_id ||
      !results || typeof results!=='object' || Array.isArray(results)){
      await pool.execute('UPDATE dsh_geeksend_sends SET note=? WHERE team_id=? AND owner_id=? AND request_id=? AND status=?',
        [invalidResultNote,...key])
      return true
    }
    const prior=Object.fromEntries(Object.entries(row.results || {}).filter(([,state])=>state==='success' || state==='failed'))
    const outcome=sendingOutcome(row.recipients,{...results,...prior})
    // Keep an overdue attempt under review until the query actually returns a final outcome.
    const status=outcome.status==='sending'?row.status:outcome.status
    const note=status==='uncertain'?'Geeksend 尚未返回最终结果':''
    // A manual query can resolve an attempt that was previously applied as uncertain.
    await pool.execute(`UPDATE dsh_geeksend_sends SET applied=IF(status=?,applied,0),
      status=?,results=?,note=?,checked_at=UTC_TIMESTAMP(3),next_at=IF(? IN ('sending','uncertain'),next_at,NULL)
      WHERE team_id=? AND owner_id=? AND request_id=? AND status=?`,
      [status,status,JSON.stringify(outcome.results),note,status,...key])
    return true
  }

  async function poll(teamId,source) {
    await pool.execute(`UPDATE dsh_geeksend_sends SET status='uncertain',note='发送结果待核对，系统已暂停重发',next_at=NULL
      WHERE team_id=? AND source=? AND ((status='submitting' AND next_at<=UTC_TIMESTAMP(3)) OR
      (status='sending' AND created_at<TIMESTAMPADD(HOUR,-24,UTC_TIMESTAMP(3))))`,[teamId,source])
    if(!client)return
    const [due]=await pool.execute(
      "SELECT * FROM dsh_geeksend_sends WHERE team_id=? AND source=? AND status='sending' AND next_at<=UTC_TIMESTAMP(3) ORDER BY next_at LIMIT 3",
      [teamId,source])
    for(const row of due)if(!await queryResult(row))break
  }

  return {
    configured:!!client, listAccounts, account, bind, submit, load, poll, stopReason, marketingStops,
    async recent(owner,source) {
      const [rows]=await pool.execute(`SELECT * FROM dsh_geeksend_sends
        WHERE team_id=? AND owner_id=? AND source=? ORDER BY created_at DESC LIMIT 30`,
        [owner.teamId,owner.id,source])
      return rows.map(geeksendReceipt)
    },
    async marketingHistory(owner,configId,enrollmentId) {
      const [rows]=await pool.execute(`SELECT * FROM dsh_geeksend_sends WHERE team_id=? AND owner_id=? AND source='marketing'
        AND JSON_UNQUOTE(JSON_EXTRACT(context,'$.configId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(context,'$.enrollmentId'))=?
        ORDER BY created_at DESC, request_id DESC LIMIT 30`,[owner.teamId,owner.id,configId,enrollmentId])
      return rows.map(geeksendReceipt)
    },
    async hasUnresolvedMarketing(config) {
      const [[row]]=await pool.execute(`SELECT 1 FROM dsh_geeksend_sends
        WHERE team_id=? AND owner_id=? AND source='marketing' AND status='uncertain' AND task_id IS NOT NULL
        AND JSON_UNQUOTE(JSON_EXTRACT(context,'$.configId'))=? LIMIT 1`,[config.teamId,config.ownerId,config.id])
      return !!row
    },
    result,
    async refresh(owner,requestId,source,configId) {
      const row=await result(owner,requestId,source,configId)
      if(!row)return null
      if(geeksendReceipt(row).canRefresh && !client)throw problem(503,'请先配置 Geeksend API 凭据')
      await queryResult(row)
      return load(owner,requestId)
    },
    async unfinished(teamId,source) {
      const [rows]=await pool.execute(`SELECT * FROM dsh_geeksend_sends
        WHERE team_id=? AND source=? AND applied=0 AND status NOT IN ('submitting','sending') ORDER BY created_at LIMIT 50`,[teamId,source])
      return rows
    },
    async applied(row) {
      await pool.execute('UPDATE dsh_geeksend_sends SET applied=1 WHERE team_id=? AND owner_id=? AND request_id=? AND status=?',
        [row.team_id,row.owner_id,row.request_id,row.status])
    }
  }
}
