import { join } from 'node:path'
import { companyApiAllowed } from './desktop-api-routes.mjs'
import { companyBrowserSession } from './company-browser-session.mjs'
import { fileURLToPath } from 'node:url'
import { bindDesktop, desktopApi, desktopApiResponse, desktopSession, desktopSettings, writeDesktopFile } from '../desktop-settings.mjs'
import { createDesktopSync } from '../desktop-sync-client.mjs'
import { createPool, express, rateLimit, z } from './http-dependencies.mjs'

const base='/trade-admin'
const login=base+'/login'
const panel=base+'/panel'
const rootPages=new Set(['/', '/index.html'])
const handle=fn=>(req,res,next)=>fn(req,res,next).catch(next)
const publicDir=fileURLToPath(new URL('./web/',import.meta.url))
const credentials=z.object({ email:z.string().trim().min(1).max(180),password:z.string().min(1).max(128),
  workspace:z.literal('owner').optional() })
const tokenFrom=cookies=>cookies.map(cookie=>/^trade_admin_session=([0-9a-f]{64});/.exec(cookie)?.[1]).find(Boolean)

/** Host the sign-in form and keep the company token inside this local process and private profile.
 * @param ctx Cordis context supplying the local Web server and connection services.
 * @param home Harness data directory for this installation.
 * @param settings Company API settings, resolved from this installation when omitted.
 * @param models Managed chat adapter supplied by the Trade Web profile.
 */
