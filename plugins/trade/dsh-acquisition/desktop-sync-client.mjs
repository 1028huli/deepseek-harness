import { createInboxProjection } from '../dsh-mail-center/company-inbox.mjs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopApi, desktopMailStops, desktopSession, ensureDesktopMailStops } from './desktop-settings.mjs'
import { geeksendMessageId } from './geeksend-sending.mjs'

const pageSize=100
const time=value=>value ? new Date(value).toISOString() : undefined
const identifier=value=>/^[A-Za-z0-9_.:@-]{1,128}$/.test(value || '') ? value : undefined
const mailAddress=value=>typeof value==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length<=254

function config(home, service) {
  const value=JSON.parse(readFileSync(join(home,service,'service','config.json'),'utf8'))
  if (!['127.0.0.1','localhost','[::1]'].includes(new URL(value.env.DATABASE_URL).hostname)) {
    throw Error('Desktop profiles require loopback databases')
  }
  return value
}

async function sendPage(pool, source, after) {
  const [rows]=await pool.execute(`SELECT id,message_id,request_id,recipient,entity_id,dispatch_status,sent_at,bounced_at,replied_at
    FROM outbound_email_logs WHERE owner_id=? AND team_id=? AND id>? ORDER BY id LIMIT 100`,[source.owner,source.team,after])
  return rows
}

async function marketingPage(pool, source, after) {
  const [rows]=await pool.execute(`SELECT e.id,e.config_id,e.entity_id,e.email,e.status,e.touch_count,e.last_sent_at,e.next_send_at,
    COALESCE(e.updated_at,e.created_at) AS updated_at FROM marketing_enrollments e JOIN marketing_config c ON c.id=e.config_id
    WHERE c.owner_id=? AND e.team_id=? AND e.id>? ORDER BY e.id LIMIT 100`,[source.owner,source.team,after])
  return rows
}

function sendRecords(rows, origin, tasks) {
  return rows.filter(row=>row.message_id && row.sent_at && mailAddress(row.recipient)).map(row=>({
    id:row.request_id && row.message_id===geeksendMessageId(row.request_id,row.recipient.toLowerCase()) ? row.message_id : row.id,
    origin,messageId:row.message_id,requestId:identifier(row.request_id),
    taskId:tasks.get(row.request_id) || undefined,recipient:row.recipient,customerId:identifier(row.entity_id),
    status:row.dispatch_status || 'sent',sentAt:time(row.sent_at),bouncedAt:time(row.bounced_at),repliedAt:time(row.replied_at),
  }))
}

function providerRecords(rows) {
  return rows.flatMap(row=>(row.recipients || []).filter(mailAddress).map(recipient=>{
    const messageId=geeksendMessageId(row.request_id,recipient)
    const result=row.results?.[recipient]
    const status=result==='success'?'sent':result==='failed'?'failed':row.status==='submitting'?'pending':row.status
    return {
      id:messageId,origin:row.source==='mail-center'?'mail':'acquisition',messageId,
      requestId:row.request_id,taskId:row.task_id || undefined,recipient,customerId:identifier(row.context?.entityId),
      status,sentAt:time(row.checked_at || row.created_at),
    }
  }))
}

function marketingRecords(rows) {
  return rows.filter(row=>row.updated_at && mailAddress(row.email)).map(row=>({
    id:row.id,campaignId:row.config_id,customerId:row.entity_id,recipient:row.email,status:row.status,
    touchCount:row.touch_count,lastSentAt:time(row.last_sent_at),nextSendAt:time(row.next_send_at),updatedAt:time(row.updated_at),
  }))
}

/** Apply remote stop flags to the local SQL-backed sending guard. */
export async function storeDesktopStops(pool, team, items) {
  for (const item of items) await pool.execute(`INSERT INTO dsh_desktop_mail_stops (team_id,recipient,reason)
    VALUES (?,?,?) ON DUPLICATE KEY UPDATE reason=IF(reason='complained','complained',VALUES(reason))`,
  [team,item.recipient,item.reason])
}

async function* pages(read,signal,cursors,source,limit=5) {
  let after=cursors.get(source) || ''
  for (let page=0;page<limit && !signal.aborted;page++) {
    const rows=await read(after)
    if (!rows.length) {
      cursors.delete(source)
      return
    }
    yield rows
    if (rows.length<pageSize) {
      cursors.delete(source)
      return
    }
    after=rows.at(-1).id
    cursors.set(source,after)
  }
}

