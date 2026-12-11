const names = {
  keywords: '关键词数据', serp: 'Google 搜索结果', traffic: '竞品流量', rankings: '竞品排名关键词',
  gsc: 'Search Console', geo: 'GEO 引用监测',
}
const platforms = { chat_gpt: 'ChatGPT 搜索', gemini: 'Gemini' }
const stamp = (date) => date ? new Date(date).toLocaleString('zh-CN', { hour12: false }) : '—'
const n = (value) => Number.isFinite(value) ? value.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '—'
const pct = (value) => Number.isFinite(value) ? (value * 100).toFixed(2) + '%' : '—'
const runLabel = { running: '正在查询', completed: '已完成', failed: '失败' }
const taskLabel = { open: '待处理', working: '处理中', done: '已完成' }
function node(tag, value, className) {
  const element = document.createElement(tag)
  if (value != null) element.textContent = value
  if (className) element.className = className
  return element
}
function button(label, click, className) {
  const item = node('button', label, className)
  item.type = 'button'
  item.onclick = click
  return item
}
function field(name, label, { options, type = 'text', value, placeholder, required = false } = {}) {
  const wrap = node('label', label)
  const input = node(options ? 'select' : type === 'textarea' ? 'textarea' : 'input')
  if (options) input.append(...options.map(([key, name]) => new Option(name, key)))
  else if (type !== 'textarea') input.type = type
  input.name = name
  if (placeholder) input.placeholder = placeholder
  if (value != null) input.value = value
  input.required = required
  wrap.append(input)
  return wrap
}
function link(value, label = value) {
  if (!value) return node('span', '—')
  const a = node('a', label)
  a.href = value
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}
function table(headings, rows) {
  if (!rows.length) return node('p', '本次查询没有返回可展示的数据。', 'empty')
  const scroll = node('div', null, 'seo-table-wrap')
  const t = node('table', null, 'seo-table')
  const head = t.createTHead().insertRow()
  for (const label of headings) head.append(node('th', label))
  const body = t.createTBody()
  for (const values of rows) {
    const row = body.insertRow()
    for (const value of values) row.insertCell().append(value)
  }
  scroll.append(t)
  return scroll
}
function card(title, detail) {
  const body = node('section', null, 'card seo-card')
  body.append(node('h3', title))
  if (detail) body.append(node('p', detail))
  return body
}

function summarize(input) {
  if (input.kind === 'gsc') return input.start + ' 至 ' + input.end + (input.country ? ' · ' + input.country.toUpperCase() : '') + (input.device ? ' · ' + input.device : '')
  const term = input.query || input.prompt || input.target || input.keywords?.join('、') || input.targets?.join('、') || ''
  return [input.platform && platforms[input.platform], term, input.location_code, input.language_code, input.device].filter(Boolean).join(' · ')
}
function numericRows(kind, rows) {
  if (kind === 'keywords') return table(['关键词', '月搜索量估算', '难度', 'CPC (USD)', '搜索意图', '数据更新'],
    rows.map((r) => [r.query, n(r.volume), n(r.difficulty), n(r.cpc), r.intent || '—', r.updated || '—']))
  if (kind === 'serp') return table(['自然位次', '整页位次', '域名', '结果'],
    rows.map((r) => [n(r.position), n(r.absolute), r.domain, link(r.url, r.title || r.url)]))
  if (kind === 'traffic') return table(['域名', '估算自然流量 / 月', '有排名的关键词数'],
    rows.map((r) => [r.domain, n(r.traffic), n(r.keywords)]))
  if (kind === 'rankings') return table(['关键词', '自然位次', '月搜索量估算', '估算流量', '排名页面'],
    rows.map((r) => [r.query, n(r.position), n(r.volume), n(r.traffic), link(r.url)]))
  return table(['搜索词', '页面', '点击', '展示', 'CTR', '平均排名'],
    rows.slice(0, 150).map((r) => [r.query, link(r.page), n(r.clicks), n(r.impressions), pct(r.ctr), n(r.position)]))
}

