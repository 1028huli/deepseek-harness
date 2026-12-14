import { historicalDeliveries } from './mail-ledger.mjs'
import { companyDetail,companyRead } from './company-mail.mjs'
import { forwardCompanyWorkbench } from './company-workbench.mjs'
import { localService } from './service.mjs'
import { readFileSync, createReadStream, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, extname } from 'node:path'
import mysql from 'mysql2/promise'
import { readPipeline, updateFollowup } from './pipeline.mjs'
import { createHash } from 'node:crypto'
import { geeksendClient,geeksendCredentials } from './email-verification.mjs'
import { geeksendWebhook } from './geeksend-webhook.mjs'
import { acquisitionDashboardRows, buildDailyDashboard, dashboardWindow, mergeDashboardCustomers, readDashboardSends } from './daily-dashboard.mjs'
import { dashboardQuestion } from './dashboard-assistant.mjs'
import { respondTradeAssistant } from './assistant-chat.mjs'
import { matchWritingCustomer, withWritingReply } from './assistant-customer.mjs'
import { marketingDrafts } from './marketing-drafts.mjs'
import { desktopSession, desktopSettings } from './desktop-settings.mjs'
import { operationsPermissions, readOperationsProgress } from './operations-progress.mjs'

export const inject = ['webServer']
const prefix = '/local-acquisition'
const files=new Map(['panel.html','panel.css','panel.js','letter-panel.js','customer-status.mjs','marketing-task-status.mjs','marketing-execution.mjs','records.js','mount.js','dist/features.js','dist/views.html','dist/views.css'].map(file=>[prefix+'/'+file.split('/').pop(),new URL(file,import.meta.url)]))
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const api=/^\/api\/(?:auth\/me|iam\/capabilities|tools|lead-providers|lead-finder|auto-flow|prospects|prospect-[a-z-]+|lead-sources|website-opportunities|organization-identity-conflicts|ai-engine|ai-background-research|ai-config|company-profile|development-email|mail-center|sender-mailboxes|outbound-emails|outreach-[a-z-]+|marketing-configs|marketing-settings|letter-queue|marketing-skills|customers|leads|todos|deal-recommendations|email-tracking|integrations\/(?:local-runners|local-runner-tasks))(?:\/|$)/
const error = (status,message) => Object.assign(new Error(message),{status})

