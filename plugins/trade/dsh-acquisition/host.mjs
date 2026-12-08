import { localService } from './service.mjs'
import { readFileSync, createReadStream, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, extname } from 'node:path'
import mysql from 'mysql2/promise'
import { sendingPolicies,companyLocations } from './sending-policy.mjs'
import { followupQueue } from './mail-followups.mjs'
import { firstLetters } from './first-letters.mjs'
import { readPipeline, updateFollowup } from './pipeline.mjs'

export const inject = ['webServer']
const prefix = '/local-acquisition'
const files=new Map(['panel.html','panel.css','panel.js','records.js','first-letter-panel.js','sending-policy-panel.js','mount.js','dist/features.js','dist/views.html','dist/views.css'].map(file=>[prefix+'/'+file.split('/').pop(),new URL(file,import.meta.url)]))
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const api=/^\/api\/(?:auth\/me|iam\/capabilities|tools|lead-providers|lead-finder|auto-flow|prospects|prospect-[a-z-]+|lead-sources|website-opportunities|organization-identity-conflicts|ai-engine|ai-background-research|ai-config|company-profile|development-email|mail-center|sender-mailboxes|outbound-emails|outreach-[a-z-]+|customers|leads|todos|deal-recommendations|email-tracking|integrations\/(?:local-runners|local-runner-tasks))(?:\/|$)/
const error = (status,message) => Object.assign(new Error(message),{status})

export function apply(ctx, options={}) {
  const home=options.dataDirectory || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'acquisition/service')
  const config=JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
  const {owner,team}=config
  const pool=mysql.createPool({uri:config.env.DATABASE_URL,timezone:'Z',connectionLimit:5})
  const service=localService(home,config,pool)
  const policies=sendingPolicies(pool,owner,team)
  const readRows=async()=>companyLocations(pool,owner,team,await readPipeline(pool,owner,team),(await policies.get()).zones)
  const source=(row,recipient)=>({row:Object.fromEntries(['id','customerId','leadId','company','country','contact','website','business','description'].map(k=>[k,row[k]])),recipient})
  const operations={
    readRows,
    write:(row,recipient,settings,followup)=>service.internal('write',{...source(row,recipient),followup,skill:settings.mode==='imported'?settings.text:''}),
    check:(row,recipient,kind)=>service.internal('check',{...source(row,recipient),kind}),
    async readThreads(parents){
      const result=await ctx.serial('trade/followup-threads',{owner,team},parents)
      if(!result)throw Error('邮件中心尚未就绪')
      return result
    },
    async send(doc,lookup){
      const result=await ctx.serial('trade/first-letter-delivery',{owner,team},{...doc,lookup})
      if (!result) throw Error('邮件中心尚未就绪')
      return result
    },
  }
  const follows=followupQueue(pool,config,{...operations,policies})
  const letters=firstLetters(pool,config,{...operations,policies,follows})
  const pollMs=options.firstLetterPollMs ?? 15000
  if(!Number.isSafeInteger(pollMs) || pollMs<250) throw Error('firstLetterPollMs 必须是至少 250 的整数')
  let jobIssue=''
  ctx.effect(()=>{
    let stopped=false, timer, running
    function schedule(delay) {
      timer=setTimeout(()=>{
        running=service.ready().then(()=>{if(!stopped)return letters.tick()})
          .then(()=>{jobIssue=''},err=>{jobIssue='开发信任务暂时中断，将自动重试';ctx.logger.warn(jobIssue+'：'+(err.code || err.message))})
          .finally(()=>{if(!stopped)schedule(pollMs)})
      },delay)
      timer.unref()
    }
    schedule(1000)
    return async ()=>{stopped=true;clearTimeout(timer);await running;service.stop();await pool.end()}
  })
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
        if (['/sending-policy','/customer-zone','/followup-retry'].includes(target)) {
          await service.ready()
          if(req.method==='POST'){
            const input=await readJson(req,450000)
            if(target==='/sending-policy')await policies.save(input)
            else if(target==='/followup-retry')await follows.retry(input)
            else{
              const row=(await readRows()).find(r=>r.id===input.id && r.poolStatus!=='public' && (!r.assignee||r.assignee===owner) && (r.candidateOwner===owner || r.assignee===owner))
              if(!row)throw error(404,'未找到负责的客户')
              await policies.setZone(row.zoneKey,input.zone)
            }
          }else if(req.method!=='GET'||target!=='/sending-policy')throw error(405,'请求方法无效')
          const {zones,...policy}=await policies.get()
          res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(target==='/sending-policy'?policy:{ok:true}))
          return
        }
        if (['/first-letter-settings','/first-letters','/first-letter-rewrites'].includes(target)) {
          await service.ready()
          if (req.method==='POST') {
            const input=await readJson(req,target==='/first-letter-rewrites'?8*1024*1024:210000)
            if (target==='/first-letter-settings') await letters.saveSettings(input)
            else if (target==='/first-letter-rewrites') await letters.rewrite(input)
            else await letters.edit(input)
          } else if (req.method!=='GET' || target==='/first-letter-rewrites') throw error(405,'请求方法无效')
          const data=target==='/first-letter-settings'?await letters.settings():{ok:true}
          res.writeHead(200,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(data))
          return
        }
        if (path !== prefix+'/customers') throw error(404,'页面不存在')
        await service.ready()
        res.setHeader('Content-Type','application/json; charset=utf-8')
        if (req.method==='POST') {
          const input=await readJson(req,16384)
          await updateFollowup(pool,owner,team,input)
        } else if (req.method!=='GET') throw error(405,'请求方法无效')
        const [rows,documents,followups]=await Promise.all([readRows(),letters.list(),follows.list()])
        const byParent=Map.groupBy(followups,d=>d.parent_id)
        const byCustomer=new Map(documents.filter(d=>d.customer_id).map(d=>[d.customer_id,d]))
        const byCandidate=new Map(documents.map(d=>[d.candidate_id,d]))
        for (const row of rows) {
          if(row.poolStatus==='public' || (row.assignee && row.assignee!==owner)) continue
          row.letter=byCustomer.get(row.customerId) || byCandidate.get(row.id)
          if(row.letter)row.followups=byParent.get(row.letter.id)||[]
          if(row.letter?.status==='sent') {
            row.sent ||= row.letter.sent_at
            row.taskSent ||= row.letter.sent_at
            if(row.stage==='collected' || row.stage==='queued') row.stage='talking'
          }
          if(['queued','sending'].includes(row.letter?.status)) {row.queued=true;if(row.stage==='collected')row.stage='queued'}
        }
        res.end(JSON.stringify({owner,team,rows,jobIssue,sendingPolicy:true}))
      } catch (e) {
        if (res.headersSent) return res.destroy()
        if (!e.status) ctx.logger.warn('Acquisition request failed: '+(e.code || e.name))
        res.writeHead(e.status || 503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({message:e.status?e.message:'获客请求失败，请刷新页面确认当前状态。若仍然失败，请联系管理员查看获客服务日志'}))
      }
    }
  }))
}

async function readJson(req,maxBytes) {
  if (req.headers['x-acquisition-edit']!=='1' || !req.headers['content-type']?.startsWith('application/json')) throw error(403,'请求无效')
  let bytes=0
  const parts=[]
  for await(const part of req) {
    bytes+=part.length
    if(bytes>maxBytes) throw error(413,'请求过大')
    parts.push(part)
  }
  try {return JSON.parse(Buffer.concat(parts).toString())} catch {throw error(400,'请求格式无效')}
}
