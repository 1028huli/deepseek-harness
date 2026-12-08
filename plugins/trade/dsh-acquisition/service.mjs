import { readFileSync } from 'node:fs'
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
    try { await pool.query('SELECT 1') }
    catch (err) {
      if (err.code !== 'ECONNREFUSED') throw err
      await exec(config.mysqld || 'mysqld', ['--no-defaults','--daemonize','--bind-address=127.0.0.1',
        '--port=' + new URL(config.env.DATABASE_URL).port, '--socket='+join(home,'mysql.sock'),
        '--pid-file='+join(home,'mysql.pid'),'--datadir='+join(home,'mysql'),'--log-error='+join(home,'mysql.log'),
        '--skip-log-bin','--mysqlx=OFF','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci','--local-infile=OFF'])
      await pool.query('SELECT 1')
    }
    for (const statement of readFileSync(new URL('./schema.sql',import.meta.url),'utf8').split(';').filter(sql => sql.trim())) await pool.query(statement)
    if (closed) throw Error('插件已卸载')
    worker = fork(new URL('./worker.mjs', import.meta.url), [], { cwd: runtime,
      execArgv:['--import', require.resolve('tsx/esm')], stdio:['ignore','inherit','inherit','ipc'],
      env: {PATH:process.env.PATH, HOME:homedir(), ACQUISITION_HOME:home, ACQUISITION_GATE:key} })
    const child = worker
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
  async function internal(action, payload) {
    await ready()
    const response = await fetch('http://127.0.0.1:'+config.env.PORT+'/api/private-first-letter/'+action,{
      method:'POST',headers:{'content-type':'application/json','x-acquisition-gate':key},body:JSON.stringify(payload),
      signal:AbortSignal.timeout(180000),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.message || '开发信服务暂不可用')
    return result
  }
  return {ready,proxy,internal,stop(){ closed=true;worker?.kill() }}
}
