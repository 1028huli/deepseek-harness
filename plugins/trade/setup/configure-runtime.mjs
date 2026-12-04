// Run within the plugin's installed tsx loader with its private environment.
import { randomUUID } from 'node:crypto'
import { readFileSync, existsSync, writeFileSync, linkSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { hostname, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [runtime, home, kind] = process.argv.slice(2)
const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
Object.assign(process.env, config.env)
process.env.DSH_TRADE_PRIVATE_DIR = join(home, 'private')
const load = relative => import(pathToFileURL(resolve(runtime, relative)).href)
const { migrateMysqlSchema } = await load('backend/src/mysql-store.ts')
await migrateMysqlSchema({ releaseId: 'dsh-trade-plugins-v1' })
const { readWebsiteLeadIngressSettings, writeWebsiteLeadIngressSettings } = await load('backend/src/website-lead-ingress-settings.ts')
if (!readWebsiteLeadIngressSettings().enabled) {
  writeWebsiteLeadIngressSettings({
    enabled: true, ownerId: config.owner,
    current: { id: 'local', secret: config.env.GOODJOB_WEBSITE_LEADS_SECRET }, previous: null,
  })
}

const file = join(home, 'runner.json')
if (kind === 'acquisition' && !existsSync(file)) {
  const require = createRequire(join(runtime, 'backend/package.json'))
  const pool = require('mysql2/promise').createPool(config.env.DATABASE_URL)
  try {
    const { LocalRunnerService } = await load('backend/src/integrations/local-runner-service.ts')
    const { MysqlLocalRunnerRepository } = await load('backend/src/integrations/local-runner-repository.ts')
    const service = new LocalRunnerService(new MysqlLocalRunnerRepository(pool))
    const displayName = '本机获客执行器'
    const { pairingCode } = await service.createPairing({ id: config.owner, teamId: config.team }, displayName)
    const workspaces = [join(home, 'workspace')]
    const { runner, token } = await service.pair({
      code: pairingCode, displayName, hostname: hostname(), platform: platform(), runnerVersion: '0.1.0',
      capabilities: [], codexVersion: '', workbuddyVersion: '', workspaces,
    })
    const temporary = file + '.' + randomUUID()
    writeFileSync(temporary, JSON.stringify({ serverUrl: config.env.CRM_BASE_URL, runnerId: runner.id, token,
      workspaces, displayName, createdAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' })
    try { linkSync(temporary, file) } finally { unlinkSync(temporary) }
  } finally {
    await pool.end()
  }
}
