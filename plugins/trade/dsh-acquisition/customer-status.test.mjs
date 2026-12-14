import assert from 'node:assert/strict'
import {test} from 'node:test'
import {matchesCustomerFilters, matchesStatus, progressLabel, scopeStatistics, scopeStatuses} from './customer-status.mjs'

test('采集总表筛选待发和异常，公海池筛选实际投递与回复状态',()=>{
  const collected=scopeStatuses.collected.map(([key])=>key)
  for(const key of ['sent','read','replied'])assert.ok(!collected.includes(key))
  for(const key of ['unsent','queued','send_failed','send_uncertain','address_error'])assert.ok(collected.includes(key))
  for(const key of ['awaiting','read','replied'])assert.ok(scopeStatuses.public.some(([status])=>status===key))
})

test('我的客户所选的评级不会影响其他表',()=>{
  const row={mailStatus:'collected',salesStage:null,grade:null}
  for(const scope of ['collected','public']){
    assert.equal(matchesCustomerFilters(row,scope,'unsent','A'),true)
  }
  assert.equal(matchesCustomerFilters(row,'mine','all','A'),false)
})
test('熟客待评级只匹配没有评级的熟客，成交中可独立筛选',()=>{
  const row={mailStatus:'sent',salesStage:'negotiating',grade:null}
  assert.equal(matchesCustomerFilters(row,'mine','all','unrated'),false)
  assert.equal(matchesCustomerFilters({...row,salesStage:'regular'},'mine','regular','unrated'),true)
  assert.equal(matchesCustomerFilters({...row,salesStage:'regular',grade:'A'},'mine','regular','unrated'),false)
  assert.equal(matchesCustomerFilters(row,'mine','negotiating',''),true)
})
test('回复筛选以展示状态为准，等待发送、无效地址和失败单独归类',()=>{
  const replied={mailStatus:'replied',replied:null}
  assert.equal(matchesStatus(replied,'replied'),true)
  assert.equal(matchesStatus(replied,'awaiting'),false)
  const candidates=[
    {mailStatus:'collected'},
    {mailStatus:'collected',queued:true},
    {mailStatus:'collected',marketingStatus:'send_failed',marketingError:'地址无效，未发送'},
    {mailStatus:'collected',marketingStatus:'send_failed'},
    {mailStatus:'collected',marketingStatus:'send_uncertain'},
    {mailStatus:'sent'}
  ]
  for(const [i,key] of ['unsent','queued','address_error','send_failed','send_uncertain','sent'].entries()){
    assert.deepEqual(candidates.filter(row=>matchesStatus(row,key)),[candidates[i]])
  }
  assert.equal(progressLabel(candidates[2]),'地址错误')
  assert.deepEqual(scopeStatistics('collected',candidates).map(([,count])=>count),[1,1,1,3])
})
test('公海池可区分等待跟进和任务结束，等待发送窗口有独立提示',()=>{
  const waiting={mailStatus:'sent',marketingStatus:'waiting'}
  const ended={...waiting,marketingStatus:'completed'}
  assert.equal(matchesStatus(waiting,'waiting'),true)
  assert.equal(matchesStatus(ended,'completed'),true)
  const timed={...waiting,marketingError:'发送时间：等待当地营业时间'}
  assert.equal(progressLabel(timed),'等待当地营业时间')
  assert.equal(matchesStatus(timed,'waiting'),false)
})
