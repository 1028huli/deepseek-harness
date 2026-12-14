import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

function readJson(path) {
  try { return JSON.parse(readFileSync(path,'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/** Read the company API settings supplied by the launcher or a desktop installation.
 * @param home Harness data directory for this installation.
 * @returns Validated settings, or null when no company client is configured.
 */
export function desktopSettings(home) {
  const origin=process.env.DSH_TRADE_COMPANY_API_ORIGIN
  const config=origin===undefined ? readJson(join(home,'trade-admin','desktop.json')) : {server:origin}
  if (!config) return null
  const url=URL.parse(config.server)
  if (!url || url.protocol !== 'https:' || url.href !== url.origin+'/' || url.username || url.password) {
    throw Error('Desktop server must be an HTTPS origin')
  }
  const syncIntervalSeconds=config.syncIntervalSeconds ?? 30
  if (!Number.isInteger(syncIntervalSeconds) || syncIntervalSeconds<30 || syncIntervalSeconds>3600) {
    throw Error('Desktop synchronization interval must be 30–3600 seconds')
  }
  return { server:url.origin, home, syncIntervalSeconds }
}

/** Read the current local authorization without exposing the remote session to the browser. */
export function desktopSession(home) {
  const session=readJson(join(home,'trade-admin','desktop-session.json'))
  return session && /^[0-9a-f]{64}$/.test(session.token) && Date.now()<session.expiresAt ? session : null
}

/** Persist a private desktop credential atomically. */
export function writeDesktopFile(home, name, value) {
  const path=join(home,'trade-admin',name)
  const staged=path+'.'+randomUUID()
  writeFileSync(staged,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'})
  renameSync(staged,path)
}

/** Read or create the installation's permanent account binding. */
export function bindDesktop(home, actor) {
  const path=join(home,'trade-admin','desktop-binding.json')
  const identity={id:actor.id,teamId:actor.teamId}
  try { writeFileSync(path,JSON.stringify(identity)+'\n',{mode:0o600,flag:'wx'}) }
  catch (error) { if (error.code!=='EEXIST') throw error }
  const existing=readJson(path)
  return existing?.id===identity.id && existing.teamId===identity.teamId
}

/** Time allowed for a company API exchange outside any upstream model processing. */
export const desktopApiTimeoutMs = 12_000

/** Request a company API response without exposing the remote session to the browser. */
export function desktopApiResponse(settings, path, { token, body, signal, method, modelOwner, keyOwner, accept, idempotencyKey, lastEventId, timeoutMs=desktopApiTimeoutMs }={}) {
  return fetch(settings.server+'/trade-admin/api/'+path,{
    method:method ?? (body===undefined?'GET':'POST'),redirect:'error',
    headers:{
      ...(body===undefined ? {} : {'content-type':'application/json','x-trade-request':'1'}),
      ...(token ? {cookie:'trade_admin_session='+token} : {}),
      ...(modelOwner ? {'x-trade-model-owner':modelOwner} : {}),
      ...(keyOwner ? {'x-trade-key-owner':keyOwner} : {}),
      ...(accept ? {accept} : {}),
      ...(idempotencyKey ? {'idempotency-key':idempotencyKey} : {}),
      ...(lastEventId ? {'last-event-id':lastEventId} : {}),
    },
    body:body===undefined?undefined:JSON.stringify(body),
    signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  })
}

/** Request a JSON company API response and retain any rotated session cookie. */
export async function desktopApi(settings, path, options) {
  const response=await desktopApiResponse(settings,path,options)
  const json=response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
  if (!response.ok || !json) throw Object.assign(Error(json?.message || '公司服务器暂时无法完成请求'),{status:response.ok?502:response.status})
  return {json,cookies:response.headers.getSetCookie()}
}

/** Query company stop signals for specified recipients only. */
export async function desktopMailStops(settings, addresses, signal, beforeSend=false) {
  const session=desktopSession(settings.home)
  if (!session) throw Object.assign(Error('请先登录公司账号，再发信'),{status:401})
  const {json}=await desktopApi(settings,'desktop-sync/suppressions',{token:session.token,body:{addresses,...(beforeSend && {beforeSend:true})},signal})
  return json.items
}

/** Create the local mirror used by the marketing scheduler. */
export function ensureDesktopMailStops(pool) {
  return pool.query(`CREATE TABLE IF NOT EXISTS dsh_desktop_mail_stops (
    team_id VARCHAR(64) NOT NULL, recipient VARCHAR(254) NOT NULL,
    reason ENUM('unsubscribed','complained') NOT NULL, PRIMARY KEY(team_id,recipient)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`)
}
