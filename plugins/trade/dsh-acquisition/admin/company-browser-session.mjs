/** Authenticate the browser on a loopback company client after company sign-in. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { desktopSession } from '../desktop-settings.mjs'

const loopback = new Set(['127.0.0.1', '::1', '[::1]', 'localhost', '::ffff:127.0.0.1'])
const digest = value => createHash('sha256').update(value).digest('hex')

function header(headers, key) {
  const value = headers instanceof Headers ? headers.get(key) : headers[key]
  return typeof value === 'string' ? value : undefined
}

/** Own the loopback browser credential and its revocable DSH connection. */
export function companyBrowserSession(ctx, home) {
  let active, timer
  const isLocal = ({ headers, socket }) => {
    const server = ctx.webServer
    if (!loopback.has(server.host) || !loopback.has(socket?.remoteAddress) || !server.port) return false
    if (header(headers, 'forwarded') || header(headers, 'x-forwarded-for')) return false
    const authority = header(headers, 'host')
    return authority === '127.0.0.1:' + server.port || authority === 'localhost:' + server.port
      || authority === '[::1]:' + server.port
  }
  const cookieName = () => 'dsh-company-browser-' + ctx.webServer.port
  function clearPeer() {
    clearTimeout(timer)
    const prior = active
    active = undefined
    return prior?.peer.dispose()
  }
  function setSession(session) {
    const key = session?.browserDigest
    if (!/^[a-f0-9]{64}$/.test(key || '') || session.expiresAt <= Date.now()) {
      void clearPeer()?.catch(error=>ctx.logger.warn('Company browser cleanup failed: '+error.name))
      return
    }
    if (active?.key !== key) {
      void clearPeer()?.catch(error=>ctx.logger.warn('Company browser cleanup failed: '+error.name))
      active = {key,peer:ctx.connection.createPeer({principal:{kind:'owner'}})}
    }
    clearTimeout(timer)
    timer = setTimeout(()=>{ void clearPeer()?.catch(error=>ctx.logger.warn('Company browser cleanup failed: '+error.name)) },
      Math.min(session.expiresAt-Date.now(), 8*3600000)).unref()
  }
  setSession(desktopSession(home))
  ctx['connection.authentication'].register({
    authenticate(request) {
      if (!active || !isLocal(request)) return
      const name = cookieName()+'='
      const cookies = (header(request.headers,'cookie') || '').split(';').map(item=>item.trim())
        .filter(item=>item.startsWith(name))
      if (cookies.length!==1) return
      const value = cookies[0].slice(name.length)
      if (!/^[a-f0-9]{64}$/.test(value)) return
      const session = desktopSession(home)
      if (session?.browserDigest!==active.key) return
      if (timingSafeEqual(Buffer.from(digest(value),'hex'),Buffer.from(active.key,'hex'))) return active.peer
    },
  })
  ctx.effect(()=>clearPeer)
  function cookie(res, value) {
    res.cookie(cookieName(),value,{
      path:'/',httpOnly:true,sameSite:'strict',secure:ctx.webServer.protocol==='https:',maxAge:value?8*3600000:0,
    })
  }
  return {
    isLocal,setSession,
    issue() {
      const value=randomBytes(32).toString('hex')
      return {value,browserDigest:digest(value)}
    },
    cookie,
  }
}
