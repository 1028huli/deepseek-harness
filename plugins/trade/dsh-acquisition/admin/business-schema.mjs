import { readFile } from 'node:fs/promises'
import { ensureDirectorySchema } from './runtime.mjs'

/** Adds the CRM tables to an existing company administration database. */
export async function ensureBusinessSchema(db) {
  const schema = await readFile(
    new URL('../runtime/backend/schema.mysql.sql', import.meta.url),
    'utf8',
  )
  const customers = schema.match(/CREATE TABLE customers \([\s\S]*?;/)[0]
  await db.query(customers.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  await ensureDirectorySchema(db)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_web_acquisition_runs (
    id CHAR(36) PRIMARY KEY, team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    target VARCHAR(500) NOT NULL, mode ENUM('keyword','website') NOT NULL,
    status ENUM('running','completed','failed') NOT NULL, result JSON NULL,
    created_at DATETIME(3) NOT NULL, finished_at DATETIME(3) NULL,
    INDEX by_owner(team_id,owner_id,created_at)
  ) ENGINE=InnoDB`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_web_customer_domains (
    team_id VARCHAR(64) NOT NULL, domain VARCHAR(253) NOT NULL, customer_id VARCHAR(64) NOT NULL,
    PRIMARY KEY(team_id,domain), FOREIGN KEY(customer_id) REFERENCES customers(id)
  ) ENGINE=InnoDB`)
  const [collations] = await db.query(`SELECT TABLE_NAME AS name,TABLE_COLLATION AS collation
    FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
    AND TABLE_NAME IN ('users','customers','acquisition_company_directory','trade_web_acquisition_runs')`)
  const accountCollation = collations.find((row) => row.name === 'users')?.collation
  if (!/^utf8mb4_[a-z0-9_]+$/.test(accountCollation || ''))
    throw Error('The company administration database must use utf8mb4')
  for (const table of ['acquisition_company_directory', 'trade_web_acquisition_runs']) {
    if (collations.find((row) => row.name === table)?.collation !== accountCollation)
      await db.query(
        `ALTER TABLE ${table} CONVERT TO CHARACTER SET utf8mb4 COLLATE ${accountCollation}`,
      )
  }
}
