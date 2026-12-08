import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const runtime = fileURLToPath(new URL('./runtime/', import.meta.url))
const require = createRequire(new URL('./runtime/backend/package.json', import.meta.url))
const home = process.env.ACQUISITION_HOME
const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
Object.assign(process.env, config.env, { MAIL_CENTER_SYNC: 'false' })
process.env.DSH_TRADE_PRIVATE_DIR = join(home, 'private')
const key = process.env.ACQUISITION_GATE
delete process.env.ACQUISITION_GATE
const { app, startServer } = await import('./runtime/backend/src/server-core.ts')
const { signToken, publicUser } = await import('./runtime/backend/src/auth.ts')
const { getStore } = await import('./runtime/backend/src/store.ts')
const surface = require('express')()
surface.use((req, res, next) => {
  if (req.headers.host !== '127.0.0.1:' + config.env.PORT) return res.sendStatus(403)
  if (req.path.startsWith('/api/integrations/runner-agent/') && req.headers.authorization?.startsWith('Runner ')) return next()
  if (!req.path.startsWith('/api/') || req.headers['x-acquisition-gate'] !== key) return res.sendStatus(403)
  if (!['GET', 'HEAD'].includes(req.method) && /^\/api\/(?:development-email|outreach-[^/]+|sender-mailboxes|mail-center|outbound-emails|auto-flow\/complete-send)(?:\/|$)/.test(req.path)) {
    return res.status(410).json({ message: '请在邮件中心处理发信任务' })
  }
  const owner = getStore().users.find(u => u.id === config.owner && u.teamId === config.team && u.status === 'active')
  if (!owner) return res.sendStatus(503)
  delete req.headers.cookie
  req.headers.authorization = 'Bearer ' + signToken(publicUser(owner))
  next()
})
surface.use(app)
const {composeFirstLetter,checkRecipient} = await import('./first-letter-writer.mjs')
const {requireAuth} = await import('./runtime/backend/src/auth.ts')
app.post('/api/private-first-letter/:action',requireAuth,async (req,res,next)=>{
  try {
    const store=getStore()
    const user=store.users.find(r=>r.id===req.user.id && r.teamId===req.user.teamId)
    if (req.params.action==='write') return res.json(await composeFirstLetter(req.user,user,req.body))
    if (req.params.action==='check') return res.json(await checkRecipient(store,req.user,req.body))
    res.sendStatus(404)
  } catch (err) { next(err) }
})
const httpServer = createServer(surface)
app.listen = httpServer.listen.bind(httpServer)
for (const [file, register] of Object.entries({
  auth:'Auth', iam:'Iam', workspace:'Workspace', mail:'Mail', outreach:'Outreach', customers:'Customers',
  leads:'Leads', 'ai-engine':'AiEngine', system:'System', tools:'Tools', 'prospect-list':'ProspectList',
  prospecting:'Prospecting', 'lead-finder':'LeadFinder', organizations:'Organizations', agent:'Agent',
})) (await import('./runtime/backend/src/routes/' + file + '.ts'))['register' + register + 'Routes'](app)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  res.status(err.name === 'ZodError' ? 400 : err.status || 500).json({ message: err.message, code: err.code })
})
let runner, retry, stopping = false
app.on('local-runner:cancel', taskId => {
  if (runner?.connected) runner.send({ type: 'cancel-task', taskId }, () => {})
})
function startRunner() {
  runner = fork(join(runtime, 'goodjob-runner/dist/cli.js'), ['start'], {
    cwd: join(home,'workspace'), execArgv: [], stdio: ['ignore','inherit','inherit','ipc'],
    env: { HOME: process.env.HOME, PATH: process.env.PATH, GOODJOB_RUNNER_CONFIG: join(home,'runner.json'),
      GOODJOB_BROWSER_HEADLESS:config.browserHeadless === false ? '0' : '1', GOODJOB_BROWSER_MCP_PORT: String(config.browserPort), GOODJOB_BROWSER_CDP_PORT:String(config.debugPort),
      GOODJOB_BROWSER_DATA_DIR:join(home,'browser-profile'), GOODJOB_BROWSER_OUTPUT_DIR:join(home,'browser-output') },
  })
  runner.once('exit', () => { if (!stopping) retry = setTimeout(startRunner, 3000) })
}
function stopRunner() { stopping = true; clearTimeout(retry); runner?.kill() }
process.on('SIGTERM', stopRunner)
process.on('SIGINT', stopRunner)
process.on('disconnect', () => { stopRunner(); process.kill(process.pid,'SIGTERM') })
await Promise.all([once(httpServer, 'listening'), startServer({ enableOutreach: false })])
if(config.runnerEnabled!==false)startRunner()
process.send?.({ ready: true })
