import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,mkdirSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { marketingDrafts } from './marketing-drafts.mjs'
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

const owner={ownerId:actor.id,teamId:actor.teamId}
const sender='sales@example.test'
const companyScope={owner:snapshot.owner,team:snapshot.team,sender}
const campaign=(id,scope=companyScope)=>({...owner,id,name:id,status:'running',configJson:JSON.stringify({companyScope:scope})})
const cloud={...source,enterprise:true,mail:async request=>{
  assert.deepEqual(request,{action:'list'})
  return [{email:sender}]
},read:async()=>({...snapshot,verificationConfigured:true,rows:[
  {...row,customerId:'buyer',emailVerification:{[entry.email]:{status:'valid'}}}
]})}

test('统一队列按本机账号和云端成员过滤，保留暂停的自动队列、手动任务和空任务来源',async()=>{
  const store=local(),queue=createLetterQueue(cloud)
  await queue.save(store,actor,{...input,sender})
  await queue.save(store,actor,{...input,sender,enabled:false,revision:1})
  const auto=store.marketingConfigs[0]
  store.marketingConfigs.push(campaign('task',{...companyScope,sender:''}),campaign('empty'),
    campaign('former',{...companyScope,owner:'other'}),campaign('other-company',{...companyScope,team:'other'}),
    campaign('legacy',null),{...campaign('different-user'),ownerId:'other'},{...campaign('different-team'),teamId:'other'})
  const drafts=new Map()
  for(const config of store.marketingConfigs){
    if(config.id==='empty')continue
    const id='enroll_'+config.id
    store.marketingEnrollments.push({...entry,id,entityId:'customer:buyer',configId:config.id,teamId:actor.teamId})
    drafts.set(id,{id,recipient:entry.email,round:1,revision:7,subject:'Intro',body:config.id,status:'draft',requiresAddressReview:true,rewriteSkill:'private'})
  }
  store.marketingEnrollments.push({...entry,id:'foreign',configId:'task',teamId:'other'})
  const summary=await queue.view(store,actor,null,true)
  assert.equal(summary.sources,undefined)
  assert.equal(summary.rows,undefined)
  assert.equal(summary.settings.enabled,false)
  const view=await queue.view(store,actor,drafts)
  assert.deepEqual(view.sources.map(s=>[s.configId,s.source,s.taskStatus]),[
    [auto.id,'auto','paused'],['task','task','running'],['empty','task','running']])
  assert.deepEqual(view.rows.map(r=>r.configId),[auto.id,'task'])
  const task=view.rows[1]
  assert.equal(task.sender,sender)
  assert.equal(task.senderReady,true)
  assert.equal(task.verification,'valid')
  assert.deepEqual(task.draft,{id:'enroll_task',recipient:entry.email,round:1,revision:7,subject:'Intro',body:'task',status:'draft',requiresAddressReview:true})
  drafts.get(task.id).recipient='another@example.test'
  assert.equal((await queue.view(store,actor,drafts)).rows[1].draft,undefined)
  await assert.rejects(queue.view(store,{...actor,id:'other'},drafts),{status:403})
})

test('任务未选发件邮箱时仅沿用当前默认或唯一邮箱，失效的显式选择不替换',async()=>{
  const store=local(),boxes=[{email:sender}]
  const queue=createLetterQueue({...cloud,mail:async()=>boxes})
  const unbound=campaign('new',{...companyScope,sender:''})
  store.marketingConfigs.push(unbound,campaign('unavailable',{...companyScope,sender:'gone@example.test'}))
  const read=async()=> (await queue.view(store,actor,null)).sources
  assert.deepEqual((await read()).map(s=>[s.sender,s.senderReady]),[[sender,true],['gone@example.test',false]])
  boxes.push({email:'b@example.test'})
  assert.equal((await read())[0].senderReady,false)
  await queue.save(store,actor,{...input,sender})
  assert.equal((await read())[0].sender,sender)
  const setup=await queue.campaignSetup(store,actor,{},null,true)
  assert.equal(setup.scope.sender,sender)
  assert.equal(setup.rows[0].id,row.id)
})

