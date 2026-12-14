import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import { geeksendClient, geeksendCredentials, startEmailVerification } from './email-verification.mjs'
import { configureGeeksendSending } from './geeksend-sending.mjs'
import { readMailCenterReplies } from './public-replies.mjs'
import { readPipeline } from './pipeline.mjs'
import { buildWorkbenchSummary } from './workbench-summary.mjs'
import { installAssistantRunnerChannel } from './assistant-runner-channel.mjs'
import { createLetterQueue, letterSource } from './letter-queue.mjs'
import { desktopSettings } from './desktop-settings.mjs'

const runtime = fileURLToPath(new URL('./runtime/', import.meta.url))
const require = createRequire(new URL('./runtime/backend/package.json', import.meta.url))
const home = process.env.ACQUISITION_HOME
const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
const company=desktopSettings(join(home,'../..'))
const verificationCredentials = company ? null : geeksendCredentials(config.env,process.env)
Object.assign(process.env, config.env, { MAIL_CENTER_SYNC: 'false' })
delete process.env.GEEKSEND_CLIENT_ID
delete process.env.GEEKSEND_CLIENT_SECRET
process.env.DSH_TRADE_PRIVATE_DIR = join(home, 'private')
const key = process.env.ACQUISITION_GATE
delete process.env.ACQUISITION_GATE
const { app, startServer, asyncRoute,engineJobRepositoryOrNull } = await import('./runtime/backend/src/server-core.ts')
const { signToken, publicUser, requireAuth } = await import('./runtime/backend/src/auth.ts')
const { getStore } = await import('./runtime/backend/src/store.ts')
const { getLocalRunnerService } = await import('./runtime/backend/src/integrations/integration-runtime.ts')
const express = require('express')
const surface = express()
surface.use((req, res, next) => {
  if (req.headers.host !== '127.0.0.1:' + config.env.PORT) return res.sendStatus(403)
  if (req.path.startsWith('/api/integrations/runner-agent/') && req.headers.authorization?.startsWith('Runner ')) return next()
  if (!req.path.startsWith('/api/') || req.headers['x-acquisition-gate'] !== key) return res.sendStatus(403)
  const owner = getStore().users.find(u => u.id === config.owner && u.teamId === config.team && u.status === 'active')
  if (!owner) return res.sendStatus(503)
  delete req.headers.cookie
  req.headers.authorization = 'Bearer ' + signToken(publicUser(owner))
  next()
})
installAssistantRunnerChannel(surface,{json:express.json,getRunnerService:getLocalRunnerService,runnerId:config.assistantRunnerId,owner:config.owner,team:config.team})
surface.use(app)
let listening
app.listen = (...args) => {
  const server=surface.listen(...args)
  listening=once(server,'listening')
  return server
}
const verificationPool = mysql.createPool({uri:config.env.DATABASE_URL,timezone:'Z',connectionLimit:4})
const desktop=company
const geeksend=verificationCredentials ? geeksendClient(verificationCredentials) : null
await configureGeeksendSending(verificationPool,geeksend,desktop).catch(error=>{
  console.warn('[acquisition] Geeksend sending storage unavailable:',error.code || error.name)
})
app.get('/api/ai-engine/jobs/:id',requireAuth,async(req,res,next)=>{
  if(req.get('x-company-workbench')!=='1')return next()
  try{
    const job=await engineJobRepositoryOrNull()?.get(req.params.id)
    if(job?.kind!=='search' || job.entityType!=='prospect-acquisition' || job.teamId!==req.user.teamId || job.ownerId!==req.user.id){
      return res.status(404).json({message:'获客任务不存在或无权访问'})
    }
    next()
  }catch(error){next(error)}
})
for (const [file, register] of Object.entries({
  auth:'Auth', iam:'Iam', workspace:'Workspace', mail:'Mail', outreach:'Outreach', customers:'Customers',
  leads:'Leads', 'ai-engine':'AiEngine', system:'System', tools:'Tools', 'prospect-list':'ProspectList',
  prospecting:'Prospecting', 'lead-finder':'LeadFinder', organizations:'Organizations', agent:'Agent',
})) (await import('./runtime/backend/src/routes/' + file + '.ts'))['register' + register + 'Routes'](app)
const { startMarketingRunner, workbenchMarketingSignals, registerMarketingRoutes } = await import('./runtime/backend/src/routes/marketing.ts')
const letters=createLetterQueue(letterSource(verificationPool,desktop,config.owner,config.team,Boolean(geeksend)))
registerMarketingRoutes(app,letters)
app.get('/api/workbench/summary',requireAuth,asyncRoute(async (req,res)=>{
  const {id:owner,teamId:team}=req.user
  const rows=await readPipeline(verificationPool,owner,team)
  res.json(buildWorkbenchSummary(rows,owner,workbenchMarketingSignals(owner,team)))
}))
app.get('/api/workbench/replies',requireAuth,(req,res)=>{
  const {id:owner,teamId:team}=req.user
  res.json(workbenchMarketingSignals(owner,team).humanReplies)
})
const stopMarketing=startMarketingRunner(()=>readMailCenterReplies(verificationPool,config.team),letters)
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
    env: { HOME: process.env.HOME, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE, GOODJOB_RUNNER_CONFIG: join(home,'runner.json'),
      GOODJOB_BROWSER_HEADLESS:config.browserHeadless === false ? '0' : '1', GOODJOB_BROWSER_MCP_PORT: String(config.browserPort), GOODJOB_BROWSER_CDP_PORT:String(config.debugPort),
      GOODJOB_BROWSER_DATA_DIR:join(home,'browser-profile'), GOODJOB_BROWSER_OUTPUT_DIR:join(home,'browser-output') },
  })
  runner.once('exit', () => { if (!stopping) retry = setTimeout(startRunner, 3000) })
}
function stopRunner() { stopMarketing(); stopping = true; clearTimeout(retry); runner?.kill() }
process.on('SIGTERM', stopRunner)
process.on('SIGINT', stopRunner)
process.on('disconnect', () => { stopRunner(); process.kill(process.pid,'SIGTERM') })
await startServer()
await listening
const stopVerification = startEmailVerification(verificationPool,config.team,geeksend)
process.once('SIGTERM',stopVerification)
process.once('SIGINT',stopVerification)
if(!desktop && config.runnerEnabled!==false)startRunner()
process.send?.({ ready: true })
