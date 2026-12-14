import { desktopApi, desktopSession } from '../dsh-acquisition/desktop-settings.mjs'

const unavailable = message => Object.assign(Error(message),{status:503})
const empty = {sent:0,opened:0,clicked:0,replied:0,bounced:0,openRate:0}

function attachRun(local,run,kind) {
  if (!run) return {...local,awaitingSync:true,engagement:empty}
  if (!local) return {...run,cloudOnly:true,cloudProgress:run.progress,items:[]}
  if (kind==='plan') return {...local,engagement:run.engagement,progress:{...local.progress,...run.progress}}
  return {...local,engagement:run.engagement,cloudProgress:run.progress,
    counts:{...local.counts,total:run.progress.total,frozen:run.progress.frozen,skipped:run.progress.skipped}}
}

function mergeRuns(local,remote,kind) {
  const list=kind==='plan'?'plans':'batches'
  const runs=new Map(remote.runs.map(row=>[row.id,row]))
  const result=local[list].map(row=>{
    const merged=attachRun(row,runs.get(row.id),kind)
    runs.delete(row.id)
    return merged
  })
  return {...local,[list]:[...result,...[...runs.values()].map(row=>attachRun(null,row,kind))],summary:remote.summary}
}

function mailboxMessage(event) {
  return {id:event.mailId,direction:event.direction,subject:event.subject,sentAt:event.at,
    fromAddress:event.email,fromName:event.fromName || '',snippet:'',toAddresses:[],ccAddresses:[]}
}

/** Route only statistics reads through the company session. Delivery, drafts and bodies stay in the worker. */
export function companyMailStatistics(settings,service,send,mailKey) {
  return async (req,res,url,path)=>{
    if (req.method!=='GET') return false
    const search=url.searchParams
    async function report(name,params={}) {
      const session=desktopSession(settings.home)
      if (!session) throw Object.assign(Error('请先登录公司账号'),{status:401})
      const query=new URLSearchParams(Object.entries(params).filter(([,value])=>value))
      try {
        const {json}=await desktopApi(settings,'desktop-sync/statistics/'+name+'?'+query,{token:session.token})
        return json
      } catch (error) {
        if (error.status && error.status<500) throw error
        throw Object.assign(unavailable('云端邮件统计暂时无法读取，请稍后重试'),{cause:error})
      }
    }
    if (path==='/api/development-email/reply-stats') return send(res,await report('reply-stats',{days:search.get('days')}))
    if (path==='/api/outbound-emails') return send(res,await report('logs',{
      entityType:search.get('entityType'),limit:search.get('limit'),
    }))
    const detail=path.match(/^\/api\/outbound-emails\/([^/]+)$/)
    if (detail) return send(res,await report('detail',{messageId:decodeURIComponent(detail[1])}))
    if (path==='/api/outreach-journey/overview') {
      const data=await report('overview',{scope:search.get('scope')})
      return send(res,data)
    }
    if (path==='/api/outreach-journey') {
      const params={entityType:search.get('entityType'),entityId:search.get('entityId')}
      if (search.get('scope')==='team') return send(res,await report('profile',{...params,scope:'team'}))
      const [profile,local]=await Promise.all([report('profile',params),service.json('GET',path+url.search)])
      if (local.status===200) {
        const byId=new Map(local.data.emails.map(row=>[row.messageId,row]))
        profile.emails=profile.emails.map(row=>({...byId.get(row.messageId),...row}))
        return send(res,{...local.data,stats:profile.stats,emails:profile.emails})
      }
      return send(res,profile)
    }
    const run=path.match(/^\/api\/(outreach-plans|prospect-outreach-batches)(?:\/([^/]+))?$/)
    if (run) {
      const kind=run[1]==='outreach-plans'?'plan':'batch'
      const [local,remote]=await Promise.all([service.json('GET',path+url.search),report(kind)])
      if (local.status!==200) return send(res,local.data,local.status)
      if (!run[2]) return send(res,mergeRuns(local.data,remote,kind))
      const found=remote.runs.find(row=>row.id===decodeURIComponent(run[2]))
      if (found && kind==='plan') local.data.progress={...local.data.progress,...found.progress}
      if (found && kind==='batch' && local.data.batch) local.data.batch=attachRun(local.data.batch,found,kind)
      return send(res,local.data)
    }
    if (path==='/api/mail-center/customers') {
      const [cloud,local]=await Promise.all([report('contacts',{q:search.get('q')}),service.json('GET',path+url.search)])
      const known=new Map((local.data.items || []).map(row=>[row.entityType+':'+row.entityId,row]))
      const items=cloud.items.map(row=>{
        const key=row.entityType+':'+row.entityId
        const saved=known.get(key)
        known.delete(key)
        return saved ? {...row,company:saved.company,contact:saved.contact,stage:saved.stage,ownerName:saved.ownerName} : row
      })
      if (search.get('withMail')!=='1') for (const row of known.values()) items.push({...row,mailTotal:0,mailInbound:0,lastMailAt:''})
      return send(res,{items:items.slice(0,40),total:cloud.total+items.length-cloud.items.length})
    }
    const journey=path.match(/^\/api\/mail-center\/(journey|customer)\/(customer|lead|message)\/([^/]+)$/)
    if (!journey) return false
    const [,kind,type,raw]=journey
    const id=decodeURIComponent(raw)
    const params=type==='message' ? {mail:await mailKey(id),view:search.get('scope')} : {entityType:type,entityId:id}
    const result=await report('journey',params)
    if (kind==='customer') {
      const messages=result.events.filter(row=>row.mailId && row.kind!=='bounce').reverse().map(mailboxMessage)
      return send(res,{entity:result.entity,email:result.email,messages,stats:result.stats})
    }
    return send(res,result)
  }
}
