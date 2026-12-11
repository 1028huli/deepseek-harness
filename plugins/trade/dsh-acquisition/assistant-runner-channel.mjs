import { randomUUID } from 'node:crypto'

/** Shares short-lived text generation only with a designated, authenticated Runner. */
export function installAssistantRunnerChannel(surface,{json,getRunnerService,runnerId,owner,team}) {
  if (!runnerId) return
  const queue = new Map()
  const routes = '/api/integrations/runner-agent/assistant'
  const parse = json({limit:'96kb'})
  async function authenticated(req,res,next) {
    try {
      const token = /^Runner (\S+)$/.exec(req.get('authorization') || '')?.[1]
      const runner = token && await getRunnerService()?.authenticate(token)
      if (runner?.id!==runnerId || runner.ownerId!==owner || runner.teamId!==team) return res.sendStatus(403)
      next()
    } catch { res.sendStatus(403) }
  }
  surface.post(routes+'/claim',authenticated,(_req,res)=>{
    const job = [...queue.values()].find(item=>!item.lease)
    if (!job) return res.json({claim:null})
    job.lease = randomUUID()
    res.json({claim:{id:job.id,lease:job.lease,prompt:job.prompt}})
  })
  surface.post(routes+'/complete',authenticated,parse,(req,res)=>{
    const job = queue.get(req.body?.id)
    if (!job?.lease || job.lease!==req.body?.lease) return res.sendStatus(404)
    const text = typeof req.body.text==='string' ? req.body.text.trim().slice(0,10000) : ''
    if (text) job.res.json({text})
    else job.res.status(502).json({message:'CodeBuddy 未返回可用的回答'})
    res.json({ok:true})
  })
  surface.post('/api/workbench/assistant-model',parse,(req,res)=>{
    const {prompt} = req.body || {}
    if (typeof prompt!=='string' || !prompt.trim() || prompt.length>24000) return res.sendStatus(400)
    if (queue.size>=3) return res.sendStatus(503)
    const id = randomUUID()
    const job = {id,prompt,res}
    queue.set(id,job)
    const claimTimer = setTimeout(()=>{if (!job.lease) res.sendStatus(503)},12_000)
    const timer = setTimeout(()=>res.sendStatus(504),52_000)
    res.once('close',()=>{clearTimeout(claimTimer);clearTimeout(timer);queue.delete(id)})
  })
}
