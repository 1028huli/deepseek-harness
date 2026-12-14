import { createFeatures } from './features.js'

const prefix = '/local-mail-center'
let instance
let dashboardMail
export function setDashboardMailTarget(target) {
  dashboardMail=target
}
async function loadViews() {
  const reply = await fetch(prefix + '/views.html')
  if (!reply.ok) throw Error('读取插件资源失败（' + reply.status + '）')
  return {html:await reply.text(),standalone:reply.headers.get('X-Mail-Center-Mode')==='standalone'}
}
function scopedStorage(storage) {
  const prefix = 'dsh.mail.'
  const keys=()=>Object.keys(storage).filter(key=>key.startsWith(prefix)).map(key=>key.slice(prefix.length))
  const methods={
    getItem: key=>storage.getItem(prefix+key),
    setItem: (key,value)=>storage.setItem(prefix+key,value),
    removeItem: key=>storage.removeItem(prefix+key),
    key: i=>keys()[i] ?? null,
    get length(){return keys().length},
  }
  return new Proxy(methods,{
    ownKeys:keys,
    getOwnPropertyDescriptor:(_,key)=>storage.getItem(prefix+String(key))===null?undefined:{configurable:true,enumerable:true},
    get:(obj,key)=>key in obj?obj[key]:storage.getItem(prefix+String(key)),
  })

}
function scopedObject(target, overrides) {
  return new Proxy(Object.create(null), {
    get(_,k) {
      if(k in overrides) return overrides[k]
      const value=target[k]
      return typeof value==='function' && !value.prototype ? value.bind(target) : value
    },
    set(_,k,v){overrides[k]=v;return true},
    has(_,k){return k in overrides || k in target},
  })
}
function featureEnvironment(root) {
  const body=root.querySelector('.acq-body'), html=root.querySelector('.acq-document')
  const scopedDocument=scopedObject(document,{
    body, head:root, documentElement:html, cookie:'',
    get activeElement(){return root.activeElement}, get hidden(){return !root.host.isConnected || document.hidden},
    querySelector:root.querySelector.bind(root),querySelectorAll:root.querySelectorAll.bind(root),
    getElementById:root.getElementById.bind(root), createElement:document.createElement.bind(document),
    createElementNS:document.createElementNS.bind(document), createTextNode:document.createTextNode.bind(document),
    addEventListener(type,fn,options){(type==='visibilitychange'?document:root).addEventListener(type,fn,options)},
    removeEventListener(type,fn,options){(type==='visibilitychange'?document:root).removeEventListener(type,fn,options)},
  })
  function route(url) {
    const u=new URL(url,location.href)
    if(u.origin===location.origin && (u.pathname.startsWith('/api/') || u.pathname.startsWith('/assets/'))) return prefix+u.pathname+u.search
    return u.href
  }
  async function scopedFetch(input, init) {
    const source = input instanceof Request ? input.url : input
    const url = new URL(route(source), location.href)
    const pluginApi = url.origin === location.origin && url.pathname.startsWith(prefix + '/api/')
    let mapped
    if (input instanceof Request && url.href !== input.url) {
      const request = new Request(input, init)
      // Chrome treats a forwarded Request.body as a streaming upload on local HTTP/1.1.
      mapped = new Request(url, {
        method: request.method, headers: request.headers,
        body: request.body === null ? null : await request.arrayBuffer(),
        credentials: request.credentials, signal: request.signal, mode: request.mode,
        cache: request.cache, redirect: request.redirect, integrity: request.integrity,
        referrer: request.referrer, referrerPolicy: request.referrerPolicy, keepalive: request.keepalive,
      })
    } else {
      mapped = new Request(input instanceof Request ? input : url, init)
    }
    if (pluginApi) mapped.headers.set('X-Acquisition-Edit', '1')
    return window.fetch(mapped)
  }
  class ScopedEvents extends EventSource { constructor(url,options){super(route(url),options)} }
  const local=scopedStorage(localStorage), session=scopedStorage(sessionStorage)
  const scope=scopedObject(window,{
    document:scopedDocument,fetch:scopedFetch,EventSource:ScopedEvents,localStorage:local,sessionStorage:session,
    scrollTo:(...args)=>body.scrollTo(...args),
    addEventListener:window.addEventListener.bind(window),removeEventListener:window.removeEventListener.bind(window),
    setInterval:window.setInterval.bind(window), setTimeout:window.setTimeout.bind(window),
    clearInterval:window.clearInterval.bind(window),clearTimeout:window.clearTimeout.bind(window),
  })
  return {document:scopedDocument,window:scope,fetch:scopedFetch,EventSource:ScopedEvents,localStorage:local,sessionStorage:session}
}
async function initialize() {
  const {html,standalone}=await loadViews()
  const node=document.createElement('section')
  node.style.cssText='width:100%;height:100%;min-height:0;overflow:auto;position:relative;contain:layout paint;flex:1'
  const root=node.attachShadow({mode:'open'})
  const providerStyle=standalone?'<link rel="stylesheet" href="'+prefix+'/geeksend.css">':''
  root.innerHTML='<link rel="stylesheet" href="'+prefix+'/views.css">'+providerStyle+html
  const provider=standalone ? await import('./geeksend-ui.js') : null
  const features=createFeatures(featureEnvironment(root))
  await features.initializeMail()
  provider?.mountGeeksend(root)
  return {node,openMail:features.openDashboardMail,onLeave(){}}

}
export async function mount(element) {
  if(!instance) instance=initialize().catch(err=>{instance=null;throw err})
  const app=await instance
  if(element.isConnected) {
    element.replaceChildren(app.node)
    const target=dashboardMail
    dashboardMail=undefined
    if(target?.id) app.openMail(target.id,target.reply)
  }
  return () => {if(element.contains(app.node)) {app.onLeave();app.node.remove()}}
}
