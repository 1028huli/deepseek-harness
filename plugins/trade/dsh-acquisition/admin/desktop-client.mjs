import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindDesktop, desktopApi, desktopSession, desktopSettings, writeDesktopFile } from '../desktop-settings.mjs'
import { createDesktopSync } from '../desktop-sync-client.mjs'
import { createPool, express, rateLimit, z } from './runtime.mjs'

const base='/trade-admin'
const login=base+'/login'
const handle=fn=>(req,res,next)=>fn(req,res,next).catch(next)
const publicDir=fileURLToPath(new URL('./web/',import.meta.url))
const credentials=z.object({ email:z.string().trim().min(1).max(180),password:z.string().min(1).max(128) })

/** Host the existing sign-in form and keep the company token inside this local process and private profile. */
export function applyDesktopClient(ctx, home) {
  const settings=desktopSettings(home)
  if (!settings) throw Error('Desktop mode requires a configured HTTPS server')
  const sync=createDesktopSync(settings,createPool,
    code=>ctx.logger.warn('公司邮件同步失败：'+code))
  ctx.effect(()=>{
    sync.start()
    return ()=>sync.close()
  })
  const app=express()
  function owner(req) {
    const protocol=ctx.webServer.protocol || 'http:'
    const host=req.headers.host || 'localhost'
    const url=new URL(req.originalUrl || req.url || '/',protocol+'//'+host)
    const admission=ctx.bail(ctx.webServer,'webserver/authorize',{
      headers:req.headers,url,method:req.method,socket:req.socket,transport:protocol,
    },'required')
    return admission?.kind==='allow' && admission.peer?.principal.kind==='owner'
  }
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"})
    if (req.method!=='GET' && req.method!=='HEAD' && (!req.is('application/json') || req.get('x-trade-request')!=='1'))
      return res.status(403).json({message:'请求无效'})
    next()
  })
  app.use(express.json({limit:'8kb'}))
  app.use(base,express.static(publicDir,{redirect:false,index:false}))
  app.get(login,(_req,res)=>res.sendFile(join(publicDir,'index.html')))
  app.get([base,base+'/workspace',base+'/company',base+'/platform',base+'/sync'],(req,res)=>{
    if (!owner(req)) return res.status(401).send('请通过本机启动链接打开工作台')
    if (!desktopSession(home)) return res.redirect(login)
    res.sendFile(join(publicDir,'desktop-sync.html'))
  })
  app.use(base+'/api',(req,res,next)=>{
    if (!owner(req)) return res.status(401).json({message:'请通过本机启动链接打开工作台'})
    next()
  })
  app.post(base+'/api/login',rateLimit({windowMs:60000,limit:15,standardHeaders:true,legacyHeaders:false,
    message:{message:'登录请求过多，请稍后再试'}}),handle(async (req,res)=>{
    const input=credentials.parse(req.body)
    const previous=desktopSession(home)
    const issued=await desktopApi(settings,'login',{body:input})
    const token=issued.cookies.map(cookie=>/^trade_admin_session=([0-9a-f]{64});/.exec(cookie)?.[1]).find(Boolean)
    if (!token) throw Error('Company login did not return a session')
    try {
      const {json:actor}=await desktopApi(settings,'desktop-sync/session',{token})
      if (!bindDesktop(home,actor))
        throw Object.assign(Error('本机数据已绑定其他公司账号，请用独立数据目录登录'),{status:409})
      writeDesktopFile(home,'desktop-session.json',{token,actor,expiresAt:Date.now()+8*3600000})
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
  app.post(base+'/api/logout',handle(async (_req,res)=>{
    const session=desktopSession(home)
    writeDesktopFile(home,'desktop-session.json',{})
    if (session) await desktopApi(settings,'logout',{token:session.token,body:{}}).catch(error=>
      ctx.logger.warn('本机已退出，服务器暂未确认撤销会话：'+(error.status || error.name)))
    res.json({ok:true})
  }))
  app.get(base+'/api/account',handle(async (_req,res)=>{
    const session=desktopSession(home)
    if (!session) return res.status(401).json({message:'请先登录公司账号'})
    const {json}=await desktopApi(settings,'account',{token:session.token})
    res.json(json)
  }))
  app.get(base+'/api/desktop-status',handle(async (_req,res)=>{
    const session=desktopSession(home)
    if (!session) return res.status(401).json({message:'请先登录公司账号'})
    const {json}=await desktopApi(settings,'desktop-sync/state',{token:session.token})
    res.json({actor:{name:session.actor.name,role:session.actor.role,
      webhookUrl:session.actor.webhookPath ? settings.server+session.actor.webhookPath : undefined},
      sync:sync.status(),...json})
  }))
  app.use((_req,res)=>res.status(404).json({message:'此入口在本机工作台不可用'}))
  app.use((error,_req,res,_next)=>{
    const status=error.name==='ZodError'?400:error.status || 502
    if (status>=500) ctx.logger.warn('公司工作台请求失败：'+(error.status || error.name))
    res.status(status).json({message:status===400?'请检查账号格式':status>=500?'无法连接公司服务器，请稍后重试':error.message})
  })
  ctx.effect(()=>ctx.on('webserver/request',async (req,res,next)=>{
    const url=new URL(req.url || '/','http://localhost')
    if (req.method==='GET' && ['/', '/index.html'].includes(url.pathname)
        && !url.searchParams.has('token') && !url.searchParams.has('login') && !desktopSession(home)) {
      res.writeHead(302,{Location:login,'Cache-Control':'no-store'}).end()
      return
    }
    return next()
  }))
  ctx.effect(()=>ctx.webServer.register({path:base,kind:'prefix',auth:'anonymous',handler:(req,res)=>app(req,res)}))
}
