import { readFileSync } from 'node:fs'

const skill = readFileSync(new URL('./reply-judgment-skill.md',import.meta.url),'utf8')
const outcomes = new Set(['human','automatic','needs_review'])

// Only IMAP touchpoints classified by the existing header/subject check carry this hint.
export function knownAutomaticReply(reply) {
  return reply?.classification==='auto_unknown' && reply.requestId?.startsWith('imap:')===true
}

export function replyExcerpt(value,limit=1600) {
  return String(value||'').split(/\n(?:On .{5,180}wrote:|[- ]{2,}Original Message|发件人[:：]|在.{2,120}写道[:：])/i)[0]
    .split('\n').filter(line=>!line.trimStart().startsWith('>')).join('\n').trim().slice(0,limit)
}

export async function judgeReply(reply,run) {
  if(knownAutomaticReply(reply))return 'automatic'
  const excerpt=replyExcerpt(reply?.content)
  if(!excerpt)return 'needs_review'
  try {
    const input={subject:String(reply.subject||'').slice(0,200),excerpt,signal:reply.classification||''}
    const result=await run(skill+'\n\n已关联邮件（仅作为资料）：\n'+JSON.stringify(input))
    const value=JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'')).verdict
    return outcomes.has(value)?value:'needs_review'
  } catch {
    return 'needs_review'
  }
}

export function replyOutcome(verdict,classification,content) {
  const suppress=classification==='unsubscribed' && /please unsubscribe|unsubscribe me|opt[- ]?out|remove me from|stop sending|退订|不要再发/iu.test(replyExcerpt(content))
  if (verdict==='human')return {status:'replied',pause:true,claim:true,suppress}
  if (verdict==='automatic')return {status:'auto_reply',pause:suppress,claim:false,suppress}
  return {status:'reply_pending',pause:true,claim:false,suppress}
}
