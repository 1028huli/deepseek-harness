import { knownAutomaticReply } from './reply-judgment.mjs'

const timeZone = 'Asia/Shanghai'
const dayMs = 86_400_000
const dayFormat = new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
const zh = new Intl.DisplayNames('zh-CN',{type:'region',fallback:'none'})
const en = new Intl.DisplayNames('en',{type:'region',fallback:'none'})
const normalize = value=>String(value || '').trim().toLowerCase()
const normalizeId = value=>normalize(value).replace(/^<|>$/g,'')
const time = value=>value ? new Date(value).getTime() : NaN
const countries = new Map()
for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  const code = a+b
  if (new Intl.Locale('und-'+code).region!==code) continue
  const name = zh.of(code), english = en.of(code)
  if (!name || !english) continue
  const entry = {code,name,english}
  for (const alias of [code,name,english]) countries.set(normalize(alias),entry)
}
for (const [code, names] of Object.entries({
  GB:['UK','Great Britain','England','Northern Ireland','Scotland','Wales','英国'],
  KR:['Korea','Republic of Korea','South Korea','韩国','南韩'],
  US:['USA','United States of America','U.S.','美国'],
  AE:['UAE','阿联酋'], VN:['Viet Nam','越南'], CZ:['Czech Republic','捷克共和国'],
  TW:['Taiwan','台湾'], RU:['Russian Federation'], TR:['Turkey'], NL:['Holland'],
})) for (const name of names) countries.set(normalize(name),countries.get(normalize(code)))

function countryInfo(value) {
  const name = String(value || '').trim()
  return countries.get(normalize(name)) || {code:'',name,english:name}
}

function customerKeys(profile) {
  const company = normalize(profile.company)
  if (!company) return []
  const keys = []
  const website = String(profile.website || '').trim()
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : 'https://'+website)
    const host = url.hostname.replace(/^www\./,'')
    if (host) keys.push(JSON.stringify(['website',company,host]))
  } catch { /* A usable website is optional. */ }
  const country = countryInfo(profile.country)
  const region = country.code || normalize(country.name)
  if (region) {
    for (const email of profile.emails || []) keys.push(JSON.stringify(['email',company,region,normalize(email)]))
  }
  return keys
}

export function mergeDashboardCustomers(native, enterprise = []) {
  const owners = new Map()
  for (const profile of native) {
    for (const key of customerKeys(profile)) {
      const existing = owners.get(key)
      if (!owners.has(key) || (existing && (existing.customerId || existing.id)===(profile.customerId || profile.id))) {
        owners.set(key,profile)
      } else owners.set(key,null)
    }
  }
  return enterprise.map(profile=>{
    const matches = customerKeys(profile).map(key=>owners.get(key)).filter(Boolean)
    const identities = new Set(matches.map(match=>match.customerId || match.id))
    if (identities.size!==1) return profile
    return {...profile,customerId:[...identities][0],
      valid:profile.valid || profile.emails?.some(email=>matches.some(match=>match.emailVerification?.[normalize(email)]?.status==='valid'))}
  })
}

export function dashboardWindow(now = new Date()) {
  const today = dayFormat.format(now)
  const start = Date.parse(today+'T00:00:00+08:00')
  const since = start - 6*dayMs
  const days = Array.from({length:7},(_,i)=>dayFormat.format(since+i*dayMs))
  return {today,days,start,since,end:now.getTime(),timeZone}
}

function increment(map, key, info) {
  const bucket = map.get(key)
  if (bucket) bucket.count++
  else map.set(key,{...info,count:1})
}

function sorted(map, label = 'name') {
  return [...map.values()].sort((a,b)=>b.count-a.count || a[label].localeCompare(b[label],'zh-CN'))
}

function groupCountry(map, country) {
  increment(map,country.code || normalize(country.name),country)
}

function messageKey(mail) {
  return normalizeId(mail.messageId) || mail.id
}

function queryRange(value, first, last) {
  const at = time(value)
  return Number.isFinite(at) && first<=at && at<=last
}

function customerDetail(profile,at) {
  return {company:profile?.company || '',country:countryInfo(profile?.country),at:new Date(at).toISOString()}
}

function latestActivity(groups,key,profile,at) {
  const previous=groups.get(key)
  if (!previous || time(at)>time(previous.at)) groups.set(key,customerDetail(profile,at))
}

