import { checklists, planningPeriod } from './sections.js'

const prefix = '/local-trade-operations'
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const recentDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' })
const completion = (goal) => Math.round(goal.actual / goal.target * 1000) / 10
const sectionTitles = {
  goal: '季度目标', closing: '对账月结', procurement: '采购供应', contracts: '合同初审',
  process: '流程手册', weekly: '经营周报', knowledge: '知识库',
}
const draw = {
  goal: 'M12 4v3m0 10v3M4 12h3m10 0h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z',
  closing: 'M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4',
  procurement: 'M4 8l8-4 8 4v9l-8 4-8-4zm0 0 8 4 8-4m-8 4v9',
  contracts: 'M6 3.5h8l4 4v13H6zm8 0v4h4m-9 5h6m-6 4h6',
  process: 'M5 5h4v4H5zm10 10h4v4h-4zM7 9v8h8m-4-10h8',
  weekly: 'M5 18V6m0 12h15m-12-3 3-4 3 2 5-5',
  knowledge: 'M12 6c-2-2-5-2-8-1v13c3-1 6-1 8 1 2-2 5-2 8-1V5c-3-1-6-1-8 1Zm0 0v13',
}

function el(name, text, className) {
  const node = document.createElement(name)
  if (text !== null && text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}
function button(text, run, className = 'button') {
  const node = el('button', text, className)
  node.type = 'button'
  node.onclick = run
  return node
}
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', draw[key])
  svg.append(path)
  return svg
}
function safeDate(value) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? recentDate.format(date) : ''
}

