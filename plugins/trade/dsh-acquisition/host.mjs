import { localService } from './service.mjs'
import { readFileSync, createReadStream, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, extname } from 'node:path'
import mysql from 'mysql2/promise'
import { readPipeline, updateFollowup } from './pipeline.mjs'
import { geeksendCredentials } from './email-verification.mjs'
import { geeksendWebhook } from './geeksend-webhook.mjs'

export const inject = ['webServer']
const prefix = '/local-acquisition'
const files=new Map(['panel.html','panel.css','panel.js','customer-status.mjs','marketing-task-status.mjs','marketing-execution.mjs','records.js','mount.js','dist/features.js','dist/views.html','dist/views.css'].map(file=>[prefix+'/'+file.split('/').pop(),new URL(file,import.meta.url)]))
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const api=/^\/api\/(?:auth\/me|iam\/capabilities|tools|lead-providers|lead-finder|auto-flow|prospects|prospect-[a-z-]+|lead-sources|website-opportunities|organization-identity-conflicts|ai-engine|ai-background-research|ai-config|company-profile|development-email|mail-center|sender-mailboxes|outbound-emails|outreach-[a-z-]+|marketing-configs|marketing-settings|marketing-skills|customers|leads|todos|deal-recommendations|email-tracking|integrations\/(?:local-runners|local-runner-tasks))(?:\/|$)/
const error = (status,message) => Object.assign(new Error(message),{status})

export function apply(ctx, options={}) {
  const home=options.dataDirectory || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'acquisition/service')
  const config=JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
  const {owner,team}=config
  const verificationConfigured=Boolean(geeksendCredentials(config.env,process.env))
  const pool=mysql.createPool({uri:config.env.DATABASE_URL,timezone:'Z',connectionLimit:5})
  const service=localService(home,config,pool)
  ctx.effect(() => () => {service.stop();return pool.end()})
  const webhookSecret=(config.env.GEEKSEND_WEBHOOK_SECRET || process.env.GEEKSEND_WEBHOOK_SECRET || '').trim()
  if(/^[A-Za-z0-9_-]{32,128}$/.test(webhookSecret)){
    const path=prefix+'/webhooks/geeksend/opened'
    const handler=geeksendWebhook({pool,owner:{id:owner,teamId:team},path,secret:webhookSecret,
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
        const url=new URL(req.url,'http://local.invalid')
        const path=url.pathname
        const target=path.slice(prefix.length)
        const messageId=/^\/message-events\/([a-f0-9]{64}(?:%40|@)geeksend\.local\.invalid)$/.exec(target)?.[1]
        if (messageId && req.method==='GET') {
          await service.ready()
          const [events]=await pool.execute(`SELECT event_type AS eventType,content,occurred_at AS occurredAt
            FROM dsh_geeksend_events WHERE team_id=? AND owner_id=? AND message_id=? AND event_type='click'
            ORDER BY occurred_at DESC LIMIT 100`,[team,owner,decodeURIComponent(messageId)])
          res.setHeader('Content-Type','application/json; charset=utf-8')
          res.end(JSON.stringify({events}));return
        }
        if(api.test(target)) {
          if (!['GET','HEAD'].includes(req.method) && req.headers['x-acquisition-edit']!=='1') throw error(403,'请求无效')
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
        res.end(JSON.stringify({owner,team,verificationConfigured,rows:await readPipeline(pool,owner,team)}))
      } catch (e) {
        if (res.headersSent) return res.destroy()
        if (!e.status) ctx.logger.warn('Acquisition database request failed: '+(e.code || e.name))
        res.writeHead(e.status || 503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({message:e.status?e.message:'无法读取获客数据库，请检查本机 MySQL 后重试'}))
      }
    }
  }))
}
