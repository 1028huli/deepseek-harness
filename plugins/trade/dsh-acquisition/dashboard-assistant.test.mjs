import test from 'node:test'
import assert from 'node:assert/strict'
import { answerDashboardQuestion, dashboardQuestion } from './dashboard-assistant.mjs'
import { respondTradeAssistant } from './assistant-chat.mjs'
import { matchWritingCustomer, withWritingReply } from './assistant-customer.mjs'

const summary = {
  updatedAt:'2026-12-10T09:00:00.000Z',timeZone:'Asia/Shanghai',
  metrics:{collected:7,withEmail:6,verified:0,sent:4,replied:2},
  countries:[{name:'日本',english:'Japan',count:3}],
  inbox:{total:3,pendingCount:1,pending:[{id:'inbox-13',company:'Buyer',subject:'Request for quote'}],
    byCountry:[{name:'日本',count:3}],byCompany:[{name:'Buyer',count:3}]},
  trend:[{date:'2026-12-09',count:11},{date:'2026-12-10',count:8}],
}
const ask = (question,{previous,language,read=()=>summary,classify}={})=>
  answerDashboardQuestion(dashboardQuestion({question,previous,language}),read,classify)

test('reads the newest figures and distinguishes unique companies from sent emails',async()=>{
  let fetched = 0
  const answer = await ask('今天有几个新客户？',{read:options=>{
    assert.equal(options.customerOnly,true)
    fetched++
    return {...summary,metrics:{...summary.metrics,collected:12}}
  },classify:()=>assert.fail('A known query should not call the model')})
  assert.equal(fetched,1)
  assert.equal(answer.text,'今日新增采集客户 12 家')
  assert.equal(answer.updatedAt,summary.updatedAt)
  assert.equal((await ask('今天给多少家客户发了邮件？')).text,'今日成功发信的客户 4 家')
  assert.equal((await ask('今天发了多少封邮件？')).text,'今日成功发信 8 封')
  assert.equal((await ask('昨天呢？',{previous:'sentToday'})).text,'昨日成功发信 11 封')
  assert.equal((await ask('How many emails were sent in the past 7 days?',{language:'en'})).rows.length,2)
})

test('returns only visible dashboard data and keeps unavailable distinct from zero',async()=>{
  assert.equal((await ask('邮箱验证通过了多少？')).text,'今日采集中邮箱验证通过的客户 0 家')
  const pending = await ask('有哪些未回复的客户？')
  assert.deepEqual(pending.rows[0].target,{type:'mail',id:'inbox-13',reply:true})
  const groups = await ask('按公司呢？',{previous:'inquiries'})
  assert.equal(groups.rows[0].text,'Buyer 3 封')
  const restricted = await ask('有哪些邮件待回复？',{read:()=>({...summary,inbox:null})})
  assert.match(restricted.text,/暂无这项数据/)
  assert.equal(restricted.rows,undefined)
})

test('the classifier sees only the question and can choose only a supported read',async()=>{
  const got = await ask('今天进账的线索数量呢？',{classify:(input,allowed)=>{
    assert.equal(input.question,'今天进账的线索数量呢？')
    assert(allowed.includes('collected'))
    return 'collected'
  }})
  assert.equal(got.text,'今日新增采集客户 7 家')
  const rejected = await ask('删掉这家',{classify:()=> 'deleteAll',read:()=>assert.fail('Unsupported query must not read')})
  assert.equal(rejected.intent,undefined)
  assert.equal(dashboardQuestion({question:'今天新增多少',tenantId:'another-tenant'}),null)
  assert.equal(dashboardQuestion({question:'x'.repeat(2001)}),null)
})

test('general dialogue uses conversation history and the selected writing skill',async()=>{
  const input=dashboardQuestion({question:'语气再亲切一点',skill:'reply',history:[{role:'user',content:'请写询价回复'}]})
  const answer=await respondTradeAssistant(input,{
    readSummary:()=>assert.fail('Drafting requires no sales figures'),
    readSkill:key=>({text:key==='reply' ? '先感谢对方询价' : ''}),
    complete:messages=>{
      assert.equal(messages[1].content,'请写询价回复')
      assert.match(messages[2].content,/先感谢对方询价/)
      return 'Thank you for getting in touch.'
    },
  })
  assert.deepEqual(answer,{text:'Thank you for getting in touch.',skill:'已回复跟进'})
})

