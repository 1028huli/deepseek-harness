import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { arkScope, readArkKey } from './ark-keys.mjs'

const origin = 'https://ark.cn-beijing.volces.com'
const imagePath = '/api/plan/v3/images/generations'
const tasksPath = '/api/plan/v3/contents/generations/tasks'
const taskId = /^cgt-[A-Za-z0-9-]{1,150}$/
const bad = (status, message) => Object.assign(new Error(message), { status })

async function listTasks(db, scope, query, call) {
  const page = Number(query.get('page_num') ?? 1)
  const size = Number(query.get('page_size') ?? 20)
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 500)
    throw bad(400, '视频任务分页参数无效')
  const [rows] = await db.execute(
    'SELECT task_id FROM trade_ark_video_tasks WHERE team_id=? AND owner_id=? ORDER BY created_at DESC, task_id',
    [scope.teamId, scope.ownerId],
  )
  const requested = new Set(query.getAll('filter.task_ids'))
  const ids = rows.map(row => row.task_id).filter(id => !requested.size || requested.has(id))
  const items = []
  let total = 0
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20)
    const params = new URLSearchParams({ page_size: '20' })
    for (const field of ['filter.model', 'filter.status'])
      if (query.has(field)) params.set(field, query.get(field))
    for (const id of batch) params.append('filter.task_ids', id)
    const response = await call(tasksPath + '?' + params)
    if (!response.ok) return response
    const result = await response.json()
    if (!Array.isArray(result.items)) throw bad(502, '火山返回了无效的任务列表')
    const found = new Map(result.items.map(item => [item.id, item]))
    for (const id of batch) if (found.has(id)) {
      if (total >= (page - 1) * size && items.length < size) items.push(found.get(id))
      total++
    }
  }
  return Response.json({ items, total })
}

/** Relays installed skills to the fixed Agent Plan endpoints using server-held credentials. */
export function arkRelay(db, encryptionKey, nativeModels, transport = fetch) {
  return async (req, res, next) => {
    const disconnected = new AbortController()
    const abort = () => { if (!res.writableEnded) disconnected.abort() }
    res.once('close', abort)
    try {
      const grant = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1]
      const login = await nativeModels.authorizeArk(grant)
      if (!login) throw bad(401, '请登录公司工作台，在当前账号的对话中运行技能')
      const target = new URL('http://local' + req.url)
      const path = target.pathname
      const isImage = path === imagePath && req.method === 'POST'
      const id = path.startsWith(tasksPath + '/') ? path.slice(tasksPath.length + 1) : ''
      if (!isImage && !(path === tasksPath && ['GET','POST'].includes(req.method))
        && !(taskId.test(id) && ['GET','DELETE'].includes(req.method))) throw bad(404, '未知的火山技能操作')
      const secret = await readArkKey(db, encryptionKey, login.actor, isImage ? 'seedream' : 'seedance')
      const scope = arkScope(login.actor)
      const params = [scope.teamId, scope.ownerId, id]
      if (id) {
        const [[owned]] = await db.execute(
          'SELECT 1 FROM trade_ark_video_tasks WHERE team_id=? AND owner_id=? AND task_id=?', params)
        if (!owned) throw bad(404, '当前账号范围内没有此视频任务')
      }
      const signal = AbortSignal.any([login.signal, disconnected.signal])
      const call = (suffix) => transport(origin + suffix, {
        method: req.method, redirect: 'error', signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
        ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
      })
      const response = path === tasksPath && req.method === 'GET'
        ? await listTasks(db, scope, target.searchParams, call) : await call(path)
      if (path === tasksPath && req.method === 'POST' && response.ok) {
        const task = await response.json()
        if (!taskId.test(task?.id)) throw bad(502, '火山未返回有效的任务编号，请勿重复提交')
        await db.execute('INSERT INTO trade_ark_video_tasks (team_id,owner_id,task_id) VALUES (?,?,?)',
          [scope.teamId, scope.ownerId, task.id]).catch(() => {
          throw bad(502, '火山已受理视频，但任务编号保存失败，请勿重复提交')
        })
        return res.status(response.status).json(task)
      }
      if (id && req.method === 'DELETE' && response.ok) await db.execute(
        'DELETE FROM trade_ark_video_tasks WHERE team_id=? AND owner_id=? AND task_id=?', params)
      res.status(response.status)
      res.set('content-type', response.headers.get('content-type')?.includes('text/event-stream')
        ? 'text/event-stream' : 'application/json')
      const retry = response.headers.get('retry-after')
      if (retry) res.set('retry-after', retry)
      if (response.body) await pipeline(Readable.fromWeb(response.body), res, { signal })
      else res.end()
    } catch (error) {
      if (res.headersSent) res.destroy()
      else if (!res.destroyed) next(error.status ? error : bad(502, '无法完成火山请求，请核对任务状态'))
    } finally {
      res.off('close', abort)
    }
  }
}
