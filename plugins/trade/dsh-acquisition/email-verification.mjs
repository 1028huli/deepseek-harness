const base = 'https://open.geeksend.com'
const intervalMs = 10_000
const batchSize = 10

export function emailAddresses(...values) {
  const matches = values.flat(Infinity).map(value => String(value || '')).join(' ')
    .match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi) || []
  return [...new Set(matches.map(email => email.toLowerCase()).filter(email => email.length <= 254))]
}

export function geeksendCredentials(env, inherited = {}) {
  const clientId = (env.GEEKSEND_CLIENT_ID || inherited.GEEKSEND_CLIENT_ID || '').trim()
  const clientSecret = (env.GEEKSEND_CLIENT_SECRET || inherited.GEEKSEND_CLIENT_SECRET || '').trim()
  return clientId && clientSecret ? {clientId, clientSecret} : null
}

class GeeksendError extends Error {
  constructor(message, {rejected = false, waitSeconds = 60} = {}) {
    super(message)
    this.rejected = rejected
    this.waitSeconds = waitSeconds
  }
}

export function geeksendClient({clientId, clientSecret}, request = fetch) {
  let token, expiresAt = 0
  async function post(path, body, headers, authorizing = false) {
    let response
    try {
      response = await request(base + path, {
        method:'POST', headers, body, redirect:'error', signal:AbortSignal.timeout(15_000)
      })
    } catch {
      throw new GeeksendError('Geeksend 请求超时或连接失败', {rejected:authorizing})
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('Retry-After'))
      const options = {rejected:authorizing || (response.status >= 400 && response.status < 500),
        waitSeconds: Math.max(60, retryAfter || 0)}
      const message = {
        401:'Geeksend 鉴权失败', 403:'Geeksend 接口权限不足', 429:'Geeksend 达到请求频率限制'
      }[response.status] || 'Geeksend 接口暂时不可用'
      throw Object.assign(new GeeksendError(message, options), {httpStatus:response.status})
    }
    try { return await response.json() }
    catch { throw new GeeksendError('Geeksend 返回格式异常', {rejected:authorizing}) }
  }
  async function authorization() {
    if (!token || Date.now() >= expiresAt) {
      const form = new URLSearchParams({grant_type:'client_credentials',client_id:clientId,client_secret:clientSecret})
      const data = (await post('/oauth/access_token', form, {}, true))?.data
      const lifetime = Number(data?.expires_in ?? data?.expire_in)
      if (typeof data?.access_token !== 'string' || !data.access_token || !(lifetime > 0)) {
        throw new GeeksendError('无法取得 Geeksend 访问令牌，请检查凭据', {rejected:true,waitSeconds:300})
      }
      token = data.access_token
      expiresAt = Date.now() + lifetime * 1000 - Math.min(30_000, lifetime * 500)
    }
    return 'Bearer ' + token
  }
  async function call(path, payload, form = false) {
    const body = form ? new URLSearchParams(Object.entries(payload).flatMap(([key,value]) =>
      (Array.isArray(value) ? value : [value]).map(item=>[key,String(item)]))) : JSON.stringify(payload)
    const send = async () => post(path, body, {
      Authorization:await authorization(),
      'Content-Type':form ? 'application/x-www-form-urlencoded' : 'application/json'
    })
    try { return await send() }
    catch (error) {
      if (error.httpStatus !== 401) throw error
      token = undefined
      return send()
    }
  }
  return {
    bindMailbox(settings) { return call('/mailbox/create',settings,true) },
    mailboxes(email,page=1) { return call('/mailbox/query',{page,limit:10,query:email},true) },
    modifyMailbox(id,settings) { return call('/mailbox/modify',{...settings,id},true) },
    checkMailbox(id) { return call('/mailbox/check',{id},true) },
    sendMail(message) { return call('/send/email',message,true) },
    sendResult(taskId) { return call('/send/result',{task_id:taskId},true) },
    async submit(emails) {
      if (!emails.length || emails.length > batchSize) throw new RangeError('每个验证任务需要 1 至 10 个邮箱')
      const result = await call('/verify/add_emails_to_verification', {emails})
      if (result?.success === false && !result.request_id) {
        throw new GeeksendError('Geeksend 未接受任务，请检查账户积分和接口权限', {rejected:true,waitSeconds:300})
      }
      if (result?.success !== true || typeof result.request_id !== 'string' || !result.request_id || result.request_id.length > 128) {
        throw new GeeksendError('Geeksend 未返回可用的任务编号')
      }
      return result.request_id
    },
    async results(requestId) {
      const result = await call('/verify/get_emails_verification_status', {request_id:requestId})
      if (result?.success !== true || !Array.isArray(result.results)) {
        throw new GeeksendError('Geeksend 暂未返回可用的验证结果')
      }
      return result.results
    }
  }
}

