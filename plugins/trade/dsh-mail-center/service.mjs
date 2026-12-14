import { requestLetterMail } from '../dsh-acquisition/letter-mail.mjs'
import { desktopSettings } from '../dsh-acquisition/desktop-settings.mjs'
import { fork, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { homedir } from 'node:os'
import http from 'node:http'
const exec = promisify(execFile)
const require = createRequire(new URL('./runtime/package.json', import.meta.url))
const runtime = fileURLToPath(new URL('./runtime/', import.meta.url))

export function localService(home, config, pool) {
  const key = randomBytes(32).toString('hex')
  let worker, starting, closed = false
  async function start() {
    const mysqlHome=config.mysqlHome || home
    try { await pool.query('SELECT 1') }
    catch (err) {
      if (err.code !== 'ECONNREFUSED' || config.managedMysql || config.env.DSH_MYSQL_ALLOW_BINLOG === 'true') throw err
      await exec(config.mysqld || 'mysqld', ['--no-defaults','--daemonize','--bind-address=127.0.0.1',
        '--port=' + new URL(config.env.DATABASE_URL).port, '--socket='+join(mysqlHome,'mysql.sock'),
        '--pid-file='+join(mysqlHome,'mysql.pid'),'--datadir='+join(mysqlHome,'mysql'),'--log-error='+join(mysqlHome,'mysql.log'),
        '--skip-log-bin','--mysqlx=OFF','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci','--local-infile=OFF'])
      await pool.query('SELECT 1')
    }
    if (closed) throw Error('插件已卸载')
    worker = fork(new URL('./worker.mjs', import.meta.url), [], { cwd: runtime,
      execPath:process.env.DSH_TRADE_NODE_EXECUTABLE || process.execPath,
      execArgv:['--import', require.resolve('tsx/esm')], stdio:['ignore','inherit','inherit','ipc'],
      env: {PATH:process.env.PATH, HOME:homedir(), SystemRoot:process.env.SystemRoot,
        ELECTRON_RUN_AS_NODE:process.env.ELECTRON_RUN_AS_NODE, ACQUISITION_HOME:home, ACQUISITION_GATE:key,
        DSH_TRADE_COMPANY_API_ORIGIN:process.env.DSH_TRADE_COMPANY_API_ORIGIN,
        ...(!desktopSettings(join(home,'../..')) && {
          GEEKSEND_CLIENT_ID:process.env.GEEKSEND_CLIENT_ID || '',
          GEEKSEND_CLIENT_SECRET:process.env.GEEKSEND_CLIENT_SECRET || ''})} })
    const child = worker
    await new Promise((resolve,reject) => {
      const timer=setTimeout(() => { child.kill(); reject(Error('邮件服务启动超时')) },45000)
      child.once('message', m => { if(m.ready){ clearTimeout(timer); resolve() } })
      const stopped=() => {clearTimeout(timer); if(worker===child){ worker=null; starting=null }; reject(Error('邮件服务启动失败'))}
      child.once('exit',stopped); child.once('error',stopped)
    })
  }
  function ready() {
    if(!starting) starting=start().catch(e=>{starting=null;throw e})
    return starting
  }
  async function proxy(req,res,path) {
    await ready()
    const headers = {'x-acquisition-gate':key}
    for (const h of ['content-type','content-length','accept','idempotency-key','last-event-id','if-match','range'])
      if(req.headers[h]) headers[h]=req.headers[h]
    await new Promise((resolve,reject) => {
      const upstream=http.request({hostname:'127.0.0.1',port: Number(config.env.PORT),path,method:req.method,headers}, reply => {
        const output={'cache-control':'no-store','x-content-type-options':'nosniff'}
        for (const h of ['content-type','content-disposition','retry-after']) if(reply.headers[h]) output[h]=reply.headers[h]
        res.writeHead(reply.statusCode,output); res.flushHeaders()
        reply.once('error',reject);reply.pipe(res)
      })
      res.once('close',()=>{upstream.destroy();resolve()})
      upstream.once('error',reject);req.pipe(upstream)
    })
  }
  async function json(method,path,body) {
    await ready()
    const reply = await fetch(`http://127.0.0.1:${Number(config.env.PORT)}`+path,{
      method,redirect:'error',headers:{'x-acquisition-gate':key,'content-type':'application/json'},
      body:body===undefined ? undefined : JSON.stringify(body),signal:AbortSignal.timeout(15000),
    })
    return {status:reply.status,data:await reply.json()}
  }
  async function sendDashboardReply(payload) {
    await ready()
    const response = await fetch(`http://127.0.0.1:${Number(config.env.PORT)}/api/mail-center/send`, {
      method:'POST', headers:{'x-acquisition-gate':key,'Content-Type':'application/json'}, body:JSON.stringify(payload),
      signal:AbortSignal.timeout(90000),
    })
    if (!response.ok || !(await response.json()).ok) throw Error('Mail worker did not confirm the reply')
  }
  async function outbox(request){
    await ready()
    return requestLetterMail(worker,request)
  }
  return {ready,proxy,json,sendDashboardReply,outbox,stop(){ closed=true;worker?.kill() }}
}
