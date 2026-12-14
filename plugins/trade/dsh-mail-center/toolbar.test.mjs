import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

// Only the compiled inbox is stubbed. The toolbar, provider dialog and mount run unchanged.
const features='export function createFeatures(){return {initializeMail(){}}}'
const toolbar='<div class="mc-head-actions"><button data-mc-action="add-account">绑定邮箱</button></div>'

async function render(t,mode) {
  const {window}=new JSDOM('<main></main>',{url:'http://127.0.0.1:23080/'})
  const hooks=registerHooks({resolve(specifier,context,next){
    if(specifier==='./features.js')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(features)}
    return next(specifier,context)
  }})
  t.after(()=>{hooks.deregister();window.close()})
  for(const key of ['window','document','MutationObserver','localStorage','sessionStorage','Option','EventSource']){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value:window[key] ?? class {}})
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key]})
  }
  const timer=t.mock.method(globalThis,'setInterval',()=>0)
  const requests=[]
  t.mock.method(globalThis,'fetch',async path=>{
    if(path==='/local-mail-center/views.html')return new Response(toolbar,{headers:{'X-Mail-Center-Mode':mode}})
    requests.push(path)
    return Response.json({configured:true,mailboxes:[],accounts:[]})
  })
  const {mount}=await import('./mount.js?mode='+mode)
  const main=window.document.querySelector('main')
  await mount(main)
  const root=main.firstChild.shadowRoot
  root.querySelector('.mc-head-actions').outerHTML=toolbar
  await Promise.resolve()
  return {root,requests,timer}
}

test('企业版重绘工具栏时保留绑定邮箱，不加载独立版弹窗或查询发件账号',async t=>{
  const {root,requests,timer}=await render(t,'company')
  assert.ok(root.querySelector('[data-mc-action=add-account]'))
  assert.equal(root.querySelector('[data-geeksend-account],.geeksend-dialog'),null)
  assert.deepEqual(requests,[])
  assert.equal(timer.mock.callCount(),0)
})

test('独立版重绘工具栏后仍保留一个手动绑定入口',async t=>{
  const {root,requests}=await render(t,'standalone')
  const buttons=root.querySelectorAll('[data-geeksend-account]')
  assert.equal(buttons.length,1)
  assert.equal(buttons[0].textContent,'Geeksend 发件账号')
  assert.ok(root.querySelector('.geeksend-dialog'))
  assert.deepEqual(requests,['/local-mail-center/api/mail-center/geeksend/accounts'])
})