export function completedVerificationResults(results) {
  const byEmail = new Map()
  for (const item of results) {
    const email = typeof item?.data?.email === 'string' ? item.data.email.trim().toLowerCase() : ''
    if (!email || item.status?.identifier !== 'complete') continue
    const status = item.data.sendStatus
    byEmail.set(email, ['valid','invalid','unknown'].includes(status) ? status : 'unknown')
  }
  return byEmail
}

export const emailVerificationMessages = {
  unconfigured:'待配置 Geeksend',
  queued:'等待邮箱验证',
  submitting:'正在提交验证',
  checking:'Geeksend 验证中',
  valid:'邮箱有效',
  invalid:'邮箱无效',
  unknown:'邮箱无法确认',
  error:'邮箱验证异常'
}

export async function emailVerificationRecords(pool, teamId) {
  const [rows] = await pool.execute(
    `SELECT email,
      CASE WHEN status IN ('valid','invalid','unknown') AND next_at<=UTC_TIMESTAMP(3) THEN 'queued' ELSE status END AS status,
      checked_at, note FROM dsh_email_verification WHERE team_id=?`, [teamId]
  )
  return new Map(rows.map(row => [row.email, row]))
}

let workerPool, workerClient, workerTeam

export async function recipientVerification(teamId,email) {
  let status = 'unconfigured', note = ''
  if (workerPool && teamId === workerTeam) {
    const [[row]] = await workerPool.execute(
      'SELECT status, note, next_at>UTC_TIMESTAMP(3) AS fresh FROM dsh_email_verification WHERE team_id=? AND email=?',
      [teamId,email.trim().toLowerCase()]
    )
    if (row?.fresh && ['valid','invalid','unknown'].includes(row.status)) status = row.status
    else if (workerClient) status = row && !['valid','invalid','unknown'].includes(row.status) ? row.status : 'queued'
    if (status === row?.status) note = row.note
  }
  return {status,message:note || emailVerificationMessages[status]}
}

export function startEmailVerification(pool, teamId, client) {
  workerPool = pool
  workerTeam = teamId
  workerClient = client
  if (!client) return () => {}
  let running = false
  let cooldownUntil = 0

  async function tick() {
    if (running || Date.now() < cooldownUntil) return
    running = true
    let connection, locked = false
    try {
      connection = await pool.getConnection()
      const [[result]] = await connection.execute(
        "SELECT GET_LOCK(CONCAT('dsh_geeksend_', LEFT(SHA2(CONCAT(DATABASE(), ?), 256), 40)), 0) AS acquired", [teamId]
      )
      locked = result.acquired === 1
      if (!locked) return
      const addresses = await discoverEmails(connection,teamId)
      await discoverVerificationJobs(connection,teamId,addresses)
      await connection.execute(`UPDATE dsh_email_verification SET status='error', next_at=NULL,
        note='提交结果待核对，未重复创建验证任务'
        WHERE team_id=? AND status='submitting' AND next_at<=UTC_TIMESTAMP(3)`, [teamId])
      await pollVerification(connection,teamId,client)
      await submitVerification(connection,teamId,client,addresses)
    } catch (error) {
      if (error instanceof GeeksendError) cooldownUntil = Date.now() + error.waitSeconds * 1000
      else console.warn('[geeksend] verification worker:',error.code || error.name)
    } finally {
      if (connection && locked) {
        try {
          await connection.execute("SELECT RELEASE_LOCK(CONCAT('dsh_geeksend_', LEFT(SHA2(CONCAT(DATABASE(), ?), 256), 40)))", [teamId])
        } catch { connection.destroy(); connection = undefined }
      }
      connection?.release()
      running = false
    }
  }

  const timer = setInterval(() => void tick(),intervalMs)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}

function contactEmails(contacts) {
  return Array.isArray(contacts) ? contacts.map(person => person?.emails || []) : []
}

async function discoverEmails(connection, teamId) {
  const [candidates] = await connection.execute(
    `SELECT c.contact_info, c.extracted_contacts_json, c.last_development_email_to,l.email FROM website_opportunities c
     LEFT JOIN leads l ON l.team_id=c.team_id AND l.id=c.lead_id WHERE c.team_id=?`, [teamId]
  )
  const [customers] = await connection.execute(
    'SELECT email, document_contact, acquisition_contacts_json FROM customers WHERE team_id=?', [teamId]
  )
  const addresses = new Set()
  for (const row of candidates) {
    for (const email of emailAddresses(row.contact_info,row.email,row.last_development_email_to,contactEmails(row.extracted_contacts_json))) addresses.add(email)
  }
  for (const row of customers) {
    for (const email of emailAddresses(row.email,row.document_contact,contactEmails(row.acquisition_contacts_json))) addresses.add(email)
  }
  return addresses
}

