import { execFile } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const [path,binary='codebuddy'] = process.argv.slice(2)
if (!path) throw Error('Pass the private configuration file for the paired Runner')
const {serverUrl,token} = JSON.parse(await readFile(path,'utf8'))
const address = new URL(serverUrl)
if (address.origin!=='http://127.0.0.1:5290' || address.pathname!=='/' || !token)
  throw Error('The assistant requires the paired Runner’s loopback connection')

async function request(action,body) {
  const response = await fetch(`${address.origin}/api/integrations/runner-agent/assistant/${action}`,{
    method:'POST',headers:{'content-type':'application/json',authorization:`Runner ${token}`},
    body:JSON.stringify(body),signal:AbortSignal.timeout(5000),
  })
  if (!response.ok) throw Error(`Assistant Runner HTTP ${response.status}`)
  return response.json()
}

async function complete(prompt) {
  const cwd = await mkdtemp(join(tmpdir(),'dsh-trade-chat-'))
  try {
    const {stdout} = await execute(binary,[
      '--print','--output-format','json','--tools','',
      '--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
      '--setting-sources','','--settings','{"disableAllHooks":true,"enabledPlugins":{}}',
      '--no-session-persistence','--max-turns','1','--',prompt,
    ],{cwd,timeout:45000,maxBuffer:1024*1024,env:{HOME:process.env.HOME,PATH:process.env.PATH}})
    const data = JSON.parse(stdout)
    const events = Array.isArray(data) ? data : [data]
    const result = events.findLast(event=>event.type==='result')
    if (result?.is_error) return ''
    if (typeof result?.result==='string') return result.result.trim().slice(0,10000)
    return events.filter(event=>event.type==='message' && event.role==='assistant')
      .flatMap(event=>event.content || []).filter(part=>part.type==='output_text' || part.type==='text')
      .map(part=>part.text).join('\n').trim().slice(0,10000)
  } finally { await rm(cwd,{recursive:true,force:true}) }
}

let delay = 2000
while (true) {
  try {
    const {claim} = await request('claim',{})
    if (claim) {
      const text = await complete(claim.prompt).catch(()=> '')
      await request('complete',{id:claim.id,lease:claim.lease,text})
    }
    delay = 2000
  } catch {
    delay = Math.min(delay*2,10000)
  }
  await sleep(delay)
}
