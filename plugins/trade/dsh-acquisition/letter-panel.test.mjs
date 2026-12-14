import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { bindLetterPanel } from './letter-panel.js'

async function panel(t){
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
    if(path==='marketing-skills')return {skills:{first:{name:''}}}
    if(!input)return structuredClone(state)
    writes.push({path,input,method})
    if(path==='letter-queue')Object.assign(settings,input)
    else for(const item of input.items){
      const row=state.rows.find(r=>r.id===item.id)
      if(input.action==='save')Object.assign(row.draft,item,{revision:item.revision+1})
      if(input.action==='queue')row.draft.status='queued'
    }
  }
  const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text||'';el.className=cls||'';return el}
  const bound=bindLetterPanel(root,request,node,()=>{})
  await bound.load()
  return {get,root,writes,state,bound}
}

test('待发列表显示五个分类，验证中和无效邮箱不能入队，成功后切到发送队列',async t=>{
  const {get,writes}=await panel(t)
  const summary=()=>Array.from(get('letterTabs').children,b=>b.textContent).join(' | ')
  assert.equal(summary(),'待发草稿 2 | 发送队列 0 | 已发送 0 | 待生成 0 | 需要处理 1')
  get('letterAll').click()
  assert.equal(get('letterQueue').disabled,true)
  get('letterRows').rows[1].querySelector('input').click()
  assert.equal(get('letterQueue').disabled,false)
  get('letterQueue').click()
  await setImmediate()
  assert.deepEqual(writes.map(w=>[w.path,w.input]),[['marketing-configs/letters_id/drafts',{action:'queue',items:[{id:'item0',revision:1}]}]])
  assert.equal(summary(),'待发草稿 1 | 发送队列 1 | 已发送 0 | 待生成 0 | 需要处理 1')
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

test('发信策略保留开发信开关，关闭配置不写入',async t=>{
  const {get,root,writes}=await panel(t)
  root.querySelector('[data-settings=letters]').click()
  await setImmediate()
  get('letterAuto').click()
  get('letterCancel').click()
  assert.equal(writes.length,0)
  root.querySelector('[data-settings=policy]').click()
  await setImmediate()
  get('letterTimed').click()
  get('letterSilent').click()
  get('letterDays').value='5'
  get('letterSave').click()
  await setImmediate()
  assert.deepEqual(writes,[{path:'letter-queue',method:'PUT',input:{enabled:true,automatic:false,timed:true,silent:true,reply:false,rounds:2,days:5,revision:3}}])
})

test('企业待发列表使用云端验证，未绑定邮箱时可编辑草稿，不要求本机密钥',async t=>{
  const {get,root,state,bound,writes}=await panel(t)
  Object.assign(state,{enterprise:true,senderReady:false,senders:[]})
  await bound.load()
  assert.match(get('letterSummary').textContent,/仅生成草稿.*Geeksend 云端验证/)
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