export function apply(ctx, options={}) {
  const home=options.dataDirectory || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'acquisition/service')
  const desktop=desktopSettings(join(home,'../..'))
  const config=JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
  const {owner,team}=config
  const providerCredentials=desktop ? null : geeksendCredentials(config.env,process.env)
  const verificationConfigured=Boolean(providerCredentials)
  let provider
  if(providerCredentials){
    const {mailboxes,bindMailbox,modifyMailbox,checkMailbox}=geeksendClient(providerCredentials)
    provider={client:{mailboxes,bindMailbox,modifyMailbox,checkMailbox},
      providerKey:createHash('sha256').update(providerCredentials.clientId).digest('hex')}
  }
  const opensUrl=desktop ? undefined : config.env.GEEKSEND_OPENS_DATABASE_URL
  const acceptRemoteOpens=!desktop && config.env.GEEKSEND_ACCEPT_REMOTE_OPENS==='true'
  const webhookSecret=desktop ? '' : (config.env.GEEKSEND_WEBHOOK_SECRET || process.env.GEEKSEND_WEBHOOK_SECRET || '').trim()
  if (acceptRemoteOpens && !/^[A-Za-z0-9_-]{32,128}$/.test(webhookSecret)) {
    throw Error('GEEKSEND_ACCEPT_REMOTE_OPENS requires a valid GEEKSEND_WEBHOOK_SECRET')
  }
  if (opensUrl) {
    const ssl=JSON.parse(new URL(opensUrl).searchParams.get('ssl') || 'null')
    if (!ssl?.ca || ssl.rejectUnauthorized===false) {
      throw Error('GEEKSEND_OPENS_DATABASE_URL requires a trusted TLS CA')
    }
  }
  const pool=mysql.createPool({uri:config.env.DATABASE_URL,timezone:'Z',connectionLimit:5})
  const opensPool=opensUrl && mysql.createPool({uri:opensUrl,timezone:'Z',connectionLimit:2})
  const service=localService(home,config,pool,desktop && (request=>{
    const mail=ctx.get('tradeDashboardMail')
    if(!mail?.outbox)throw Error('邮件中心不可用')
    return mail.outbox(owner,team,request)
  }))
  const readCustomers=()=>readPipeline(pool,owner,team,opensPool)
  async function resumeWorker(){
    if(!config.assistantRunnerId){
      const [[active]]=await pool.execute(
        "SELECT 1 FROM marketing_config WHERE owner_id=? AND team_id=? AND status='running' LIMIT 1",
        [owner,team])
      if(!active)return
    }
    await service.ready()
  }
  resumeWorker().catch(e=>ctx.logger.warn('Acquisition worker failed: '+(e.code || e.name)))
  async function readDailyDashboard({window=dashboardWindow(),enterprise=[],mailboxId,recordedReplies,customerOnly=false}={}) {
    const optional = value=>Promise.resolve(value).catch(()=>null)
    const [profiles,sends,mailbox,humanReplies]=await Promise.all([
      readCustomers(),
      customerOnly ? null : optional(readDashboardSends(pool,owner,team,window)),
      customerOnly ? null : optional(ctx.get('tradeDashboardMail')?.read(owner,team,window,mailboxId)),
      customerOnly ? null : optional(service.dashboardReplies()),
    ])
    const combined=mergeDashboardCustomers(profiles,enterprise)
    return buildDailyDashboard({
      profiles:[...profiles,...combined],sends,mailbox:mailbox && {...mailbox,recordedReplies},humanReplies,
      verifiedAvailable:verificationConfigured || profiles.some(row=>Object.keys(row.emailVerification || {}).length>0),
      collected:[...acquisitionDashboardRows(profiles,owner),...combined.filter(row=>row.captured)],
    },window)
  }
  function readSkill(kind) { return marketingDrafts(home).getSkill(team,kind) }
  async function findCustomer(query,mailboxId) {
    const customer = matchWritingCustomer(await readCustomers(),query)
    const mail = ctx.get('tradeDashboardMail')
    return withWritingReply(customer,mail?.readWritingReplies && ((addresses,at)=>mail.readWritingReplies(owner,team,mailboxId,addresses,at)))
  }
  ctx.effect(() => ctx.provide('tradeDashboardSource', {
    mailboxProvider(sourceTeam){
      return sourceTeam===team ? provider : null
    },
    async mailHistory(sourceOwner,sourceTeam,since) {
      if (sourceOwner!==owner || sourceTeam!==team) return []
      return historicalDeliveries(pool,opensPool,owner,team,since)
    },
    async workbench(sourceOwner,sourceTeam,path,method,search,body,headers,signal) {
      if (sourceOwner!==owner || sourceTeam!==team) return null
      await service.ready()
      if (path==='pipeline') {
        if (method==='POST') await updateFollowup(pool,owner,team,body)
        return Response.json({owner,team,verificationConfigured,rows:await readCustomers()})
      }
      return service.workbench(path+search,method,body,headers,signal)
    },
    read(sourceOwner,sourceTeam,options) {
      if (sourceOwner!==owner || sourceTeam!==team) return null
      return readDailyDashboard(options)
    },
    skill(sourceOwner,sourceTeam,kind) {
      if (sourceOwner===owner && sourceTeam===team) return readSkill(kind)
    },
    findCustomer(sourceOwner,sourceTeam,query,mailboxId) {
      if (sourceOwner===owner && sourceTeam===team) return findCustomer(query,mailboxId)
    },
    complete(sourceOwner,sourceTeam,messages,signal) {
      if (sourceOwner===owner && sourceTeam===team && config.assistantRunnerId) return service.assistantChat(messages,signal)
    },
  }))
  ctx.effect(() => ctx.provide('tradeWebsiteCustomers', {
    async isVisible(id) {
      await service.ready()
      const [rows] = await pool.execute(
        "SELECT id FROM customers WHERE id=? AND team_id=? AND (owner_id=? OR pool_status='public') LIMIT 1",
        [id, team, owner],
      )
      return rows.length > 0
    },
  }))
  function operationsProgress(month, allow) {
    return readOperationsProgress(pool, { owner, team, month, allow,
      onError: (key, failure) => ctx.logger.warn('Operations source ' + key + ' unavailable: ' + (failure.code || failure.name)),
    })
  }
  ctx.effect(() => ctx.provide('tradeOperationsSource', {
    readOwner(month) { return operationsProgress(month, operationsPermissions) },
    read(sourceOwner, sourceTeam, month, allow) {
      if (sourceOwner === owner && sourceTeam === team) return operationsProgress(month, allow)
    },
  }))
  ctx.effect(() => async () => {
    service.stop()
    await Promise.all([pool.end(), opensPool?.end()])
  })
  if(/^[A-Za-z0-9_-]{32,128}$/.test(webhookSecret)){
    const path=prefix+'/webhooks/geeksend/opened'
    const handler=geeksendWebhook({pool,owner:{id:owner,teamId:team},path,secret:webhookSecret,acceptRemoteOpens,
      ready:service.ready,logError:code=>ctx.logger.warn('Geeksend webhook storage failed: '+code)})
    ctx.effect(()=>ctx.webServer.register({path,kind:'prefix',auth:'anonymous',handler}))
  }
  ctx.effect(() => ctx.webServer.register({
    path:prefix,kind:'prefix',auth:'required',
    async handler(req,res,peer) {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      if (peer?.principal.kind !== 'owner') return res.writeHead(403).end()
      try {
        if (desktop) {
          const session=desktopSession(desktop.home)
          if (!session) throw error(401,'请先登录公司账号')
          if (session.actor?.role==='super_admin') throw error(403,'请使用公司账号访问本机业务数据')
        }
        const url=new URL(req.url,'http://local.invalid')
        const path=url.pathname
        const target=path.slice(prefix.length)
        const workbenchPath=target==='/customers' ? 'pipeline' : target.startsWith('/api/') ? target.slice(5) : ''
        if (desktop && workbenchPath && await forwardCompanyWorkbench(desktop,req.method,workbenchPath,url.search,req,res)) return
        const messageId=/^\/message-events\/([a-f0-9]{64}(?:%40|@)geeksend\.local\.invalid)$/.exec(target)?.[1]
        const detail=/^\/api\/outbound-emails\/([^/]+)$/.exec(target)
        if(desktop && req.method==='GET' && (messageId || detail || target==='/api/outbound-emails')){
          const result=messageId || detail ? await companyDetail(desktop,decodeURIComponent(messageId || detail[1]))
            : await companyRead(desktop,'desktop-sync/statistics/logs'+url.search)
          res.setHeader('Content-Type','application/json; charset=utf-8')
          res.end(JSON.stringify(messageId ? {events:result.touchpoints.filter(e=>e.eventType==='click')} : {...result,enterprise:true}))
          return
        }
        if (messageId && req.method==='GET') {
          await service.ready()
          const [events]=await pool.execute(`SELECT event_type AS eventType,content,occurred_at AS occurredAt
            FROM dsh_geeksend_events WHERE team_id=? AND owner_id=? AND message_id=? AND event_type='click'
            ORDER BY occurred_at DESC LIMIT 100`,[team,owner,decodeURIComponent(messageId)])
          res.setHeader('Content-Type','application/json; charset=utf-8')
          res.end(JSON.stringify({events}));return
        }
        if (target==='/api/workbench/summary') {
          if(req.method!=='GET') throw error(405,'请求方法无效')
          if(desktop){
            const summary=await companyRead(desktop,'business/dashboard')
            res.setHeader('Content-Type','application/json; charset=utf-8')
            res.end(JSON.stringify(summary));return
          }
          await service.proxy(req,res,target);return
        }
        if (target==='/api/workbench/assistant') {
          if(req.method!=='POST') throw error(405,'请求方法无效')
          if(req.headers['x-acquisition-edit']!=='1' || !req.headers['content-type']?.startsWith('application/json'))
            throw error(403,'请求格式无效')
          let size = 0
          const chunks = []
          for await (const chunk of req) {
            size += chunk.length
            if(size>49152) throw error(413,'对话内容过长')
            chunks.push(chunk)
          }
          let input
          try { input = dashboardQuestion(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
          catch { throw error(400,'请求格式无效') }
          if (!input) throw error(400,'请输入 1 到 2000 字的问题')
          const lifetime=new AbortController()
          res.once('close',()=>lifetime.abort())
          const knowledge=ctx.get('tradeKnowledge')
          const result = await respondTradeAssistant(input,{
            readSummary:desktop ? async()=> (await companyRead(desktop,'business/dashboard')).daily : readDailyDashboard,readSkill,
            findCustomer:desktop ? async query=>{
              const {rows}=await companyRead(desktop,'business/workbench/pipeline')
              return matchWritingCustomer(rows,query)
            } : findCustomer,
            complete:!desktop && config.assistantRunnerId && (messages=>service.assistantChat(messages,lifetime.signal).catch(()=>undefined)),
            searchKnowledge:knowledge && (query=>knowledge.search({kind:'native',owner,team},query,{limit:4,signal:lifetime.signal})),
          })
          if (lifetime.signal.aborted) return
          res.setHeader('Content-Type','application/json; charset=utf-8')
          res.end(JSON.stringify(result));return
        }
        if (target==='/api/workbench/daily') {
          if(req.method!=='GET') throw error(405,'请求方法无效')
          const summary=desktop ? (await companyRead(desktop,'business/dashboard')).daily : await readDailyDashboard()
          res.setHeader('Content-Type','application/json; charset=utf-8')
          res.end(JSON.stringify(summary));return
        }
        if(api.test(target)) {
          if (!['GET','HEAD'].includes(req.method) && req.headers['x-acquisition-edit']!=='1') throw error(403,'请求无效')
          if(desktop && /^\/api\/(?:mail-center|sender-mailboxes|email-tracking|outreach-journey|outreach-plans|prospect-outreach-batches|development-email)(?:\/|$)/.test(target)){
            res.writeHead(307,{location:'/local-mail-center'+target+url.search}).end()
            return
          }
          if(desktop && !/^\/api\/(?:auth\/me|iam\/capabilities|letter-queue|marketing-(?:configs|settings|skills))(?:\/|$)/.test(target))
            throw error(404,'公司接口未开放此操作，请使用客户管理或邮件中心')
          await service.proxy(req,res,target+url.search);return
        }
        let asset=files.get(path)
        if(!asset && /^\/assets\/[A-Za-z0-9_./-]+$/.test(target)) asset=new URL('./runtime/frontend/public'+target,import.meta.url)
        if(req.method==='GET' && asset) {
          if(!statSync(asset,{throwIfNoEntry:false})?.isFile()) throw error(404,'资源不存在')
          res.writeHead(200,{'Content-Type':(mime[extname(asset.pathname)] || 'application/octet-stream')})
          createReadStream(asset).on('error',()=>res.destroy()).pipe(res);return
        }
        if (path !== prefix+'/customers') throw error(404,'页面不存在')
        await service.ready()
        res.setHeader('Content-Type','application/json; charset=utf-8')
        if (req.method==='POST') {
          if (req.headers['x-acquisition-edit'] !== '1' || !req.headers['content-type']?.startsWith('application/json')) throw error(403,'请求无效')
          let bytes=0; const parts=[]
          for await (const part of req) { bytes+=part.length; if(bytes>16384) throw error(413,'请求过大'); parts.push(part) }
          let input
          try { input=JSON.parse(Buffer.concat(parts).toString()) } catch { throw error(400,'请求格式无效') }
          await updateFollowup(pool,owner,team,input)
        } else if (req.method!=='GET') throw error(405,'请求方法无效')
        res.end(JSON.stringify({owner,team,verificationConfigured,rows:await readCustomers()}))
      } catch (e) {
        if (res.headersSent) return res.destroy()
        if (!e.status) ctx.logger.warn('Acquisition database request failed: '+(e.code || e.name))
        res.writeHead(e.status || 503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({message:e.status?e.message:desktop?'公司服务或本机工作台暂不可用，请检查连接后重试':'无法读取客户跟进数据，请检查数据库连接后重试'}))
      }
    }
  }))
}
