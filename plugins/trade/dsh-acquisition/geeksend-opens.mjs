import { createHash } from 'node:crypto'
import { geeksendMessageId } from './geeksend-sending.mjs'

/** Produce a shared open-tracking key from the provider task and recipient. */
export function geeksendTaskOpenId(taskId, recipient) {
  return createHash('sha256').update(JSON.stringify([taskId, recipient])).digest('hex')+'@geeksend-task.local.invalid'
}

/** Apply remote open times only to this owner's confirmed local Geeksend sends. */
export async function readRemoteGeeksendOpens(local, remote, owner, team, deliveries) {
  const sends = deliveries.filter(log => {
    if (log.owner_id!==owner || log.dispatch_status!=='sent' || !log.request_id || !log.recipient) return false
    return log.message_id===geeksendMessageId(log.request_id,log.recipient.trim().toLowerCase())
  })
  for (let offset=0;offset<sends.length;offset+=250) {
    const batch=sends.slice(offset,offset+250)
    const requests=[...new Set(batch.map(log=>log.request_id))]
    const [tasks]=await local.execute(`SELECT request_id,task_id FROM dsh_geeksend_sends
      WHERE team_id=? AND owner_id=? AND request_id IN (${requests.map(()=>'?').join(',')})`,[team,owner,...requests])
    const byRequest=new Map(tasks.map(task=>[task.request_id,task.task_id]))
    const keys=batch.map(log=>{
      const taskId=byRequest.get(log.request_id)
      return [log.message_id,taskId && geeksendTaskOpenId(taskId,log.recipient.trim().toLowerCase())].filter(Boolean)
    })
    const unique=[...new Set(keys.flat())]
    const [opens]=await remote.execute(`SELECT message_id,opened_at FROM dsh_geeksend_opens
      WHERE team_id=? AND owner_id=? AND message_id IN (${unique.map(()=>'?').join(',')})`,[team,owner,...unique])
    const times=new Map(opens.map(open=>[open.message_id,open.opened_at]))
    for (const [index, log] of batch.entries()) {
      for (const key of keys[index]) {
        const openedAt=times.get(key)
        if (!openedAt) continue
        log.open_count=Math.max(log.open_count || 0,1)
        if (!log.geeksend_opened_at || openedAt<log.geeksend_opened_at) log.geeksend_opened_at=openedAt
      }
    }
  }
}
