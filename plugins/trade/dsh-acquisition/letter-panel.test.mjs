import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { bindLetterPanel } from './letter-panel.js'

async function panel(t,beforeRead=()=>{},beforeWrite=()=>{}){
  const {window}=new JSDOM('<html lang="zh-CN"><section></section></html>')
  const {document}=window
  const oldWindow=globalThis.window,oldDocument=globalThis.document
  Object.assign(globalThis,{window,document})
  t.after(()=>{window.close();Object.assign(globalThis,{window:oldWindow,document:oldDocument})})
  const root=document.querySelector('section').attachShadow({mode:'open'})
  root.innerHTML=await readFile(new URL('./panel.html',import.meta.url),'utf8')
  const get=id=>root.getElementById(id)
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  window.HTMLDialogElement.prototype.close=function(){this.open=false}
  window.confirm=()=>true
  const writes=[]
  const settings={enabled:true,automatic:false,timed:false,silent:false,reply:false,rounds:2,days:2,revision:3}
  const state={settings,configured:true,senderReady:true,id:'letters_id',sent:[],rows:['valid','checking','invalid'].map((verification,index)=>({
    id:'item'+index,company:'Company '+index,email:'buyer'+index+'@example.test',status:'pending',touchCount:0,verification,
    draft:{status:'draft',round:1,subject:'Test',body:'Body',revision:1}
  }))}
  async function request(path,input,method){
    if(!input)beforeRead(path)
    if(path==='marketing-skills')return {skills:{first:{name:''}}}
    if(!input)return structuredClone(state)
    beforeWrite(path,input)
    writes.push({path,input,method})
    if(path==='letter-queue/cancel')state.rows.find(row=>row.id===input.id).status='cancelled'
    else if(path==='letter-queue')Object.assign(settings,input)
    else for(const item of input.items){
      const row=state.rows.find(r=>r.id===item.id)
      if(input.action==='save')Object.assign(row.draft,item,{revision:item.revision+1})
      if(input.action==='queue')row.draft.status='queued'
    }
  }
  const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text||'';el.className=cls||'';return el}
  const opened=[]
  const bound=bindLetterPanel(root,request,node,(...args)=>opened.push(args),()=>opened.push('customers'),(...args)=>opened.push(['receipt',...args]))
  await bound.load()
  return {get,root,writes,state,bound,opened}
}

test('发送队列显示五个分类，验证中和无效邮箱不能入队，成功后切到发送队列',async t=>{
  const {get,writes}=await panel(t)
  const summary=()=>Array.from(get('letterTabs').children,b=>b.textContent).join(' | ')
  assert.equal(summary(),'待审阅 2 | 待发送 0 | 已发送 0 | 待生成 0 | 需要处理 1')
  get('letterAll').click()
  assert.equal(get('letterQueue').disabled,true)
  assert.match(get('letterHint').textContent,/已选 2 封.*1 个邮箱未通过验证/)
  get('letterRows').rows[1].querySelector('input').click()
  assert.equal(get('letterQueue').disabled,false)
  get('letterQueue').click()
  await setImmediate()
  assert.deepEqual(writes.map(w=>[w.path,w.input]),[['marketing-configs/letters_id/drafts',{action:'queue',items:[{id:'item0',revision:1}]}]])
  assert.equal(summary(),'待审阅 1 | 待发送 1 | 已发送 0 | 待生成 0 | 需要处理 1')
  assert.equal(get('letterTabs').children[1].getAttribute('aria-pressed'),'true')
})

test('修改草稿只保存到本机，重写使用当前筛选和最新版本，不触发入队',async t=>{
  const {get,writes}=await panel(t)
  get('letterRows').querySelector('button').click()
  get('letterSubject').value='Edited'
  get('letterEditSave').click()
  await setImmediate()
  assert.equal(writes[0].input.items[0].subject,'Edited')
  get('letterSearch').value='Edited'
  get('letterSearch').dispatchEvent(new window.Event('input'))
  get('letterRewrite').click()
  await setImmediate()
  assert.deepEqual(writes.map(w=>w.input.action),['save','rewrite'])
  assert.deepEqual(writes[1].input.items,[{id:'item0',revision:2}])
})

test('发信与跟进配置在同一弹窗，取消不写入，保存只提交当前值',async t=>{
  const {get,root,writes,bound}=await panel(t)
  root.querySelector('[data-settings=letters]').click()
  await setImmediate()
  get('letterAuto').click()
  get('letterCancel').click()
  assert.equal(writes.length,0)
  await bound.openSettings()
  assert.equal(get('letterFollowupLimits').hidden,true)
  get('letterTimed').click()
  get('letterSilent').click()
  assert.equal(get('letterFollowupLimits').hidden,false)
  get('letterDays').value='5'
  get('letterSave').click()
  await setImmediate()
  assert.deepEqual(writes,[{path:'letter-queue',method:'PUT',input:{enabled:true,automatic:false,timed:true,silent:true,reply:false,rounds:2,days:5,revision:3}}])
})

