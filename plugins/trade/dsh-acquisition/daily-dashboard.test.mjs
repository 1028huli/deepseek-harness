import test from 'node:test'
import assert from 'node:assert/strict'
import { acquisitionDashboardRows, buildDailyDashboard, dashboardWindow, mergeDashboardCustomers } from './daily-dashboard.mjs'
import { readDashboardMailbox } from '../dsh-mail-center/dashboard-mail.mjs'

const window = dashboardWindow(new Date('2026-12-10T02:00:00Z'))
const beforeToday = '2026-12-09T15:59:59Z'
const today = '2026-12-09T16:00:00Z'
const uk = {id:'a1',customerId:'a',company:'UK customer',country:'UK',emails:['a@example.com'],
  candidate:true,candidateOwner:'owner',created:today,emailVerification:{'a@example.com':{status:'valid'}}}
const other = {id:'b',company:'Second customer',country:'South Korea',emails:['b@example.com'],
  candidate:true,candidateOwner:'owner',created:today}

test('uses Shanghai day boundaries, canonical customers and verified email evidence',()=>{
  const collected = acquisitionDashboardRows([
    {...uk,country:'United Kingdom'},{...uk,id:'duplicate'},other,
    {...other,id:'yesterday',created:beforeToday},
    {...other,id:'wrong-owner',candidateOwner:'other'},
    {...other,id:'manually-entered',source:'人工维护'},
  ],'owner')
  const result = buildDailyDashboard({
    profiles:[uk,other],collected,verifiedAvailable:true,
    sends:[{id:'id-one',at:today,messageId:'<one>',entityId:'a',native:true},
      {id:'id-two',at:beforeToday,messageId:'two',entityId:'b',native:true}],
    mailbox:{inbox:[],sends:[{id:'copy',messageId:'one',recipient:'a@example.com',at:today}],
      repliedTo:new Map(),repliedInThread:new Map()},
    humanReplies:[{id:'one',customerId:'a',at:today},{id:'another',customerId:'a',at:today},{id:'old',customerId:'b',at:beforeToday}]
  },window)
  assert.deepEqual(result.metrics,{collected:2,withEmail:2,verified:1,sent:1,replied:1})
  assert.deepEqual(result.countries.map(item=>item.code).sort(),['GB','KR'])
  assert.deepEqual(result.trend.map(day=>day.count),[0,0,0,0,0,1,1])
})

test('inquiries use customer or subject evidence, and reply status uses mailbox, thread and recipient',async()=>{
  const inbound = [
    {id:'followup',mailboxId:'box',messageId:'<second>',threadKey:'a-thread',sender:'a@example.com',subject:'Can you share the samples?',at:'2026-12-10T01:30:00Z'},
    {id:'unmatched',mailboxId:'box',messageId:'<question>',threadKey:'q-thread',sender:'new@example.com',subject:'RFQ for lighting',at:'2026-12-10T00:45:00Z'},
    {id:'second-box',mailboxId:'other-box',messageId:'<that>',threadKey:'b-thread',sender:'b@example.com',subject:'Specs',at:'2026-12-10T00:30:00Z'},
    {id:'answered',mailboxId:'box',messageId:'<from-b>',threadKey:'b-thread',sender:'b@example.com',subject:'Specs',at:'2026-12-10T00:00:00Z'},
    {id:'auto',mailboxId:'box',messageId:'<auto>',sender:'a@example.com',subject:'Out of office',at:'2026-12-09T23:45:00Z'},
    {id:'first',mailboxId:'box',messageId:'<first>',threadKey:'a-thread',sender:'a@example.com',subject:'First thread mail',at:beforeToday},
  ]
  const outgoing = [
    {id:'sent-a',mailboxId:'box',threadKey:'a-thread',inReplyTo:'<first>',recipients:'["a@example.com"]',at:'2026-12-10T01:00:00Z'},
    {id:'sent-b',mailboxId:'box',threadKey:'other-thread',inReplyTo:'<from-b>',recipients:'["b@example.com"]',at:'2026-12-10T01:00:00Z'},
    {id:'wrong-sender',mailboxId:'box',threadKey:'q-thread',inReplyTo:'<question>',recipients:'["a@example.com"]',at:'2026-12-10T01:00:00Z'},
  ]
  const pool = {async execute(sql,params) {
    assert.deepEqual(params.slice(0,2),['owner','team'])
    return [sql.includes("folder_kind='inbox'") ? inbound : sql.includes("folder_kind='sent'") ? outgoing : []]
  }}
  const mailbox = await readDashboardMailbox(pool,'owner','team',window)
  assert.deepEqual(mailbox.sends,[])
  const {inbox} = buildDailyDashboard({profiles:[uk,other],collected:[],mailbox},window)
  assert.equal(inbox.total,4)
  assert.deepEqual(inbox.byCountry.map(item=>[item.code,item.count]),[['KR',2],['',1],['GB',1]])
  assert.deepEqual(inbox.pending.map(row=>row.id),['followup','unmatched','second-box'])
  assert.deepEqual(inbox.answered.map(row=>row.id),['answered'])
})