function opportunityEvidence(brief) {
  const block = node('div', null, 'seo-brief')
  block.append(node('strong', brief.action), link(brief.page))
  block.append(table(['相关查询', '展示', '点击', '平均排名', 'CTR', '同排名区间参考 CTR', '命中条件'],
    brief.queries.map((item) => [item.query, n(item.impressions), n(item.clicks), n(item.position), pct(item.ctr),
      pct(item.baseline), [item.near && '排名 8–20', item.gap >= 0.005 && 'CTR 低于参考'].filter(Boolean).join(' · ')])))
  const steps = node('ul')
  steps.append(...brief.checks.map((step) => node('li', step)))
  block.append(steps)
  return block
}
function geoReport(report, select) {
  const label = (cited) => cited == null ? '来源字段不可用' : cited ? '引用本站' : '未见本站引用'
  const output = card('引用样本', '按提问、平台、地区和语言比较最近 30 次。只有返回有效来源字段的样本计入引用比例。')
  const rows = report.samples || []
  const completed = rows.filter((item) => item.status === 'completed' && item.cited != null)
  if (completed.length) {
    const hits = completed.filter((item) => item.cited === 1).length
    output.append(node('strong', '本站被引用 ' + hits + ' / ' + completed.length + ' 次（' + pct(hits / completed.length) + '）'))
  }
  if (report.data) {
    const result = report.data
    output.append(node('p', [result.model, result.observed, label(result.cited),
      result.brandMentioned == null ? '' : result.brandMentioned ? '回答提及品牌' : '回答未提及所填品牌'].filter(Boolean).join(' · ')))
    output.append(table(['引用来源', '域名', '归属'], result.sources.map((r) => [
      link(r.url, r.title || r.url), r.domain || '—', r.own ? '本站' : r.competitor ? '竞品 · ' + r.competitor : '其他来源',
    ])))
    if (result.answer) {
      const details = node('details')
      details.append(node('summary', '展开回答样本'), node('pre', result.answer))
      output.append(details)
    }
  }
  if (rows.length) output.append(table(['采样时间', '模型', '结果', '查看'], rows.map((item) => [
    stamp(item.created_at), item.model || '—', item.status === 'completed' ? label(item.cited) :
      (runLabel[item.status] || item.status) + (item.error ? ' · ' + item.error : ''), button('打开', () => select(item.id)),
  ])))
  return output
}