test('企业发送队列使用云端验证，未绑定邮箱时可编辑草稿，不要求本机密钥',async t=>{
  const {get,root,state,bound,writes}=await panel(t)
  Object.assign(state,{enterprise:true,senderReady:false,senders:[]})
  await bound.load()
  assert.match(get('letterSummary').textContent,/Geeksend 云端验证.*自动开发 · 仅生成草稿/)
  assert.match(get('letterNotice').textContent,/邮件中心绑定邮箱/)
  assert.doesNotMatch(get('letterNotice').textContent,/密钥|凭据/)
  get('letterRows').rows[0].querySelector('input').click()
  assert.equal(get('letterQueue').disabled,true)
  state.senders=['seller@example.test']
  root.querySelector('[data-settings=letters]').click()
  await setImmediate()
  assert.equal(get('letterSender').value,state.senders[0])
  get('letterSave').click()
  await setImmediate()
  assert.equal(writes[0].input.sender,state.senders[0])
})

test('审阅后保存并选中最新版本，取消入队不会发送，刷新后取消过期选择',async t=>{
  const {get,state,writes,bound}=await panel(t)
  get('letterRows').querySelector('button').click()
  get('letterSubject').value='Updated'
  get('letterEditSelect').click()
  await setImmediate()
  assert.equal(get('letterRows').rows[0].dataset.selected,'true')
  assert.equal(get('letterQueue').disabled,false)
  window.confirm=()=>false
  get('letterQueue').click()
  assert.deepEqual(writes.map(w=>w.input.action),['save'])
  state.rows[0].draft.revision++
  await bound.load()
  assert.equal(get('letterQueue').disabled,true)
  assert.equal(get('letterRows').rows[0].dataset.selected,'false')
})

test('空队列按分类给出下一步，清空搜索和切换分类不修改队列',async t=>{
  const {get,writes,state,bound,opened}=await panel(t)
  await bound.openTab('queued')
  assert.match(get('letterRows').textContent,/暂无排队中的邮件/)
  get('letterRows').querySelector('button').click()
  assert.equal(get('letterTabs').querySelector('[aria-pressed=true]').dataset.tab,'draft')
  get('letterRows').querySelector('input').click()
  get('letterHint').querySelector('button').click()
  assert.equal(get('letterQueue').disabled,true)
  get('letterSearch').value='unmatched'
  get('letterSearch').dispatchEvent(new window.Event('input'))
  get('letterRows').querySelector('button').click()
  assert.equal(get('letterSearch').value,'')
  await bound.openTab('issue')
  get('letterRows').querySelector('button').click()
  assert.deepEqual(opened[0],['letters_id',false,'item2'])
  state.rows=[]
  await bound.openTab('draft')
  get('letterRows').querySelector('button').click()
  assert.equal(opened[1],'customers')
  state.settings.enabled=false
  await bound.load()
  get('letterRows').querySelector('button').click()
  assert.equal(get('letterSettings').open,true)
  assert.deepEqual(writes,[])
})

test('收起跟进次数时忽略无效输入，按需读取技能，技能服务故障不影响发信设置',async t=>{
  let attempts=0
  const {get,writes,bound}=await panel(t,path=>{
    if(path==='marketing-skills'){attempts++;throw Error('暂时无法读取技能')}
  })
  await bound.openSettings()
  assert.equal(attempts,0)
  get('letterAdvanced').open=true
  await get('letterAdvanced').ontoggle()
  assert.match(get('letterSkill').textContent,/暂时无法读取技能/)
  assert.equal(get('letterWriting').disabled,true)
  get('letterSilent').click()
  get('letterRounds').value='0'
  get('letterSilent').click()
  get('letterSave').click()
  await setImmediate()
  assert.equal(writes[0].input.silent,false)
  assert.equal(writes[0].input.rounds,2)
})

test('刷新失败保留可见草稿，直到重新读到有效状态之前禁止入队和重写',async t=>{
  let failed=false
  const {get,bound}=await panel(t,()=>{if(failed)throw Error('队列已断开')})
  get('letterRows').querySelector('input').click()
  failed=true
  await bound.load()
  assert.equal(get('letterRows').rows.length,2)
  assert.match(get('letterNotice').textContent,/队列已断开/)
  assert.equal(get('letterQueue').disabled,true)
  assert.equal(get('letterRewrite').disabled,true)
  failed=false
  await bound.load()
  assert.equal(get('letterQueue').disabled,false)
})

