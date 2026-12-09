import assert from 'node:assert/strict'
import {test} from 'node:test'
import {enrollmentProgress, summarizeTask, taskRuleTags} from './marketing-task-status.mjs'

test('同一目标只计入一项进度，已发客户与已发邮件分别计数',()=>{
  const progress=summarizeTask({mode:'manual',candidateIds:['draft','queued','following','failed','missing','missing']},'running',[
    {entityId:'draft',status:'pending',touchCount:0,draft:{status:'draft'}},
    {entityId:'queued',status:'pending',touchCount:0,draft:{status:'queued'}},
    {entityId:'following',status:'waiting',touchCount:2},
    {entityId:'failed',status:'send_failed',touchCount:1}
  ])
  assert.equal(progress.total,5)
  assert.equal(progress.sent,2)
  assert.equal(progress.messages,3)
  assert.deepEqual(progress.counts,{preparing:1,review:1,queued:1,following:1,done:0,attention:1,stopped:0})
  const ended=summarizeTask({mode:'manual',candidateIds:['skipped']},'done',[])
  assert.equal(ended.counts.stopped,1)
  assert.equal(ended.counts.preparing,0)
})
test('已回复、退订及待核对保留各自进度口径',()=>{
  assert.equal(enrollmentProgress({status:'replied',touchCount:1}),'done')
  assert.equal(enrollmentProgress({status:'unsubscribed',touchCount:1}),'stopped')
  assert.equal(enrollmentProgress({status:'pending',lastError:'发送时间：客户时区待确认'}),'attention')
  assert.equal(enrollmentProgress({status:'retrying',touchCount:0,draft:{status:'queued'}}),'queued')
})
test('邮箱待审阅只计入当前跟进轮次',()=>{
  const draft={status:'draft',round:2,requiresAddressReview:true}
  const entry={status:'waiting',touchCount:1,draft}
  assert.equal(enrollmentProgress(entry),'review')
  assert.equal(enrollmentProgress({...entry,draft:{...draft,status:'queued'}}),'queued')
  assert.equal(enrollmentProgress({...entry,touchCount:2}),'following')
  assert.equal(enrollmentProgress({...entry,status:'completed',lastError:'已跳过此封'}),'stopped')
})
test('规则标签来自写信 Skill、时间和实际任务模式',()=>{
  const tags=taskRuleTags({firstSkillKind:'reply',followUp:false,sendTime:'verified_business',reviewFirst:true})
  assert.deepEqual(tags.map(tag=>tag.label),['回复后发件','上班时间发送','仅发送首封','草稿审阅'])
  assert.deepEqual(taskRuleTags({firstSkillKind:'silent',sendTime:'immediate',businessHours:true,followUp:true,autoDraft:true}).map(tag=>tag.label),
    ['未回复后发件','立即发送','未回复继续跟进','自动投递'])
})
