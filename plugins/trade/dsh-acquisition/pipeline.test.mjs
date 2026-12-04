import assert from 'node:assert/strict'
import {test} from 'node:test'
import {project} from './pipeline.mjs'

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
 assert.equal(state([],[manual]).stage,'talking')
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
 assert.equal(project([candidate],[finished],[],[])[0].stage,'talking')
})

test('投递成功与客户回复分别筛选，归属变化不重置已建档客户的评级',()=>{
 const customer={...candidate,customer_id:'profile-1',pool_status:'public'}
 const mail={sameSource:1,recipient:'one@example.test',sent_at:at,subject:'样品'}
 const [waiting]=project([customer],[],[mail],[])
 assert.equal(waiting.replied,null)
 assert.equal(waiting.stage,'talking')
 const [replied]=project([customer],[],[{...mail,replied_at:at}],[
   {candidate_id:'customer:profile-1',stage:'regular',grade:'S',revision:2}
 ])
 assert.equal(replied.replied,at)
 assert.equal(replied.poolStatus,'public')
 assert.equal(replied.grade,'S')
 assert.deepEqual(replied.mailHistory.map(e=>e.kind),['mail','reply'])
})
