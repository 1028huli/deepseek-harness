import assert from 'node:assert/strict'
import {test} from 'node:test'
import {businessHoursService, canSendDuringHours, deliveryHours, readHoursResponse, validateHours} from './business-hours.mjs'

const url='https://example.test/contact'
const raw={
  status:'confirmed',location:'Confirmed London office',timezone:'Europe/London',
  weeklyHours:{mon:[['09:00','12:00'],['13:00','17:00']],tue:[],wed:[],thu:[],fri:[],sat:[],sun:[]},
  dateOverrides:{'2026-08-31':[]},
  sources:[{url,quote:'Monday 09:00–12:00 and 13:00–17:00'}]
}
test('AI 未打开证据页面、时区未知、时间无效时不发送',()=>{
  assert.equal(validateHours(raw,[]).status,'needs_review')
  assert.equal(validateHours({...raw,timezone:'Mars/Now'},[url]).status,'needs_review')
  assert.equal(validateHours({...raw,weeklyHours:{...raw.weeklyHours,mon:[['17:00','09:00']]}},[url]).status,'needs_review')
  assert.equal(canSendDuringHours({status:'checking'}),false)
})
test('验证实际打开页面后按当地时间发送，并遵守午休、夏令时和节假日',()=>{
  const events=[
    {type:'item.completed',item:{type:'web_search',action:{type:'open_page',url}}},
    {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(raw)}},
    {type:'turn.completed'}
  ]
  const hours=readHoursResponse(events.map(value=>JSON.stringify(value)).join('\n'))
  assert.equal(hours.status,'confirmed')
  assert.equal(canSendDuringHours(hours,new Date('2026-08-24T08:30:00Z')),true)
  assert.equal(canSendDuringHours(hours,new Date('2026-08-24T11:30:00Z')),false)
  assert.equal(canSendDuringHours(hours,new Date('2026-08-24T12:00:00Z')),true)
  assert.equal(canSendDuringHours(hours,new Date('2026-08-24T16:00:00Z')),false)
  assert.equal(canSendDuringHours(hours,new Date('2026-08-31T08:30:00Z')),false)
  assert.equal(canSendDuringHours(hours,new Date('2026-12-07T09:00:00Z')),true)
})
test('重复扫描共用核验结果，变更地址后重新核验',async()=>{
  const data=new Map()
  let queries=0
  const store={getHours:id=>data.get(id),saveHours:(id,value)=>data.set(id,value)}
  const service=businessHoursService({store,lookup:async()=>{queries+=1;return validateHours(raw,[url])}})
  const input={company:'Demo',website:url,address:'London'}
  assert.equal(service.resolve('team','owner',input).status,'checking')
  assert.equal(service.resolve('team','owner',input).status,'checking')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(queries,1)
  assert.equal(service.resolve('team','owner',input).status,'confirmed')
  assert.equal(service.resolve('team','owner',{...input,address:'Oxford'}).status,'checking')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(queries,2)
})

test('无营业时间时仅按已知时区的当地工作日 10:00–17:00 兜底',()=>{
  const unverified={status:'needs_review',reason:'无营业时间'}
  const uk=deliveryHours(unverified,'United Kingdom')
  assert.equal(uk.fallback,true)
  assert.equal(canSendDuringHours(uk,new Date('2026-08-24T08:59:00Z')),false)
  assert.equal(canSendDuringHours(uk,new Date('2026-08-24T09:00:00Z')),true)
  assert.equal(canSendDuringHours(uk,new Date('2026-08-24T15:59:00Z')),true)
  assert.equal(canSendDuringHours(uk,new Date('2026-08-24T16:00:00Z')),false)
  assert.equal(canSendDuringHours(uk,new Date('2026-08-29T09:00:00Z')),false)
  assert.equal(deliveryHours(unverified,'United States').status,'needs_review')
  const eastern=validateHours({...raw,status:'needs_review',timezone:'America/New_York'},[url])
  assert.equal(deliveryHours(eastern,'United States').timezone,'America/New_York')
  assert.equal(deliveryHours({status:'checking'},'United Kingdom').status,'checking')
  const verified=validateHours(raw,[url])
  assert.equal(deliveryHours(verified,'United Kingdom'),verified)
})