test('同一收件人和多收件人历史按消息编号与地址匹配，本机信号不代替云端确认',async()=>{
  const store=local(),queries=[]
  store.marketingConfigs.push(campaign('task'),{...campaign('finished'),status:'done'},campaign('other',{...companyScope,owner:'other'}))
  const email=entry.email,second='second@example.test'
  const log={...owner,entityId:entry.entityId,sequenceId:'task',messageId:'common',to:email,dispatchStatus:'sent',subject:'Intro',openCount:999}
  store.outboundEmailLogs.push(log,{...log,sequenceId:'finished',to:second},{...log,messageId:'missing'},
    {...log,messageId:'alien',sequenceId:'other'},{...log,messageId:'alien',ownerId:'other'})
  store.marketingEnrollments.push({...entry,id:'original',teamId:actor.teamId,configId:'task'})
  const event={openedAt:'open',clickedAt:'click',openCount:2,clickCount:1,repliedAt:'reply',bouncedAt:'bounce',unsubscribedAt:'unsubscribe',complainedAt:'complaint'}
  const queue=createLetterQueue({...cloud,receipts:async query=>{
    queries.push(query)
    return [
      {id:'common',recipients:[email.toUpperCase()],status:'sent',createdAt:'2026-12-02',sender:'actual@example.test',...event},
      {id:'common',recipients:[second],status:'sent',createdAt:'2026-12-01',subject:'Last message',stopReason:'complained'},
      {id:'missing',recipients:[second],status:'sent',createdAt:'2026-12-03'},
      {id:'missing',recipients:[email],status:'uncertain',createdAt:'2026-12-03'},
    ]
  }})
  await queue.view(store,actor,null,true)
  assert.equal(queries.length,0)
  const view=await queue.view(store,actor,new Map())
  assert.deepEqual(queries,[{targets:[{messageId:'common',to:email},{messageId:'common',to:second},{messageId:'missing',to:email}]}])
  assert.deepEqual(view.sent.map(s=>[s.id,s.configId,s.subject,s.email]),[
    ['original','task','Intro',email],[undefined,'finished','Last message',second]])
  assert.equal(view.sent[0].sender,'actual@example.test')
  for(const [key,value] of Object.entries(event))assert.equal(view.sent[0][key],value)
  assert.equal(view.sent[1].openCount,0)
  assert.equal(view.sent[1].stopReason,'complained')
  assert.equal(view.sent[1].complainedAt,undefined)
  assert.match(view.sentNotice,/1 封/)
})

test('企业收据查询失败或成员切换均中止读取，不返回本机替代数据',async()=>{
  const store=local()
  store.marketingConfigs.push(campaign('task'))
  store.outboundEmailLogs.push({...owner,sequenceId:'task',messageId:'sent',to:entry.email,dispatchStatus:'sent'})
  let current='a'
  const queue=createLetterQueue({...cloud,session:()=>current,receipts:async()=>{
    if(current==='a')throw Error('offline')
    current='c'
    return []
  }})
  await assert.rejects(queue.view(store,actor,null),/offline/)
  current='b'
  await assert.rejects(queue.view(store,actor,null),{status:401})
})

test('独立安装显示本机已确认的历史投递和任务绑定邮箱，未确认投递不计入',async()=>{
  const store=local()
  const queue=createLetterQueue({...source,localAccounts:async()=>[{id:'box',status:'ready',email:sender}],
    receipts:()=>assert.fail('独立版不查询云端')})
  store.marketingConfigs.push({...campaign('local'),configJson:JSON.stringify({geeksendAccountId:'box'})})
  const log={...owner,sequenceId:'local',messageId:'sent',to:entry.email,dispatchStatus:'sent',senderEmail:sender,
    sentAt:'2026-12-01',subject:'Hello',firstOpenedAt:'opened',lastClickedAt:'clicked'}
  store.outboundEmailLogs.push(log,{...log,messageId:'pending',dispatchStatus:'pending'},{...log,messageId:'failed',dispatchStatus:'failed'})
  const view=await queue.view(store,actor,null)
  assert.equal(view.sources[0].sender,sender)
  assert.deepEqual(view.sent.map(r=>[r.messageId,r.at,r.sender,r.openedAt,r.clickedAt]),[['sent','2026-12-01',sender,'opened','clicked']])
})

