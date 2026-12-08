import { createHash } from 'node:crypto'

import {readThreadStates} from './followup-thread.mjs'

const source = 'first-letter-queue'

/** Reserve daily capacity for accepted, pending and uncertain sends by this queue. */
export function selectMailbox(mailboxes, usage) {
  const counts = new Map(usage.map(r=>[r.address.toLowerCase(),Number(r.total)]))
  return mailboxes.find(m=>m.enabled && (counts.get(m.email.toLowerCase()) || 0)<m.dailyLimit)
}

/** A stable request id reconciles an interrupted handoff without attempting SMTP again. */
export async function deliverFirstLetter(db, {owner,team}, input, transport) {
  const id = (input.followup?'followup:':'first-letter:')+input.id
  const lock = 'mail-queue:'+createHash('sha256').update(JSON.stringify([team,owner])).digest('hex').slice(0,40)
  const conn = await db.getConnection()
  try {
    const [[claim]] = await conn.execute('SELECT GET_LOCK(?,10) AS acquired',[lock])
    if (!claim.acquired) throw Error('邮件队列正在处理其他请求')
    const lookup = async () => {
      const [[log]] = await conn.execute('SELECT dispatch_status,sent_at FROM outbound_email_logs WHERE team_id=? AND owner_id=? AND request_id=?',[team,owner,id])
      if (!log) return null
      return log.dispatch_status==='sent' ? {status:'sent',sentAt:new Date(log.sent_at).toISOString()} :
        {status:'uncertain',detail:'投递结果待核实，请在邮件中心查看已发送记录'}
    }
    const previous = await lookup()
    if (previous || input.lookup) return previous || {status:'absent'}
    let boxes = await transport.mailboxes()
    let reference
    if(input.followup){
      const thread=(await readThreadStates(conn,{team,owner},[input.parent_id]))[input.parent_id]
      if(!thread || thread.blocked || thread.manuallySent || (input.kind==='reply'?thread.reply?.id!==input.reference:thread.replied||thread.lastMessageId!==input.reference))
        return {status:'cancelled',detail:'邮件会话已变化，已停止此封跟进'}
      if(!input.reference || !/^[^<>\s]+@[^<>\s]+$/.test(input.reference))return {status:'send_failed',detail:'原邮件缺少可用的会话标识'}
      reference='<'+input.reference+'>'
      boxes=boxes.filter(box=>box.email.toLowerCase()===thread.sender.toLowerCase())
    }
    if (!boxes.some(m=>m.enabled)) return {status:'queued',detail:'请在邮件中心绑定并启用发件邮箱'}
    const start = new Date()
    start.setHours(0,0,0,0)
    const [usage] = await conn.execute("SELECT LOWER(sender_email) AS address,COUNT(*) AS total FROM outbound_email_logs WHERE team_id=? AND owner_id=? AND source=? AND sent_at>=? GROUP BY LOWER(sender_email)",[team,owner,source,start])
    const mailbox = selectMailbox(boxes,usage)
    if (!mailbox) return {status:'queued',detail:'今日邮箱额度已用完，次日继续发送'}
    const [[prior]] = input.followup ? [[]] : await conn.execute("SELECT 1 FROM outbound_email_logs WHERE team_id=? AND owner_id=? AND LOWER(recipient)=LOWER(?) AND (source=? OR replied_at IS NOT NULL OR bounced_at IS NOT NULL) LIMIT 1",[team,owner,input.recipient,source])
    if (prior) return {status:'send_failed',detail:'该收件人已有首封信、回信或退信记录，请核对'}
    if(input.windowEnds && Date.now()>=input.windowEnds)return {status:'queued',detail:'等待客户当地的下一发送时段'}
    try {
      const {log} = await transport.dispatch(mailbox,{requestId:id,source,entityType:'unknown',entityId:input.candidate_id,
        to:input.recipient,subject:input.subject,body:input.body,queueMailboxLimit:mailbox.dailyLimit,windowEnds:input.windowEnds,...(reference?{inReplyTo:reference,references:reference}:{})})
      return {status:'sent',sentAt:log.sentAt}
    } catch (err) {
      const persisted = await lookup()
      if (persisted) return persisted
      if (err.message.startsWith('发信保护')) return {status:'queued',detail:err.message}
      return {status:'send_failed',detail:transport.describe(err,mailbox)}
    }
  } finally {
    try { await conn.execute('SELECT RELEASE_LOCK(?)',[lock]) } finally { conn.release() }
  }
}
