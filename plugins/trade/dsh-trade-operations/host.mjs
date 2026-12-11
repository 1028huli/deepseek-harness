import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { operationsStore } from './store.mjs'
import { planningPeriod } from './sections.js'

export const inject = ['webServer']
const base = '/local-trade-operations'
const owner = 'owner'

async function readInput(req) {
  const buffers = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 8192) throw Object.assign(new Error('请求内容过长'), { status: 413 })
    buffers.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(buffers).toString('utf8')) }
  catch { throw Object.assign(new Error('请求格式无效'), { status: 400 }) }
}

/**
 * Register the DSH workspace and owner-authorized API for the operations dashboard.
 * @param {object} ctx - DSH host context.
 */
export function apply(ctx) {
  ctx.effect(() => {
    const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'trade-operations')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(join(dir, 'plans.sqlite'))
    const store = operationsStore(db)
    const scope = (actor) => JSON.stringify([actor.teamId, actor.id])
    const disposeService = ctx.provide('tradeOperations', {
      panelUrl: base + '/panel.js',
      read(actor, month) { return store.read(scope(actor), month) },
      edit(actor, input) { return store.edit(scope(actor), input) },
      async progress(inputMonth, binding) {
        const { month } = planningPeriod(inputMonth)
        const source = ctx.get('tradeOperationsSource')
        const data = binding && await source?.read(binding.owner, binding.team, month, binding.allow)
        return data || { month, orders: null, suppliers: null, purchaseDocuments: null, contracts: null }
      },
    })
    let closed = false
    const disposePlan = ctx.webServer.register({
      path: base + '/api/plan', kind: 'exact', auth: 'required',
      async handler(req, res, peer) {
        function json(status, data) {
          return res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff' }).end(JSON.stringify(data))
        }
        if (peer?.principal.kind !== 'owner') return json(403, { message: '当前账号无权查看此计划' })
        try {
          if (req.method === 'GET') {
            const { searchParams } = new URL(req.url, 'http://localhost')
            return json(200, store.read(owner, searchParams.get('month') ?? undefined))
          }
          if (req.method !== 'PUT') return json(405, { message: '操作不受支持' })
          if (req.headers['x-trade-request'] !== '1' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
            return json(403, { message: '请求无效' })
          }
          const input = await readInput(req)
          if (closed) return json(503, { message: '经营看板正在关闭' })
          return json(200, store.edit(owner, input))
        } catch (error) {
          if (!error.status) ctx.logger.warn('Operations plan failed: ' + (error.code || error.name))
          return json(error.status || 500, { message: error.status ? error.message : '经营计划暂时无法读取或保存' })
        }
      },
    })
    const disposeProgress = ctx.webServer.register({
      path: base + '/api/progress', kind: 'exact', auth: 'required',
      async handler(req, res, peer) {
        if (peer?.principal.kind !== 'owner') return res.writeHead(403).end()
        if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
        const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' }
        try {
          const { searchParams } = new URL(req.url, 'http://localhost')
          const { month } = planningPeriod(searchParams.get('month') ?? undefined)
          const data = await ctx.get('tradeOperationsSource')?.readOwner(month)
          return res.writeHead(200, headers).end(JSON.stringify(data ||
            { month, orders: null, suppliers: null, purchaseDocuments: null, contracts: null }))
        } catch (failure) {
          if (!failure.status) ctx.logger.warn('Operations progress failed: ' + (failure.code || failure.name))
          return res.writeHead(failure.status || 500, headers).end(JSON.stringify({ message:
            failure.status ? failure.message : '经营进度暂时无法读取' }))
        }
      },
    })
    const disposeAssets = [['panel.js', 'text/javascript'], ['sections.js', 'text/javascript'], ['panel.css', 'text/css']]
      .map(([file, mime]) => ctx.webServer.register({
        path: base + '/' + file, kind: 'exact', auth: 'anonymous',
        async handler(req, res) {
          if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
          const content = await readFile(new URL(file, import.meta.url))
          return res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(content)
        },
      }))
    return () => {
      closed = true
      disposePlan()
      disposeProgress()
      for (const dispose of disposeAssets) dispose()
      disposeService()
      db.close()
    }
  })
}