test('only the registered knowledge service can supply references',async()=>{
  const input=dashboardQuestion({question:'从知识库查找报价审批要求'})
  const unavailable=await respondTradeAssistant(input,{complete:()=>assert.fail('Knowledge is disconnected')})
  assert.match(unavailable.text,/无法查询/)
  const answer=await respondTradeAssistant(input,{
    searchKnowledge:query=>{assert.equal(query,input.question);return [{id:'sample',title:'报价规则',filename:'报价规则.md',excerpt:'先核对交期'}]},
    complete:messages=>{
      assert.match(messages[1].content,/先核对交期/)
      return '先核对交期 [1]。'
    },
  })
  assert.deepEqual(answer.sources,[{number:1,id:'sample',title:'报价规则',filename:'报价规则.md'}])
})

test('chooses a writing skill from the question and works without a picker',async()=>{
  const answer=await respondTradeAssistant(dashboardQuestion({
    question:'请写一封未回复跟进邮件',mode:'chat',model:'codebuddy',
  }),{
    readSkill:key=>{assert.equal(key,'silent');return {text:'采用简短直接的写法'}},
    complete:messages=>{assert.match(messages[1].content,/简短直接/);return JSON.stringify({subject:'Project timeline',body:'Could we revisit the timeline?'})}
  })
  assert.equal(answer.skill,'未回复跟进')
  assert.equal(answer.draft.subject,'Project timeline')
})

test('a named-customer draft reads the CRM, uses the reply skill and retries internal tool text',async()=>{
  const company = 'NER Co., Ltd. (㈜엔이알)'
  const question = `帮我给客户 ${company}写一封邮件`
  const today = summary.updatedAt
  const record = {id:'ner',company,contact:'David',country:'韩国',sent:today,replied:today,emails:['contact@example.com']}
  const customer = await withWritingReply(matchWritingCustomer([record],question),(emails,at)=>{
    assert.deepEqual(emails,['contact@example.com'])
    assert.equal(at,today)
    return [{subject:'Automatic reply',content:'I am away'},{subject:'Samples',content:'Please send details about samples.\n> Private quoted trail'}]
  })
  let calls=0
  const answer = await respondTradeAssistant(dashboardQuestion({question,mode:'chat',model:'codebuddy'}),{
    findCustomer:query=>{assert.equal(query,question);return customer},
    readSkill:key=>{assert.equal(key,'reply');return {text:'回应对方的问题'}},
    searchKnowledge:async()=>[],
    complete:messages=>{
      assert.match(messages[1].content,/David|details about samples/)
      assert.doesNotMatch(messages[1].content,/contact@example.com|Private quoted trail|Automatic reply/)
      if (calls++===0) return 'I’ll look up the customer.\n\n{"tool":"knowledge","argument":"NER Co., Ltd."}'
      return 'Here is the draft:\n```json\n'+JSON.stringify({subject:'Sample details',body:'Hi David,\n\nThank you for asking about samples.'})+'\n```'
    },
  })
  assert.equal(calls,2)
  assert.equal(answer.draft.customer,company)
  assert.match(answer.text,/Subject: Sample details\n\nHi David/)
  assert.equal(answer.skill,'已回复跟进')
  assert.doesNotMatch(answer.text,/"tool"/)
  assert.deepEqual(matchWritingCustomer([record,{...record,id:'different'}],question),{ambiguous:true})
})

test('a tool request preceded by commentary is handled internally',async()=>{
  let rounds=0
  const result=await respondTradeAssistant(dashboardQuestion({question:'请用一句话点评今日进度'}),{
    readSummary:()=>summary,
    complete:messages=>{
      if (rounds++===0) return 'I’ll check the dashboard.\n\n{"tool":"business","argument":"今天新增了几个客户？"}'
      assert.match(messages[1].content,/7 家/)
      return '今天采集了 7 家。'
    },
  })
  assert.equal(result.text,'今天采集了 7 家。')
})