function draftTask(row,overrides={}){
  return {...row,configId:'manual',source:'task',taskName:'Europe',taskStatus:'running',
    sender:'task@example.test',senderReady:true,verification:'valid',...overrides}
}

test('暂停自动开发不改变手动任务的入队和草稿操作，按来源提交',async t=>{
  const {get,writes,bound,state}=await panel(t)
  state.settings.enabled=false
  state.senderReady=false
  state.rows[1]=draftTask(state.rows[1])
  await bound.openSource('manual')
  assert.equal(get('letterRows').rows.length,1)
  get('letterRows').querySelector('button').click()
  get('letterEditSelect').click()
  await setImmediate()
  assert.equal(get('letterQueue').disabled,false)
  get('letterQueue').click()
  await setImmediate()
  assert.deepEqual(writes.map(w=>[w.path,w.input.action,w.input.items[0].revision]),[
    ['marketing-configs/manual/drafts','save',1],['marketing-configs/manual/drafts','queue',2],
  ])
  assert.equal(get('letterSource').value,'manual')
  assert.equal(get('letterRows').rows.length,1)
  assert.match(get('letterRows').textContent,/Europe/)
})

test('同时勾选不同来源按任务确认，失败后不重提已成功的部分',async t=>{
  const {get,writes,bound,state}=await panel(t,()=>{},path=>{
    if(path==='marketing-configs/manual/drafts')throw Error('任务已暂停')
  })
  state.rows[1]=draftTask(state.rows[1])
  await bound.load()
  get('letterAll').click()
  assert.equal(get('letterQueue').disabled,false)
  get('letterQueue').click()
  await setImmediate()
  assert.deepEqual(writes.map(w=>[w.path,w.input.items.map(i=>i.id)]),[['marketing-configs/letters_id/drafts',['item0']]])
  assert.match(get('letterNotice').textContent,/已确认 1 封.*任务已暂停/)
  assert.equal(get('letterQueue').disabled,true)
  assert.equal(get('letterRows').rows.length,1)
})

test('任务暂停、缺少可用发件人或来源变更时不能沿用授权入队',async t=>{
  const {get,writes,bound,state}=await panel(t)
  state.rows=[draftTask(state.rows[0],{taskStatus:'paused'})]
  await bound.load()
  get('letterAll').click()
  assert.equal(get('letterQueue').disabled,true)
  assert.match(get('letterHint').textContent,/已暂停/)
  Object.assign(state.rows[0],{taskStatus:'running',senderReady:false})
  await bound.load()
  assert.equal(get('letterQueue').disabled,true)
  assert.match(get('letterHint').textContent,/发件邮箱/)
  Object.assign(state.rows[0],{senderReady:true,configId:'different'})
  await bound.load()
  assert.equal(get('letterAll').checked,false)
  assert.equal(get('letterQueue').disabled,true)
  assert.deepEqual(writes,[])
})

test('同收件地址的多封邮件按消息展示五种事件，地址停发不计作每封退订',async t=>{
  const {get,writes,bound,state,opened}=await panel(t)
  const at='2026-12-01T12:00:00Z'
  const first={company:'First',configId:state.id,source:'auto',email:'same@example.test',messageId:'first',
    sender:'auto@example.test',subject:'Hello',at,openedAt:at,openCount:2,clickedAt:at,repliedAt:at,stopReason:'unsubscribed'}
  state.sent=[first,draftTask({...first,company:'Second',messageId:'second',openedAt:null,openCount:0,
    clickedAt:null,repliedAt:null,unsubscribedAt:at,complainedAt:at})]
  await bound.openTab('sent')
  const rows=get('letterRows').rows
  assert.equal(rows.length,2)
  assert.equal(rows[0].querySelectorAll('.mail-signals span').length,5)
  assert.match(rows[0].textContent,/打开 2点击 ✓回复 ✓退订 —投诉 —/)
  assert.match(rows[1].textContent,/打开 —点击 —回复 —退订 ✓投诉 ✓/)
  assert.equal(rows[0].textContent.includes('Second'),false)
  const event=get('letterEvent')
  event.value='unsubscribed'
  event.dispatchEvent(new window.Event('change'))
  assert.equal(rows.length,1)
  rows[0].querySelector('td:last-child button').click()
  assert.deepEqual(opened[0].slice(0,2),['receipt','second'])
  get('letterResetFilters').click()
  get('letterFrom').value='auto@example.test'
  get('letterFrom').dispatchEvent(new window.Event('change'))
  assert.equal(rows.length,1)
  assert.match(rows[0].textContent,/First/)
  assert.deepEqual(writes,[])
})

