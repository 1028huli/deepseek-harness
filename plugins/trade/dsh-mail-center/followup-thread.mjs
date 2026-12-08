const messageKey=value=>String(value||'').trim().replace(/^<|>$/g,'')
const time=value=>new Date(value).getTime()
const autoReply=/out.of.office|auto(?:matic)?[- ]?(?:reply|response)|abwesenheitsnotiz|réponse automatique|自动回复|自動回覆/i
const negative=/\bunsubscribe\b|\bopt[- ]?out\b|remove me from|stop (?:sending|emailing)|do not contact|don.t contact|not interested|no thanks|退订|请勿再联系|不感兴趣/i
const firstSource='first-letter-queue'

/** Reconstruct only the mailbox conversation descending from this first email. */
export function threadState(first,logs,messages) {
  const sent=logs.filter(l=>l.source===firstSource && l.entity_id===first.entity_id && l.recipient.toLowerCase()===first.recipient.toLowerCase() && l.dispatch_status==='sent')
  const known=new Set(sent.map(l=>messageKey(l.message_id)).filter(Boolean))
  const linked=new Map(),ordered=[...messages].sort((a,b)=>time(a.sent_at)-time(b.sent_at)||String(a.id).localeCompare(String(b.id)))
  // IMAP may return siblings and replies before their parents, including a manually sent response.
  let changed
  do {
    changed=false
    for(const m of ordered){
      const id=messageKey(m.message_id)
      if(!id || linked.has(id) || (!known.has(id) && !known.has(messageKey(m.in_reply_to))))continue
      linked.set(id,m);known.add(id);changed=true
    }
  }while(changed)
  const history=[...linked.values()].sort((a,b)=>time(a.sent_at)-time(b.sent_at))
  const replies=history.filter(m=>m.direction==='inbound')
  const latest=replies.at(-1)
  const freshText=m=>String(m.body_text || m.snippet || '').split(/\n\s*(?:>|On .{1,300} wrote:|[- ]*Original Message[- ]*|From:|发件人[:：])/i)[0].trim()
  const blocked=logs.some(l=>l.bounced_at) || replies.some(m=>negative.test(m.subject+'\n'+freshText(m)))
  const latestSent=sent.reduce((a,b)=>time(a.sent_at)>=time(b.sent_at)?a:b,first)
  const replied=Boolean(latest || logs.some(l=>l.replied_at))
  const manuallySent=logs.some(l=>l.source!==firstSource && l.dispatch_status==='sent' && time(l.sent_at)>=time(latest?.sent_at||first.sent_at)) ||
    history.some(m=>m.direction==='outbound' && !sent.some(l=>messageKey(l.message_id)===messageKey(m.message_id)) && time(m.sent_at)>=time(latest?.sent_at||first.sent_at))
  const answered=latest && (manuallySent || sent.some(l=>time(l.sent_at)>time(latest.sent_at) && l.request_id!==first.request_id))
  const usableReply=latest && !answered && !autoReply.test(latest.subject) && freshText(latest)
  return {sender:first.sender_email,blocked,manuallySent,replied,
    lastSentAt:new Date(latestSent.sent_at).toISOString(),lastMessageId:messageKey(latestSent.message_id),
    reply:usableReply ? {id:messageKey(latest.message_id),subject:latest.subject,body:freshText(latest).slice(0,6000)} : null,
    history:history.slice(-5).map(m=>({direction:m.direction,subject:m.subject,text:freshText(m).slice(0,1400)}))}
}

export async function readThreadStates(db,{team,owner},parents) {
  if(!parents.length)return {}
  const keys=parents.map(p=>'first-letter:'+p)
  const [firsts]=await db.query("SELECT * FROM outbound_email_logs WHERE team_id=? AND owner_id=? AND request_id IN (?) AND dispatch_status='sent' AND source=?",[team,owner,keys,firstSource])
  if(!firsts.length)return {}
  const addresses=[...new Set(firsts.map(l=>l.recipient))]
  const since=new Date(Math.min(...firsts.map(l=>time(l.sent_at)))-60000)
  const [logs]=await db.query("SELECT request_id,source,entity_id,recipient,sender_email,message_id,dispatch_status,sent_at,replied_at,bounced_at FROM outbound_email_logs WHERE team_id=? AND owner_id=? AND recipient IN (?) AND sent_at>=?",[team,owner,addresses,since])
  const [messages]=await db.query(`SELECT id,message_id,in_reply_to,direction,mailbox_email,from_address,to_addresses,subject,
    LEFT(body_text,8000) AS body_text,snippet,sent_at FROM mail_center_messages WHERE team_id=? AND owner_id=?
    AND sent_at>=? AND ((direction='inbound' AND folder_kind='inbox' AND from_address IN (?)) OR
      (direction='outbound' AND folder_kind='sent' AND mailbox_email IN (?)))`,[team,owner,since,addresses,firsts.map(l=>l.sender_email)])
  const result={}
  for(const first of firsts) {
    const address=first.recipient.toLowerCase(),sender=first.sender_email.toLowerCase()
    const inScope=m=>time(m.sent_at)>=time(first.sent_at)-1000
    const correspondence=messages.filter(m=>inScope(m)&&m.mailbox_email.toLowerCase()===sender &&
      (m.direction==='inbound'?m.from_address.toLowerCase()===address:(String(m.to_addresses).toLowerCase().match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/g)||[]).includes(address)))
    result[first.request_id.slice('first-letter:'.length)]=threadState(first,logs.filter(l=>inScope(l)&&l.recipient.toLowerCase()===address),correspondence)
  }
  return result
}