async function discoverVerificationJobs(connection,teamId,addresses) {
  const [known] = await connection.execute(
    `SELECT email FROM dsh_email_verification WHERE team_id=?
      AND (status NOT IN ('valid','invalid','unknown') OR next_at>UTC_TIMESTAMP(3))`, [teamId]
  )
  const knownEmails = new Set(known.map(row=>row.email))
  const missing = [...addresses].filter(email=>!knownEmails.has(email))
  for (let offset=0; offset<missing.length; offset+=200) {
    const batch = missing.slice(offset,offset+200)
    await connection.execute(`INSERT INTO dsh_email_verification (team_id,email,status,next_at)
      VALUES ${batch.map(()=>"(?,?,'queued',UTC_TIMESTAMP(3))").join(',')}
      ON DUPLICATE KEY UPDATE status=IF(status IN ('valid','invalid','unknown')
        AND next_at<=UTC_TIMESTAMP(3),'queued',status)`,batch.flatMap(email=>[teamId,email]))
  }
}

async function submitVerification(connection,teamId,client,addresses) {
  const [queued] = await connection.execute(
    `SELECT email FROM dsh_email_verification WHERE team_id=? AND status='queued'
      AND next_at<=UTC_TIMESTAMP(3) ORDER BY next_at, email`, [teamId]
  )
  const emails = queued.map(row=>row.email).filter(email=>addresses.has(email)).slice(0,batchSize)
  if (!emails.length) return
  const recipientSet = `team_id=? AND email IN (${emails.map(()=>'?').join(',')})`
  const recipients = [teamId,...emails]
  await connection.execute(`UPDATE dsh_email_verification SET status='submitting', request_id=NULL,
    note='', started_at=UTC_TIMESTAMP(3), next_at=TIMESTAMPADD(MINUTE,2,UTC_TIMESTAMP(3))
    WHERE ${recipientSet}`, recipients)
  let requestId
  try { requestId = await client.submit(emails) }
  catch (error) {
    if (!(error instanceof GeeksendError)) throw error
    if (error.rejected) {
      await connection.execute(`UPDATE dsh_email_verification SET status='queued', note=?,
        next_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)) WHERE ${recipientSet}`, [error.message,error.waitSeconds,...recipients])
    } else {
      await connection.execute(`UPDATE dsh_email_verification SET status='error', next_at=NULL,
        note='提交结果待核对，未重复创建验证任务' WHERE ${recipientSet}`, recipients)
    }
    throw error
  }
  await connection.execute(`UPDATE dsh_email_verification SET status='checking', request_id=?,
    next_at=TIMESTAMPADD(SECOND,10,UTC_TIMESTAMP(3)) WHERE ${recipientSet}`, [requestId,...recipients])
}

async function pollVerification(connection,teamId,client) {
  // 未返回邮箱的 not_verified 条目不能可靠地匹配到批次里某个地址。
  await connection.execute(`UPDATE dsh_email_verification SET status='unknown', note='Geeksend 未在 24 小时内返回结果',
    checked_at=UTC_TIMESTAMP(3), next_at=TIMESTAMPADD(DAY,30,UTC_TIMESTAMP(3))
    WHERE team_id=? AND status='checking' AND started_at<TIMESTAMPADD(HOUR,-24,UTC_TIMESTAMP(3))`, [teamId])
  const [jobs] = await connection.execute(`SELECT request_id FROM dsh_email_verification
    WHERE team_id=? AND status='checking' AND next_at<=UTC_TIMESTAMP(3)
    GROUP BY request_id ORDER BY MIN(next_at) LIMIT 4`, [teamId])
  for (const job of jobs) await pollBatch(connection,teamId,client,job.request_id)
}

async function pollBatch(connection,teamId,client,requestId) {
  const batch = [teamId,requestId]
  let results
  try { results = completedVerificationResults(await client.results(requestId)) }
  catch (error) {
    if (!(error instanceof GeeksendError)) throw error
    await connection.execute(`UPDATE dsh_email_verification SET note=?,
      next_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)) WHERE team_id=? AND request_id=? AND status='checking'`,
      [error.message,error.waitSeconds,...batch])
    throw error
  }
  for (const [email,status] of results) {
    await connection.execute(`UPDATE dsh_email_verification SET status=?, checked_at=UTC_TIMESTAMP(3),
      next_at=TIMESTAMPADD(DAY,30,UTC_TIMESTAMP(3)), note=''
      WHERE team_id=? AND request_id=? AND email=? AND status='checking'`, [status,...batch,email])
  }
  await connection.execute(`UPDATE dsh_email_verification SET note='', next_at=TIMESTAMPADD(SECOND,30,UTC_TIMESTAMP(3))
    WHERE team_id=? AND request_id=? AND status='checking'`, batch)
}