/** Each source supplies visible profiles and confirmed deliveries. Only matching customers enter the customer totals. */
export function buildDailyDashboard({profiles, collected, sends, mailbox, humanReplies, verifiedAvailable}, window = dashboardWindow()) {
  const {today,days,start,since,end,timeZone} = window
  const byId = new Map(), byEmail = new Map()
  for (const profile of profiles || []) {
    for (const id of new Set([profile.id,profile.customerId,profile.leadId].filter(Boolean))) {
      if (!byId.has(id)) byId.set(id,profile)
    }
    for (const email of profile.emails || []) {
      const key = normalize(email), previous = byEmail.get(key)
      if (!byEmail.has(key) || (previous && (previous.customerId || previous.id) === (profile.customerId || profile.id))) byEmail.set(key,profile)
      else byEmail.set(key,null)
    }
  }

  const todayCustomers = new Map()
  const countryCounts = new Map()
  for (const row of collected || []) {
    if (!queryRange(row.created,start,end)) continue
    const key = row.customerId || row.id
    const existing = todayCustomers.get(key)
    if (existing) {
      for (const email of row.emails || []) existing.emails.add(email)
      existing.valid ||= row.valid
      continue
    }
    todayCustomers.set(key,{emails:new Set(row.emails || []),valid:Boolean(row.valid),detail:customerDetail(row,row.created)})
    groupCountry(countryCounts,countryInfo(row.country))
  }
  const cohort = [...todayCustomers.values()]
  const counts = new Map(days.map(date=>[date,0]))
  const contacted = new Map(), replied = new Map(), mailDates = new Map()
  const customerMessages = new Map()
  for (const event of [...(sends || []),...(mailbox?.sends || [])]) {
    if (!queryRange(event.at,since,end)) continue
    const id = messageKey(event)
    const date = mailDates.get(id) || dayFormat.format(time(event.at))
    if (!mailDates.has(id)) {
      mailDates.set(id,date)
      counts.set(date,counts.get(date)+1)
    }
    if (date===today) {
      const linked = event.native && (byId.get(event.entityId) || byId.get(event.entityId?.replace(/^customer:/,'')))
      const profile = linked || byEmail.get(normalize(event.recipient))
      if (!profile) continue
      const key = profile.customerId || profile.id
      if (!customerMessages.has(key)) customerMessages.set(key,new Set())
      const messages = customerMessages.get(key)
      if (messages.has(id)) continue
      messages.add(id)
      latestActivity(contacted,key,profile,event.at)
    }
  }
  const humanMessageIds = new Set()
  for (const reply of humanReplies || []) {
    if (reply.id?.startsWith('imap:')) humanMessageIds.add(normalizeId(reply.id.slice(5)))
    if (queryRange(reply.at,start,end)) {
      const profile = byId.get(reply.customerId)
      latestActivity(replied,profile?.customerId || reply.customerId,profile,reply.at)
    }
  }

  const inbound = mailbox ? summarizeInbox(mailbox,byEmail,humanMessageIds,window) : null
  const details={
    collected:collected == null ? null : cohort.map(row=>row.detail),
    withEmail:collected == null ? null : cohort.filter(row=>row.emails.size).map(row=>row.detail),
    verified:collected == null || !verifiedAvailable ? null : cohort.filter(row=>row.valid).map(row=>row.detail),
    sent:sends == null && mailbox == null ? null : [...contacted].map(([key,row])=>({...row,count:customerMessages.get(key).size})),
    replied:humanReplies == null ? null : [...replied.values()],
  }
  return {
    updatedAt:new Date(end).toISOString(),today,timeZone,
    metrics:Object.fromEntries(Object.entries(details).map(([key,rows])=>[key,rows?.length ?? null])),
    details,
    countries:collected == null ? null : sorted(countryCounts),
    inbox:inbound,
    trend:sends == null && mailbox == null ? null : [...counts].map(([date,count])=>({date,count})),
  }
}

const inquiryTitle = /\b(?:inquiry|enquiry|rfq|rfi|request for quote|request for quotation|price request|purchase order)\b|询盘|询价|报价请求|报价单|采购询问/iu
const invalidSender = /^(?:mailer-daemon|postmaster|(?:do[-_.]?)?no[-_.]?reply)@/iu

function summarizeInbox(mailbox, byEmail, humanMessageIds, {start,end}) {
  const countries = new Map(), companies = new Map(), seen = new Set(), counted = new Set(), threads = new Map()
  let total = 0
  for (const message of mailbox.inbox) {
    if (!queryRange(message.at,0,end)) continue
    const sender = normalize(message.sender)
    if (!sender || invalidSender.test(sender)) continue
    const human = humanMessageIds.has(normalizeId(message.messageId))
    const profile = byEmail.get(sender)
    if ((!profile && !human && !inquiryTitle.test(message.subject)) ||
        (!human && knownAutomaticReply({subject:message.subject,content:message.snippet}))) continue
    const dedup = JSON.stringify([message.mailboxId,messageKey(message)])
    if (seen.has(dedup)) continue
    seen.add(dedup)
    const country = countryInfo(profile?.country)
    const company = profile?.company || ''
    const id = messageKey(message)
    if (time(message.at)>=start && !counted.has(id)) {
      counted.add(id)
      total++
      groupCountry(countries,country)
      increment(companies,profile?.customerId || profile?.id || '',{name:company})
    }
    const thread = JSON.stringify([message.mailboxId,sender,normalizeId(message.threadKey) || messageKey(message)])
    if (threads.has(thread)) continue
    const replyKey = JSON.stringify([message.mailboxId,sender,normalizeId(message.messageId)])
    const at = time(message.at)
    const answered = mailbox.recordedReplies?.has(message.id) ||
      (mailbox.repliedTo.get(replyKey) || 0)>at || (mailbox.repliedInThread.get(thread) || 0)>at
    threads.set(thread,{id:message.id,at:new Date(at).toISOString(),subject:message.subject,company,country,sender,answered})
  }
  const pending = [], answered = []
  for (const mail of threads.values()) (mail.answered ? answered : pending).push(mail)
  return {total,byCountry:sorted(countries),byCompany:sorted(companies),
    pendingCount:pending.length,answeredCount:answered.length,pending,answered}
}

export async function readDashboardSends(pool, owner, team, {since,end}) {
  const [rows] = await pool.execute(`SELECT id,message_id AS messageId,entity_id AS entityId,
    recipient,sent_at AS at FROM outbound_email_logs
    WHERE owner_id=? AND team_id=? AND sent_at BETWEEN ? AND ? AND COALESCE(dispatch_status,'sent')='sent'`,
  [owner,team,new Date(since),new Date(end)])
  return rows.map(row=>({...row,native:true}))
}

export function acquisitionDashboardRows(rows,owner) {
  return rows.filter(row=>row.candidate && row.candidateOwner===owner &&
    !/手动新增|手动添加|手动录入|人工维护|^manual(?:_create)?$/i.test(row.source || '')).map(row=>({
    ...row, valid:row.emails.some(email=>row.emailVerification?.[email]?.status==='valid')
  }))
}
