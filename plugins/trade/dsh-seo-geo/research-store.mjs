import { randomUUID } from 'node:crypto'
import { connections, opportunities, queryInput, researchProviders } from './research.mjs'

const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const now = () => new Date().toISOString()
const day = 86_400_000

export function researchWorkspace(db, credentials) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_runs (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), kind TEXT NOT NULL,
      input TEXT NOT NULL, status TEXT NOT NULL, data TEXT, error TEXT,
      created_at TEXT NOT NULL, finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS research_site_history ON research_runs(site_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS content_tasks (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id),
      run_id TEXT NOT NULL REFERENCES research_runs(id), page TEXT NOT NULL,
      brief TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE (site_id, run_id, page)
    );
    CREATE TABLE IF NOT EXISTS geo_monitors (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id),
      input TEXT NOT NULL, cadence INTEGER NOT NULL, enabled INTEGER NOT NULL,
      next_at TEXT, created_at TEXT NOT NULL,
      UNIQUE (site_id, input)
    );
  `)
  db.prepare("UPDATE research_runs SET status='failed', error=?, finished_at=? WHERE status='running'")
    .run('服务重启时请求尚未确认。为避免重复计费，系统没有自动重试。', now())

  const account = connections(credentials)
  const providers = researchProviders()
  const lifecycle = new AbortController()
  let running = false
  let connectionBusy = false
  const signal = lifecycle.signal
  const site = (id) => {
    const item = db.prepare('SELECT * FROM sites WHERE id=?').get(String(id || ''))
    if (!item) throw fail('找不到站点', 404)
    return item
  }
  const readRun = (id) => {
    const run = db.prepare('SELECT * FROM research_runs WHERE id=?').get(String(id || ''))
    if (!run) throw fail('找不到研究记录', 404)
    return { ...run, input: JSON.parse(run.input), data: run.data ? JSON.parse(run.data) : null }
  }
  const needed = async (provider) => {
    const value = await account.load(provider)
    signal.throwIfAborted()
    if (!value) throw fail(provider === 'gsc' ? '请先连接 Google Search Console' : '请先连接 DataForSEO', 409)
    return value
  }
  async function start(body, savedInput) {
    if (running || connectionBusy) throw fail('正在读取数据，请等当前操作完成', 409)
    const selected = site(body.siteId)
    const input = savedInput || queryInput(body, selected)
    const key = JSON.stringify(input)
    if (input.kind !== 'geo') {
      const saved = db.prepare(`SELECT id FROM research_runs
        WHERE site_id=? AND kind=? AND input=? AND status='completed' AND finished_at>?
        ORDER BY finished_at DESC LIMIT 1`)
        .get(selected.id, input.kind, key, new Date(Date.now() - day).toISOString())
      if (saved) return { id: saved.id, cached: true }
    }
    running = true
    try {
      const credential = await needed(input.kind === 'gsc' ? 'gsc' : 'dataforseo')
      const id = randomUUID()
      db.prepare("INSERT INTO research_runs (id,site_id,kind,input,status,created_at) VALUES (?,?,?,?,'running',?)")
        .run(id, selected.id, input.kind, key, now())
      void providers.run(input, credential, signal).then((data) => {
        if (signal.aborted) return
        db.prepare("UPDATE research_runs SET status='completed', data=?, finished_at=? WHERE id=?")
          .run(JSON.stringify(data), now(), id)
      }).catch((error) => {
        if (signal.aborted) return
        db.prepare("UPDATE research_runs SET status='failed', error=?, finished_at=? WHERE id=?")
          .run(error.status ? error.message : '服务未能返回可用数据，请检查网络后重试', now(), id)
      }).finally(() => { running = false })
      return { id, cached: false }
    } catch (error) {
      running = false
      throw error
    }
  }

  function report(run) {
    if (run.kind === 'gsc' && run.data) return { ...run, opportunities: opportunities(run.data.rows) }
    if (run.kind !== 'geo') return run
    const { prompt, platform, location_code, language_code } = run.input
    const samples = db.prepare(`SELECT id, status, error, created_at, json_extract(data,'$.cited') AS cited,
          json_extract(data,'$.model') AS model, json_extract(data,'$.observed') AS observed
        FROM research_runs WHERE site_id=? AND kind='geo'
          AND json_extract(input,'$.prompt')=? AND json_extract(input,'$.platform')=?
          AND json_extract(input,'$.location_code')=? AND json_extract(input,'$.language_code')=?
        ORDER BY created_at DESC LIMIT 30`)
      .all(run.site_id, prompt, platform, location_code, language_code)
    return { ...run, samples }
  }
  async function tick() {
    if (running || connectionBusy || signal.aborted) return
    const monitor = db.prepare('SELECT * FROM geo_monitors WHERE enabled=1 AND next_at<=? ORDER BY next_at LIMIT 1').get(now())
    if (!monitor) return
    // Advance before submitting. A process crash must not repeat a paid sample.
    db.prepare('UPDATE geo_monitors SET next_at=? WHERE id=?')
      .run(new Date(Date.now() + monitor.cadence * day).toISOString(), monitor.id)
    try { await start({ siteId: monitor.site_id }, JSON.parse(monitor.input)) }
    catch (error) {
      if (signal.aborted) return
      db.prepare("INSERT INTO research_runs (id,site_id,kind,input,status,error,created_at,finished_at) VALUES (?,?,'geo',?,'failed',?,?,?)")
        .run(randomUUID(), monitor.site_id, monitor.input, error.status ? error.message : '未能开始定时采样', now(), now())
    }
  }
  const timer = setInterval(() => {
    void tick().catch((error) => console.error('[seo-geo] monitor:', error.message))
  }, 60_000)
  timer.unref()

  return {
    close() { clearInterval(timer); lifecycle.abort() },
    async get(path, params) {
      if (path === '/research/connections') {
        const [dfs, gsc] = await Promise.all([account.load('dataforseo'), account.load('gsc')])
        return { dataforseo: Boolean(dfs), gsc: Boolean(gsc), gscEmail: gsc?.client_email || null }
      }
      if (path === '/research/properties') {
        const value = await needed('gsc')
        return { properties: await providers.properties(value, signal) }
      }
      if (path === '/research/history') {
        const selected = site(params.get('site'))
        const history = db.prepare(`SELECT id,kind,status,error,created_at,finished_at,input
          FROM research_runs WHERE site_id=? ORDER BY created_at DESC LIMIT 100`)
          .all(selected.id).map((item) => ({ ...item, input: JSON.parse(item.input) }))
        const tasks = db.prepare('SELECT * FROM content_tasks WHERE site_id=? ORDER BY created_at DESC')
          .all(selected.id).map((item) => ({ ...item, brief: JSON.parse(item.brief) }))
        const monitors = db.prepare('SELECT * FROM geo_monitors WHERE site_id=? ORDER BY created_at DESC')
          .all(selected.id).map((item) => ({ ...item, input: JSON.parse(item.input) }))
        return { history, tasks, monitors }
      }
      if (path.startsWith('/research/run/')) return report(readRun(path.slice('/research/run/'.length)))
      throw fail('找不到研究操作', 404)
    },
    async post(path, body) {
      if (path === '/research/connection') {
        if (running || connectionBusy) throw fail('正在读取数据，请稍后再改连接', 409)
        connectionBusy = true
        try {
          if (body.disconnect === true) await account.clear(body.provider)
          else await account.save(body.provider, body)
          return {}
        } finally { connectionBusy = false }
      }
      if (path === '/research/verify') {
        if (running || connectionBusy) throw fail('正在读取数据，请稍后再验证连接', 409)
        connectionBusy = true
        try {
          const value = await needed(body.provider)
          if (body.provider === 'gsc') {
            return { available: (await providers.properties(value, signal)).length }
          }
          await providers.verifyDataForSeo(value, signal)
          return { verified: true }
        } finally { connectionBusy = false }
      }
      if (path === '/research/start') return start(body)
      if (path === '/research/monitor') {
        const selected = site(body.siteId)
        const settings = queryInput({ ...body, kind: 'geo' }, selected)
        const cadence = Number(body.cadence)
        if (![0, 1, 7].includes(cadence)) throw fail('采样周期只能选手动、每天或每周')
        if (cadence && body.enablePaidSchedule !== true) throw fail('开启定时采样前请确认可能产生费用')
        if (cadence) await needed('dataforseo')
        db.prepare(`INSERT INTO geo_monitors VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (site_id,input) DO UPDATE SET cadence=excluded.cadence, enabled=excluded.enabled, next_at=excluded.next_at`)
          .run(randomUUID(), selected.id, JSON.stringify(settings), cadence, Number(cadence > 0),
            cadence ? new Date(Date.now() + cadence * day).toISOString() : null, now())
        return {}
      }
      if (path === '/research/monitor-pause') {
        const { changes } = db.prepare('UPDATE geo_monitors SET enabled=0,next_at=NULL WHERE id=?').run(String(body.id || ''))
        if (!changes) throw fail('找不到该采样问题', 404)
        return {}
      }
      if (path === '/research/monitor-run') {
        const mon = db.prepare('SELECT * FROM geo_monitors WHERE id=?').get(String(body.id || ''))
        if (!mon) throw fail('找不到该采样问题', 404)
        return start({ siteId: mon.site_id }, JSON.parse(mon.input))
      }
      if (path === '/research/content-task') {
        const run = readRun(body.runId)
        if (run.kind !== 'gsc' || run.status !== 'completed' || !run.data) throw fail('请先获取 GSC 数据')
        const brief = opportunities(run.data.rows).find(({ page }) => page === body.page)
        if (!brief) throw fail('未找到该页面的内容机会', 404)
        const id = randomUUID()
        db.prepare("INSERT OR IGNORE INTO content_tasks VALUES (?,?,?,?,?,'open',?)")
          .run(id, run.site_id, run.id, brief.page, JSON.stringify(brief), now())
        return db.prepare('SELECT id FROM content_tasks WHERE site_id=? AND run_id=? AND page=?')
          .get(run.site_id, run.id, brief.page)
      }
      if (path === '/research/content-status') {
        if (!['open', 'working', 'done'].includes(body.status)) throw fail('无效的内容任务状态')
        const { changes } = db.prepare('UPDATE content_tasks SET status=? WHERE id=?')
          .run(body.status, String(body.id || ''))
        if (!changes) throw fail('找不到内容任务', 404)
        return {}
      }
      throw fail('找不到研究操作', 404)
    },
  }
}
