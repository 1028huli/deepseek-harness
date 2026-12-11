import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWorkbenchSummary } from './workbench-summary.mjs'

const now = new Date('2026-12-10T02:00:00Z')
const signals = {humanReplies:[], reviews:[], enrollments:[]}
function customer(id, extra = {}) {
  return {id:'candidate-'+id, customerId:id, company:id, country:'UK', assignee:'owner',
    poolStatus:'owned', history:[], ...extra}
}

test('follow-up dates use Shanghai time and correctly handle duplicates and older reminders',()=>{
  const rows = [
    customer('late',{nextReminder:'2026-12-10 09:30'}),
    customer('tonight',{nextReminder:'2026-12-10'}),
    customer('tomorrow',{nextReminder:'明天 10:01',reminderRecordedAt:'2026-12-09T09:00:00Z'}),
    customer('unknown',{nextReminder:'明天 10:00'}),
    customer('other',{assignee:'other',nextReminder:'2026-12-09'}),
    customer('public',{poolStatus:'public',nextReminder:'2026-12-09'}),
    customer('unsuitable',{salesStage:'unsuitable',nextReminder:'2026-12-09'}),
    customer('late',{id:'duplicate',nextReminder:'2026-12-10 09:30'})
  ]
  const result = buildWorkbenchSummary(rows,'owner',signals,now)
  assert.deepEqual(result.metrics,{today:2,overdue:1,reply:0,automation:0})
  assert.equal(result.undated,1)
  assert.deepEqual(result.items.map(row=>row.company),['late','tomorrow','tonight'])
  assert.equal(result.items[2].reasons[0].dateOnly,true)
})

test('one customer retains distinct reasons and confirmation links, with completed work omitted',()=>{
  const replyAt = '2026-12-10T01:30:00Z'
  const mail = {kind:'mail',status:'read',source:'自动化',messageId:'mail-1',
    at:'2026-12-09T00:00:00Z',openedAt:'2026-12-10T01:35:00Z'}
  const rows = [
    customer('new',{nextReminder:'2026-12-10 09:30',history:[mail,mail]}),
    customer('handled',{history:[{kind:'note',source:'手动',at:'2026-12-10T01:50:00Z'}]}),
    customer('unknown',{poolStatus:'public',history:[{kind:'reply',at:replyAt}]}),
    customer('done')
  ]
  const result = buildWorkbenchSummary(rows,'owner',{
    humanReplies:['new','handled'].map(id=>({customerId:id,id,at:replyAt})),
    reviews:[{customerId:'unknown',at:replyAt}],
    enrollments:[
      {id:'draft',configId:'cfg',entityId:'customer:new',status:'pending',draft:{status:'draft'},updatedAt:replyAt},
      {id:'waiting',configId:'cfg',entityId:'customer:done',status:'waiting',touchCount:1},
      {id:'duplicate',configId:'cfg',entityId:'customer:unknown',status:'reply_pending',updatedAt:replyAt}
    ]
  },now)
  assert.deepEqual(result.metrics,{today:0,overdue:1,reply:1,automation:2})
  assert.deepEqual(result.items.map(row=>row.company),['new','unknown'])
  assert.deepEqual(result.items[0].reasons.map(reason=>reason.bucket),['reply','overdue','automation'])
  assert.deepEqual(result.items[0].reasons[2].target,{type:'task',id:'cfg',enrollmentId:'draft'})
  assert.equal(result.items[1].reasons[0].target.section,'reply')
  assert.equal(result.items[1].reasons.length,1)
  assert.deepEqual(result.activity.filter(event=>event.company==='new').map(event=>event.kind),['opened','reply','sent'])
  assert.ok(result.activity.every(event=>event.company!=='unknown'))
})
