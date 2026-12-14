import { ensureGeeksendMailboxes, saveGeeksendMailbox } from './geeksend-mailboxes.mjs'
import { express, z } from './runtime.mjs'
import { createHash } from 'node:crypto'

const key = z.string().regex(/^[a-f0-9]{64}$/)
const folders = ['sent', 'inbox', 'trash', 'junk', 'drafts', 'other']
const mailbox = z.object({
  key, email: z.string().email().max(200), label: z.string().max(120),
  fromName: z.string().max(120), syncEnabled: z.boolean(),
  syncIntervalMinutes: z.number().int().min(5).max(1440),
}).strict().refine(row => createHash('sha256').update(row.email.trim().toLowerCase()).digest('hex') === row.key)
const header = z.object({
  key, mailbox: key, folder: z.enum(folders), subject: z.string().max(500),
  fromAddress: z.string().max(200), fromName: z.string().max(200),
  sentAt: z.string().datetime().nullable(), hasAttachments: z.boolean(),
  readAt: z.string().datetime().nullable(),
  link: z.object({
    recipient:z.string().max(254),threadKey:key.nullable(),messageKey:key.nullable(),
    entityType:z.enum(['customer','lead','']),entityId:z.string().max(80),
  }).strict().optional(),
}).strict()
const batch = z.object({
  mailboxes: z.array(mailbox).max(30).default([]),
  headers: z.array(header).max(60).default([]),
  editBinding: z.boolean().default(false),
}).strict()
const listQuery = z.object({
  mailbox: key.optional(), folder: z.enum([...folders, 'all']).default('inbox'),
  direction:z.enum(['inbound']).optional(),
  q: z.string().max(200).default(''), limit: z.coerce.number().int().min(1).max(100).default(40),
  offset: z.coerce.number().int().min(0).max(100000).default(0), focus: key.optional(),
})
const handle = fn => (req,res,next) => fn(req,res).catch(next)
const scope = ({ actor }) => [actor.teamId, actor.id]
const mailboxFields = 'b.mailbox_key AS `key`,b.email,b.label,b.from_name AS fromName,b.sync_enabled AS syncEnabled,b.sync_minutes AS syncIntervalMinutes'
const headerFields = 'm.mail_key AS `key`,m.mailbox_key AS mailbox,m.folder,m.subject,m.from_address AS fromAddress,m.from_name AS fromName,m.sent_at AS sentAt,m.has_attachments AS hasAttachments,m.read_at AS readAt,(SELECT l.recipient FROM trade_mail_links l WHERE l.team_id=m.team_id AND l.owner_id=m.owner_id AND l.mail_key=m.mail_key) AS recipient'