test('首封有投递回执后，待发送显示下一轮跟进，避免沿用已发送的主题',async t=>{
  const {get,bound,state}=await panel(t)
  state.rows=[draftTask(state.rows[0],{touchCount:1,status:'waiting',nextSendAt:'2099-12-17T06:45:00Z'})]
  state.sent=[{email:state.rows[0].email,at:'2026-12-01T12:00:00Z',subject:'Initial outreach'}]
  await bound.openTab('queued')
  assert.match(get('letterRows').textContent,/第 2 封 · 跟进邮件.*计划跟进，尚未到时间/)
  state.rows[0].nextSendAt='2000-01-01T00:00:00Z'
  await bound.load()
  assert.doesNotMatch(get('letterRows').textContent,/尚未到时间/)
  assert.doesNotMatch(get('letterRows').textContent,/Test|Initial outreach/)
  await bound.openTab('sent')
  assert.match(get('letterRows').textContent,/Initial outreach/)
})

test('从单个任务查看该邮箱全部已发送邮件，精确匹配收件人并保留每封详情',async t=>{
  const {get,bound,state,opened}=await panel(t)
  const email='buyer@example.test',at='2026-12-14T10:00:00Z'
  state.sent=[
    {configId:'new',source:'task',messageId:'second',email,at},
    {configId:'first',source:'task',messageId:'first',email:email.toUpperCase(),at},
    {configId:'other',source:'task',messageId:'other',email:'other'+email,at},
  ]
  await bound.openSource('new')
  const rows=get('letterRows').rows
  assert.equal(rows.length,1)
  const history=rows[0].querySelector('.letter-recipient-history')
  assert.equal(history.textContent,'该邮箱共 2 封')
  history.click()
  assert.equal(get('letterSource').value,'')
  assert.equal(get('letterSearch').value,email)
  assert.equal(rows.length,2)
  assert.match(get('letterCount').textContent,/共 2 封/)
  for(const row of rows)row.querySelector('td:last-child button').click()
  assert.deepEqual(opened.map(call=>call[1]),['second','first'])
  get('letterSearch').value=''
  get('letterSearch').dispatchEvent(new window.Event('input'))
  assert.equal(rows.length,3)
})

test('待发送逐封确认删除，保留同地址其他任务和历史回执，发送中不能删除',async t=>{
  const {get,writes,bound,state}=await panel(t)
  const base=draftTask(state.rows[0],{taskStatus:'paused'})
  base.draft.status='queued'
  state.rows=[{...base,status:'waiting',touchCount:1},{...base,id:'second',configId:'other'},{...base,id:'busy',status:'sending'}]
  state.sent=[{email:base.email,at:'2026-12-01T12:00:00Z',subject:'First'}]
  await bound.openTab('queued')
  const remove=()=>get('letterRows').querySelectorAll('.letter-remove')
  assert.equal(remove().length,2)
  remove()[0].click()
  assert.equal(get('letterDelete').open,true)
  assert.match(get('letterDeleteDetails').textContent,/第 2 封.*buyer0@example.testEurope/)
  assert.deepEqual(writes,[])
  get('letterKeep').click()
  assert.equal(get('letterDelete').open,false)
  assert.deepEqual(writes,[])
  remove()[0].click()
  get('letterDeleteConfirm').click()
  get('letterDeleteConfirm').click()
  await setImmediate()
  assert.equal(writes[0].path,'letter-queue/cancel')
  assert.deepEqual(writes[0].input,{configId:'manual',id:base.id,email:base.email,touchCount:1,revision:0})
  assert.equal(remove().length,1)
  assert.match(get('letterTabs').textContent,/待发送 2已发送 1/)
  remove()[0].click()
  get('letterDeleteConfirm').click()
  await setImmediate()
  assert.deepEqual(writes[1].input,{configId:'other',id:'second',email:base.email,touchCount:0,revision:1})
  assert.equal(remove().length,0)
  await bound.openTab('sent')
  assert.match(get('letterRows').textContent,/First/)
  assert.equal(remove().length,0)
})

test('删除遇到版本冲突，显示原因并刷新队列',async t=>{
  const {get,bound,state}=await panel(t,undefined,()=>{throw Error('邮件已变化')})
  state.rows=[draftTask(state.rows[0],{status:'waiting',touchCount:1})]
  await bound.openTab('queued')
  get('letterRows').querySelector('.letter-remove').click()
  get('letterDeleteConfirm').click()
  await setImmediate()
  assert.match(get('letterNotice').textContent,/邮件已变化/)
  assert.equal(get('letterRows').querySelector('.letter-remove').disabled,false)
})
