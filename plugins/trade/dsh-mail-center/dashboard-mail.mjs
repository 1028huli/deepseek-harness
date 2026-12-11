const normalize = value=>String(value || '').trim().toLowerCase()
const normalizeId = value=>normalize(value).replace(/^<|>$/g,'')

function recipients(value) {
  if (!value) return []
  try {
    const list = Array.isArray(value) ? value : JSON.parse(value)
    return Array.isArray(list) ? [...new Set(list.map(normalize).filter(Boolean))] : []
  } catch {
    return []
  }
}

export async function readDashboardMailbox(pool, owner, team, {since,end}, mailboxId) {
  const scope = mailboxId ? ' AND mailbox_id=?' : ''
  const mailboxParams = mailboxId ? [mailboxId] : []
  const senderScope = mailboxId ? ` AND sender_email=(SELECT email FROM sender_mailboxes
    WHERE id=? AND owner_id=? AND team_id=?)` : ''
  const last = new Date(end)
  const [incoming, outgoing, ledger] = await Promise.all([
    pool.execute(`SELECT id,mailbox_id AS mailboxId,message_id AS messageId,thread_key AS threadKey,
      from_address AS sender,subject,snippet,sent_at AS at FROM mail_center_messages
      WHERE owner_id=? AND team_id=? AND folder_kind='inbox' AND direction='inbound' AND sent_at<=?${scope}
      ORDER BY sent_at DESC,id DESC`,[owner,team,last,...mailboxParams]),
    pool.execute(`SELECT id,mailbox_id AS mailboxId,message_id AS messageId,thread_key AS threadKey,
      in_reply_to AS inReplyTo,to_addresses AS recipients,sent_at AS at FROM mail_center_messages
      WHERE owner_id=? AND team_id=? AND folder_kind='sent' AND direction='outbound' AND sent_at<=?${scope}`,
    [owner,team,last,...mailboxParams]),
    pool.execute(`SELECT id,message_id AS messageId,recipient,sent_at AS at FROM outbound_email_logs
      WHERE owner_id=? AND team_id=? AND sent_at BETWEEN ? AND ? AND COALESCE(dispatch_status,'sent')='sent'${senderScope}`,
    [owner,team,new Date(since),last,...(mailboxId ? [mailboxId,owner,team] : [])]),
  ])
  const sends = [...ledger[0]]
  const repliedTo = new Map(), repliedInThread = new Map()
  function record(map,mailbox,address,key,at) {
    if (!key) return
    const group = JSON.stringify([mailbox,address,key])
    if ((map.get(group) || 0)<at) map.set(group,at)
  }
  for (const mail of outgoing[0]) {
    const at = new Date(mail.at).getTime()
    const to = recipients(mail.recipients)
    for (const address of to) {
      record(repliedTo,mail.mailboxId,address,normalizeId(mail.inReplyTo),at)
      record(repliedInThread,mail.mailboxId,address,normalizeId(mail.threadKey),at)
    }
    if (at>=since) for (const recipient of to.length ? to : ['']) sends.push({...mail,recipient})
  }
  return {inbox:incoming[0],sends,repliedTo,repliedInThread}
}

export async function readDashboardMessage(pool, owner, team, mailboxId, id) {
  const [rows] = await pool.execute(`SELECT m.from_address AS sender,m.subject,m.sent_at AS at,
    COALESCE(NULLIF(m.body_text,''),m.snippet) AS content,m.message_id AS messageId,m.in_reply_to AS inReplyTo,
    s.email AS mailboxEmail,(s.enabled=1 AND s.smtp_host<>'' AND s.smtp_user<>'' AND s.smtp_password<>'') AS canReply
    FROM mail_center_messages m JOIN sender_mailboxes s
      ON s.id=m.mailbox_id AND s.owner_id=m.owner_id AND s.team_id=m.team_id
    WHERE m.id=? AND m.mailbox_id=? AND m.owner_id=? AND m.team_id=?
      AND m.folder_kind='inbox' AND m.direction='inbound'`,[id,mailboxId,owner,team])
  return rows[0] || null
}

/** Reads recent inbound messages only from the permitted mailbox and matched contacts. */
export async function readWritingReplies(pool,owner,team,mailboxId,addresses,repliedAt) {
  const timestamp = Date.parse(repliedAt)
  if (!addresses.length || !Number.isFinite(timestamp)) return []
  const scope = mailboxId ? ' AND mailbox_id=?' : ''
  const [rows] = await pool.query(`SELECT subject,LEFT(COALESCE(NULLIF(body_text,''),snippet),1500) AS content
    FROM mail_center_messages WHERE owner_id=? AND team_id=? AND direction='inbound' AND folder_kind='inbox'
    AND LOWER(from_address) IN (?) AND sent_at BETWEEN ? AND ?${scope} ORDER BY sent_at DESC,id DESC LIMIT 8`,
  [owner,team,addresses,new Date(timestamp-300_000),new Date(timestamp+300_000),...(mailboxId ? [mailboxId] : [])])
  return rows
}
