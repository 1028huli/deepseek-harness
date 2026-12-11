import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runAudit, websiteUrl } from './audit.mjs'
import { suggestDescription } from './page-description.mjs'
import { researchWorkspace } from './research-store.mjs'
import { listSeoSkills, registerSeoSkills, seoSkillDraft } from './skills.mjs'
import { websiteOperations } from './website-operations.mjs'
import { websiteBuilder } from './website-builder.mjs'

export const inject = ['webServer', 'credentials', 'skills']
const base = '/local-seo-geo'
const apiBase = base + '/api'
const now = () => new Date().toISOString()
const invalid = (message, status = 400) => Object.assign(new Error(message), { status })

async function readBody(req, limit = 24_576) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw invalid('此操作需要 JSON 请求', 415)
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw invalid('请求内容过长', 413)
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || Array.isArray(body) || typeof body !== 'object') throw Error()
    return body
  } catch { throw invalid('无效的请求内容') }
}

function database() {
  const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'seo-geo')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'seo-geo.sqlite'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      market TEXT NOT NULL, language TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), target TEXT,
      task_id TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT, error TEXT
    );
    CREATE TABLE IF NOT EXISTS results (
      run_id TEXT NOT NULL REFERENCES runs(id), url TEXT NOT NULL, findings TEXT NOT NULL,
      PRIMARY KEY (run_id, url)
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), url TEXT NOT NULL,
      code TEXT NOT NULL, status TEXT NOT NULL, evidence TEXT NOT NULL,
      source_run_id TEXT NOT NULL REFERENCES runs(id), checked_run_id TEXT,
      UNIQUE (site_id, url, code)
    );
  `)
  db.prepare("UPDATE runs SET status = 'queued' WHERE status = 'running'").run()
  return db
}

export function apply(ctx) {
  registerSeoSkills(ctx)
  ctx.effect(() => {
    const db = database()
    const research = researchWorkspace(db, ctx.credentials)
    const commerce = websiteOperations(db)
    const builder = websiteBuilder(db)
    const checkProducts = setInterval(() => {
      void commerce.checkNext().catch((error) => ctx.logger.warn('Website product recheck failed: ' + (error.code || error.name)))
    }, 10_000)
    checkProducts.unref()
    const stmt = (sql) => db.prepare(sql)
    let active
    let closed = false

    function advance() {
      if (closed || active) return
      const run = stmt("SELECT * FROM runs WHERE status = 'queued' ORDER BY created_at LIMIT 1").get()
      if (!run) return
      const site = stmt('SELECT * FROM sites WHERE id = ?').get(run.site_id)
      stmt("UPDATE runs SET status = 'running' WHERE id = ?").run(run.id)
      const controller = new AbortController()
      const signal = controller.signal
      function finish(status, error = null) {
        if (closed) return
        stmt('UPDATE runs SET status = ?, finished_at = ?, error = ? WHERE id = ? AND status = ?')
          .run(status, now(), error, run.id, 'running')
      }
      active = { id: run.id, controller }
      const previous = stmt('SELECT url FROM results WHERE run_id = ?').all(run.id)
      void runAudit({
        site: site.url,
        target: run.target,
        signal,
        already: new Set(previous.map(({ url }) => url)),
        save(url, findings) {
          signal.throwIfAborted()
          stmt('INSERT OR REPLACE INTO results VALUES (?, ?, ?)').run(run.id, url, JSON.stringify(findings))
        },
      }).then(() => {
        if (closed || signal.aborted) return
        if (run.task_id) {
          const task = stmt('SELECT * FROM tasks WHERE id = ?').get(run.task_id)
          const row = stmt('SELECT findings FROM results WHERE run_id = ? AND url = ?').get(run.id, task.url)
          const result = row && JSON.parse(row.findings).find(({ code }) => code === task.code)
          stmt('UPDATE tasks SET status = ?, checked_run_id = ? WHERE id = ?')
            .run(result?.state === 'pass' ? 'verified' : 'needs_review', run.id, task.id)
        }
        const findings = stmt('SELECT findings FROM results WHERE run_id = ?').all(run.id)
          .flatMap(({ findings }) => JSON.parse(findings))
        const checked = findings.some(({ code }) => code === 'http')
        const blocked = findings.filter(({ code }) => code === 'crawl')
        if (!checked) finish('failed', blocked[0]?.evidence || '没有取得任何页面响应')
        else if (blocked.length) finish('partial', blocked.length + ' 个页面未能抓取')
        else finish('completed')
      }).catch((error) => { if (!signal.aborted) finish('failed', error.message) })
        .finally(() => { active = undefined; advance() })
    }

    function queue(siteId, target = null, taskId = null) {
      const open = stmt("SELECT id FROM runs WHERE site_id = ? AND target IS ? AND status IN ('queued', 'running')").get(siteId, target)
      if (open) throw invalid('此站点或页面已有检查正在进行', 409)
      const id = randomUUID()
      stmt("INSERT INTO runs (id, site_id, target, task_id, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)")
        .run(id, siteId, target, taskId, now())
      advance()
      return { id }
    }

    function issueFromReport(body) {
      const run = stmt('SELECT * FROM runs WHERE id = ?').get(String(body.runId || ''))
      if (!run) throw invalid('找不到体检记录', 404)
      const url = String(body.url || '')
      const row = stmt('SELECT findings FROM results WHERE run_id = ? AND url = ?').get(run.id, url)
      const finding = row && JSON.parse(row.findings).find(({ code, state }) => code === body.code && state === 'issue')
      if (!finding) throw invalid('报告中没有这条问题', 404)
      return { run, url, finding }
    }

    const disposeApi = ctx.webServer.register({
      path: apiBase,
      kind: 'prefix',
      auth: 'required',
      async handler(req, res, peer) {
        function json(status, data) {
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            .end(JSON.stringify(data))
        }
        if (peer?.principal.kind !== 'owner') return json(403, { error: '仅本机所有者可以操作' })
        const request = new URL(req.url, 'http://localhost')
        const path = request.pathname.slice(apiBase.length) || '/'
        try {
          if (req.method === 'GET' && path === '/builder/drafts') return json(200, { drafts: builder.summary() })
          if (req.method === 'GET' && path === '/builder/draft') return json(200, builder.get(request.searchParams.get('id')))
          if (req.method === 'GET' && path === '/builder/releases') return json(200, { releases: builder.releases(request.searchParams.get('id')) })
          if (req.method === 'GET' && path === '/commerce') {
            const page = Number(request.searchParams.get('page') || '0')
            if (!Number.isSafeInteger(page) || page < 0 || page > 10000) throw invalid('页码无效')
            return json(200, commerce.list(request.searchParams.get('siteId'), page))
          }
          if (req.method === 'GET' && path === '/skills') {
            const registered = new Set((await ctx.skills.list()).filter((item) => item.invocation.userInvocable).map((item) => item.name))
            return json(200, { skills: listSeoSkills().filter((item) => registered.has(item.name)) })
          }
          if (req.method === 'GET' && path.startsWith('/skills/')) {
            const draft = seoSkillDraft(db, path.slice('/skills/'.length), request.searchParams.get('site'))
            if (!draft) throw invalid('找不到 SEO / GEO 技能', 404)
            return json(200, draft)
          }
          if (req.method === 'GET' && path.startsWith('/research/')) {
            return json(200, await research.get(path, request.searchParams))
          }
          if (req.method === 'GET' && path === '/') {
            const sites = stmt('SELECT * FROM sites ORDER BY name').all()
            const runs = stmt('SELECT * FROM runs ORDER BY created_at DESC').all()
            const tasks = stmt('SELECT * FROM tasks ORDER BY rowid DESC').all()
            return json(200, { sites, runs, tasks })
          }
          if (req.method === 'GET' && path.startsWith('/run/')) {
            const run = stmt('SELECT * FROM runs WHERE id = ?').get(path.slice(5))
            if (!run) throw invalid('找不到体检记录', 404)
            const results = stmt('SELECT * FROM results WHERE run_id = ? ORDER BY rowid').all(run.id)
              .map(({ url, findings }) => ({ url, findings: JSON.parse(findings) }))
            return json(200, { run, results })
          }
          if (req.method !== 'POST') return json(405, { error: '不支持此操作' })
          const buildWebsite = path === '/builder/save' || path === '/builder/preview' || path === '/builder/release'
          if ((buildWebsite || path.startsWith('/commerce/')) && req.headers['x-website-edit'] !== '1') throw invalid('请求无效', 403)
          const body = await readBody(req, buildWebsite ? 262_144 : undefined)
          if (closed) return json(503, { error: '插件正在关闭' })
          if (path === '/builder/save') return json(200, builder.save(body))
          if (path === '/builder/preview') return json(200, await builder.preview(body))
          if (path === '/builder/release') return json(200, builder.prepare(body.id, body.revision))
          if (path.startsWith('/commerce/')) return json(200, await commerce.owner(path, body, ctx.get('tradeWebsiteCustomers')))
          if (path.startsWith('/research/')) return json(200, await research.post(path, body))
          if (path === '/site') {
            let url
            try { url = websiteUrl(String(body.url || '')) }
            catch { throw invalid('请输入公开官网的完整地址，例如 https://example.com') }
            url.pathname = '/'
            url.search = ''
            if (stmt('SELECT id FROM sites WHERE url = ?').get(url.href)) throw invalid('这个网站已添加', 409)
            const id = randomUUID()
            stmt('INSERT INTO sites VALUES (?, ?, ?, ?, ?)').run(id, url.href,
              String(body.name || '').trim().slice(0, 100) || url.hostname,
              String(body.market || '').trim().slice(0, 50),
              String(body.language || '').trim().slice(0, 50))
            return json(201, { id })
          }
          if (path === '/run') {
            if (!stmt('SELECT id FROM sites WHERE id = ?').get(String(body.siteId || ''))) throw invalid('找不到站点', 404)
            return json(202, queue(body.siteId))
          }
          if (path === '/cancel') {
            const id = String(body.id || '')
            stmt("UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('running', 'queued')").run(now(), id)
            if (active?.id === id) active.controller.abort()
            return json(200, {})
          }
          if (path === '/task') {
            const { run, url, finding } = issueFromReport(body)
            const existing = stmt('SELECT id, status FROM tasks WHERE site_id = ? AND url = ? AND code = ?').get(run.site_id, url, finding.code)
            if (existing) {
              if (existing.status === 'verified' && run.created_at > (stmt('SELECT created_at FROM runs WHERE id = ?').get(
                stmt('SELECT checked_run_id FROM tasks WHERE id = ?').get(existing.id).checked_run_id,
              )?.created_at || '')) {
                stmt("UPDATE tasks SET status = 'open', evidence = ?, source_run_id = ?, checked_run_id = NULL WHERE id = ?")
                  .run(finding.evidence, run.id, existing.id)
              }
              return json(200, { id: existing.id })
            }
            const id = randomUUID()
            stmt("INSERT INTO tasks VALUES (?, ?, ?, ?, 'open', ?, ?, NULL)").run(id, run.site_id, url, finding.code, finding.evidence, run.id)
            return json(201, { id })
          }
          if (path === '/recheck-finding') {
            const { run, url, finding } = issueFromReport(body)
            const task = stmt('SELECT id FROM tasks WHERE site_id = ? AND url = ? AND code = ?').get(run.site_id, url, finding.code)
            return json(202, queue(run.site_id, url, task?.id ?? null))
          }
          if (path === '/suggest-description') {
            if (body.code !== 'description') throw invalid('此操作只适用于页面描述')
            const { run, url } = issueFromReport(body)
            const site = stmt('SELECT url FROM sites WHERE id = ?').get(run.site_id)
            try {
              return json(200, await suggestDescription(site.url, url, AbortSignal.timeout(20_000)))
            } catch (error) {
              throw invalid(error.name === 'TimeoutError' ? '读取页面超时，请重试' : error.message, 422)
            }
          }
          if (path === '/recheck') {
            const task = stmt('SELECT * FROM tasks WHERE id = ?').get(String(body.id || ''))
            if (!task) throw invalid('找不到任务', 404)
            return json(202, queue(task.site_id, task.url, task.id))
          }
          if (path === '/task-status') {
            if (!['open', 'working', 'needs_review'].includes(body.status)) throw invalid('无效的任务状态')
            stmt('UPDATE tasks SET status = ? WHERE id = ?').run(body.status, String(body.id || ''))
            return json(200, {})
          }
          return json(404, { error: '找不到请求的操作' })
        } catch (error) {
          if (!error.status) console.error('[seo-geo]', error)
          return json(error.status || 500, { error: error.status ? error.message : '操作失败，请查看 DSH 日志' })
        }
      },
    })
    const disposeConnector = ctx.webServer.register({
      path: base + '/connect/website', kind: 'exact', auth: 'anonymous',
      async handler(req, res) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end('{}')
        try {
          const result = await commerce.connector(await readBody(req), req.headers.authorization)
          return res.writeHead(200).end(JSON.stringify(result))
        } catch (error) {
          if (!error.status) ctx.logger.warn('Website connector failed: ' + (error.code || error.name))
          return res.writeHead(error.status || 500).end(JSON.stringify({ error: error.status ? error.message : '官网接入请求失败' }))
        }
      },
    })
    const assets = [['panel.js', 'text/javascript'], ['research-panel.js', 'text/javascript'],
      ['website-operations.js', 'text/javascript'], ['website-builder.js', 'text/javascript'], ['website-presets.js', 'text/javascript'],
      ['repair-plan.js', 'text/javascript'], ['panel.css', 'text/css']].map(([name, type]) =>
      ctx.webServer.register({
        path: base + '/' + name, kind: 'exact', auth: 'required',
        async handler(req, res, peer) {
          if (peer?.principal.kind !== 'owner') return res.writeHead(403).end()
          if (req.method !== 'GET') return res.writeHead(405).end()
          const content = await readFile(new URL(name, import.meta.url))
          res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }).end(content)
        },
      }),
    )
    advance()
    return () => {
      closed = true
      active?.controller.abort()
      research.close()
      clearInterval(checkProducts)
      commerce.close()
      disposeConnector()
      disposeApi()
      for (const dispose of assets) dispose()
      db.close()
    }
  })
}