test('统一队列分别展示同一邮箱在两次任务中的云端回执，重复记录和其他账号不计入',async()=>{
  const store=local(),to=entry.email
  store.marketingConfigs.push(campaign('first'),campaign('second'),campaign('other',{...companyScope,owner:'another'}))
  const log={...owner,entityId:entry.entityId,to,dispatchStatus:'sent'}
  const first={...log,sequenceId:'first',messageId:'m1'}
  store.outboundEmailLogs.push(first,{...first},{...log,sequenceId:'second',messageId:'m2'},
    {...log,sequenceId:'other',messageId:'foreign'},{...log,sequenceId:'first',ownerId:'another',messageId:'private'})
  for(const configId of ['first','second']){
    store.marketingEnrollments.push({...entry,id:'row-'+configId,configId,teamId:actor.teamId})
  }
  const receipt={status:'sent',recipients:[to],stopReason:'unsubscribed'}
  const opened={...receipt,id:'m1',createdAt:'2026-12-01',openedAt:'2026-12-02',openCount:2,clickedAt:'2026-12-03'}
  const stopped={...receipt,id:'m2',createdAt:'2026-12-04',unsubscribedAt:'2026-12-05'}
  const queue=createLetterQueue({...cloud,receipts:async({targets})=>{
    assert.deepEqual(targets,[{messageId:'m1',to},{messageId:'m2',to}])
    return [opened,stopped,{...opened},{...receipt,id:'foreign'},{...receipt,id:'private'}]
  }})
  const view=await queue.view(store,actor,new Map())
  assert.equal(view.sentNotice,'')
  assert.deepEqual(view.sent.map(r=>[r.messageId,r.configId,r.id,r.email,r.openCount,r.clickCount,r.unsubscribedAt]),[
    ['m2','second','row-second',to,0,0,stopped.unsubscribedAt],
    ['m1','first','row-first',to,2,1,undefined],
  ])
})

test('客户列表只统计属主匹配且云端已确认的每封邮件，省略主题正文和草稿',async()=>{
  const state=local(),email=entry.email
  state.marketingConfigs.push(campaign('first'),campaign('second'),campaign('foreign',{...companyScope,owner:'other'}))
  const log={...owner,sequenceId:'first',entityId:'customer:buyer',to:email,dispatchStatus:'sent',messageId:'one'}
  state.outboundEmailLogs.push(log,{...log},{...log,messageId:'two',sequenceId:'second',entityId:row.id},
    {...log,messageId:'unknown'},{...log,messageId:'hidden',sequenceId:'foreign'},{...log,messageId:'old',to:'old@example.test'})
  const queue=createLetterQueue({...cloud,receipts:async({targets})=>{
    assert.deepEqual(targets.map(item=>item.messageId),['one','two','unknown'])
    return ['one','two','unknown'].map((id,i)=>({id,status:i===2?'uncertain':'sent',recipients:[email],subject:'private',createdAt:'2026-12-0'+(i+1)}))
  }})
  const report=await queue.view(state,actor,null,'customers')
  assert.deepEqual(report.deliveries,[{id:row.id,email,count:2,at:'2026-12-02'}])
  assert.equal(report.owner,companyScope.owner)
  assert.equal(report.team,companyScope.team)
  assert.equal(report.missing,1)
  assert.equal(report.rows,undefined)
  assert.equal(report.sent,undefined)
})

