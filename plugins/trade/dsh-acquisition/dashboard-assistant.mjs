const intents = [
  'overview','collected','withEmail','verified','sentCustomers','sentToday','replied','countries',
  'inquiries','inquiryCountries','inquiryCompanies','pending','sentYesterday','sentWeek',
]
const knownIntent = (value) => intents.includes(value)
const questionLimit = 2000
export const assistantSkills = {first:'首封开发信',silent:'未回复跟进',reply:'已回复跟进'}

/** Accepts the dashboard question and an optional previous read-only query. */
export function dashboardQuestion(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const { question, previous, language = 'zh-CN', history = [], skill = '', mode = 'chat', model } = body
  if (typeof question !== 'string' || !question.trim() || question.length > questionLimit ||
      (previous != null && !knownIntent(previous)) || !['zh-CN','en'].includes(language) ||
      !['chat','write'].includes(mode) || (model != null && model!=='codebuddy') ||
      (skill !== '' && !Object.hasOwn(assistantSkills,skill)) || !Array.isArray(history) || history.length > 6 ||
      history.some(turn=>!turn || !['user','assistant'].includes(turn.role) || typeof turn.content !== 'string' || turn.content.length > 1200) ||
      Object.keys(body).some(key=>!['question','previous','language','history','skill','mode','model'].includes(key))) return null
  return {question:question.trim(),previous,language,skill,mode,model,history:history.map(({role,content})=>({role,content}))}
}

const pastDay = /昨天|昨日|yesterday/i
const week = /(?:近|过去|最近)(?:的)?\s*[七7]\s*天|近一周|过去一周|(?:last|past) (?:7|seven) days|(?:last|past) week/i
const otherPeriod = /明天|前天|本月|上月|上周|本周|今年|上半年|\d{1,2}[月日号]|(?:\d{4}-)?\d{1,2}-\d{1,2}|tomorrow|last month|this month|this week/i
const sends = /发信|发件|发送|发[了过出]|发邮件|sent|outbound/i
const inquiries = /询盘|来信|收到.*(?:邮件|信)|inquir(?:y|ies)|enquir(?:y|ies)|received.*(?:mail|email)/i

function directIntent({question,previous}) {
  if (/帮我(?:写|起草|撰写|拟|翻译|分析)|怎么(?:写|回复|跟进)|建议|草稿|润色|rewrite|draft|translate|suggest/i.test(question)) return undefined
  if (otherPeriod.test(question)) return null
  if (week.test(question)) return sends.test(question) || /趋势|trend/i.test(question) || previous?.startsWith('sent') ? 'sentWeek' : null
  if (pastDay.test(question)) return sends.test(question) || previous?.startsWith('sent') ? 'sentYesterday' : null
  if (/概况|总览|总结|怎么样|overview|at a glance/i.test(question)) return 'overview'
  if (/待回复|未回复|还没回复|没回的|未回的|还要回|awaiting reply|unanswered|pending/i.test(question)) return 'pending'
  if (inquiries.test(question)) {
    if (/国家|地区|country|countries/i.test(question)) return 'inquiryCountries'
    if (/公司|企业|compan(?:y|ies)/i.test(question)) return 'inquiryCompanies'
    return 'inquiries'
  }
  if (/哪些国家|哪个国家|国家分布|按国家|哪些地区|countr(?:y|ies)|regions/i.test(question))
    return /^inquir/.test(previous || '') && !/获客|采集|新客户|prospect/i.test(question) ? 'inquiryCountries' : 'countries'
  if (previous?.startsWith('inquir') && /按公司|by company/i.test(question)) return 'inquiryCompanies'
  if (/(?:验证|核验).*(?:通过|有效)|(?:通过|有效).*(?:验证|邮箱)|verified|valid email/i.test(question)) return 'verified'
  if (/有邮箱|有邮件地址|带邮箱|邮箱覆盖|with (?:an? )?email/i.test(question)) return 'withEmail'
  if (/回复.*客户|客户.*回[复信]|多少.*回[复信]|多少.*回了|customers? repl|human replies/i.test(question)) return 'replied'
  if (sends.test(question) && !/请帮我发|替我发|帮我发送|(?:please|can you) send/i.test(question))
    return /\d\s*家|多少家|几家|客户|companies|customers/i.test(question) && !/多少封|几封|邮件数量|emails sent/i.test(question) ? 'sentCustomers' : 'sentToday'
  if (/新(?:增|采集)?.{0,3}(?:客户|公司)|采集[客公]|获客|爬了|爬取|new (?:customers?|companies|leads)|collect(?:ed|ing)/i.test(question)) return 'collected'
  return undefined
}