async function request(path, signal, body) {
  const reply = await fetch(path, {
    signal, cache: 'no-store',
    ...(body && { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Trade-Request': '1' }, body: JSON.stringify(body) }),
  })
  const json = reply.headers.get('content-type')?.startsWith('application/json') ? await reply.json() : {}
  if (!reply.ok || !reply.headers.get('content-type')?.startsWith('application/json')) {
    throw Object.assign(new Error(json.message || '暂时无法读取数据'), { status: reply.status })
  }
  return json
}

/**
 * Mount the seven operations modules in either DSH or the company workbench.
 * @param {HTMLElement} host - Mount element.
 * @param {{enterprise?: boolean, withKnowledge?: boolean, open?: (panel: string) => unknown}} [options] - Account context and navigation.
 * @returns {() => void} Cleanup for the mounted dashboard.
 */
export function mountOperations(host, { enterprise = false, withKnowledge = false, open } = {}) {
  const planUrl = enterprise ? '/trade-admin/api/operations/plan' : prefix + '/api/plan'
  const progressUrl = enterprise ? '/trade-admin/api/operations/progress' : prefix + '/api/progress'
  const digestUrl = enterprise ? '/trade-admin/api/business/dashboard' : '/local-acquisition/api/workbench/daily'
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' })
  const css = el('link')
  css.rel = 'stylesheet'
  css.href = prefix + '/panel.css'
  const main = el('main')
  if (!withKnowledge) main.className = 'without-knowledge'
  const top = el('header', null, 'hero')
  const title = el('div')
  title.append(el('h1', '经营看板'), el('p', '个人经营计划', 'subtitle'))
  const controls = el('div', null, 'hero-controls')
  const periodLabel = el('label', '查看月份', 'month')
  const monthInput = el('input')
  monthInput.type = 'month'
  monthInput.lang = 'zh-CN'
  monthInput.value = planningPeriod().month
  periodLabel.append(monthInput)
  monthInput.onchange = () => { void loadPlan() }
  const refresh = button('刷新', () => { void loadPlan(); void loadSources() })
  controls.append(periodLabel, refresh)
  top.append(title, controls)
  const feedback = el('p', '', 'feedback')
  feedback.setAttribute('role', 'status')
  const metrics = el('div', null, 'metrics')
  metrics.setAttribute('aria-label', '经营概览')
  const grid = el('div', null, 'sections')
  main.append(top, feedback, metrics, grid)
  root.replaceChildren(css, main)

  const lifetime = new AbortController()
  let planController
  let sourcesController
  let plan = null
  let planState = 'loading'
  let actual = null
  let actualState = 'loading'
  let digest = null
  let digestState = 'loading'
  let knowledge = null
  let knowledgeState
  const pending = new Set()
  const manualOpen = new Set()

  async function loadPlan() {
    planController?.abort()
    const controller = new AbortController()
    planController = controller
    const signal = AbortSignal.any([lifetime.signal, controller.signal])
    const month = monthInput.value
    if (!month) return
    plan = null
    planState = 'loading'
    actual = null
    actualState = 'loading'
    render()
    const query = '?' + new URLSearchParams({ month })
    await Promise.all([
      request(planUrl + query, signal).then((result) => {
        if (signal.aborted) return
        plan = result
        planState = 'ready'
        feedback.textContent = ''
        render()
      }, (error) => {
        if (signal.aborted) return
        planState = 'error'
        feedback.textContent = error.message
        render()
      }),
      request(progressUrl + query, signal).then((result) => {
        if (signal.aborted) return
        actual = result
        actualState = 'ready'
        render()
      }, () => {
        if (signal.aborted) return
        actualState = 'error'
        render()
      }),
    ])
  }

  async function loadSources() {
    sourcesController?.abort()
    const controller = new AbortController()
    sourcesController = controller
    const signal = AbortSignal.any([lifetime.signal, controller.signal])
    refresh.setAttribute('aria-busy', 'true')
    refresh.disabled = true
    digestState = 'loading'
    if (withKnowledge) knowledgeState = 'loading'
    render()
    const errors = (error) => [401, 403, 404].includes(error.status) ? 'unavailable' : 'error'
    await Promise.all([
      request(digestUrl, signal).then((data) => {
        if (signal.aborted) return
        digest = enterprise ? data.daily : data
        digestState = 'ready'
      }, (error) => { if (!signal.aborted) { digest = null; digestState = errors(error) } }),
      withKnowledge && request('/trade-admin/api/knowledge', signal).then((data) => {
        if (signal.aborted) return
        knowledge = data
        knowledgeState = 'ready'
      }, (error) => { if (!signal.aborted) { knowledge = null; knowledgeState = errors(error) } }),
    ])
    if (!signal.aborted) {
      refresh.removeAttribute('aria-busy')
      refresh.disabled = false
      render()
    }
  }

  async function edit(section, values) {
    if (!plan || pending.has(section)) return false
    const { month, quarter, sections } = plan
    const signal = lifetime.signal
    pending.add(section)
    feedback.textContent = ''
    render()
    try {
      const result = await request(planUrl, signal, { ...values, month, section, revision: sections[section].revision })
      if (!signal.aborted && ((section === 'goal' && plan?.quarter === quarter) || plan?.month === month)) {
        plan.sections[section] = result.sections[section]
        feedback.textContent = '已保存'
      }
      return true
    } catch (error) {
      if (!signal.aborted) {
        if (error.status === 409) await loadPlan()
        feedback.textContent = error.message
      }
      return false
    } finally {
      pending.delete(section)
      if (!signal.aborted) render()
    }
  }
  function jump(name) {
    return () => {
      if (!open) return
      Promise.resolve().then(() => open(name)).catch(() => {
        if (!lifetime.signal.aborted) feedback.textContent = '暂时无法打开对应模块'
      })
    }
  }
  function tile(key, value, sub) {
    const node = el('article', null, 'metric')
    node.append(el('span', key, 'metric-label'), el('strong', value), el('p', sub))
    return node
  }
  function card(key, marker, action) {
    const box = el('section', null, 'card ' + key)
    const head = el('header', null, 'card-heading')
    const lead = el('div', null, 'card-title')
    const badge = el('span', null, 'section-icon')
    badge.append(icon(key))
    const title = el('h2', sectionTitles[key])
    title.id = 'operations-' + key
    box.setAttribute('aria-labelledby', title.id)
    lead.append(badge, title)
    head.append(lead)
    if (marker !== null) head.append(el('span', marker, 'period-note'))
    if (action) head.append(action)
    const body = el('div', null, 'card-body')
    box.append(head, body)
    return { box, body }
  }
  function empty(text) { return el('p', text, 'empty') }
  function progress(value, maximum, label) {
    const bar = el('progress')
    bar.value = Math.min(value, maximum)
    bar.max = maximum
    bar.setAttribute('aria-label', label)
    return bar
  }
  function goalDialog() {
    const result = plan?.sections.goal.value
    const dlg = el('dialog', null, 'goal-dialog')
    dlg.setAttribute('aria-labelledby', 'operations-goal-dialog')
    const heading = el('h2', result ? '更新季度目标' : '设置季度目标')
    heading.id = 'operations-goal-dialog'
    const form = el('form')
    function field(name, label, current, options = {}) {
      const wrapper = el('label', label)
      const input = el('input')
      input.name = name
      input.type = options.type || 'text'
      input.value = current ?? ''
      input.required = options.required ?? true
      if (options.maxLength) input.maxLength = options.maxLength
      if (options.type === 'number') {
        input.min = options.min
        input.max = 1e12
        input.step = 'any'
      }
      wrapper.append(input)
      form.append(wrapper)
      return input
    }
    const name = field('title', '目标名称', result?.title, { maxLength: 160 })
    const target = field('target', '季度目标值', result?.target, { type: 'number', min: '0.000001' })
    const actual = field('actual', '当前完成值', result?.actual ?? 0, { type: 'number', min: 0 })
    const unit = field('unit', '单位（选填）', result?.unit, { maxLength: 24, required: false })
    const inlineStatus = el('p', '', 'feedback')
    inlineStatus.setAttribute('role', 'status')
    const actions = el('div', null, 'dialog-actions')
    const save = el('button', '保存目标', 'button primary')
    save.type = 'submit'
    actions.append(button('取消', () => dlg.close()), save)
    form.append(inlineStatus, actions)
    form.onsubmit = async (event) => {
      event.preventDefault()
      if (save.disabled) return
      save.disabled = true
      const successful = await edit('goal', { goal: {
        title: name.value, target: Number(target.value), actual: Number(actual.value), unit: unit.value,
      } })
      if (successful && dlg.open) dlg.close()
      else if (dlg.open) inlineStatus.textContent = feedback.textContent
      save.disabled = false
    }
    dlg.addEventListener('close', () => dlg.remove(), { once: true })
    dlg.append(heading, form)
    root.append(dlg)
    dlg.showModal()
  }

  function renderGoal() {
    const current = plan?.sections.goal.value
    const change = button(current ? '更新进度' : '设置目标', goalDialog)
    change.disabled = !plan || pending.has('goal')
    const { box, body } = card('goal', plan?.quarter ?? null, change)
    const percent = current ? completion(current) : 0
    const composition = el('div', null, 'goal-composition')
    const gauge = el('div', null, 'goal-gauge')
    gauge.style.setProperty('--complete', Math.min(percent, 100) + '%')
    gauge.append(el('strong', current ? number.format(percent) + '%' : '—'), el('span', '完成率'))
    gauge.setAttribute('aria-hidden', 'true')
    if (!current) {
      composition.append(gauge, empty(planState === 'loading' ? '正在读取季度目标…' :
        plan ? '本季度还没有设置目标。' : '季度目标暂时无法读取。'))
    } else {
      const details = el('div', null, 'goal-details')
      const labels = el('div', null, 'goal-labels')
      labels.append(el('span', '已完成 ' + number.format(current.actual) + current.unit),
        el('span', '目标 ' + number.format(current.target) + current.unit))
      details.append(el('div', current.title, 'goal-name'), progress(current.actual, current.target, '季度目标进度'), labels)
      composition.append(gauge, details)
    }
    const quickLinks = el('nav', null, 'quick-links')
    quickLinks.setAttribute('aria-label', '跳转到经营看板板块')
    for (const key of ['closing', 'procurement', 'contracts', 'weekly']) {
      quickLinks.append(button(sectionTitles[key], () => {
        const target = root.getElementById('operations-' + key)
        target.tabIndex = -1
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest' })
      }))
    }
    body.append(composition, quickLinks)
    return box
  }
  function actualFigures(rows) {
    const grid = el('dl', null, 'actual-figures')
    for (const [label, amount] of rows) {
      const item = el('div')
      item.append(el('dt', label), el('dd', number.format(amount)))
      grid.append(item)
    }
    return grid
  }
  function breakdown(title, rows, note) {
    const panel = el('section', null, 'actual-breakdown')
    panel.append(el('h3', title), actualFigures(rows))
    if (note) panel.append(el('p', note, 'source-note'))
    return panel
  }
  function renderActual(key, body) {
    if (actualState === 'loading') { body.append(empty('正在读取实际业务数据…')); return }
    if (actualState === 'error') { body.append(empty('实际进度暂时无法读取。')); return }
    const limited = () => empty('当前未能读取此业务数据。')
    if (key === 'closing') {
      const stats = actual?.orders
      if (stats) {
        const rows = [['订单总数', stats.total], ['待确认', stats.pending], ['履约中', stats.processing],
          ['已完结', stats.completed], ['已取消', stats.cancelled]]
        if (stats.other) rows.push(['其他状态', stats.other])
        const section = breakdown('当月创建的订单', rows, stats.total ? '按订单当前履约状态统计。' : '所选月份暂无订单记录。')
        const count = stats.total - stats.cancelled
        if (count > 0) section.append(progress(stats.completed, count, '订单履约进度'))
        body.append(section)
      } else body.append(limited())
      body.append(el('p', '回款流水、对账差异和月结结果暂无可用数据源。', 'source-note'))
    } else if (key === 'procurement') {
      const vendors = actual?.suppliers
      const po = actual?.purchaseDocuments
      if (vendors) body.append(breakdown('供应商档案', [
        ['供应商', vendors.total], ['启用', vendors.active], ['评估中', vendors.evaluating],
        ['暂停', vendors.paused], ['本月新增', vendors.added],
      ], vendors.total ? '' : '暂无供应商档案。'))
      if (po) {
        const rows = [['采购订单单据', po.total], ['草稿及待提交', po.draft], ['待审批', po.pending],
          ['已审批', po.approved], ['已驳回', po.rejected]]
        if (po.exported) rows.push(['已导出待核对', po.exported])
        if (po.other) rows.push(['其他状态', po.other])
        body.append(breakdown('本月更新的 PO 单据', rows, po.total ? '' : '所选月份暂无 PO 单据。'))
      }
      if (!vendors && !po) body.append(limited())
      else if (!vendors || !po) body.append(el('p', vendors ? '当前未能读取 PO 单据。' : '当前未能读取供应商档案。', 'source-note'))
      body.append(el('p', '交期跟踪、到货和验收暂无可用数据源。', 'source-note'))
    } else {
      const stats = actual?.contracts
      if (stats) {
        const rows = [['合同单据', stats.total], ['草稿及待提交', stats.draft], ['待审批', stats.pending], ['已审批', stats.approved], ['已驳回', stats.rejected]]
        if (stats.exported) rows.push(['已导出待核对', stats.exported])
        if (stats.other) rows.push(['其他状态', stats.other])
        const section = breakdown('本月更新的合同', rows, stats.total ? '按合同单据的审批记录统计。' : '所选月份暂无合同单据。')
        if (stats.total > 0) section.append(progress(stats.approved, stats.total, '合同审批进度'))
        body.append(section)
      } else body.append(limited())
    }
  }
  function renderChecklist(key) {
    const rows = checklists[key]
    const values = plan?.sections[key].value || []
    const { box, body } = card(key, actual?.month ?? plan?.month ?? null)
    renderActual(key, body)
    if (!plan) return box
    const manual = el('details', null, 'manual-checklist')
    manual.open = manualOpen.has(key)
    manual.ontoggle = () => {
      if (!manual.isConnected) return
      if (manual.open) manualOpen.add(key)
      else manualOpen.delete(key)
    }
    manual.append(el('summary', '个人清单 · ' + values.length + ' / ' + rows.length))
    const list = el('ul', null, 'checklist')
    for (const [id, text] of rows) {
      const row = el('li')
      const label = el('label')
      const check = el('input')
      check.type = 'checkbox'
      check.checked = values.includes(id)
      check.disabled = pending.has(key)
      check.onchange = () => { manualOpen.add(key); void edit(key, { item: id, checked: check.checked }) }
      label.append(check, el('span', text))
      row.append(label)
      list.append(row)
    }
    manual.append(list, progress(values.length, rows.length, sectionTitles[key] + '个人清单进度'))
    body.append(manual)
    return box
  }
  function knowledgeItems(rows) {
    const items = el('ul', null, 'documents')
    for (const doc of rows) {
      const row = el('li')
      const title = el('strong', doc.title || doc.filename)
      row.append(title, el('time', safeDate(doc.updatedAt)))
      items.append(row)
    }
    return items
  }
  function renderKnowledge(key) {
    const process = key === 'process'
    const { box, body } = card(key, null, button('打开知识库', jump('knowledge')))
    const rows = knowledge?.rows ?? []
    const documents = (process ? rows.filter((row) => /流程|手册|作业规范|\bsop\b|\bplaybook\b/i.test(
      (row.title || '') + ' ' + (row.filename || ''),
    )) : rows).slice(0, 4)
    if (documents.length) {
      body.append(el('p', process ? '近期更新的流程资料' : '近期更新的资料', 'card-caption'), knowledgeItems(documents))
    } else {
      const text = knowledgeState === 'loading' ? '正在读取资料…' : knowledgeState === 'unavailable' ? '当前账号无法读取知识库资料。'
        : knowledgeState === 'error' ? '知识库暂时无法读取。' : process ? '近期资料中暂未找到流程手册。' : '暂无可见的知识库资料。'
      body.append(empty(text))
    }
    return box
  }
  function renderWeekly() {
    const { box, body } = card('weekly', null, button('业务看板', jump('business')))
    const trend = Array.isArray(digest?.trend) ? digest.trend : []
    body.append(el('p', '最近 7 天发信', 'card-caption'))
    if (!trend.length) {
      body.append(empty(digestState === 'loading' ? '正在读取发信趋势…' : '当前工作台暂无发信趋势数据。'))
    } else {
      const highest = Math.max(1, ...trend.map((day) => day.count))
      const chart = el('div', null, 'chart')
      const detail = el('p', '', 'chart-detail')
      detail.setAttribute('aria-live', 'polite')
      const days = []
      const select = (day) => {
        detail.textContent = safeDate(day.date + 'T00:00:00+08:00') + ' · 已发 ' + number.format(day.count) + ' 封'
        for (const [entry, control] of days) control.setAttribute('aria-pressed', String(entry === day))
      }
      for (const day of trend) {
        const mark = button('', () => select(day), 'chart-mark')
        mark.setAttribute('aria-label', safeDate(day.date + 'T00:00:00+08:00') + '，' + day.count + ' 封')
        const column = el('span', null, 'column')
        column.style.setProperty('--height', Math.max(3, day.count / highest * 72) + 'px')
        mark.append(column, el('span', String(Number(day.date.slice(-2))), 'chart-date'))
        days.push([day, mark])
        chart.append(mark)
      }
      select(trend.at(-1))
      body.append(chart, detail)
    }
    const today = digest?.metrics
    const figures = el('div', null, 'daily-pair')
    figures.append(el('span', '今日采集 ' + (today?.collected == null ? '—' : number.format(today.collected))),
      el('span', '今日回复 ' + (today?.replied == null ? '—' : number.format(today.replied))))
    body.append(figures)
    return box
  }
  function render() {
    if (lifetime.signal.aborted) return
    monthInput.disabled = pending.size > 0
    refresh.disabled = pending.size > 0 || digestState === 'loading' || knowledgeState === 'loading'
    const goal = plan?.sections.goal.value
    const orderCounts = actual?.orders
    const trend = digest?.trend
    metrics.replaceChildren(
      tile('季度目标', goal ? number.format(completion(goal)) + '%' : '—', plan?.quarter ?? '季度进度'),
      tile('当月订单', orderCounts ? number.format(orderCounts.total) : '—', actual ? actual.month + ' · 按创建月统计' : '按创建月统计'),
      tile('近 7 天发信', Array.isArray(trend) ? number.format(trend.reduce((total, day) => total + day.count, 0)) : '—', '成功发送邮件'),
    )
    grid.replaceChildren(renderGoal(), renderChecklist('closing'), renderChecklist('procurement'), renderChecklist('contracts'))
    if (withKnowledge) {
      const files = knowledge?.rows
      metrics.append(tile('可见知识资料', files ? files.length + (knowledge.more ? '+' : '') : '—', '当前账号权限范围'))
      grid.append(renderKnowledge('process'), renderWeekly(), renderKnowledge('knowledge'))
    } else {
      grid.append(renderWeekly())
    }
  }

  void loadPlan()
  void loadSources()
  return () => { lifetime.abort(); root.replaceChildren() }
}
