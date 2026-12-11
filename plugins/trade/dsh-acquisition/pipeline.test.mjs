import assert from 'node:assert/strict'
import {test} from 'node:test'
import {project,readPipeline} from './pipeline.mjs'
import {geeksendMessageId} from './geeksend-sending.mjs'
import {geeksendTaskOpenId} from './geeksend-opens.mjs'

const candidate={id:'one',company:'Test',contact_info:'one@example.test'}
const at='2026-11-25T09:00:00.000Z'
const task={active:1,items_json:[{candidateId:'one',status:'ready',steps:[]}]}
test('草稿、排队、成功发信、销售跟进依次区分',()=>{
 const state=(tasks=[],logs=[],saved=[])=>project([candidate],tasks,logs,saved)[0]
 assert.equal(state().stage,'collected')
 assert.equal(state([task]).stage,'queued')
 for(const status of ['removed','failed','skipped']) assert.equal(state([{...task,items_json:[{candidateId:'one',status}]}]).stage,'collected')
 assert.equal(state([{...task,active:0}]).stage,'collected')
 const log={sameSource:1,entity_type:'prospect',entity_id:'one',source:'development_email_send',request_id:'auto-flow:123',sent_at:at}
 for(const status of ['uncertain','failed','sending'])assert.equal(state([task],[{...log,dispatch_status:status}]).stage,'queued')
 assert.equal(state([],[{...log,dispatch_status:'sent'}]).taskSent,at)
 const manual={source:'mail-center',recipient:'Person <one@example.test>',sent_at:at,dispatch_status:'sent'}
 assert.equal(state([],[manual]).stage,'sent')
 assert.equal(state([],[manual]).manualSent,at)
 assert.equal(state([task],[manual],[{candidate_id:'one',stage:'unsuitable'}]).stage,'unsuitable')
 assert.equal(state([],[manual],[{candidate_id:'one',stage:'regular',grade:'S'}]).grade,'S')
})
test('自动流待发、跨库发信任务与共享地址',()=>{
 assert.equal(project([candidate],[],[],[],[{id:'one'}])[0].stage,'queued')
 const otherTask={...task,otherDb:1,items_json:[{candidateId:'different',recipient:'one@example.test',status:'ready'}]}
 assert.equal(project([candidate],[otherTask],[],[])[0].queued,true)
 const ambiguous=project([candidate,{...candidate,id:'two'}],[],[{recipient:'one@example.test',sent_at:at}],[])
 assert.ok(ambiguous.every(r=>!r.sent))
 const finished={active:0,items_json:[{candidateId:'one',status:'failed',steps:[{status:'sent',sentAt:at}]}]}
 assert.equal(project([candidate],[finished],[],[])[0].stage,'sent')
})

test('投递成功与客户回复分别筛选，归属变化不重置已建档客户的评级',()=>{
 const customer={...candidate,customer_id:'profile-1',pool_status:'public'}
 const mail={sameSource:1,recipient:'one@example.test',sent_at:at,subject:'样品'}
 const [waiting]=project([customer],[],[mail],[])
 assert.equal(waiting.replied,null)
 assert.equal(waiting.stage,'sent')
 const [replied]=project([customer],[],[{...mail,replied_at:at}],[
   {candidate_id:'customer:profile-1',stage:'regular',grade:'S',revision:2}
 ])
 assert.equal(replied.replied,at)
 assert.equal(replied.poolStatus,'public')
 assert.equal(replied.grade,'S')
 assert.deepEqual(replied.mailHistory.map(e=>e.kind),['mail','reply'])
})

test('跟进状态使用最近一封有结果的邮件，晚到的旧邮件打开信号不覆盖新结果',()=>{
 const log={sameSource:1,entity_type:'candidate',entity_id:'one',sent_at:at,dispatch_status:'sent'}
 const later='2026-11-25T10:00:00.000Z'
 const state=(...logs)=>project([candidate],[],logs,[])[0].mailDelivery
 assert.equal(state(log).status,'sent')
 assert.equal(state({...log,open_count:1}).status,'read')
 assert.equal(state({...log,bounced_at:later,open_count:1}).status,'bounced')
 assert.deepEqual(state({...log,open_count:2},{...log,sent_at:later,dispatch_status:'failed'}),{at:later,status:'failed'})
 assert.equal(state(log,{...log,sent_at:later,dispatch_status:'pending'}).status,'sent')
})