/** Create company-scoped tables for bindings and incoming message headers. */
export async function ensureCompanyInboxSchema(pool) {
  await ensureGeeksendMailboxes(pool)
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_mail_links (
    team_id VARCHAR(64) NOT NULL,owner_id VARCHAR(64) NOT NULL,mail_key CHAR(64) NOT NULL,
    recipient VARCHAR(254) NOT NULL,thread_key CHAR(64),message_key CHAR(64),entity_type VARCHAR(16),entity_id VARCHAR(80),
    PRIMARY KEY (team_id,owner_id,mail_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_inbox_bindings (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, mailbox_key CHAR(64) NOT NULL,
    email VARCHAR(200) NOT NULL, label VARCHAR(120) NOT NULL, from_name VARCHAR(120) NOT NULL,
    sync_enabled BOOLEAN NOT NULL, sync_minutes INT NOT NULL, PRIMARY KEY (team_id,owner_id,mailbox_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_inbox_headers (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, mail_key CHAR(64) NOT NULL,
    mailbox_key CHAR(64) NOT NULL, folder VARCHAR(16) NOT NULL, subject VARCHAR(500) NOT NULL,
    from_address VARCHAR(200) NOT NULL, from_name VARCHAR(200) NOT NULL, sent_at DATETIME(3),
    has_attachments BOOLEAN NOT NULL, read_at DATETIME(3), PRIMARY KEY (team_id,owner_id,mail_key),
    KEY trade_inbox_folder (team_id,owner_id,folder,sent_at,mail_key),
    KEY trade_inbox_binding (team_id,owner_id,mailbox_key,folder,sent_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
}

/** Serve inbox metadata below the authenticated desktop sync router. */
export function companyInboxRoutes(pool,providerFor) {
  const router = express.Router()
  router.post('/geeksend',handle(async(req,res)=>{
    const {actor,desktopPermissions}=res.locals
    if(!desktopPermissions.permissions['communication.send']?.length)
      return res.status(403).json({message:'当前账号无权同步即刻达发件邮箱'})
    res.setHeader('Cache-Control','no-store')
    const result=await saveGeeksendMailbox(pool,providerFor(actor),actor,req.body)
    res.json(result)
  }))
  router.post('/import',handle(async (req,res) => {
    const data = batch.parse(req.body)
    const owner = scope(res.locals)
    const db = await pool.getConnection()
    try {
      await db.beginTransaction()
      for (const row of data.mailboxes) {
        const update = data.editBinding
          ? 'label=VALUES(label),from_name=VALUES(from_name),sync_enabled=VALUES(sync_enabled),sync_minutes=VALUES(sync_minutes)'
          : 'mailbox_key=VALUES(mailbox_key)'
        await db.execute(`INSERT INTO trade_inbox_bindings VALUES (?,?,?,?,?,?,?,?)
          ON DUPLICATE KEY UPDATE ${update}`,
        [...owner,row.key,row.email,row.label,row.fromName,row.syncEnabled,row.syncIntervalMinutes])
      }
      for (const row of data.headers) {
        await db.execute(`INSERT INTO trade_inbox_headers
          SELECT team_id,owner_id,?,mailbox_key,?,?,?,?,?,?,? FROM trade_inbox_bindings
          WHERE team_id=? AND owner_id=? AND mailbox_key=?
          ON DUPLICATE KEY UPDATE folder=VALUES(folder),subject=VALUES(subject),from_address=VALUES(from_address),
            from_name=VALUES(from_name),sent_at=VALUES(sent_at),has_attachments=VALUES(has_attachments)`,
        [row.key,row.folder,row.subject,row.fromAddress,row.fromName,row.sentAt && new Date(row.sentAt),
          row.hasAttachments,row.readAt && new Date(row.readAt),...owner,row.mailbox])
        if (row.link) {
          const link=row.link
          await db.execute(`INSERT INTO trade_mail_links VALUES (?,?,?,?,?,?,?,?)
            ON DUPLICATE KEY UPDATE recipient=VALUES(recipient),thread_key=VALUES(thread_key),
              message_key=VALUES(message_key),entity_type=VALUES(entity_type),entity_id=VALUES(entity_id)`,
          [...owner,row.key,link.recipient,link.threadKey,link.messageKey,link.entityType,link.entityId])
        }
      }
      await db.commit()
    } catch (error) {
      await db.rollback()
      throw error
    } finally {
      db.release()
    }
    res.json({ok:true})
  }))
  router.get('/bindings',handle(async (_req,res) => {
    const [accounts] = await pool.execute(`SELECT ${mailboxFields},COUNT(m.mail_key) AS totalMessages,
      COUNT(IF(m.folder='inbox' AND m.read_at IS NULL,1,NULL)) AS unreadMessages,MAX(m.sent_at) AS lastMessageAt
      FROM trade_inbox_bindings b LEFT JOIN trade_inbox_headers m USING(team_id,owner_id,mailbox_key)
      WHERE b.team_id=? AND b.owner_id=? GROUP BY b.team_id,b.owner_id,b.mailbox_key ORDER BY b.email`,scope(res.locals))
    const [states]=await pool.execute(`SELECT mailbox_key,status FROM trade_geeksend_mailboxes
      WHERE team_id=? AND owner_id=?`,scope(res.locals))
    const statuses=new Map(states.map(row=>[row.mailbox_key,row.status]))
    res.json({accounts:accounts.map(box=>({...box,geeksendStatus:statuses.get(box.key) || 'unlinked'}))})
  }))
  router.get('/folders',handle(async (req,res) => {
    const {mailbox: box} = listQuery.parse(req.query)
    const owner = scope(res.locals)
    const [counts] = await pool.execute(`SELECT folder AS kind,COUNT(*) AS total,
      COUNT(IF(folder<>'sent' AND read_at IS NULL,1,NULL)) AS unread FROM trade_inbox_headers
      WHERE team_id=? AND owner_id=? ${box ? 'AND mailbox_key=?' : ''} GROUP BY folder`,box ? [...owner,box] : owner)
    res.json({folders:counts})
  }))
  router.get('/messages',handle(async (req,res) => {
    const filters = listQuery.parse(req.query)
    const owner = scope(res.locals)
    const clauses = ['m.team_id=?','m.owner_id=?']
    const params = [...owner]
    if (filters.mailbox) { clauses.push('m.mailbox_key=?'); params.push(filters.mailbox) }
    if (filters.folder !== 'all') { clauses.push('m.folder=?'); params.push(filters.folder) }
    if (filters.direction==='inbound') clauses.push("m.folder<>'sent'")
    if (filters.q) {
      clauses.push('(m.subject LIKE ? OR m.from_name LIKE ? OR m.from_address LIKE ?)')
      const pattern = '%' + filters.q.replace(/[\\%_]/g, value => '\\'+value) + '%'
      params.push(pattern,pattern,pattern)
    }
    const where = clauses.join(' AND ')
    const [[messages],[[{total}]]] = await Promise.all([
      pool.execute(`SELECT ${headerFields} FROM trade_inbox_headers m WHERE ${where}
        ORDER BY m.sent_at DESC,m.mail_key DESC LIMIT ${filters.limit} OFFSET ${filters.offset}`,params),
      pool.execute(`SELECT COUNT(*) AS total FROM trade_inbox_headers m WHERE ${where}`,params),
    ])
    if (filters.focus && !messages.some(row=>row.key===filters.focus)) {
      const [[focused]] = await pool.execute(`SELECT ${headerFields} FROM trade_inbox_headers m
        WHERE m.team_id=? AND m.owner_id=? AND m.mail_key=?`,[...owner,filters.focus])
      if (focused) messages.unshift(focused)
    }
    res.json({messages,total})
  }))
  router.get('/messages/:id',handle(async (req,res) => {
    const [[message]] = await pool.execute(`SELECT ${headerFields} FROM trade_inbox_headers m
      WHERE m.team_id=? AND m.owner_id=? AND m.mail_key=?`,[...scope(res.locals),key.parse(req.params.id)])
    if (!message) return res.status(404).json({message:'邮件不存在或无权查看'})
    res.json({message})
  }))
  router.post('/messages/:id/read',handle(async (req,res) => {
    const {read} = z.object({read:z.boolean()}).strict().parse(req.body)
    const [result] = await pool.execute(`UPDATE trade_inbox_headers SET read_at=${read ? 'UTC_TIMESTAMP(3)' : 'NULL'}
      WHERE team_id=? AND owner_id=? AND mail_key=?`,[...scope(res.locals),key.parse(req.params.id)])
    if (!result.affectedRows) return res.status(404).json({message:'邮件不存在或无权修改'})
    res.json({ok:true})
  }))
  return router
}
