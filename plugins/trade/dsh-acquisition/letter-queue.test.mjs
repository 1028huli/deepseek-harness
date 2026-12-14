import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,mkdirSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLetterQueue, letterPlan, letterSource, newLetterTargets } from './letter-queue.mjs'

const actor={id:'device',teamId:'local'}
const local=()=>({marketingConfigs:[],marketingEnrollments:[],outboundEmailLogs:[],persist:async()=>{}})
const row={id:'lead',candidate:true,candidateOwner:'seller',company:'Example',emails:['buyer@example.test'],created:'2020-01-01'}
const snapshot={owner:'seller',team:'company',rows:[row]}
const input={enabled:true,automatic:true,reply:true,silent:true,rounds:2,days:2,revision:0}
const entry={entityId:'lead',email:row.emails[0],touchCount:0,status:'pending'}
const source={team:actor.teamId,owner:actor.id,read:async()=>snapshot,contacted:async()=>new Set(),verification:async()=>new Map(),senderReady:async()=>false}

test('企业队列通过登录会话只读云端客户，登录失效不查询本机客户库',async t=>{
  const home=mkdtempSync(join(tmpdir(),'queue-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'trade-admin'))
  const remote=letterSource({execute:()=>assert.fail('local query')},{home,server:'https://example.invalid'},'device','local',false)
  await assert.rejects(remote.read(),{status:401})
  writeFileSync(join(home,'trade-admin/desktop-session.json'),JSON.stringify({actor:{role:'member',id:'user'},token:'a'.repeat(64),expiresAt:Date.now()+60000}))
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://example.invalid/trade-admin/api/business/workbench/pipeline')
    assert.equal(opts.method,'GET')
    assert.equal(opts.body,undefined)
    return Response.json(snapshot)
  })
  assert.deepEqual(await remote.read(),snapshot)
})

test('首封按客户和邮箱去重，排除公海、其他员工、已发信、已回复及专项任务',()=>{
  const store=local(),config={id:'letters_x',teamId:'local'}
  const sample=(id,fields)=>({...row,id,emails:[id+'@example.test'],...fields})
  store.marketingConfigs.push({id:'mk',teamId:'local',status:'paused',configJson:'{"candidateIds":["busy"]}'})
  store.outboundEmailLogs.push({teamId:'local',to:'already@example.test',dispatchStatus:'sent'})
  const rows=[row,{...row,id:'duplicate'},sample('other',{candidateOwner:'other'}),sample('public',{poolStatus:'public'}),
    sample('missing',{emails:[]}),sample('held',{customerId:'held',assignee:'other'}),sample('sent',{sent:'y'}),
    sample('busy'),sample('already'),sample('reply',{replied:true}),sample('task',{queued:true}),sample('unfit',{stage:'unsuitable'}),
    sample('one',{customerId:'shared',assignee:'seller'}),sample('two',{customerId:'shared',assignee:'seller'})]
  assert.deepEqual(newLetterTargets(store,config,{...snapshot,rows}).map(r=>r.id),['lead','one'])
  store.marketingEnrollments.push({...entry,configId:config.id})
  assert.deepEqual(newLetterTargets(store,config,snapshot),[])
})

test('配置按设备账号和版本保存，历史客户不自动发送，关闭队列立即阻止投递',async()=>{
  const queue=createLetterQueue(source),store=local()
  const initial=await queue.view(store,actor,null)
  assert.equal(initial.settings.enabled,false)
  assert.equal(initial.settings.automatic,false)
  await assert.rejects(queue.save(store,{...actor,id:'other'},input),{status:403})
  const settings=await queue.save(store,actor,input)
  await assert.rejects(queue.save(store,actor,input),{status:409})
  assert.equal(letterPlan(settings,entry,row).automatic,false)
  const fresh={...row,created:'2100-01-01'}
  assert.equal(letterPlan(settings,entry,fresh).automatic,true)
  assert.equal(letterPlan(settings,entry,{...fresh,sent:true}).kind,undefined)
  const [config]=store.marketingConfigs
  assert.deepEqual(await queue.check(store,config,entry),row)
  await queue.save(store,actor,{...settings,enabled:false})
  assert.equal(await queue.check(store,config,entry),undefined)
  assert.equal(store.marketingConfigs.length,1)
})

test('客户转入公海、邮箱改变、云端账号变化或接口失败均停止投递',async()=>{
  let directory=snapshot
  const queue=createLetterQueue({...source,read:async()=>directory}),store=local()
  const settings=await queue.save(store,actor,input)
  const [config]=store.marketingConfigs
  directory={...snapshot,rows:[{...row,poolStatus:'public'}]}
  assert.equal(await queue.check(store,config,entry),undefined)
  directory={...snapshot,rows:[{...row,emails:['updated@example.test']}]}
  assert.equal(letterPlan(settings,entry,await queue.check(store,config,entry)).kind,undefined)
  directory={...snapshot,team:'another'}
  assert.equal(await queue.scan(store,config),null)
  assert.match((await queue.view(store,actor,null)).issue,/暂停/)
  directory=Promise.reject(new Error('offline'))
  await assert.rejects(queue.check(store,config,entry),/offline/)
})