test('unconnected company sources are unavailable while measured zero is displayed',()=>{
  const result=buildDailyDashboard({profiles:[],collected:[]},window)
  assert.deepEqual(result.metrics,{collected:0,withEmail:0,verified:null,sent:null,replied:null})
  assert.equal(result.inbox,null)
  assert.equal(result.trend,null)
})

test('deduplicates linked customer profiles and preserves verification for the exact address',()=>{
  const native = {...uk,website:'https://www.example.com/contact'}
  const company = {...uk,id:'team-one',customerId:'team-one',website:'example.com',country:'英国',emails:['a@example.com']}
  const newerAddress = {...company,id:'team-two',emails:['new@example.com']}
  const merged = mergeDashboardCustomers([native],[company,newerAddress])
  assert.deepEqual(merged.map(row=>[row.customerId,row.valid]),[['a',true],['a',false]])
  const {metrics} = buildDailyDashboard({profiles:[native,...merged],collected:[...acquisitionDashboardRows([native],'owner'),...merged],verifiedAvailable:true},window)
  assert.deepEqual([metrics.collected,metrics.withEmail,metrics.verified],[1,1,1])
  const conflicting = {...native,id:'different',customerId:'different'}
  assert.equal(mergeDashboardCustomers([native,conflicting],[company])[0].customerId,'team-one')
})

test('separate campaigns count as messages, synced copies count once and details match the customer totals',()=>{
  const send={native:true,at:today,entityId:'customer:a',recipient:'a@example.com',messageId:'first'}
  const sends=[send,{...send,messageId:'second'},{...send,messageId:'third',at:'2026-12-10T01:01:00Z'},
    {...send,messageId:'<FIRST>'},{...send,messageId:'later',at:'2026-12-10T03:00:00Z'},
    {...send,messageId:'previous',at:beforeToday,entityId:'b',recipient:'b@example.com'}]
  const mailbox={inbox:[],sends:[{...send,messageId:'second'},{messageId:'mail',recipient:'b@example.com',at:today}]}
  const daily=buildDailyDashboard({profiles:[uk,other],sends,mailbox,verifiedAvailable:true,
    collected:acquisitionDashboardRows([uk,other],'owner'),
    humanReplies:[{customerId:'a',at:today},{customerId:'a1',at:today}]},window)
  assert.deepEqual(daily.metrics,{collected:2,withEmail:2,verified:1,sent:2,replied:1})
  assert.deepEqual(daily.trend.slice(-2).map(row=>row.count),[1,4])
  for(const [key,count] of Object.entries(daily.metrics))assert.equal(daily.details[key].length,count)
  assert.deepEqual(daily.details.sent.map(row=>[row.company,row.count]),[['UK customer',3],['Second customer',1]])
  assert.equal(daily.details.sent[0].at,'2026-12-10T01:01:00.000Z')
  assert.doesNotMatch(JSON.stringify(daily.details),/@example|messageId|recipient/)
})
