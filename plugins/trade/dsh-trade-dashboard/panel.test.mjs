import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { dashboardText, mount } from './panel.js'

test('both company dashboard mail actions open the same dialog and send only on explicit submission', async (t) => {
  const { window } = new JSDOM('<div id="dashboard"></div>', { pretendToBeVisual:true })
  for (const key of ['document','AbortController','AbortSignal']) {
    const original = globalThis[key]
    globalThis[key] = window[key]
    t.after(()=>{if (original === undefined) delete globalThis[key]; else globalThis[key] = original})
  }
  const holder = window.document.getElementById('dashboard')
  const { prototype } = window.HTMLDialogElement
  prototype.showModal = function () { this.open = true }
  prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')) }
  t.after(()=>window.close())

  const id = 'inbox_message_1'
  const path = '/trade-admin/api/business/dashboard/mails/' + id
  const mail = {id,at:'2026-12-11T01:00:00Z',subject:'Catalog request',sender:'buyer@example.test',country:{}}
  let replyAttempts = 0
  let sent = false
  const fetch = t.mock.method(globalThis,'fetch',async (url,{method,body,headers})=>{
    if (method === 'GET') {
      assert.equal(url,path)
      return Response.json({...mail,content:'<strong>Original text</strong>',pending:!sent,canReply:!sent})
    }
    assert.equal(url,path+'/reply')
    assert.equal(headers['x-trade-request'],'1')
    assert.deepEqual(JSON.parse(body),{content:'Thank you'})
    replyAttempts++
    if (replyAttempts === 1) return Response.json({message:'暂时无法发送'},{status:422})
    sent = true
    return Response.json({ok:true})
  })
  const navigate = t.mock.fn()
  const readSummary = async ()=>({
    today:'2026-12-11',updatedAt:'2026-12-11T01:30:00Z',timeZone:'Asia/Shanghai',metrics:{},countries:[],
    inbox:{total:1,pendingCount:sent?0:1,answeredCount:sent?1:0,pending:sent?[]:[mail],answered:sent?[mail]:[]},
  })
  const dispose = mount(holder,dashboardText('zh-CN'),navigate,{companyMail:true,readSummary})
  t.after(dispose)
  await setImmediate()
  const root = holder.firstChild.shadowRoot
  assert.doesNotMatch(root.querySelector('.assistant-welcome').textContent, /知识库/)
  const dialog = root.querySelector('dialog[aria-labelledby="dashboard-mail-title"]')
  const composer = dialog.querySelector('form')
  root.querySelector('.mail-action').click()
  assert.equal(dialog.open,true)
  await setImmediate()
  assert.equal(dialog.querySelector('pre').textContent,'<strong>Original text</strong>')
  assert.equal(dialog.querySelector('pre strong'),null)
  assert.equal(composer.hidden,false)
  assert.equal(fetch.mock.callCount(),1)
  dialog.querySelector('header button').click()

  root.querySelector('.action-button').click()
  await setImmediate()
  assert.equal(dialog.open,true)
  assert.equal(navigate.mock.callCount(),0)
  assert.equal(fetch.mock.callCount(),2)
  const input = composer.querySelector('textarea')
  input.value = 'Thank you'
  composer.requestSubmit()
  await setImmediate()
  assert.equal(dialog.open,true)
  assert.equal(input.value,'Thank you')
  assert.match(dialog.textContent,/暂时无法发送/)
  composer.requestSubmit()
  await setImmediate()
  assert.equal(dialog.open,false)
  assert.equal(root.querySelector('.action-button'),null)
  assert.equal(replyAttempts,2)

  root.querySelectorAll('.reply-queue .tab')[1].click()
  root.querySelector('.mail-action').click()
  await setImmediate()
  assert.equal(dialog.open,true)
  assert.equal(composer.hidden,true)

  dispose()
  t.after(mount(holder,dashboardText('zh-CN'),navigate,{companyMail:true,readSummary,initialMail:{id,reply:true}}))
  await setImmediate()
  const fromOldLink = holder.firstChild.shadowRoot.querySelector('dialog[aria-labelledby="dashboard-mail-title"]')
  assert.equal(fromOldLink.open,true)
  assert.equal(fromOldLink.querySelector('h2').textContent,mail.subject)
  assert.equal(fromOldLink.querySelector('form').hidden,true)
  assert.equal(navigate.mock.callCount(),0)
})

test('customer totals open the matching list and distinguish no replies from unavailable data',async t=>{
  const {window}=new JSDOM('<div id="dashboard"></div>',{pretendToBeVisual:true})
  t.after(()=>window.close())
  for(const key of ['document','AbortController','AbortSignal']){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value:window[key],configurable:true})
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]})
  }
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  window.HTMLDialogElement.prototype.close=function(){this.open=false}
  const holder=window.document.getElementById('dashboard')
  const readSummary=async()=>({
    today:'2026-12-14',updatedAt:'2026-12-14T08:50:00Z',timeZone:'Asia/Shanghai',countries:[],
    metrics:{sent:1,replied:0},details:{sent:[{company:'Example',at:'2026-12-14T08:30:00Z',country:{name:'法国'},count:3}],replied:[]},
  })
  t.after(mount(holder,dashboardText('zh-CN'),()=>{}, {readSummary}))
  await setImmediate()
  const root=holder.firstChild.shadowRoot
  const dialog=root.querySelector('.metric-details')
  assert.equal(root.querySelector('[data-metric=verified]').disabled,true)
  root.querySelector('[data-metric=sent]').click()
  assert.equal(dialog.open,true)
  assert.match(dialog.textContent,/今日发信客户.*1 家.*Example.*法国.*成功发信 3 封.*16:30/)
  dialog.querySelector('button').click()
  assert.equal(dialog.open,false)
  root.querySelector('[data-metric=replied]').click()
  assert.match(dialog.textContent,/今天暂无符合条件的客户/)
  assert.equal(dialog.querySelectorAll('li').length,0)
})
