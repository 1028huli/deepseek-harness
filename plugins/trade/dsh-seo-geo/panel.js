import { researchPanel } from './research-panel.js'
import { descriptionTag, repairPlan } from './repair-plan.js'
import { websiteWorkspace } from './website-operations.js'
import { websiteBuilderPanel } from './website-builder.js'

const base = '/local-seo-geo'
const labels = {
  http: 'HTTP 状态', redirect: '重定向', title: '页面标题', description: '页面描述',
  h1: '主标题 H1', index: '索引指令', canonical: '规范网址', hreflang: '多语言声明',
  schema: '结构化数据', sitemap: '站点地图', robots: '抓取规则文件', crawl: '页面抓取',
  'robots:Googlebot': 'Google 搜索抓取', 'robots:OAI-SearchBot': 'ChatGPT 搜索抓取',
  'robots:Claude-SearchBot': 'Claude 搜索抓取', 'robots:PerplexityBot': 'Perplexity 搜索抓取',
  'robots:GPTBot': 'OpenAI 训练抓取', 'robots:ClaudeBot': 'Anthropic 训练抓取',
}
const states = {
  queued: '排队中', running: '检查中', completed: '已完成', partial: '部分完成', cancelled: '已取消', failed: '失败',
  pass: '通过', issue: '建议核对', unknown: '未确认', info: '策略限制',
  open: '待处理', working: '处理中', needs_review: '待复查', verified: '已验证',
}
const fixes = {
  http: '检查页面地址、服务器和跳转目标。对需要保留的页面，恢复可访问的 HTTP 200 响应。',
  redirect: '让旧地址尽量直接跳转到最终页面，然后复查跳转次数。',
  title: '为页面补上能说明其主题的唯一页面标题。',
  description: '补充与页面内容一致的 meta description。',
  h1: '核对页面主标题是否能让读者明确识别当前页面的主题。',
  index: '先确认该页面是否计划被收录。需要收录时，移除意外设置的 noindex 指令。',
  canonical: '确认首选网址，补充或修正唯一的 canonical 链接。',
  hreflang: '核对语言代码与目标 URL，合并重复声明。',
  schema: '修正 JSON-LD 语法，并核对标记中的产品和企业事实是否有页面内容支持。',
  'robots:Googlebot': '先确认此路径是否应该公开抓取，再调整 robots.txt 对 Googlebot 的规则。',
}
const active = (run) => ['queued', 'running'].includes(run.status)
const dateText = (value) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
function el(tag, text, className) {
  const element = document.createElement(tag)
  if (text != null) element.textContent = text
  if (className) element.className = className
  return element
}
function status(code) { return el('span', states[code] || code, 'status ' + code) }
function button(label, handler, className) {
  const item = el('button', label, className)
  item.type = 'button'
  item.onclick = handler
  return item
}

