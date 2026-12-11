import { emailAddresses } from './email-verification.mjs'
import { knownAutomaticReply, replyExcerpt } from './reply-judgment.mjs'

const normalize = value=>String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const clip = (value,limit)=>String(value || '').trim().slice(0,limit)

/** Matches an explicitly named customer among the records already visible to the caller. */
export function matchWritingCustomer(rows,question) {
  const text = normalize(question), addresses = new Set(emailAddresses(question))
  const matches = new Map()
  for (const row of rows) {
    const company = String(row.company || '').normalize('NFKC')
    if (!company) continue
    const emails = emailAddresses([row.email,row.contactEmail,...(row.emails || [])].filter(Boolean).join(' '))
    const name = normalize(company)
    const shortName = normalize(company.replace(/\s*\(.*$/u,'').replace(/\b(?:co|ltd|inc|llc|limited|corporation)\b[.,\s]*/giu,''))
    const aliasMatches = shortName.length>=4 ? text.includes(shortName) : /^[a-z0-9]{3}$/u.test(shortName) &&
      new RegExp(`(?:^|[^a-z0-9])${shortName}(?![a-z0-9])`,'i').test(question)
    const score = emails.some(email=>addresses.has(email)) ? 10000 : name.length>=4 && text.includes(name) ? 100+name.length :
      aliasMatches ? shortName.length : 0
    if (!score) continue
    const key = row.customerId || row.id || name
    const previous = matches.get(key)
    if (!previous || score>previous.score || (score===previous.score && row.business && !previous.row.business)) matches.set(key,{row,emails,score})
  }
  const ranked = [...matches.values()].sort((a,b)=>b.score-a.score)
  const best = ranked[0]
  if (!best) return null
  if (ranked[1]?.score===best.score) return {ambiguous:true}
  const {row,emails} = best
  return {
    company:clip(row.company,200),country:clip(row.country,80),contact:clip(row.contact,160),
    business:clip(row.business || row.description,750),website:clip(row.website,220),
    sent:Boolean(row.sent),replied:Boolean(row.replied),repliedAt:row.replied,emails,
    previousSubject:clip(row.mailHistory?.find(event=>event.kind==='mail' && !['failed','bounced'].includes(event.status))?.subject,200),
  }
}

/** Supplies one confirmed reply from a caller-authorized mailbox to the draft. */
export async function withWritingReply(customer,readReplies) {
  if (!customer?.replied || !readReplies || !customer.emails.length) return customer
  const replies = await Promise.resolve().then(()=>readReplies(customer.emails.slice(0,8),customer.repliedAt)).catch(()=>[])
  const recent = replies.find(mail=>replyExcerpt(mail.content) && !knownAutomaticReply({subject:mail.subject,content:mail.content}))
  return recent ? {...customer,reply:{subject:clip(recent.subject,200),content:replyExcerpt(recent.content,1400)}} : customer
}
