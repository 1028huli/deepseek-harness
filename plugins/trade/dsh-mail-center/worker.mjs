import { handleLetterMail,localLetterMail } from '../dsh-acquisition/letter-mail.mjs'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { geeksendCredentials, geeksendClient } from '../dsh-acquisition/email-verification.mjs'
import { configureGeeksendSending } from '../dsh-acquisition/geeksend-sending.mjs'
import { desktopSettings } from '../dsh-acquisition/desktop-settings.mjs'
import { registerGeeksendMailRoutes } from './geeksend-routes.mjs'

const runtime = fileURLToPath(new URL('./runtime/', import.meta.url))
const require = createRequire(new URL('./runtime/backend/package.json', import.meta.url))
const home = process.env.ACQUISITION_HOME
const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
Object.assign(process.env, config.env)
process.env.DSH_TRADE_PRIVATE_DIR = join(home, 'private')
const key = process.env.ACQUISITION_GATE
delete process.env.ACQUISITION_GATE
const { app, startServer, asyncRoute, recordOutboundEmailLog, sendOutboundEmail } = await import('./runtime/backend/src/server-core.ts')
const { signToken, publicUser, requireAuth } = await import('./runtime/backend/src/auth.ts')
const { getStore } = await import('./runtime/backend/src/store.ts')
const { getSenderMailboxRepository, senderMailboxOverrides } = await import('./runtime/backend/src/sender-mailbox.ts')
const surface = require('express')()
surface.use((req, res, next) => {
  if (req.headers.host !== '127.0.0.1:' + config.env.PORT) return res.sendStatus(403)
  if (!req.path.startsWith('/api/') || req.headers['x-acquisition-gate'] !== key) return res.sendStatus(403)
  const owner = getStore().users.find(u => u.id === config.owner && u.teamId === config.team && u.status === 'active')
  if (!owner) return res.sendStatus(503)
  delete req.headers.cookie
  req.headers.authorization = 'Bearer ' + signToken(publicUser(owner))
  next()
})
surface.use(app)
let listening
app.listen = (...args) => {
  const server=surface.listen(...args)
  listening=once(server,'listening')
  return server
}
const drafts = require('mysql2/promise').createPool({uri: config.env.DATABASE_URL, connectionLimit: 2})
const desktop=desktopSettings(join(home,'../..'))
let acquisition
if(!desktop)try { acquisition=JSON.parse(readFileSync(join(home,'../../acquisition/service/config.json'),'utf8')) }
catch(error) { console.warn('[mail-center] Geeksend configuration unavailable:',error.code || error.name) }
const geeksendConfig=desktop ? null : geeksendCredentials(acquisition?.env || {},process.env)
delete process.env.GEEKSEND_CLIENT_ID
delete process.env.GEEKSEND_CLIENT_SECRET
let startGeeksend
if(acquisition?.env?.DATABASE_URL){
  const geeksendPool=require('mysql2/promise').createPool({uri:acquisition.env.DATABASE_URL,timezone:'Z',connectionLimit:2})
  try{
    const geeksend=await configureGeeksendSending(geeksendPool,geeksendConfig?geeksendClient(geeksendConfig):null,
      desktopSettings(join(home,'../..')))
    startGeeksend=registerGeeksendMailRoutes(app,{
      requireAuth,asyncRoute,store:getStore,mailboxes:getSenderMailboxRepository,gateway:geeksend,recordOutboundEmailLog
    })
  }catch(error){
    await geeksendPool.end()
    console.warn('[mail-center] Geeksend storage unavailable:',error.code || error.name)
  }
}
if(!startGeeksend){
  app.get('/api/mail-center/geeksend/accounts',requireAuth,(_req,res)=>res.json({configured:false,mailboxes:[],accounts:[]}))
  app.get('/api/mail-center/geeksend/results',requireAuth,(_req,res)=>res.json({sends:[]}))
}
await drafts.query(`CREATE TABLE IF NOT EXISTS dsh_mail_drafts (
  owner_id VARCHAR(64) NOT NULL, draft_key VARCHAR(200) NOT NULL,
  content MEDIUMTEXT NOT NULL, PRIMARY KEY(owner_id, draft_key)) ENGINE=InnoDB`)
app.get('/api/mail-center/local-drafts',requireAuth,async (req,res,next) => {
  try {
    const [rows] = await drafts.execute('SELECT draft_key,content FROM dsh_mail_drafts WHERE owner_id=?',[req.user.id])
    res.set('Cache-Control','no-store').json({drafts:Object.fromEntries(rows.map(r=>[r.draft_key,r.content]))})
  } catch (err) { next(err) }
})
app.put('/api/mail-center/local-drafts',requireAuth,async (req,res,next) => {
  try {
    const {key,value} = req.body || {}
    if (typeof key !== 'string' || !/^gj_mc_(compose_draft|reply_draft:[\w-]{1,80})$/.test(key) ||
        !(value === null || (typeof value === 'string' && Buffer.byteLength(value) <= 12*1024*1024))) {
      return res.status(400).json({message:'草稿内容无效'})
    }
    if (value === null) await drafts.execute('DELETE FROM dsh_mail_drafts WHERE owner_id=? AND draft_key=?',[req.user.id,key])
    else await drafts.execute('INSERT INTO dsh_mail_drafts VALUES (?,?,?) ON DUPLICATE KEY UPDATE content=?',[req.user.id,key,value,value])
    res.json({ok:true})
  } catch (err) { next(err) }
})
for (const [file, register] of Object.entries({
  auth:'Auth', iam:'Iam', workspace:'Workspace', mail:'Mail', outreach:'Outreach', customers:'Customers',
  leads:'Leads', 'ai-engine':'AiEngine', system:'System', tools:'Tools', 'prospect-list':'ProspectList',
  prospecting:'Prospecting', 'lead-finder':'LeadFinder', organizations:'Organizations', agent:'Agent',
})) (await import('./runtime/backend/src/routes/' + file + '.ts'))['register' + register + 'Routes'](app)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  res.status(err.name === 'ZodError' ? 400 : err.status || 500).json({ message: err.message, code: err.code })
})
process.on('disconnect', () => process.kill(process.pid,'SIGTERM'))
await startServer()
await listening
if(desktop)handleLetterMail(process,request=>localLetterMail(request,{
  desktop,user:getStore().users.find(u=>u.id===config.owner && u.teamId===config.team),
  mailboxes:getSenderMailboxRepository(),overrides:senderMailboxOverrides,send:sendOutboundEmail,
}))
if(startGeeksend){
  const stopGeeksend=startGeeksend(config.team)
  process.once('SIGTERM',stopGeeksend)
  process.once('SIGINT',stopGeeksend)
}
process.send?.({ready:true})
