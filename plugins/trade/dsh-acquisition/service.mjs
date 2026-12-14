import { handleLetterMail } from './letter-mail.mjs'
import { readFileSync } from 'node:fs'
import { desktopSettings } from './desktop-settings.mjs'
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

export function localService(home, config, pool, outbox) {
  const key = randomBytes(32).toString('hex')
  let worker, starting, closed = false
  async function start() {
    try { await pool.query('SELECT 1') }
    catch (err) {
      if (err.code !== 'ECONNREFUSED' || config.managedMysql || config.env.DSH_MYSQL_ALLOW_BINLOG === 'true') throw err
      await exec(config.mysqld || 'mysqld', ['--no-defaults','--daemonize','--bind-address=127.0.0.1',
        '--port=' + new URL(config.env.DATABASE_URL).port, '--socket='+join(home,'mysql.sock'),
        '--pid-file='+join(home,'mysql.pid'),'--datadir='+join(home,'mysql'),'--log-error='+join(home,'mysql.log'),
        '--skip-log-bin','--mysqlx=OFF','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci','--local-infile=OFF'])
      await pool.query('SELECT 1')
    }
    for (const statement of readFileSync(new URL('./schema.sql',import.meta.url),'utf8').split(';').filter(sql => sql.trim())) await pool.query(statement)
    const [gradeChecks]=await pool.execute(
      "SELECT tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS tc JOIN information_schema.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA=tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME=tc.CONSTRAINT_NAME WHERE tc.TABLE_SCHEMA=DATABASE() AND tc.TABLE_NAME='customer_followup' AND tc.CONSTRAINT_TYPE='CHECK'"
    )
    for(const check of gradeChecks){
      const clause=check.CHECK_CLAUSE.toLowerCase().replaceAll(String.fromCharCode(92),'').replace(/_utf8mb4|[()`\s]/g,'')
      if(clause==="gradeisnullorstage='regular'"){
        await pool.query('ALTER TABLE customer_followup DROP CHECK ??',[check.CONSTRAINT_NAME])
      }
    }
    const [recipientColumn]=await pool.execute("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='customer_followup' AND COLUMN_NAME='recipient_email'")
    if(!recipientColumn.length)await pool.query('ALTER TABLE customer_followup ADD COLUMN recipient_email VARCHAR(254) NULL AFTER grade')
    await pool.query("ALTER TABLE dsh_followup_events MODIFY kind ENUM('note','manual','stage','recipient','grade') NOT NULL")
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
    if(outbox)child.once('exit',handleLetterMail(child,outbox))
    await new Promise((resolve,reject) => {
      const timer=setTimeout(() => { child.kill(); reject(Error('获客服务启动超时')) },45000)
      child.once('message', m => { if(m.ready){ clearTimeout(timer); resolve() } })
      const stopped=() => {clearTimeout(timer); if(worker===child){ worker=null; starting=null }; reject(Error('获客服务启动失败'))}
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
  async function workbench(path,method,body,headers,signal) {
    return fetch('http://127.0.0.1:'+Number(config.env.PORT)+'/api/'+path,{
      method,redirect:'error',signal,body:method==='GET' ? undefined : JSON.stringify(body ?? {}),
      headers:{...headers,'x-company-workbench':'1','x-acquisition-gate':key,'content-type':'application/json'},
    })
  }
  async function dashboardReplies() {
    await ready()
    const response=await fetch('http://127.0.0.1:'+Number(config.env.PORT)+'/api/workbench/replies',{
      headers:{'x-acquisition-gate':key},signal:AbortSignal.timeout(15_000)
    })
    if(!response.ok) throw Error('无法读取客户回复判断')
    return response.json()
  }
  async function assistantChat(messages,signal) {
    await ready()
    const prompt='Continue this conversation. The JSON entries contain system instructions, history, and the latest user request.\n'+JSON.stringify(messages)
    const response = await fetch('http://127.0.0.1:'+Number(config.env.PORT)+'/api/workbench/assistant-model',{
      method:'POST',headers:{'content-type':'application/json','x-acquisition-gate':key},
      body:JSON.stringify({prompt}),signal:AbortSignal.any([signal,AbortSignal.timeout(55_000)]),
    })
    if (response.ok) return (await response.json()).text
  }
  return {ready,proxy,workbench,dashboardReplies,assistantChat,stop(){ closed=true;worker?.kill() }}
}