export function applyDesktopClient(ctx, home, settings=desktopSettings(home), models) {
  if (!settings) throw Error('Desktop mode requires a configured HTTPS server')
  const sync=createDesktopSync(settings,createPool,
    code=>ctx.logger.warn('公司邮件同步失败：'+code))
  ctx.effect(()=>{
    sync.start()
    return ()=>sync.close()
  })
  const app=express()
  const browser=companyBrowserSession(ctx,home)
  models?.bind(desktopSession(home))
  function saveSession(session) {
    writeDesktopFile(home,'desktop-session.json',session)
    models?.bind(session)
    browser.setSession(session)
  }
  function owner(req) {
    const protocol=ctx.webServer.protocol || 'http:'
    const host=req.headers.host || 'localhost'
    const url=new URL(req.originalUrl || req.url || '/',protocol+'//'+host)
    const admission=ctx.bail(ctx.webServer,'webserver/authorize',{
      headers:req.headers,url,method:req.method,socket:req.socket,transport:protocol,
    },'required')
    return admission?.kind==='allow' && admission.peer?.principal.kind==='owner'
  }
  function signedIn(req, session) {
    return session?.actor?.role==='super_admin' ? browser.platformAuthorized(req) : Boolean(session && owner(req))
  }
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"})
    if (req.method!=='GET' && req.method!=='HEAD' && (!req.is('application/json') || req.get('x-trade-request')!=='1'))
      return res.status(403).json({message:'请求无效'})
    next()
  })
  app.post(base+'/api/model-chat',express.json({limit:'1mb'}))
  app.use(express.json({limit:'8kb'}))
  app.get('/',(_req,res)=>res.sendFile(join(publicDir,'index.html')))
  app.get([base,base+'/',base+'/index.html',login,base+'/workspace',base+'/company',base+'/platform'],
    (_req,res)=>res.redirect('/'))
  app.use(base,express.static(publicDir,{redirect:false,index:false}))
  app.get(panel,(req,res)=>{
    if (req.get('sec-fetch-dest')!=='iframe') return res.redirect('/')
    if (!signedIn(req,desktopSession(home))) return res.status(401).send('请先登录公司账号')
    res.sendFile(join(publicDir,'index.html'))
  })
  app.get(base+'/sync',(req,res)=>{
    if (!signedIn(req,desktopSession(home)) || browser.platformAuthorized(req)) return res.redirect('/')
    res.sendFile(join(publicDir,'desktop-sync.html'))
  })
  app.post(base+'/api/login',rateLimit({windowMs:60000,limit:15,standardHeaders:true,legacyHeaders:false,
    message:{message:'登录请求过多，请稍后再试'}}),handle(async (req,res)=>{
    const local=browser.isLocal(req)
    if (!local && !owner(req)) return res.status(401).json({message:'请打开本机公司登录页'})
    const input=credentials.parse(req.body)
    const previous=desktopSession(home)
    const issued=await desktopApi(settings,'login',{body:input})
    const token=tokenFrom(issued.cookies)
    if (!token) throw Error('Company login did not return a session')
    try {
      const {json:actor}=await desktopApi(settings,'desktop-sync/session',{token})
      if (actor.role==='super_admin') {
        if (!local) throw Object.assign(Error('请在本机浏览器打开平台管理'),{status:403})
      } else if (!bindDesktop(home,actor)) {
        throw Object.assign(Error('本机数据已绑定其他公司账号，请用独立数据目录登录'),{status:409})
      }
      const credential=local ? browser.issue() : undefined
      saveSession({token,actor,expiresAt:Date.now()+8*3600000,...(credential && {browserDigest:credential.browserDigest})})
      if (credential) browser.cookie(res,credential.value)
    } catch (error) {
      await desktopApi(settings,'logout',{token,body:{}}).catch(cause=>
        ctx.logger.warn('无法撤销未绑定的公司会话：'+(cause.status || cause.name)))
      throw error
    }
    if (previous) await desktopApi(settings,'logout',{token:previous.token,body:{}}).catch(error=>
      ctx.logger.warn('无法撤销上一次公司会话：'+(error.status || error.name)))
    void sync.refresh()
    res.json({ok:true,redirectTo:'/'})
  }))
  app.use(base+'/api',(req,res,next)=>{
    const session=desktopSession(home)
    const admitted=session?.actor?.role==='super_admin' ? browser.platformAuthorized(req) : owner(req)
    if (!admitted)
      return res.status(401).json({message:'请通过本机启动链接打开工作台'})
    next()
  })
  app.post(base+'/api/logout',handle(async (req,res)=>{
    const session=desktopSession(home)
    saveSession({})
    if (browser.isLocal(req)) browser.cookie(res,'')
    if (session) await desktopApi(settings,'logout',{token:session.token,body:{}}).catch(error=>
      ctx.logger.warn('本机已退出，服务器暂未确认撤销会话：'+(error.status || error.name)))
    res.json({ok:true})
  }))
  async function readAccountData(path,session) {
    try { return (await desktopApi(settings,path,{token:session.token})).json }
    catch (error) {
      if (error.status===401 && desktopSession(home)?.token===session.token)
        saveSession({})
      throw error
    }
  }
  app.get(base+'/api/account',handle(async (_req,res)=>{
    const session=desktopSession(home)
    if (!session) return res.status(401).json({message:'请先登录公司账号'})
    const json=await readAccountData('account',session)
    res.json({...json,apiClient:true})
  }))
  app.get(base+'/api/desktop-status',handle(async (_req,res)=>{
    const session=desktopSession(home)
    if (!session) return res.status(401).json({message:'请先登录公司账号'})
    const json=await readAccountData('desktop-sync/state',session)
    res.json({actor:{name:session.actor.name,role:session.actor.role,
      webhookUrl:session.actor.webhookPath ? settings.server+session.actor.webhookPath : undefined},
      sync:sync.status(),...json})
  }))
  app.use(base+'/api',handle(async (req,res,next)=>{
    const url=new URL(req.originalUrl,'http://localhost')
    const path=url.pathname.slice((base+'/api/').length)
    if (!companyApiAllowed(req.method,path)) return next()
    const session=desktopSession(home)
    if (!session) return res.status(401).json({message:'请先登录公司账号'})
    const lifetime=new AbortController()
    res.once('close',()=>lifetime.abort())
    const response=await desktopApiResponse(settings,path+url.search,{
      token:session.token,method:req.method,body:req.method==='GET'?undefined:req.body,signal:lifetime.signal,
      modelOwner:req.get('x-trade-model-owner'),keyOwner:req.get('x-trade-key-owner'),
    })
    const current=desktopSession(home)
    if (current?.token===session.token) {
      if (response.status===401) saveSession({})
      const token=tokenFrom(response.headers.getSetCookie())
      if (response.ok && token) saveSession({...session,token,expiresAt:Date.now()+8*3600000})
      if (response.ok && (path==='models' || path.startsWith('models/'))) models?.refreshCatalog()
    }
    if (!response.headers.get('content-type')?.includes('application/json'))
      return res.status(response.ok?502:response.status).json({message:'公司服务器暂时无法完成请求'})
    const json=await response.json()
    return res.status(response.status).json(path==='overview' && response.ok ? {...json,apiClient:true,dashboard:undefined} : json)
  }))
  app.use((_req,res)=>res.status(404).json({message:'此入口在本机工作台不可用'}))
  app.use((error,_req,res,_next)=>{
    if (res.headersSent || res.destroyed) return res.destroy()
    const status=error.name==='ZodError'?400:error.status || 502
    if (status>=500) ctx.logger.warn('公司工作台请求失败：'+(error.status || error.name))
    res.status(status).json({message:status===400?'请检查账号格式':status>=500?'无法连接公司服务器，请稍后重试':error.message})
  })
  ctx.effect(()=>ctx.on('webserver/request',async (req,res,next)=>{
    const url=new URL(req.url || '/','http://localhost')
    if (['GET','HEAD'].includes(req.method) && rootPages.has(url.pathname) && browser.isLocal(req)
        && !url.searchParams.has('token') && !url.searchParams.has('login')) {
      if (url.pathname==='/index.html') {
        res.writeHead(302,{Location:'/','Cache-Control':'no-store'}).end()
        return
      }
      if (!signedIn(req,desktopSession(home))) {
        app(req,res)
        return
      }
    }
    return next()
  }))
  ctx.effect(()=>ctx.webServer.register({path:base,kind:'prefix',auth:'anonymous',handler:(req,res)=>app(req,res)}))
}