export function researchPanel(call) {
  const root = node('div', null, 'seo-research')
  const message = node('p', '', 'notice')
  message.setAttribute('role', 'status')
  const controls = node('div')
  const output = node('div')
  root.append(message, controls, output)
  let site
  let mode = ''
  let section = 'keywords'
  let context = 0
  let connectionState
  let report
  let snapshot
  let chosen = ''
  let poll
  let stopped = false
  let busy = false
  const time = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  const current = (token) => !stopped && token === context
  const show = (value) => { message.textContent = value }
  const safe = async (work) => {
    if (busy) return
    const token = context
    busy = true
    show('')
    try { await work(token) } catch (error) { if (current(token)) show(error.message) }
    finally { busy = false }
  }

  function formSubmit(form, label, handler) {
    const submit = node('button', label, 'primary')
    submit.type = 'submit'
    form.append(submit)
    form.onsubmit = (event) => {
      event.preventDefault()
      submit.disabled = true
      const data = Object.fromEntries(new FormData(form))
      void safe((token) => handler(data, token)).finally(() => { submit.disabled = false })
    }
  }

  async function loadConnections(token = context) {
    const info = await call('/research/connections')
    if (!current(token)) return
    connectionState = info
    if (mode === 'connections') connectionControls()
  }

  function connectionControls() {
    controls.replaceChildren()
    for (const [provider, title, hint] of [
      ['dataforseo', 'DataForSEO MCP', '使用 DataForSEO API Access 页面中的 API 登录名和密码。Live 查询可能计费。'],
      ['gsc', 'Google Search Console', '在 Search Console 为 Google 服务账号授予站点读取权限，然后选择服务账号 JSON 文件。'],
    ]) {
      const item = card(title, hint)
      const state = connectionState?.[provider]
      if (state != null) item.append(node('p', state ? '已保存连接' + (provider === 'gsc' ? ' · ' + connectionState.gscEmail : '') : '尚未连接'))
      const form = node('form', null, 'seo-fields')
      if (provider === 'dataforseo') {
        form.append(field('login', 'API 登录名', { required: true }), field('password', 'API 密码', { type: 'password', required: true }))
      } else {
        const key = field('key', '服务账号 JSON', { type: 'file', required: true })
        key.querySelector('input').accept = '.json,application/json'
        form.append(key)
      }
      formSubmit(form, '保存连接', async (data, token) => {
        const body = { provider }
        if (provider === 'gsc') {
          if (!data.key.size || data.key.size > 16_384) throw new Error('请选择 16 KiB 以内的服务账号 JSON 文件')
          body.serviceAccount = await data.key.text()
        } else Object.assign(body, { login: data.login, password: data.password })
        await call('/research/connection', body)
        if (!current(token)) return
        form.reset()
        await loadConnections(token)
        show('连接已保存。可以点击「验证连接」检查权限。')
      })
      item.append(form)
      if (state) {
        const actions = node('div', null, 'actions')
        actions.append(button('验证连接', () => safe(async (token) => {
          const result = await call('/research/verify', { provider })
          if (current(token)) show(provider === 'gsc' ? 'Google 连接可用，可访问 ' + result.available + ' 个属性。' : 'DataForSEO MCP 连接可用。')
        })), button('移除本地凭据', () => safe(async (token) => {
          await call('/research/connection', { provider, disconnect: true })
          await loadConnections(token)
          if (current(token)) show('已移除保存的凭据，既有报告仍可查看。')
        })))
        item.append(actions)
      }
      controls.append(item)
    }
  }

  function buildQuery(input = {}) {
    const kind = mode === 'market' ? section : mode === 'gsc' ? 'gsc' : 'geo'
    const item = card(names[kind])
    if (mode === 'market') {
      const select = field('view', '研究类型', { value: kind, options: Object.entries(names).filter(([key]) =>
        ['keywords', 'serp', 'traffic', 'rankings'].includes(key)) })
      select.querySelector('select').onchange = (event) => {
        section = event.target.value
        chosen = ''
        report = null
        buildQuery(input)
        draw()
        const token = context
        void project(token).catch((error) => { if (current(token)) show(error.message) })
      }
      item.append(select)
    }
    const form = node('form', null, 'seo-fields')
    if (kind === 'gsc') {
      const property = field('property', 'GSC 属性', { options: [['', '点击「读取属性」'], ...(input.property ? [[input.property, input.property]] : [])],
        value: input.property, required: true })
      form.append(property, button('读取属性', () => safe(async (token) => {
        const data = await call('/research/properties')
        if (!current(token)) return
        const select = property.querySelector('select')
        const previous = select.value
        select.replaceChildren(new Option('选择属性', ''), ...data.properties.map((r) => new Option(r.property, r.property)))
        if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous
        show(data.properties.length ? '请选择与本站匹配的属性。' : '当前服务账号没有可读取的属性。')
      })))
      form.append(field('start', '开始日期', { type: 'date', value: input.start || time(30), required: true }),
        field('end', '结束日期', { type: 'date', value: input.end || time(3), required: true }),
        field('country', '国家（选填）', { value: input.country, placeholder: '例如 USA、GBR' }),
        field('device', '设备', { value: input.device, options: [['', '全部'], ['DESKTOP', '桌面'], ['MOBILE', '移动'], ['TABLET', '平板']] }))
    } else {
      form.append(field('location', 'DataForSEO 地区代码', { type: 'number', value: input.location_code || '2840', required: true }),
        field('language', '语言代码', { value: input.language_code || 'en', required: true }))
      if (kind === 'keywords') form.append(field('keywords', '关键词', { type: 'textarea', value: input.keywords?.join('\n'), placeholder: '每行一个，最多 20 个', required: true }))
      if (kind === 'serp') form.append(field('query', '搜索词', { value: input.query, required: true }),
        field('device', '设备', { value: input.device, options: [['desktop', '桌面'], ['mobile', '移动']] }))
      if (kind === 'traffic') form.append(field('competitors', '竞品域名', { type: 'textarea', value: input.targets?.slice(1).join('\n'), placeholder: '每行一个域名，自动与当前站点比较', required: true }))
      if (kind === 'rankings') form.append(field('target', '分析域名', { value: input.target || new URL(site.url).hostname, required: true }))
      if (kind === 'geo') form.append(field('platform', '采样平台', { value: input.platform, options: Object.entries(platforms) }),
        field('prompt', '重复采样的问题', { type: 'textarea', value: input.prompt, required: true }),
        field('brand', '品牌词（选填）', { value: input.brand, placeholder: '按词面查找品牌提及' }),
        field('competitors', '竞品域名（选填）', { type: 'textarea', value: input.competitors?.join('\n'), placeholder: '每行一个域名' }))
    }
    formSubmit(form, kind === 'gsc' ? '拉取 GSC 数据' : kind === 'geo' ? '采样一次 · 可能计费' : '查询 · 可能计费', async (data, token) => {
      const result = await call('/research/start', { ...data, siteId: site.id, kind })
      if (!current(token)) return
      chosen = result.id
      await project(token)
      if (result.cached && current(token)) show('已使用最近 24 小时内的同条件结果。')
    })
    if (kind === 'geo') {
      const cadence = field('cadence', '保存问题后的采样频率', { options: [
        ['0', '手动采样'], ['1', '每天自动采样'], ['7', '每周自动采样'],
      ] })
      const consent = node('label', null, 'seo-check')
      const checkbox = node('input')
      checkbox.type = 'checkbox'
      consent.append(checkbox, '我了解定时采样可能计费')
      consent.hidden = true
      cadence.querySelector('select').onchange = (event) => { consent.hidden = event.target.value === '0' }
      form.append(cadence, consent, button('保存为监测问题', () => {
        if (!form.reportValidity()) return
        void safe(async (token) => {
          await call('/research/monitor', {
            ...Object.fromEntries(new FormData(form)), siteId: site.id, enablePaidSchedule: checkbox.checked,
          })
          if (!current(token)) return
          await project(token)
          if (current(token)) show('已保存监测问题。')
        })
      }))
    }
    item.append(form)
    if (kind === 'gsc') item.append(node('p', '读取 Google Web Search 的最终数据。最多返回 2,500 行，机会分数依据当前样本。'))
    else item.append(node('p', kind === 'geo' ? '结果来自 DataForSEO 的平台样本。相同问题和条件可重复采样。' : '默认地区 2840（美国），语言 en（英语）。按实际目标市场修改。'))
    controls.replaceChildren(item)
  }

  async function select(id) {
    const token = context
    chosen = id
    try {
      const next = await call('/research/run/' + id)
      if (!current(token) || chosen !== id) return
      report = next
      if (next.kind !== 'gsc' && next.kind !== 'geo') section = next.kind
      buildQuery(next.input)
      draw()
    } catch (error) { if (current(token)) show(error.message) }
  }

  async function project(token = context) {
    const next = await call('/research/history?site=' + encodeURIComponent(site.id))
    if (!current(token)) return
    const filters = next.history.filter((item) => mode === 'geo' ? item.kind === 'geo' :
      mode === 'gsc' ? item.kind === 'gsc' : !['geo', 'gsc'].includes(item.kind))
    snapshot = { ...next, history: filters }
    const id = chosen || filters.find((item) => mode !== 'market' || item.kind === section)?.id
    const activeReport = id ? await call('/research/run/' + id) : null
    if (!current(token) || (chosen && chosen !== id)) return
    const hydrate = !report || report.id !== activeReport?.id
    report = activeReport
    if (activeReport && hydrate) buildQuery(activeReport.input)
    draw()
    clearTimeout(poll)
    if (filters.some((item) => item.status === 'running')) poll = setTimeout(() => {
      void project(token).catch((error) => { if (current(token)) show(error.message) })
    }, 1800)
  }

  function draw() {
    output.replaceChildren()
    if (mode === 'geo' && snapshot?.monitors?.length) {
      const monitors = card('已保存的监测问题', '自动采样仅在本地 DSH 运行时执行。')
      monitors.append(table(['平台与问题', '状态', '下次采样', '操作'], snapshot.monitors.map((monitor) => {
        const actions = node('div', null, 'actions')
        actions.append(button('立即采样 · 可能计费', () => safe(async (token) => {
          const run = await call('/research/monitor-run', { id: monitor.id })
          if (!current(token)) return
          chosen = run.id
          await project(token)
        })))
        if (monitor.enabled) actions.append(button('暂停', () => safe(async (token) => {
          await call('/research/monitor-pause', { id: monitor.id })
          if (current(token)) await project(token)
        })))
        return [summarize(monitor.input), monitor.enabled ? (monitor.cadence === 1 ? '每天' : '每周') : '手动 / 已暂停',
          stamp(monitor.next_at), actions]
      })))
      output.append(monitors)
    }
    if (report) {
      const selected = report
      const item = card(names[selected.kind], [runLabel[selected.status], summarize(selected.input), stamp(selected.finished_at || selected.created_at),
        selected.data?.observed, selected.data?.cost == null ? '' : '费用 USD ' + selected.data.cost].filter(Boolean).join(' · '))
      if (selected.error) item.append(node('p', selected.error, 'notice'))
      if (selected.data && selected.kind !== 'geo') {
        item.append(numericRows(selected.kind, selected.data.rows))
        if (selected.kind === 'gsc') item.append(node('p', '显示前 150 行 · 同站点 ' + selected.data.rows.length +
          ' 行 · Google 返回 ' + selected.data.returned + ' 行'))
      }
      output.append(item)
      if (selected.kind === 'gsc' && selected.data) {
        const findings = card('内容机会', '至少 20 次展示，优先检查平均排名 8–20 位或 CTR 低于同排名区间的查询。')
        if (!selected.opportunities.length) findings.append(node('p', '当前样本中没有达到条件的机会。'))
        for (const brief of selected.opportunities) {
          const task = snapshot?.tasks.find((entry) => entry.run_id === selected.id && entry.page === brief.page)
          const row = node('details', null, 'seo-opportunity')
          row.append(node('summary', new URL(brief.page).pathname + ' · 优先分 ' + n(brief.score)), opportunityEvidence(brief))
          row.append(task ? node('p', '已创建任务') : button('创建内容任务', () => safe(async (token) => {
            await call('/research/content-task', { runId: selected.id, page: brief.page })
            if (current(token)) await project(token)
          })))
          findings.append(row)
        }
        output.append(findings)
      }
      if (selected.kind === 'geo') output.append(geoReport(selected, select))
    }
    if (mode === 'gsc' && snapshot?.tasks.length) {
      const tasks = card('内容任务')
      for (const task of snapshot.tasks) {
        const row = node('details', null, 'seo-opportunity')
        row.append(node('summary', taskLabel[task.status] + ' · ' + new URL(task.page).pathname), opportunityEvidence(task.brief))
        const actions = node('div', null, 'actions')
        actions.append(button('查看原始报告', () => select(task.run_id)))
        for (const [state, label] of [['open', '重新打开'], ['working', '开始处理'], ['done', '标记完成']]) {
          if (state === task.status) continue
          actions.append(button(label, () => safe(async (token) => {
            await call('/research/content-status', { id: task.id, status: state })
            if (current(token)) await project(token)
          })))
        }
        row.append(actions)
        tasks.append(row)
      }
      output.append(tasks)
    }
    if (snapshot?.history.length) {
      const history = card('查询历史')
      history.append(table(['类型', '查询条件', '时间', '状态', '报告'], snapshot.history.map((item) => [
        names[item.kind], summarize(item.input), stamp(item.created_at), runLabel[item.status], button('查看', () => select(item.id)),
      ])))
      output.append(history)
    }
  }

  return {
    root,
    open(nextSite, nextMode) {
      if (site?.id === nextSite?.id && mode === nextMode) return
      clearTimeout(poll)
      const token = ++context
      site = nextSite
      mode = nextMode
      report = null
      snapshot = null
      chosen = ''
      show('')
      output.replaceChildren()
      if (mode === 'connections') connectionControls()
      else buildQuery()
      const operation = mode === 'connections' ? loadConnections(token) : project(token)
      void operation.catch((error) => { if (current(token)) show(error.message) })
    },
    pause() {
      if (!mode) return
      mode = ''
      context++
      clearTimeout(poll)
    },
    stop() { stopped = true; clearTimeout(poll) },
  }
}