test('按间隔与次数跟进，仅真实、有内容、晚于上一次发送的回复可触发回信',()=>{
  const settings={...input,replySince:'2021-01-01'}
  const sent={...entry,touchCount:1,lastSentAt:'2022-01-01'}
  assert.equal(letterPlan(settings,sent,row).kind,'silent')
  assert.ok(letterPlan(settings,{...sent,lastSentAt:new Date().toISOString()},row).due)
  assert.equal(letterPlan(settings,{...sent,touchCount:3},row).kind,undefined)
  const reply={at:'2023-02-01',key:'reply',content:'Please send a quote'}
  assert.equal(letterPlan(settings,sent,row,reply,'human').kind,'reply')
  for(const verdict of ['automatic','needs_review',undefined])assert.equal(letterPlan(settings,sent,row,reply,verdict).kind,undefined)
  for(const change of [{content:''},{content:'unsubscribe me'},{at:sent.lastSentAt},{classification:'rejected'}]){
    assert.equal(letterPlan(settings,sent,row,{...reply,...change},'human').kind,undefined)
  }
})

test('企业队列只采信本次公司接口的验证结果，手动入队和投递前都核对',async()=>{
  let state='valid',enabled=true
  const box={email:'seller@example.test',dailyLimit:20}
  const queue=createLetterQueue({...source,enterprise:true,configured:false,
    verification:()=>assert.fail('不能读取本机验证结果'),
    mail:async request=>{assert.equal(request.action,'list');return [box]},
    read:async()=>({...snapshot,verificationConfigured:enabled,rows:[{...row,emailVerification:{[entry.email]:{status:state}}}]})})
  const store=local()
  await queue.save(store,actor,{...input,sender:box.email})
  const [config]=store.marketingConfigs
  store.marketingEnrollments.push({...entry,configId:config.id,teamId:actor.teamId})
  const view=()=>queue.view(store,actor,new Map())
  assert.equal((await view()).senderReady,true)
  assert.equal((await view()).rows[0].verification,'valid')
  assert.equal(await queue.approval(store,config,[entry]),true)
  for(state of ['invalid','unknown','checking','queued','bad',undefined]){
    assert.equal(await queue.approval(store,config,[entry]),false)
    assert.equal(await queue.check(store,config,entry),undefined)
  }
  state='valid'
  enabled=false
  assert.equal((await view()).rows[0].verification,'unconfigured')
  assert.equal(await queue.approval(store,config,[entry]),false)
})

test('企业写信复用当前公司的模型权限，不选个人模型或停用的模型',async t=>{
  const home=mkdtempSync(join(tmpdir(),'letter-model-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'trade-admin'))
  const remote=letterSource(null,{home,server:'https://example.invalid'},'device','local',false)
  writeFileSync(join(home,'trade-admin/desktop-session.json'),JSON.stringify({actor:{role:'member',id:'user'},token:'a'.repeat(64),expiresAt:Date.now()+60000}))
  const rows=[{scope:'company',id:'shared',enabled:true},{scope:'personal',enabled:true,isDefault:true},{scope:'company',enabled:false,isDefault:true}]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.headers['x-trade-model-owner'],'user')
    if(url.endsWith('/models'))return Response.json({owner:'user',platform:false,rows})
    assert.ok(url.endsWith('/model-chat'))
    assert.deepEqual(JSON.parse(opts.body),{modelId:'shared',request:{messages:[{role:'user',content:'Facts'}]}})
    return Response.json({choices:[{message:{content:'test'}}]})
  })
  assert.equal(await remote.write('Facts'),'test')
  rows[0].enabled=false
  await assert.rejects(remote.write('Facts'),{status:409})
})

test('企业手动任务使用公司客户、收件地址、验证和当前可发邮箱，换公司时拒绝复用',async()=>{
  const store=local(),box={email:'seller@example.test'}
  const person={...row,emailVerification:{[entry.email]:{status:'valid'}}}
  const remote={...snapshot,verificationConfigured:true,rows:[person]}
  const queue=createLetterQueue({...source,enterprise:true,read:async()=>remote,mail:async()=>[box]})
  const rules={mode:'manual',candidateIds:[row.id],recipientOverrides:{[row.id]:entry.email}}
  const companyScope=await queue.campaignScope(store,actor,rules,undefined,true)
  assert.equal(companyScope.sender,box.email)
  const config={id:'mk',ownerId:actor.id,teamId:actor.teamId,status:'running',configJson:JSON.stringify({...rules,companyScope})}
  store.marketingConfigs.push(config)
  assert.equal(await queue.approval(store,config,[entry]),true)
  person.emailVerification[entry.email].status='checking'
  assert.equal(await queue.approval(store,config,[entry]),false)
  person.candidateOwner='other'
  assert.deepEqual((await queue.campaignScan(store,config)).targets,[])
  person.candidateOwner=snapshot.owner
  person.emails=['new@example.test']
  assert.deepEqual((await queue.campaignScan(store,config)).targets,[])
  remote.team='different'
  await assert.rejects(queue.campaignScan(store,config),{status:409})
  await assert.rejects(queue.campaignScope(store,actor,rules,companyScope,true),{status:403})
})

test('云端其他设备有记录时不重复发送，当前任务已发记录仍可跟进，收到退信立即停发',async()=>{
  const store=local()
  const history=[{id:'cloud-send',recipients:[entry.email],status:'sent'}]
  const queue=createLetterQueue({...source,enterprise:true,history:async()=>history,
    read:async()=>({...snapshot,verificationConfigured:true,rows:[{...row,emailVerification:{[entry.email]:{status:'valid'}}}]})})
  await queue.save(store,actor,input)
  const [config]=store.marketingConfigs
  assert.deepEqual((await queue.scan(store,config)).targets,[])
  store.outboundEmailLogs.push({messageId:'cloud-send',dispatchStatus:'sent',teamId:actor.teamId,ownerId:actor.id,sequenceId:config.id,to:entry.email})
  assert.equal((await queue.check(store,config,{...entry,touchCount:1})).id,row.id)
  history[0].bouncedAt='2026-01-01'
  assert.equal(await queue.check(store,config,{...entry,touchCount:1}),undefined)
})
