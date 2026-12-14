import assert from 'node:assert/strict'
import {test} from 'node:test'
import {executionView,marketingExecution} from './marketing-execution.mjs'

test('记录同一客户当前轮次的实际步骤，重试与其他客户不串状态',()=>{
  const tracker=marketingExecution()
  const mark=tracker.begin('owner-entry',1)
  mark('address','done','格式通过')
  mark('writing','running','正在写信')
  assert.equal(tracker.current('other-entry'),null)
  assert.equal(executionView(null,tracker.current('owner-entry')).find(step=>step.key==='writing').state,'running')
  mark('writing','done','正文已保存')
  mark('gate','waiting','等待人工审阅并入队')
  const queued=executionView({draft:{status:'queued'}},tracker.current('owner-entry'))
  assert.equal(queued.find(step=>step.key==='gate').detail,'已入队，等待执行检查')
  tracker.begin('owner-entry',2)('gate','waiting','等待当地营业时间')
  assert.equal(tracker.current('owner-entry').round,2)
  assert.deepEqual(executionView({status:'cancelled'},tracker.current('owner-entry')),[])
  assert.equal(executionView(null,tracker.current('owner-entry')).find(step=>step.key==='writing').state,'pending')
})
test('旧任务只根据已有草稿和发信记录显示事实，没有轨迹的分析步骤保持未开始',()=>{
  const view=executionView({touchCount:1,draft:{status:'queued'}},null)
  assert.equal(view.find(step=>step.key==='delivery').detail,'已有 1 封发信记录')
  assert.equal(view.find(step=>step.key==='context').state,'pending')
  assert.equal(executionView({status:'send_failed',lastError:'地址无效，未发送'}).find(step=>step.key==='address').state,'failed')
})