test('人工销售阶段、实际发送及最新营销结果独立显示',async()=>{
 const profile={id:'profile-1',company:'Test',owner_id:'owner',pool_status:'owned',stage:'成交中'}
 const old={id:'old',entity_id:'one',status:'unsuitable'}
 const recent={id:'new',entity_id:'customer:profile-1',status:'send_failed',last_error:'后续发送失败'}
 const pool={async execute(sql) {
   if(sql.includes('FROM website_opportunities c')) return [[{...candidate,customer_id:profile.id}]]
   if(sql.includes('FROM customers c LEFT JOIN')) return [[profile]]
   if(sql.includes('FROM outbound_email_logs l')) return [[{sameSource:1,entity_type:'prospect_candidate',entity_id:'one',sent_at:at,dispatch_status:'sent'}]]
   if(sql.includes('FROM information_schema.tables')) return [[{available:0}]]
   if(sql.includes('FROM marketing_enrollments e')) {
     assert.match(sql,/ORDER BY e.updated_at DESC/)
     return [[recent,old]]
   }
   return [[]]
 }}
 const [row]=await readPipeline(pool,'owner','team')
 assert.equal(row.poolStatus,'owned')
 assert.equal(row.mailStatus,'sent')
 assert.equal(row.marketingStatus,'send_failed')
 assert.equal(row.salesStage,'negotiating')
 assert.equal(row.marketingError,'后续发送失败')
})

test('只读取当前账号本机 Geeksend 发件的公网打开事件',async()=>{
 const recipient='one@example.test'
 const log={sameSource:1,entity_type:'candidate',entity_id:'one',sent_at:at,
   owner_id:'owner',request_id:'request',recipient,dispatch_status:'sent',open_count:0,
   message_id:geeksendMessageId('request',recipient)}
 const pool={async execute(sql,params) {
   if(sql.includes('FROM website_opportunities c')) return [[candidate]]
   if(sql.includes('FROM outbound_email_logs l')) return [[{...log}]]
   if(sql.includes('FROM information_schema.tables')) return [[{available:0}]]
   if(sql.includes('FROM dsh_geeksend_sends')) {
     assert.deepEqual(params,['team','owner','request'])
     return [[{request_id:'request',task_id:'42'}]]
   }
   return [[]]
 }}
 const [unopened]=await readPipeline(pool,'owner','team',{async execute(){return [[]]}})
 assert.equal(unopened.mailDelivery.status,'sent')
 const openedAt='2026-11-25T10:00:00.000Z'
 const taskKey=geeksendTaskOpenId('42',recipient)
 const [read]=await readPipeline(pool,'owner','team',{async execute(sql,params){
   assert.match(sql,/^SELECT message_id,opened_at FROM dsh_geeksend_opens/)
   assert.deepEqual(params,['team','owner',log.message_id,taskKey])
   return [[{message_id:taskKey,opened_at:openedAt}]]
 }})
 assert.equal(read.mailDelivery.status,'read')
 assert.equal(read.mailHistory[0].openedAt,openedAt)
})

test('公海池待确认入口指向该客户的具体回信记录', async () => {
 const profile={id:'profile-1',company:'Test',pool_status:'public',stage:'待回复'}
 const pending={id:'reply-to-review',config_id:'outreach',entity_id:'two',status:'reply_pending'}
 const pool={async execute(sql) {
   if(sql.includes('FROM website_opportunities c')) return [[
     {...candidate,customer_id:profile.id}, {...candidate,id:'two',customer_id:profile.id}
   ]]
   if(sql.includes('FROM customers c LEFT JOIN')) return [[profile]]
   if(sql.includes('FROM information_schema.tables')) return [[{available:0}]]
   if(sql.includes('FROM marketing_enrollments e')) return [[
     {id:'latest-sent',entity_id:'two',status:'waiting'}, pending
   ]]
   return [[]]
 }}
 for(const row of await readPipeline(pool,'owner','team')) {
   assert.equal(row.mailStatus,'reply_pending')
   assert.equal(row.marketingConfigId,'outreach')
   assert.equal(row.marketingEnrollmentId,'reply-to-review')
 }
})
