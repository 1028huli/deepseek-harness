// One-time import into an empty mail database. Both snapshots are checked before commit.
import { parseEnv, isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const config = JSON.parse(readFileSync(join(homedir(),'.dsh/mail-center/service/config.json'),'utf8'))
const sourceEnv = parseEnv(readFileSync(process.argv[2],'utf8'))
const require = createRequire(new URL('./runtime/backend/package.json',import.meta.url))
const mysql = require('mysql2/promise')
const { encryptMailCredential, decryptMailCredential } = await import(new URL('./runtime/backend/src/credential-security.ts',import.meta.url))
const connection = uri => mysql.createConnection({uri, dateStrings:true})
const from = await connection(sourceEnv.DATABASE_URL)
const to = await connection(config.env.DATABASE_URL)
const credentials = { smtp_password: 'smtp', imap_password: 'imap', dkim_private_key: 'dkim' }
let verified = 0
function rekey(row) {
  const updated = { ...row }
  for (const [column,kind] of Object.entries(credentials)) {
    if (!row[column]) continue
    const context = {id:row.id,teamId:row.team_id,kind}
    process.env.PROVIDER_CREDENTIAL_KEY = sourceEnv.PROVIDER_CREDENTIAL_KEY
    const clear = decryptMailCredential(context,row[column])
    process.env.PROVIDER_CREDENTIAL_KEY = config.env.PROVIDER_CREDENTIAL_KEY
    updated[column] = encryptMailCredential(context,clear)
    if (decryptMailCredential(context,updated[column]) !== clear) throw Error('Credential verification failed')
    verified++
  }
  return updated
}
try {
  const [[{db}]] = await to.query('SELECT DATABASE() AS db')
  if (db !== 'dsh_mail_center') throw Error('Unexpected target')
  await from.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
  await to.beginTransaction()
  for (const table of ['sender_mailboxes','mail_center_messages','outbound_email_logs']) {
    const [[{n}]] = await to.query('SELECT COUNT(*) AS n FROM ??',[table])
    if (n) throw Error('Target already contains mail')
    const [rows] = await from.query('SELECT * FROM ?? ORDER BY id',[table])
    const expected = []
    for (const row of rows) {
      const copy = table === 'sender_mailboxes' ? rekey(row) : row
      await to.query('INSERT INTO ?? SET ?', [table,copy])
      expected.push(copy)
    }
    const [actual] = await to.query('SELECT * FROM ?? ORDER BY id',[table])
    if (!isDeepStrictEqual(actual,expected)) throw Error('Row verification failed: '+table)
    console.log(table, rows.length)
  }
  const columns = 'outbound_email email_sender_name email_signature smtp_host smtp_port smtp_secure smtp_user smtp_password imap_host imap_port imap_secure imap_user imap_password inbound_sync_enabled last_inbound_sync_at last_inbound_sync_status last_inbound_sync_error last_inbound_uid inbound_uid_validity last_development_email_at last_development_email_to last_development_email_subject dkim_domain dkim_selector dkim_private_key'.split(' ')
  const [users] = await from.query("SELECT id,team_id,?? FROM users WHERE outbound_email<>'' OR smtp_password<>'' OR imap_password<>''",[columns])
  for (const user of users) {
    const {id,team_id,...settings} = rekey(user)
    const [r] = await to.query('UPDATE users SET ? WHERE id=? AND team_id=?',[settings,id,team_id])
    if (r.affectedRows !== 1) throw Error('Missing matching owner')
    const [[saved]] = await to.query('SELECT ?? FROM users WHERE id=?',[columns,id])
    if (!isDeepStrictEqual(saved,settings)) throw Error('Personal mailbox verification failed')
  }
  await to.commit()
  console.log('Verified mailbox profiles:',users.length,'encrypted credentials:',verified)
} catch(err) {
  await to.rollback()
  console.error(err.code || err.message.split(':')[0])
  process.exitCode=1
} finally { await from.end(); await to.end() }