const copy = {
  zh: {
    unsupported:'我可以查询今日获客、邮箱验证、客户回复、询盘、待回复邮件和近 7 天发信。你想看哪一项？',
    unavailable:'当前账号暂无这项数据。', source:'业务看板', ready:'当前待回复会话',
    collected:'今日新增采集客户',withEmail:'今日采集中有邮箱的客户',verified:'今日采集中邮箱验证通过的客户',
    sentCustomers:'今日成功发信的客户',sentToday:'今日成功发信',replied:'今日确认本人回复的客户',
    countries:'今日采集客户分布',inquiries:'今日收到的询盘',inquiryCountries:'今日询盘按国家 / 地区',inquiryCompanies:'今日询盘按公司',
    sentYesterday:'昨日成功发信',sentWeek:'近 7 天成功发信',overview:'今日业务概况（北京时间）',
    unknownCountry:'未识别国家 / 地区',unknownCompany:'未匹配公司',noSubject:'无主题',
    zero:'暂无记录。',units:{customer:'家',mail:'封',thread:'条'},separator:' ',
  },
  en: {
    unsupported:'Ask about customers collected today, email verification, customer replies, inquiries, pending threads, or emails sent in the last 7 days.',
    unavailable:'This data is unavailable for your account.',source:'Business dashboard',ready:'Threads awaiting a reply',
    collected:'Customers collected today',withEmail:'Customers collected today with an email address',verified:'Customers collected today with a verified address',
    sentCustomers:'Distinct customers successfully emailed today',sentToday:'Emails successfully sent today',replied:'Customers who personally replied today',
    countries:'Customers collected today by country',inquiries:'Inquiries received today',inquiryCountries:'Today’s inquiries by country',inquiryCompanies:'Today’s inquiries by company',
    sentYesterday:'Emails successfully sent yesterday',sentWeek:'Emails successfully sent over the last 7 days',overview:'Today at a glance (Beijing time)',
    unknownCountry:'Unknown country or region',unknownCompany:'Unmatched company',noSubject:'No subject',
    zero:'No records.',units:{customer:'customers',mail:'emails',thread:'threads'},separator:': ',
  },
}

/** Selects a supported read-only query. The optional model receives no CRM data. */
export async function answerDashboardQuestion(input, readSummary, classify) {
  const local = directIntent(input)
  const inferred = local === undefined && classify ? await classify(input,intents) : undefined
  const intent = local || (knownIntent(inferred) ? inferred : undefined)
  const english = input.language === 'en'
  const t = copy[english ? 'en' : 'zh']
  if (!intent) return {text:t.unsupported}
  const data = await readSummary({customerOnly:['collected','withEmail','verified','countries'].includes(intent)})
  const result = {intent,updatedAt:data.updatedAt,timeZone:data.timeZone,source:t.source}
  const {metrics,inbox,trend,countries} = data
  const count = (label,value,unit) => value==null ? `${label} · ${t.unavailable}` : `${label}${t.separator}${value} ${t.units[unit]}`
  const values = {collected:metrics.collected,withEmail:metrics.withEmail,verified:metrics.verified,sentCustomers:metrics.sent,replied:metrics.replied}
  if (intent in values) return {...result,text:count(t[intent],values[intent],'customer')}
  if (intent==='overview') return {...result,text:t.overview,rows:Object.keys(values).map(key=>({text:count(t[key],values[key],'customer')}))}
  if (intent==='inquiries') return {...result,text:count(t.inquiries,inbox?.total,'mail')}
  if (intent==='pending') return {...result,text:count(t.ready,inbox?.pendingCount,'thread'),rows:inbox?.pending.slice(0,5).map(row=>({
    text:[row.company,row.subject || t.noSubject].filter(Boolean).join(' · '),target:{type:'mail',id:row.id,reply:true},
  }))}
  const name = row => (english ? row.english : row.name) || t.unknownCountry
  const groups = {
    countries:[countries,name,'customer'], inquiryCountries:[inbox?.byCountry,name,'mail'],
    inquiryCompanies:[inbox?.byCompany,row=>row.name || t.unknownCompany,'mail'],
  }
  if (intent in groups) {
    const [rows,label,unit] = groups[intent]
    if (!rows?.length) return {...result,text:`${t[intent]} · ${rows ? t.zero : t.unavailable}`}
    return {...result,text:t[intent],rows:rows.slice(0,8).map(row=>({text:count(label(row),row.count,unit)}))}
  }
  const value = intent==='sentWeek' ? trend?.reduce((sum,row)=>sum+row.count,0) : trend?.at(intent==='sentYesterday' ? -2 : -1)?.count
  return {...result,text:count(t[intent],value,'mail'),rows:intent==='sentWeek' ? trend?.map(row=>({text:count(row.date,row.count,'mail')})) : undefined}
}
