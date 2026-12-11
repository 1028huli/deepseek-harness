import { ensureArkSchema } from './ark-keys.mjs'
import { ensureModelSchema } from './models.mjs'
import { ensureBusinessSchema } from './business-schema.mjs'
import { ensureKnowledgeSchema } from './knowledge.mjs'
// Initialize an empty MySQL database, or resume initialization of this installation.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { createPool, ensureIamFoundationSchema, hashPassword } from './runtime.mjs'

const home = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'trade-admin')
const uri = process.env.TRADE_ADMIN_DATABASE_URL
if (!uri) throw Error('Set TRADE_ADMIN_DATABASE_URL to a dedicated empty MySQL database')
await mkdir(home, { recursive: true, mode: 0o700 })
const pool = createPool(uri)
const configFile = join(home, 'database.json')
const loginFile = join(home, 'platform-login.txt')

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

try {
  const connection = await pool.getConnection()
  try {
    const [[lock]] = await connection.query(
      "SELECT GET_LOCK(SHA2(CONCAT('trade-admin:',DATABASE()),256),15) AS acquired",
    )
    if (lock.acquired !== 1) throw Error('Another administrator is initializing this database')
    const config = await readOptional(configFile)
    if (config && JSON.parse(config).uri !== uri)
      throw Error('This DSH_HOME already uses another database')
    const [tables] = await connection.query('SHOW TABLES')
    if (!config && tables.length) throw Error('Initialization requires an empty database')
    if (!config)
      await writeFile(configFile, JSON.stringify({ uri }) + '\n', { mode: 0o600, flag: 'wx' })
    const initialized = tables.some((row) => Object.values(row).includes('trade_web_sessions'))
    if (!initialized) {
      const schema = await readFile(
        new URL('../runtime/backend/schema.mysql.sql', import.meta.url),
        'utf8',
      )
      for (const name of ['users', 'company_profiles']) {
        const statement = schema.match(new RegExp('CREATE TABLE ' + name + ' \\([\\s\\S]*?;'))[0]
        await connection.query(statement.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
      }
      let credentials = await readOptional(loginFile)
      if (!credentials) {
        const email = process.env.TRADE_ADMIN_EMAIL || 'platform@trade.local'
        credentials = [email, randomBytes(24).toString('base64url'), ''].join('\n')
        await writeFile(loginFile, credentials, { mode: 0o600, flag: 'wx' })
      }
      const [email, password] = credentials.trim().split('\n')
      const [[owner]] = await connection.execute('SELECT id FROM users WHERE email=?', [email])
      if (!owner)
        await connection.execute(
          "INSERT INTO users (id,name,email,password_hash,role,team_id) VALUES (?, '平台管理员', ?, ?, 'super_admin', 'all')",
          [randomUUID(), email, await hashPassword(password)],
        )
      await ensureIamFoundationSchema(pool)
      await connection.query(`CREATE TABLE trade_web_sessions (
        digest BINARY(32) PRIMARY KEY, user_id VARCHAR(64) NOT NULL, auth_version INT NOT NULL,
        expires_at DATETIME NOT NULL, INDEX(expires_at), FOREIGN KEY(user_id) REFERENCES users(id)
      ) ENGINE=InnoDB`)
    }
    await ensureBusinessSchema(connection)
    await ensureKnowledgeSchema(connection)
    const keyFile = join(home, 'model-key')
    if (!(await readOptional(keyFile))) {
      for (const table of ['trade_web_models', 'trade_ark_keys']) {
        const [[{ present }]] = await connection.execute(`SELECT EXISTS(
          SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?
        ) AS present`, [table])
        if (present) {
          const [[existing]] = await connection.query('SELECT 1 FROM ' + table + ' LIMIT 1')
          if (existing) throw Error('Restore the model-key file before using existing encrypted credentials')
        }
      }
      await writeFile(keyFile, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' })
    }
    await ensureModelSchema(connection)
    await ensureArkSchema(connection)
    console.log('管理后台已初始化，初始登录信息保存在 ' + loginFile)
  } finally {
    connection.destroy()
  }
} finally {
  await pool.end()
}
