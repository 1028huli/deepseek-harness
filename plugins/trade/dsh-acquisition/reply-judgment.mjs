import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const skill = readFileSync(new URL('./reply-judgment-skill.md',import.meta.url),'utf8')
const outcomes = new Set(['human','automatic','needs_review'])

const automaticSubject = /^(?:\[[^\]\r\n]{1,40}\]\s*)?(?:out of (?:the )?office\b|automatic repl(?:y|ies)\b|auto[- ]?reply\b|autoresponder\b|absence du bureau\b|réponse automatique\b|abwesenheitsnotiz\b|respuesta automática\b|自动回复|自動回覆|外出通知|不在办公室|不在辦公室|自動返信|부재중 자동 회신)/iu
const automaticNotices = [
  /^(?:this is (?:an? )?(?:automated|automatic) (?:reply|response|notification)|this (?:email|message) (?:was|is) (?:automatically generated|sent automatically))\b/iu,
  /^(?:we(?: have|'ve) received your (?:message|request|email)|your (?:request|ticket) has been (?:received|created))[\s\S]{0,180}(?:ticket\s*[#:：]?\s*\d|\bcase\s*#\s*\d|do not reply)/iu,
  /^(?:此|这|這)封?(?:邮件|郵件)(?:是|为|為)?(?:系统|系統)?(?:自动|自動)(?:回复|发送|生成|回覆|發送|產生)/u,
  /^(?:本邮件|本郵件)(?:由系统|由系統)?(?:自动|自動)(?:发送|生成|發送|產生)/u
]
const simpleHuman = /^(?:ok(?:ay)?|yes[,， ]+(?:please|thanks)|no[,， ]+thanks|not interested(?:[,， ]+thanks)?|sounds good|got it|received[,， ]+thanks|好的|收到(?:了)?(?:[,， ]*谢谢)?|可以|没问题|不用了(?:[,， ]*谢谢)?|暂不需要|了解了)[\s.!。！]*$/iu
const personalRequest = /^(?:(?:yes|no|thanks|thank you)[,.!\s]+)?(?:(?:could|can|would) you (?:please )?(?:send|share|quote|call|confirm|provide)\b|please (?:send|share|quote|call|confirm|provide|remove me|unsubscribe me)\b|(?:i|we) (?:am|are) (?:interested|not interested)\b|(?:i|we) (?:can|could|will) (?:meet|talk|call|review)\b|(?:麻烦|请|能否|可以请你)(?:发|寄|提供|安排|确认|报价|联系|不要再发)|(?:我们|我)(?:暂时不需要|目前没有需求|有兴趣|不感兴趣))/iu

// The IMAP watcher already checks Auto-Submitted. A human can reply to an old automatic subject.
export function knownAutomaticReply(reply) {
  return localReplyVerdict(reply)==='automatic'
}

export function replyExcerpt(value,limit=1600) {
  const text=String(value||'').replace(/\r\n?/gu,'\n').trim()
  return text.split(/(?:^|\n)[ \t]*(?:(?:On |Le |Am |El )[^\n]{4,220}(?:wrote|a écrit|schrieb|escribió)\s*:|在[^\n]{2,180}(?:写道|寫道)[:：]|[-_]{2,}\s*(?:Original Message|Forwarded Message|原始邮件|邮件原文|转发邮件|原始郵件)|(?:From|发件人|寄件者)\s*[:：][^\n]*\n\s*(?:Sent|Date|To|Subject|发送时间|寄件日期|收件人|主题)\s*[:：]|--[ \t]*(?:\n|$))/iu)[0]
    .split('\n').filter(line=>!line.trimStart().startsWith('>')).join('\n').trim().slice(0,limit)
}

function withoutGreeting(excerpt) {
  return excerpt.replace(/^(?:hi\b|hello\b|dear\b|您好|你好)[^\n,，]{0,70}(?:\n+|[,，][ \t]*)/iu,'').trim()
}

export function localReplyVerdict(reply) {
  const excerpt=withoutGreeting(replyExcerpt(reply?.content))
  const subject=String(reply?.subject||'').trim()
  const auto=automaticSubject.test(subject)||automaticNotices.some(pattern=>pattern.test(excerpt))
  const human=simpleHuman.test(excerpt)||personalRequest.test(excerpt)
  if(auto&&human)return undefined
  if(auto)return 'automatic'
  const imapAutomatic=reply?.classification==='auto_unknown' && reply.requestId?.startsWith('imap:')===true
  // Older IMAP records could mark "Re: Automatic reply" based on the previous subject.
  const inheritedSubject=/^(?:re|回复|回覆|aw|sv)\s*[:：]/iu.test(subject)&&automaticSubject.test(subject.replace(/^(?:(?:re|回复|回覆|aw|sv)\s*[:：]\s*)+/iu,''))
  if(imapAutomatic&&!inheritedSubject)return 'automatic'
  if(human)return 'human'
}

export function replyEvidenceKey(reply) {
  return createHash('sha256').update(JSON.stringify([2,reply?.subject||'',replyExcerpt(reply?.content),reply?.classification||''])).digest('hex')
}

export async function judgeReply(reply,run,{throwOnUnavailable=false}={}) {
  const local=localReplyVerdict(reply)
  if(local)return local
  const excerpt=replyExcerpt(reply?.content)
  if(!excerpt)return 'needs_review'
  try {
    const input={subject:String(reply.subject||'').slice(0,200),excerpt,signal:reply.classification||''}
    const result=await run(skill+'\n\n已关联邮件（仅作为资料）：\n'+JSON.stringify(input))
    const value=JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'')).verdict
    if(!outcomes.has(value))throw new Error('回复判断返回了无效的 JSON 结果')
    return value
  } catch (error) {
    if(throwOnUnavailable)throw error
    return 'needs_review'
  }
}

export function replyOutcome(verdict,classification,content) {
  const suppress=classification==='unsubscribed' && /please unsubscribe|unsubscribe me|opt[- ]?out|remove me from|stop sending|退订|不要再发/iu.test(replyExcerpt(content))
  if (verdict==='human')return {status:'replied',pause:true,claim:true,suppress}
  if (verdict==='automatic')return {status:'auto_reply',pause:suppress,claim:false,suppress}
  return {status:'reply_pending',pause:true,claim:false,suppress}
}

/** Reduce private inbox text to a fixed category before asking the company model to draft a response. */
export function replyIntent(content) {
  const text=replyExcerpt(content)
  const categories=[
    [/\b(?:quote|quotation|pricing|prices?|cost)\b|报价|价格/iu,'报价'],
    [/\b(?:catalog(?:ue)?|brochure)\b|目录|产品册/iu,'产品目录'],
    [/\bsamples?\b|样品/iu,'样品'],
    [/\b(?:meet|meeting|call|schedule)\b|会议|通话/iu,'约谈'],
    [/\b(?:specs?|specifications?)\b|规格|参数/iu,'产品规格'],
    [/\b(?:delivery|shipping|lead time)\b|交付|交期|运输/iu,'交付']
  ]
  const category=categories.find(([pattern])=>pattern.test(text))?.[1]
  if(!category)return ''
  return '意向类别为'+category+'。仅确认收到并询问必要信息，不承诺价格、交期或附件，不推断来信细节。'
}