/** Synchronize bounded metadata batches from local SQL. Original SQL records remain retryable after restart. */
export function createDesktopSync(settings, createPool, logError) {
  const acquisition=config(settings.home,'acquisition')
  const mail=config(settings.home,'mail-center')
  const pools={
    acquisition:createPool({uri:acquisition.env.DATABASE_URL,timezone:'Z',connectionLimit:2}),
    mail:createPool({uri:mail.env.DATABASE_URL,timezone:'Z',connectionLimit:1}),
  }
  const controller=new AbortController()
  const syncInbox=createInboxProjection(settings,pools.mail,mail)
  const openSchema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8').split(';')
    .find(statement=>statement.includes('CREATE TABLE IF NOT EXISTS dsh_geeksend_opens'))
  const hash=new Map()
  const cursors=new Map()
  let pending, timer
  let status={ lastSyncAt:null,error:null }
  const mark=(type,rows)=>{
    return rows.flatMap(row=>{
      const key=type+':'+row.id
      const next=createHash('sha256').update(JSON.stringify(row)).digest('hex')
      return hash.get(key)===next ? [] : [{key,next,row}]
    })
  }
  async function sendBatch(session,{sends=[],progress=[],provider=false}) {
    const sent=sends.flatMap(row=>mark(provider?'provider:'+row.origin:row.origin,[row]))
    const followed=mark('marketing',progress)
    const request={token:session.token,signal:controller.signal}
    const {json}=await desktopApi(settings,'desktop-sync/records',{...request,body:{
      sends:sent.map(x=>x.row),progress:followed.map(x=>x.row),
      watch:sends.map(({id,origin})=>({id,origin})),
    }})
    for (const entry of [...sent,...followed]) hash.set(entry.key,entry.next)
    for (const open of json.opens) await pools.acquisition.execute(`INSERT INTO dsh_geeksend_opens
      (team_id,owner_id,message_id,opened_at) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE opened_at=LEAST(opened_at,VALUES(opened_at))`,
    [acquisition.team,acquisition.owner,open.messageId,new Date(open.openedAt)])
    const addresses=[...new Set([...sends,...progress].map(row=>row.recipient))]
    if (addresses.length) await storeDesktopStops(pools.acquisition,acquisition.team,
      await desktopMailStops(settings,addresses,controller.signal))
  }
  async function run() {
    const session=desktopSession(settings.home)
    if (!session || session.actor.role==='super_admin') return
    await pools.acquisition.query(openSchema)
    await ensureDesktopMailStops(pools.acquisition)
    for await (const rows of pages(async after=>{
      const [provider]=await pools.acquisition.execute(`SELECT request_id AS id,request_id,task_id,source,recipients,results,
        context,status,created_at,checked_at FROM dsh_geeksend_sends WHERE team_id=? AND owner_id=? AND request_id>?
        ORDER BY request_id LIMIT 100`,[acquisition.team,acquisition.owner,after])
      return provider
    },controller.signal,cursors,'provider',3)) {
      const records=providerRecords(rows)
      for (let offset=0;offset<records.length;offset+=pageSize) {
        await sendBatch(session,{sends:records.slice(offset,offset+pageSize),provider:true})
      }
    }
    for (const [origin,source] of [['acquisition',acquisition],['mail',mail]]) {
      for await (const rows of pages(after=>sendPage(pools[origin],source,after),controller.signal,cursors,origin)) {
        const requests=[...new Set(rows.map(row=>row.request_id).filter(Boolean))]
        const [tasks]=requests.length ? await pools.acquisition.execute(`SELECT request_id,task_id FROM dsh_geeksend_sends
          WHERE team_id=? AND owner_id=? AND request_id IN (${requests.map(()=>'?').join(',')})`,
        [acquisition.team,acquisition.owner,...requests]) : [[]]
        await sendBatch(session,{sends:sendRecords(rows,origin,new Map(tasks.map(row=>[row.request_id,row.task_id])))})
      }
    }
    for await (const rows of pages(after=>marketingPage(pools.acquisition,acquisition,after),controller.signal,cursors,'marketing')) {
      const progress=marketingRecords(rows)
      if (progress.length) await sendBatch(session,{progress})
    }
    await syncInbox(controller.signal)
    status={ lastSyncAt:new Date().toISOString(),error:null }
  }
  function refresh() {
    if (controller.signal.aborted) return
    pending ||= run().catch(error=>{
      if (controller.signal.aborted) return
      status={...status,error:error.status===401?'公司登录已失效，请重新登录':'同步失败，将重试'}
      logError(error.code || error.status || error.name)
    }).finally(()=>{pending=undefined})
    return pending
  }
  return {
    refresh,
    status:()=>status,
    start() { timer=setInterval(refresh,settings.syncIntervalSeconds*1000);void refresh() },
    async close() {
      clearInterval(timer)
      controller.abort()
      await pending
      await Promise.all(Object.values(pools).map(pool=>pool.end()))
    },
  }
}