export function mount(host, openSkillDraft, navigate) {
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' })
  const css = el('link')
  css.rel = 'stylesheet'
  css.href = base + '/panel.css'
  const main = el('main')
  const toolbar = el('header')
  const switcher = el('div', null, 'switcher')
  const sections = el('nav', null, 'website-sections')
  sections.setAttribute('aria-label', '网站管理')
  const overview = button('网站总览', () => selectTab('overview'))
  const build = button('建站', () => selectTab('builder'))
  const products = button('产品管理', () => selectTab('products'))
  const inquiries = button('询单收件箱', () => selectTab('inquiries'))
  const seo = button('SEO / GEO', () => selectTab('audit'))
  sections.append(overview, build, products, inquiries, seo)
  const content = el('section', null, 'content')
  const notice = el('p', '', 'notice')
  notice.setAttribute('role', 'status')
  const dialog = el('dialog')
  const repair = el('dialog', null, 'seo-repair-dialog')
  repair.setAttribute('aria-labelledby', 'seo-repair-title')
  const form = el('form')
  form.append(el('h2', '添加站点'))
  for (const [name, label, placeholder] of [
    ['url', '官网地址', 'https://example.com'], ['name', '站点名称', '选填'],
    ['market', '目标市场', '例如 英国'], ['language', '内容语言', '例如 英文'],
  ]) {
    const wrapper = el('label', label)
    const input = el('input')
    input.name = name
    input.placeholder = placeholder
    input.required = name === 'url'
    input.type = name === 'url' ? 'url' : 'text'
    wrapper.append(input)
    form.append(wrapper)
  }
  const saveSite = el('button', '保存站点', 'primary')
  const formNotice = el('p', '', 'notice')
  formNotice.setAttribute('role', 'status')
  const formActions = el('div', null, 'actions')
  formActions.append(button('取消', () => dialog.close()), saveSite)
  form.append(formNotice, formActions)
  dialog.append(form)
  toolbar.append(el('h1', '网站管理'), switcher)
  main.append(toolbar, sections, notice, content, dialog, repair)
  root.replaceChildren(css, main)

  let data = { sites: [], runs: [], tasks: [] }
  let siteId = ''
  let runId = ''
  let report
  let tab = 'overview'
  let filter = 'auto'
  let busy = false
  let stopped = false
  let revision = 0
  let skillCatalog
  let skillCatalogPending = false
  let openingSkill = false
  const lifetime = new AbortController()
  async function call(path = '/', body) {
    const response = await fetch(base + '/api' + path, {
      signal: lifetime.signal, cache: 'no-store',
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Website-Edit': '1' }, body: JSON.stringify(body) } : {}),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || '读取失败')
    return result
  }
  const research = researchPanel(call)
  const commerce = websiteWorkspace({ el, button, dateText, call, navigate, signal: lifetime.signal })
  const builder = websiteBuilderPanel({ el, button, dateText, call })
  let closeBuilder

  function descriptionEditor(issue) {
    const area = el('section', null, 'seo-description-editor')
    area.append(el('h3', '建议描述'))
    const message = el('p', '')
    message.setAttribute('role', 'status')
    const editor = el('textarea')
    editor.rows = 3
    editor.setAttribute('aria-label', '可编辑的页面描述')
    editor.hidden = true
    const source = el('p', '')
    const choices = el('div', null, 'actions')
    const copy = (label, text) => button(label, async () => {
      if (!editor.value.trim()) return
      try {
        await navigator.clipboard.writeText(text())
        message.textContent = '已复制'
      } catch {
        if (label === '复制 HTML') {
          const markup = el('textarea')
          markup.rows = 2
          markup.readOnly = true
          markup.setAttribute('aria-label', '可手动复制的 HTML')
          markup.value = text()
          area.querySelector('[readonly]')?.remove()
          area.append(markup)
          markup.select()
        } else editor.select()
        message.textContent = '已选中，可手动复制。'
      }
    })
    const plain = copy('复制描述', () => editor.value.trim())
    const html = copy('复制 HTML', () => descriptionTag(editor.value))
    function sync() { plain.disabled = html.disabled = !editor.value.trim() }
    sync()
    editor.oninput = sync
    const retry = button('重新读取页面', () => refresh())
    async function refresh() {
      message.textContent = '正在读取页面正文并生成描述…'
      retry.disabled = true
      try {
        const result = await call('/suggest-description', issue)
        if (!area.isConnected || !repair.open) return
        editor.value = result.description
        editor.hidden = false
        const type = { home: '首页', products: '产品列表页', product: '产品详情页', page: '内容页' }[result.kind]
        source.textContent = '来源：' + result.url + ' · ' + type
        message.textContent = ''
        sync()
      } catch (error) {
        if (area.isConnected && repair.open) message.textContent = error.message
        editor.hidden = false
      } finally { retry.disabled = false }
    }
    choices.append(plain, html, retry)
    area.append(message, source, editor, choices)
    return { area, refresh }
  }

  function showRepair(run, row, finding, task) {
    const plan = repairPlan(row.url, finding, row.findings)
    const issue = { runId: run.id, url: row.url, code: finding.code }
    const description = finding.code === 'description' ? descriptionEditor(issue) : null
    const heading = el('header')
    const title = el('h2', '修复「' + (labels[finding.code] || finding.code) + '」')
    title.id = 'seo-repair-title'
    heading.append(title, button('关闭', () => repair.close()))
    const details = el('section', null, 'seo-repair-evidence')
    details.append(el('strong', '受影响的页面'), el('p', row.url), el('p', finding.evidence))
    const steps = el('ol', null, 'seo-repair-steps')
    steps.append(...plan.steps.map((step) => el('li', step)))
    const feedback = el('p', '', 'notice')
    feedback.setAttribute('role', 'status')
    repair.replaceChildren(heading, details, ...(description ? [description.area] : []), el('h3', '怎么改'), steps)
    if (plan.snippet) {
      const box = el('textarea')
      box.readOnly = true
      box.value = plan.snippet
      box.rows = 2
      box.setAttribute('aria-label', plan.snippetLabel)
      box.className = 'seo-repair-code'
      const bar = el('div', null, 'row')
      bar.append(el('strong', plan.snippetLabel), button('复制代码', async () => {
        try {
          await navigator.clipboard.writeText(box.value)
          feedback.textContent = '已复制'
        } catch {
          box.focus()
          box.select()
          feedback.textContent = '代码已选中，可以手动复制。'
        }
      }))
      repair.append(bar, box)
    }
    repair.append(el('h3', '复查标准'), el('p', plan.verify))
    if (plan.reference) {
      const [label, href] = plan.reference
      const reference = el('a', label)
      reference.href = href
      reference.target = '_blank'
      reference.rel = 'noopener noreferrer'
      repair.append(reference)
    }
    const actions = el('footer', null, 'actions')
    async function runAction(path, after) {
      if (busy) return
      busy = true
      for (const action of actions.children) action.disabled = true
      feedback.textContent = ''
      try {
        const result = await call(path, issue)
        if (stopped) return
        repair.close()
        after(result)
        await load()
      } catch (error) {
        if (!stopped) (repair.open ? feedback : notice).textContent = error.message
      } finally {
        busy = false
        for (const action of actions.children) action.disabled = false
      }
    }
    const toTasks = () => { tab = 'tasks'; render() }
    actions.append(task
      ? button('查看修复任务', () => { repair.close(); toTasks() })
      : button('加入修复任务', () => runAction('/task', toTasks)))
    actions.append(button('改好后复查', () => runAction('/recheck-finding', ({ id }) => {
      runId = id
      tab = 'audit'
      filter = 'all'
    }), 'primary'))
    repair.append(el('p', '在官网后台或代码里应用修改，发布后回到这里复查。'), feedback, actions)
    repair.showModal()
    if (description) void description.refresh()
  }

  function showSkills(site) {
    const intro = el('section', null, 'card')
    intro.append(el('h2', 'SEO / GEO 技能'), el('p', '在对话中输入技能命令，或点击「带入对话」预填草稿。可在发送前补充、检查或删除带入的资料。'))
    content.append(intro)
    if (!skillCatalog) {
      const loading = el('p', '正在加载技能…', 'empty')
      content.append(loading)
      if (skillCatalogPending) return
      skillCatalogPending = true
      void call('/skills').then(({ skills }) => {
        skillCatalog = skills
        if (!stopped && tab === 'skills') render()
      }).catch((error) => {
        if (!stopped && tab === 'skills') {
          loading.textContent = '技能目录读取失败'
          notice.textContent = error.message
          loading.append(' ', button('重试', render))
        }
      }).finally(() => { skillCatalogPending = false })
      return
    }
    if (!skillCatalog.length) content.append(el('p', '当前没有已加载的 SEO / GEO 技能。', 'empty'))
    for (const skill of skillCatalog) {
      const card = el('section', null, 'card seo-skill')
      const text = el('div')
      text.append(el('h3', skill.title), el('code', '/' + skill.name), el('p', skill.description))
      const open = button('带入对话', async () => {
        if (openingSkill) return
        openingSkill = true
        open.disabled = true
        notice.textContent = ''
        try {
          const path = '/skills/' + encodeURIComponent(skill.name) + (site ? '?site=' + encodeURIComponent(site.id) : '')
          const { prompt } = await call(path)
          if (!stopped && tab === 'skills' && (site?.id ?? '') === siteId) openSkillDraft(prompt)
        } catch (error) {
          if (!stopped) notice.textContent = error.message
        } finally { openingSkill = false; open.disabled = false }
      }, 'primary')
      card.append(text, open)
      content.append(card)
    }
  }
  async function load() {
    const token = ++revision
    const next = await call()
    if (token !== revision || stopped) return
    data = next
    siteId ||= data.sites[0]?.id || ''
    const runs = data.runs.filter((run) => run.site_id === siteId)
    if (!runs.some((run) => run.id === runId)) runId = runs[0]?.id || ''
    const nextReport = runId && tab === 'audit' ? await call('/run/' + runId) : null
    if (token !== revision || stopped) return
    report = nextReport
    render()
  }
  function reload() { void load().catch((error) => { if (!stopped) notice.textContent = error.message }) }
  function selectTab(id) {
    tab = id
    render()
    if (tab === 'audit') reload()
  }
  function showReport(id) {
    runId = id
    report = null
    filter = 'auto'
    selectTab('audit')
  }
  async function act(path, body, after) {
    if (busy) return
    busy = true
    notice.textContent = ''
    try {
      const result = await call(path, body)
      after?.(result)
      await load()
    } catch (error) { if (!stopped) notice.textContent = error.message }
    finally { busy = false }
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    saveSite.disabled = true
    formNotice.textContent = ''
    try {
      const result = await call('/site', Object.fromEntries(new FormData(form)))
      siteId = result.id
      runId = ''
      if (tab !== 'overview') tab = 'audit'
      dialog.close()
      form.reset()
      await load()
    } catch (error) {
      (dialog.open ? formNotice : notice).textContent = error.message
    } finally { saveSite.disabled = false }
  }

  function showOverview(site, runs, tasks) {
    if (!site) {
      const empty = el('section', null, 'card empty')
      empty.append(el('h2', '创建企业官网'), el('p', '先准备公司资料、产品目录和询单表单。正式域名可在上线时配置。'),
        button('开始建站', () => selectTab('builder'), 'primary'))
      content.append(empty)
      return
    }
    const head = el('section', null, 'card website-profile')
    const details = el('div')
    details.append(el('h2', site.name), el('p', [site.url, site.market, site.language].filter(Boolean).join(' · ')))
    head.append(details)
    if (/^https?:\/\//i.test(site.url)) {
      const link = el('a', '访问官网', 'website-link')
      link.href = site.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      head.append(link)
    }
    const metrics = el('div', null, 'website-metrics')
    const audits = el('section', null, 'card website-metric')
    audits.append(el('h3', '体检记录'), el('strong', runs.length), button('查看历史', () => selectTab('history')))
    const fixes = el('section', null, 'card website-metric')
    const pending = tasks.filter((task) => task.status !== 'verified').length
    fixes.append(el('h3', '未完成的修复任务'), el('strong', pending), button('查看修复任务', () => selectTab('tasks')))
    metrics.append(audits, fixes)
    const latest = el('section', null, 'card website-latest')
    latest.append(el('h3', '最近一次体检或复查'))
    const run = runs[0]
    if (run) {
      const activity = el('div', null, 'row')
      const summary = el('div')
      summary.append(el('strong', run.target || '站点体检'), el('p', dateText(run.created_at)))
      activity.append(summary, status(run.status), button('查看报告', () => showReport(run.id), 'primary'))
      latest.append(activity)
    } else {
      latest.append(el('p', '暂无体检记录'), button('进入站点体检', () => selectTab('audit')))
    }
    content.append(head, metrics, latest)
  }

  function render() {
    closeBuilder?.()
    closeBuilder = undefined
    const site = data.sites.find(({ id }) => id === siteId)
    const picker = el('select')
    picker.setAttribute('aria-label', '当前站点')
    picker.append(...data.sites.map(({ id, name }) => new Option(name, id)))
    picker.value = siteId
    picker.onchange = () => { siteId = picker.value; runId = ''; report = null; reload() }
    const add = button('添加站点', () => { formNotice.textContent = ''; dialog.showModal() })
    const connections = button('数据连接', () => { tab = 'connections'; render() })
    const skills = button('五步技能', () => { tab = 'skills'; render() })
    const inOverview = tab === 'overview'
    const inBuilder = tab === 'builder'
    const inCommerce = tab === 'products' || tab === 'inquiries'
    overview.setAttribute('aria-pressed', String(inOverview))
    build.setAttribute('aria-pressed', String(inBuilder))
    products.setAttribute('aria-pressed', String(tab === 'products'))
    inquiries.setAttribute('aria-pressed', String(tab === 'inquiries'))
    seo.setAttribute('aria-pressed', String(!inOverview && !inCommerce && !inBuilder))
    switcher.replaceChildren(...(inBuilder ? [] : [
      ...(site ? [picker] : []), add, ...(inOverview || inCommerce ? [] : [connections, skills]),
    ]))
    content.replaceChildren()
    if (inBuilder) {
      research.pause()
      closeBuilder = builder(content)
      return
    }
    if (inCommerce) {
      research.pause()
      commerce(content, tab, site, button('添加站点', () => add.click(), 'primary'))
      return
    }
    const runs = data.runs.filter((run) => run.site_id === siteId)
    const tasks = data.tasks.filter((task) => task.site_id === siteId)
    if (inOverview) {
      research.pause()
      showOverview(site, runs, tasks)
      return
    }
    if (!site) {
      if (tab === 'skills') {
        research.pause()
        showSkills()
        return
      }
      if (tab === 'connections') {
        research.open(undefined, tab)
        content.append(research.root, button('返回', () => { tab = 'audit'; render() }))
        return
      }
      research.pause()
      const empty = el('div', null, 'card empty')
      empty.append(el('h2', '添加企业官网开始体检'),
        el('p', '检查公开页面的搜索抓取、标题与结构化数据。'), button('添加站点', () => add.click(), 'primary'))
      content.append(empty)
      return
    }
    const heading = el('div', null, 'site')
    const identity = el('div')
    identity.append(el('h2', site.name), el('p', [site.url, site.market, site.language].filter(Boolean).join(' · ')))
    const start = button('运行站点体检', () => act('/run', { siteId }, ({ id }) => {
      runId = id
      tab = 'audit'
      filter = 'auto'
    }), 'primary')
    start.disabled = runs.some((run) => !run.target && active(run))
    heading.append(identity, start)
    const nav = el('nav')
    for (const [id, title] of [
      ['audit', '站点体检'], ['market', '关键词与竞品'], ['gsc', 'GSC 与内容机会'],
      ['geo', 'GEO 引用监测'], ['tasks', '修复任务'], ['history', '体检历史'],
    ]) {
      const item = button(title, () => selectTab(id))
      item.setAttribute('aria-pressed', String(tab === id))
      nav.append(item)
    }
    content.append(heading, nav)
    if (tab === 'skills') {
      research.pause()
      showSkills(site)
      return
    }
    if (['market', 'gsc', 'geo', 'connections'].includes(tab)) {
      research.open(site, tab)
      content.append(research.root)
      return
    }
    research.pause()
    if (tab === 'history') {
      if (!runs.length) content.append(el('p', '暂无体检记录', 'empty'))
      for (const run of runs) {
        const row = el('div', null, 'card row')
        const facts = el('div')
        facts.append(el('strong', run.target || '站点体检'), el('p', [dateText(run.created_at), run.error].filter(Boolean).join(' · ')))
        row.append(facts, status(run.status), button('查看结果', () => showReport(run.id)))
        content.append(row)
      }
    } else if (tab === 'tasks') {
      if (!tasks.length) content.append(el('p', '可在「立即修复」中选择「加入修复任务」。', 'empty'))
      for (const task of tasks) {
        const card = el('div', null, 'card task')
        const actions = el('div', null, 'actions')
        const solution = button('查看修复方案', async () => {
          solution.disabled = true
          try {
            const original = await call('/run/' + encodeURIComponent(task.source_run_id))
            if (stopped || tab !== 'tasks' || siteId !== task.site_id || repair.open) return
            const row = original.results.find(({ url }) => url === task.url)
            const finding = row?.findings.find(({ code, state }) => code === task.code && state === 'issue')
            if (!finding) throw new Error('原体检报告中没有这条问题')
            showRepair(original.run, row, finding, task)
          } catch (error) { if (!stopped) notice.textContent = error.message }
          finally { solution.disabled = false }
        })
        actions.append(solution)
        if (task.status === 'open') actions.append(button('开始处理', () =>
          act('/task-status', { id: task.id, status: 'working' })))
        const check = button('复查此页面', () => act('/recheck', { id: task.id }, ({ id }) => {
          runId = id
          tab = 'audit'
          filter = 'all'
        }), 'primary')
        check.disabled = runs.some((run) => run.target === task.url && active(run))
        actions.append(check)
        if (task.checked_run_id) actions.append(button('查看复查报告', () => {
          runId = task.checked_run_id
          tab = 'audit'
          filter = 'all'
          reload()
        }))
        card.append(el('h3', labels[task.code] || task.code), status(task.status), el('p', task.url),
          el('p', task.evidence), el('p', fixes[task.code]), actions)
        content.append(card)
      }
    } else if (report?.run.id === runId && report.run.site_id === siteId) {
      const { run, results } = report
      const summary = el('div', null, 'card row')
      const findings = results.flatMap((result) => result.findings)
      const count = findings.filter(({ state }) => state === 'issue').length
      const checkedPages = findings.filter(({ code }) => code === 'http').length
      const unreachable = findings.filter(({ code }) => code === 'crawl').length
      const details = el('div')
      details.append(el('strong', run.target ? '指定页面复查' : '站点抽样体检'),
        el('p', [dateText(run.created_at), '已检查 ' + checkedPages + ' 页',
          unreachable ? unreachable + ' 页无法抓取' : '', count + ' 项建议核对', run.error].filter(Boolean).join(' · ')))
      summary.append(details, status(run.status))
      if (active(run)) summary.append(button('取消检查', () => act('/cancel', { id: run.id })))
      const select = el('select')
      select.setAttribute('aria-label', '筛选检查结果')
      select.append(new Option('建议核对', 'issue'), new Option('未确认', 'unknown'), new Option('所有检查项', 'all'))
      const shownFilter = filter === 'auto' ? (!checkedPages && unreachable ? 'unknown' : 'issue') : filter
      select.value = shownFilter
      select.onchange = () => { filter = select.value; render() }
      summary.append(select)
      content.append(summary)
      let visible = 0
      for (const { url, findings } of results) {
        const entries = findings.filter(({ state }) => shownFilter === 'all' || state === shownFilter)
        if (!entries.length) continue
        visible += entries.length
        const card = el('article', null, 'card')
        card.append(el('h3', url))
        for (const finding of entries) {
          const row = el('div', null, 'finding')
          row.append(el('strong', labels[finding.code] || finding.code), status(finding.state), el('span', finding.evidence))
          if (finding.state === 'issue') {
            const task = tasks.find((item) => item.url === url && item.code === finding.code)
            row.append(button('立即修复', () => showRepair(run, { url, findings }, finding, task)))
          }
          card.append(row)
        }
        content.append(card)
      }
      if (!visible) content.append(el('p', active(run) ? '正在收集检查结果…' : '当前筛选下没有结果。', 'empty'))
    } else {
      content.append(el('p', runs.length ? '正在读取结果…' : '运行一次体检即可查看页面问题。', 'empty'))
    }
  }
  reload()
  const timer = setInterval(() => {
    if (!['products', 'inquiries', 'builder'].includes(tab) && !busy && !dialog.open && !repair.open && data.runs.some(active)) reload()
  }, 2500)
  return () => { stopped = true; closeBuilder?.(); research.stop(); lifetime.abort(); clearInterval(timer) }
}
