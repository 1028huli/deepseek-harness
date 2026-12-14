import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { desktopSession } from './desktop-settings.mjs'

const id = '[A-Za-z0-9_.:@-]{1,128}'
const task = 'auto-flow/tasks(?:/'+id+')?'
const find = 'lead-finder/(?:lfind-tasks|excel-imports|jobs)'
const customer = 'customers/'+id
const lead = 'leads/'+id
const company = 'prospect-companies/'+id
const opportunity = 'prospect-list/'+id
const run = 'prospect-(?:runs|super-search)/'+id
const rules = [
  ['GET','customer.read','customers/reply-reviews'],
  ['POST','customer.pool.claim',customer+'/reply-review'],
  ['GET','prospect.read','ai-engine/(?:acquire-history|jobs/'+id+')'],
  ['POST','prospect.execute','ai-engine/acquire'],
  ['GET','customer.read','(?:pipeline|customers|'+customer+'/intelligence|prospect-companies|'+company+')'],
  ['POST','customer.create','customers'],
  ['PUT','customer.update',company+'/notes'],
  ['POST','customer.update',company+'/summary'],
  ['POST','customer.update','pipeline'],
  ['PATCH','customer.update',customer+'(?:/activities/'+id+')?'],
  ['POST','customer.update',customer+'/activities'],
  ['POST','customer.pool.claim',customer+'/claim'],
  ['POST','customer.pool.release',customer+'/release'],
  ['GET','prospect.read','(?:'+run+'(?:/(?:pending-candidates|events/stream))?|prospect-runs|prospect-super-search|prospect-schedules|prospect-performance|prospect-strategy-suggestions|integrations/local-runner-tasks/'+id+'|organization-identity-conflicts|tools/website-opportunities|leads|'+lead+'(?:/conversion-preview)?|prospect-list|prospect-runs|prospect-agent-jobs(?:/'+id+')?|'+opportunity+'/(?:background-research|qualification|contact-enrichment|website-probe/'+id+'(?:/events)?)|'+find+'(?:/'+id+'(?:/events)?)?|lead-finder/(?:providers|provider-catalog|live|overview)|'+task+'(?:/(?:details|results))?|auto-flow/(?:state|research-settings|runs(?:/'+id+')?|task-drafts/'+id+'))'],
  ['POST','prospect.execute','(?:'+run+'/(?:import-pending|cancel|pause|resume|retry)|prospect-super-search(?:/preview)?|prospect-schedules/'+id+'/(?:pause|resume|run)|organization-identity-conflicts/'+id+'/review|prospect-strategy-suggestions/'+id+'/(?:accept|reject)|'+task+'/lease|ai-background-research|lead-finder/(?:free-search|parse-goal|launch|search|lfind-tasks|excel-imports)|'+find+'/'+id+'/(?:cancel|retry)|prospect-agent-jobs/'+id+'/(?:cancel|retry)|auto-flow/(?:task-drafts|runs)|tools/website-scrape/(?:preview|sync-opportunities)|'+opportunity+'/(?:website-probe|contact-enrichment))'],
  ['PUT','prospect.execute','(?:'+task+'(?:/(?:details|results))?|auto-flow/(?:state|research-settings))'],
  ['POST','prospect.execute',task],
  ['DELETE','prospect.execute','(?:'+task+'|prospect-schedules/'+id+')'],
  ['PATCH','prospect.execute','(?:'+task+'|'+opportunity+'/details|prospect-list/batch)'],
  ['POST','customer.create','(?:'+lead+'/convert|prospects/'+id+'/convert-to-customer)'],
].map(([method,permission,pattern])=>({method,permission,path:new RegExp('^(?:'+pattern+')$')}))

/** Resolve the permission for an explicitly listed acquisition operation. */
export function workbenchPermission(method,path) {
  return rules.find(row=>row.method===method && row.path.test(path))?.permission
}

/** Preserve authenticated streams and JSON without forwarding upstream credentials. */
export async function writeWorkbenchResponse(response,res,signal) {
  res.statusCode=response.status
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  for (const name of ['content-type','retry-after']) {
    const value=response.headers.get(name)
    if (value) res.setHeader(name,value)
  }
  res.flushHeaders()
  if (response.body) await pipeline(Readable.fromWeb(response.body),res,{signal})
  else res.end()
}

/** Forward a selected local Workbench request under the signed-in company session. */
export async function forwardCompanyWorkbench(settings,method,path,search,req,res) {
  if (!workbenchPermission(method,path)) return false
  const session=desktopSession(settings.home)
  if (!session) throw Object.assign(Error('请先登录公司账号'),{status:401})
  let body
  if (method!=='GET') {
    if (req.headers['x-acquisition-edit']!=='1' || !req.headers['content-type']?.startsWith('application/json'))
      throw Object.assign(Error('请求格式无效'),{status:403})
    const chunks=[]
    const limit=(path==='lead-finder/excel-imports' ? 12 : 2)*1024*1024
    let size=0
    for await (const part of req) {
      size+=part.length
      if (size>limit) throw Object.assign(Error('获客请求过大'),{status:413})
      chunks.push(part)
    }
    try { body=size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} }
    catch (error) { throw Object.assign(Error('请求格式无效'),{status:400,cause:error}) }
  }
  const lifetime=new AbortController()
  res.once('close',()=>lifetime.abort())
  const {desktopApiResponse}=await import('./desktop-settings.mjs')
  const response=await desktopApiResponse(settings,'business/workbench/'+path+search,{
    token:session.token,body,method,signal:lifetime.signal,timeoutMs:120000,
    accept:req.headers.accept,idempotencyKey:req.headers['idempotency-key'],lastEventId:req.headers['last-event-id'],
  })
  if(response.status===404 && path==='ai-engine/acquire-history'){
    await response.body?.cancel()
    throw Object.assign(Error('公司服务器尚未启用 CLI 获客历史，请联系管理员更新服务'),{status:503})
  }
  await writeWorkbenchResponse(response,res,lifetime.signal)
  return true
}
