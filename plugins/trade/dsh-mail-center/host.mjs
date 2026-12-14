import { forwardCompanyWorkbench } from '../dsh-acquisition/company-workbench.mjs'
import { companyMailboxApi } from './company-inbox.mjs'
import { localService } from './service.mjs'
import { readFileSync, createReadStream, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, extname } from 'node:path'
import {createRequire} from 'node:module'
import { readDashboardMailbox, readDashboardMessage, readWritingReplies } from './dashboard-mail.mjs'
import { desktopSession, desktopSettings } from '../dsh-acquisition/desktop-settings.mjs'
const mysql=createRequire(new URL('./runtime/package.json',import.meta.url))('mysql2/promise')


export const inject = ['webServer']
const prefix = '/local-mail-center'
const files=new Map(['mount.js','geeksend-ui.js','geeksend.css','dist/features.js','dist/views.html','dist/views.css'].map(file=>[prefix+'/'+file.split('/').pop(),new URL(file,import.meta.url)]))
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const api=/^\/api\/(?:auth\/me|iam\/capabilities|mail-center|email-return-flow|sender-mailboxes|profile|email-tracking|outbound-emails|outreach-journey|outreach-plans|prospect-outreach-batches|development-email|company-profile|customers|leads|ai-background-research|tools\/website-opportunities|ai-engine)(?:\/|$)/
const error = (status,message) => Object.assign(new Error(message),{status})

export function apply(ctx) {
  const home=join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'mail-center/service')
  const desktop=desktopSettings(join(home,'../..'))
  const config=JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
  const {owner,team}=config
  // Mail Center writes message dates and its delivery ledger in process-local time.
  const pool=mysql.createPool({uri:config.env.DATABASE_URL,connectionLimit:5})
  const service=localService(home,config,pool)
  const companyInbox=desktop && companyMailboxApi(desktop,pool,config,service)
  ctx.effect(() => ctx.provide('tradeDashboardMail', {
    read(requestedOwner,requestedTeam,window,mailboxId) {
      if (requestedOwner!==owner || requestedTeam!==team) return null
      return readDashboardMailbox(pool,owner,team,window,mailboxId)
    },
    readMessage(requestedOwner,requestedTeam,mailboxId,id) {
      if (requestedOwner!==owner || requestedTeam!==team) return null
      return readDashboardMessage(pool,owner,team,mailboxId,id)
    },
    readWritingReplies(requestedOwner,requestedTeam,mailboxId,addresses,repliedAt) {
      if (requestedOwner!==owner || requestedTeam!==team) return []
      return readWritingReplies(pool,owner,team,mailboxId,addresses,repliedAt)
    },
    async outbox(requestedOwner,requestedTeam,request) {
      if (!desktop || requestedOwner!==owner || requestedTeam!==team) throw error(403,'邮箱无访问权限')
      return service.outbox(request)
    },
    sendReply(requestedOwner,requestedTeam,payload) {
      if (requestedOwner!==owner || requestedTeam!==team) throw error(403,'邮箱无访问权限')
      return service.sendDashboardReply(payload)
    },
  }))
  service.ready().catch(e=>ctx.logger.warn('邮件服务暂不可用：'+e.message))
  ctx.effect(() => () => {service.stop();return pool.end()})
  ctx.effect(() => ctx.webServer.register({
    path:prefix,kind:'prefix',auth:'required',
    async handler(req,res,peer) {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      if (peer?.principal.kind !== 'owner') return res.writeHead(403).end()
      try {
        if (desktop) {
          const session=desktopSession(desktop.home)
          if (!session) throw error(401,'请先登录公司账号')
          if (session.actor?.role==='super_admin') throw error(403,'请使用公司账号访问本机业务数据')
        }
        const url=new URL(req.url,'http://local.invalid')
        const path=url.pathname
        const target=path.slice(prefix.length)
        if(api.test(target)) {
          if (!['GET','HEAD'].includes(req.method) && req.headers['x-acquisition-edit']!=='1') throw error(403,'请求无效')
          if(desktop && await forwardCompanyWorkbench(desktop,req.method,target.slice(5),url.search,req,res))return
          if(desktop && /^\/api\/(?:customers|leads|ai-engine|tools\/website-opportunities)(?:\/|$)/.test(target))
            throw error(404,'此操作未开放，请使用公司客户管理')
          if (companyInbox && await companyInbox(req,res,url,target)) return
          await service.proxy(req,res,target+url.search);return
        }
        let asset=files.get(path)
        if(!asset && /^\/assets\/[A-Za-z0-9_./-]+$/.test(target)) asset=new URL('./runtime/frontend/public'+target,import.meta.url)
        if(req.method==='GET' && asset) {
          if(!statSync(asset,{throwIfNoEntry:false})?.isFile()) throw error(404,'资源不存在')
          if(target==='/views.html') res.setHeader('X-Mail-Center-Mode',desktop?'company':'standalone')
          res.writeHead(200,{'Content-Type':(mime[extname(asset.pathname)] || 'application/octet-stream')})
          createReadStream(asset).on('error',()=>res.destroy()).pipe(res);return
        }
        throw error(404,'页面不存在')
      } catch (e) {
        if (res.headersSent) return res.destroy()
        if (!e.status) ctx.logger.warn('Acquisition database request failed: '+(e.code || e.name))
        res.writeHead(e.status || 503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({message:e.status?e.message:desktop?'公司服务或本机工作台暂不可用，请检查连接后重试':'无法读取邮件数据库，请检查本机 MySQL 后重试'}))
      }
    }
  }))
}