test('企业发信配置绑定服务器、公司和登录成员，退出后禁止访问',t=>{
  const home=mkdtempSync(join(tmpdir(),'profile-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'trade-admin'))
  const queue=createLetterQueue(letterSource(null,{home,server:'https://example.invalid'},actor.id,actor.teamId,false))
  assert.throws(()=>queue.senderProfileKey(actor),{status:401})
  const login=(teamId,id)=>writeFileSync(join(home,'trade-admin/desktop-session.json'),
    JSON.stringify({actor:{teamId,id,role:'member'},token:'a'.repeat(64),expiresAt:Date.now()+60000}))
  login('company','first')
  const key=queue.senderProfileKey(actor)
  assert.throws(()=>queue.senderProfileKey({...actor,id:'other'}),{status:403})
  login('company','second')
  assert.notEqual(queue.senderProfileKey(actor),key)
  login('other','first')
  assert.notEqual(queue.senderProfileKey(actor),key)
  login('company','first')
  assert.equal(queue.senderProfileKey(actor),key)
})

test('手选任务区分原任务的定时跟进和同地址的新草稿，摘要不包含草稿正文',async()=>{
  const store=local(),queue=createLetterQueue(cloud)
  store.marketingConfigs.push(campaign('prior'),campaign('new'),campaign('other',{...companyScope,owner:'other'}))
  const target={...entry,teamId:actor.teamId}
  store.marketingEnrollments.push(
    {...target,id:'original',configId:'prior',touchCount:1,status:'waiting',nextSendAt:'2099-01-01'},
    {...target,id:'review',configId:'new'},
    {...target,id:'foreign',configId:'other'})
  const draft={recipient:entry.email,status:'draft',round:1,subject:'Private subject',body:'Private body'}
  const drafts=new Map([['review',draft],['foreign',draft]])
  const summary=()=>queue.view(store,actor,drafts,true)
  const state=await summary()
  assert.deepEqual(state.priorRecipients,[entry.email])
  assert.deepEqual(state.pendingRecipients,[entry.email])
  draft.status='queued'
  assert.deepEqual((await summary()).pendingRecipients,[entry.email])
  store.marketingEnrollments[1].touchCount=1
  store.marketingEnrollments[1].status='completed'
  assert.deepEqual((await summary()).pendingRecipients,[])
})

test('删除暂停中的跟进和定时首封只清理本轮草稿，保留收件历史和其他收件人',async t=>{
  const home=mkdtempSync(join(tmpdir(),'cancel-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const drafts=marketingDrafts(home),store=local(),queue=createLetterQueue(cloud)
  for(const id of ['first','second']){
    const candidateIds=id==='first'?['lead']:['lead','another']
    store.marketingConfigs.push({...campaign(id),status:'paused',configJson:JSON.stringify({mode:'manual',candidateIds,companyScope})})
    const e={...entry,id,configId:id,teamId:actor.teamId,nextSendAt:'2099-01-01'}
    store.marketingEnrollments.push(e)
    drafts.put(e,{name:'Intro',revision:1},{subject:'Hello',body:'Hello buyer'},'queued')
  }
  const [first,second]=store.marketingEnrollments
  const another={...second,id:'another',entityId:'another',email:'other@example.test'}
  store.marketingEnrollments.push(another)
  Object.assign(first,{status:'waiting',touchCount:1,lastSentAt:'2026-12-01'})
  store.outboundEmailLogs.push({...owner,requestId:'mk_first_1_try1',dispatchStatus:'sent'})
  await queue.cancel(store,actor,drafts,{...first,revision:0},new Set())
  assert.equal(first.status,'cancelled')
  assert.equal(first.nextSendAt,'')
  assert.equal(first.touchCount,1)
  assert.equal(store.outboundEmailLogs.length,1)
  assert.equal(store.marketingConfigs[0].status,'cancelled')
  assert.equal(second.status,'pending')
  await queue.cancel(store,actor,drafts,{...second,revision:1},new Set())
  assert.equal(second.status,'cancelled')
  assert.equal(another.status,'pending')
  assert.equal(store.marketingConfigs[1].status,'paused')
  const saved=marketingDrafts(home)
  assert.equal(saved.get('second'),undefined)
  assert.equal(saved.get('first').subject,'Hello')
})

test('取消校验登录成员、草稿版本、发送轮次和在途请求，拒绝过期或跨成员操作',async()=>{
  const store=local(),queue=createLetterQueue(cloud)
  const e={...entry,id:'e',configId:'c',teamId:actor.teamId}
  store.marketingConfigs.push(campaign('c'))
  store.marketingEnrollments.push(e)
  const draft={recipient:e.email,revision:2,round:1,status:'queued'}
  const drafts={get:()=>draft,removeQueued:()=>assert.fail('unexpected cleanup')}
  const cancel=(changes={},locks=new Set())=>queue.cancel(store,actor,drafts,{...e,revision:2,...changes},locks)
  for(const changes of [{touchCount:1},{revision:1},{email:'other@example.test'}])await assert.rejects(cancel(changes),{status:409})
  await assert.rejects(cancel({},new Set(['e'])),{status:409})
  for(e.status of ['sending','completed','send_uncertain','cancelled'])await assert.rejects(cancel(),{status:409})
  e.status='pending'
  draft.status='draft'
  await assert.rejects(cancel(),{status:409})
  draft.status='queued'
  for(const dispatchStatus of ['pending','sent','uncertain']){
    store.outboundEmailLogs=[{...owner,requestId:'mk_e_1_try1',dispatchStatus}]
    await assert.rejects(cancel(),{status:409})
  }
  store.marketingConfigs[0]=campaign('c',{...companyScope,owner:'other'})
  await assert.rejects(cancel(),{status:403})
  store.marketingConfigs[0].ownerId='other'
  await assert.rejects(cancel(),{status:404})
  assert.equal(e.status,'pending')
})
