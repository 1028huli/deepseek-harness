import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { mount } from './panel.js'

test('the sidebar exposes website management through the existing SEO panel key', async () => {
  let plugin
  const window = { __ModuleLoader__: { load: (entry) => { plugin = entry } } }
  runInNewContext(await readFile(new URL('./client.js', import.meta.url), 'utf8'), { window })
  const messages = new Map()
  const slots = new Map()
  plugin.factory(() => ({})).apply({
    effect: (register) => register(),
    locale: {
      bind: (key) => (name) => messages.get(key).zh[name],
      register: (key, values) => messages.set(key, values),
    },
    slots: {
      inject: (_name, register) => register(),
      register: (row) => slots.set(row.name, row),
    },
  })
  assert.equal(slots.get('sidebar.panellist').label(), '网站管理')
  assert.equal(slots.get('sidebar.panellist').id, slots.get('main').key)
  assert.equal(slots.get('main').key, 'local-seo-geo')
})

test('website management opens the existing SEO records for the selected site', async (t) => {
  const { window } = new JSDOM('<div id="workspace"></div>')
  for (const key of ['document', 'Option']) {
    const original = globalThis[key]
    globalThis[key] = window[key]
    t.after(() => {
      if (original === undefined) delete globalThis[key]
      else globalThis[key] = original
    })
  }
  t.after(() => window.close())
  const site = { id: 'one', name: 'Demo supplier', url: 'https://supplier.example.test/' }
  const other = { id: 'two', name: 'Second site', url: 'https://second.example.test/' }
  const newest = { id: 'r1', site_id: site.id, status: 'completed', created_at: '2026-12-11T01:00:00Z' }
  const prior = { ...newest, id: 'r2', created_at: '2026-12-10T01:00:00Z' }
  const task = { id: 'fix1', site_id: site.id, source_run_id: prior.id, status: 'open', code: 'title', url: site.url }
  const request = t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(options.method, undefined, 'Opening the workspace never writes SEO data')
    if (path === '/local-seo-geo/api/') {
      return Response.json({
        sites: [site, other], runs: [newest, prior, { ...newest, id: 'r3', site_id: other.id }], tasks: [task],
      })
    }
    if (path === '/local-seo-geo/api/run/' + newest.id) {
      const findings = [{ code: 'title', state: 'issue', evidence: 'Test page title is missing' }]
      return Response.json({ run: newest, results: [{ url: site.url, findings }] })
    }
    assert.fail('Unexpected request ' + path)
  })
  const host = window.document.getElementById('workspace')
  t.after(mount(host, t.mock.fn()))
  await setImmediate()
  const { shadowRoot: root } = host
  const click = (label) => {
    const button = [...root.querySelectorAll('button')].find((item) => item.textContent === label)
    assert.ok(button, label)
    button.click()
    return button
  }
  assert.equal(root.querySelector('h1').textContent, '网站管理')
  assert.equal(root.querySelector('.website-profile h2').textContent, site.name)
  assert.deepEqual([...root.querySelectorAll('.website-metric strong')].map((item) => item.textContent), ['2', '1'])
  assert.equal(request.mock.callCount(), 1, 'Overview uses the existing summary request')
  click('查看报告')
  await setImmediate()
  assert.equal(root.querySelector('.website-sections [aria-pressed="true"]').textContent, 'SEO / GEO')
  assert.match(root.querySelector('.content').textContent, /Test page title is missing/)
  click('网站总览')
  click('查看修复任务')
  assert.match(root.querySelector('.content').textContent, /查看修复方案/)
  click('网站总览')
  const picker = root.querySelector('select[aria-label="当前站点"]')
  picker.value = other.id
  picker.dispatchEvent(new window.Event('change'))
  await setImmediate()
  assert.equal(root.querySelector('.website-profile h2').textContent, other.name)
  assert.deepEqual([...root.querySelectorAll('.website-metric strong')].map((item) => item.textContent), ['1', '0'])
})

test('inquiry routes use the linked CRM customer and open mail with the original inquiry', async (t) => {
  const { window } = new JSDOM('<div id="workspace"></div>')
  for (const key of ['document', 'Option']) {
    const original = globalThis[key]
    globalThis[key] = window[key]
    t.after(() => {
      if (original === undefined) delete globalThis[key]
      else globalThis[key] = original
    })
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  const site = { id: 'one', name: 'Test website', url: 'https://supplier.example.test/' }
  const row = { id: 'inq', contact: 'Test Buyer', company: 'Example Buyer', email: 'buyer@example.test', message: 'Please send a quote.',
    status: 'new', received_at: '2026-12-11T01:00:00Z' }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/local-seo-geo/api/') return Response.json({ sites: [site], runs: [], tasks: [] })
    if (path === '/local-seo-geo/api/commerce?siteId=one&page=0') {
      return Response.json({ connection: null, products: [], inquiries: [row], counts: { total: 1, pending: 1 } })
    }
    if (path === '/local-acquisition/customers') {
      return Response.json({ rows: [{ customerId: 'crm-1', company: row.company, emails: [row.email] }] })
    }
    if (path === '/local-seo-geo/api/commerce/link') {
      assert.equal(options.headers['X-Website-Edit'], '1')
      assert.deepEqual(JSON.parse(options.body), { id: row.id, customerId: 'crm-1', siteId: 'one' })
      row.customer_id = 'crm-1'
      return Response.json({})
    }
    assert.fail('Unexpected request ' + path)
  })
  const navigation = { customer: t.mock.fn(), mail: t.mock.fn() }
  const host = document.getElementById('workspace')
  t.after(mount(host, t.mock.fn(), navigation))
  t.after(() => window.close())
  await setImmediate()
  async function click(label) {
    const target = [...host.shadowRoot.querySelectorAll('button')].find((item) => item.textContent === label)
    assert.ok(target, label)
    target.click()
    await setImmediate()
  }
  await click('产品管理')
  assert.match(host.shadowRoot.textContent, /官网接口未接入/)
  await click('询单收件箱')
  await click('查看并处理')
  assert.match(host.shadowRoot.querySelector('dialog.website-dialog').textContent, /Please send a quote/)
  await click('关联客户')
  assert.ok(host.shadowRoot.querySelector('select[aria-label="已有客户"]'))
  await click('关联所选客户')
  await click('打开客户跟进')
  assert.deepEqual(navigation.customer.mock.calls[0].arguments, ['crm-1'])
  await click('到邮件中心回复')
  assert.equal(navigation.mail.mock.calls[0].arguments[0].email, row.email)
  assert.equal(navigation.mail.mock.calls[0].arguments[0].message, row.message)
})

test('the builder saves a domain-free draft and shows its preview in a sandbox', async (t) => {
  const { window } = new JSDOM('<div id="workspace"></div>')
  for (const key of ['document', 'Option']) {
    const original = globalThis[key]
    globalThis[key] = window[key]
    t.after(() => {
      if (original === undefined) delete globalThis[key]
      else globalThis[key] = original
    })
  }
  t.after(() => window.close())
  let saved
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/local-seo-geo/api/') return Response.json({ sites: [], runs: [], tasks: [] })
    if (path === '/local-seo-geo/api/builder/drafts') {
      return Response.json({ drafts: saved ? [{ id: saved.id, name: saved.content.company }] : [] })
    }
    if (path === '/local-seo-geo/api/builder/save') {
      assert.equal(options.headers['X-Website-Edit'], '1')
      assert.equal(options.method, 'POST')
      const { content } = JSON.parse(options.body)
      assert.equal(content.company, '公司名称样例')
      assert.equal(content.siteType,'b2b')
      assert.equal(content.template,'studio')
      assert.equal(content.language,'zh')
      assert.equal(content.products[0].sku, 'P-1')
      assert.equal(Object.hasOwn(content, 'url'), false)
      saved = { id: 'draft1', content, revision: 1, updatedAt: '2026-12-11T05:00:00Z' }
      return Response.json(saved)
    }
    if (path === '/local-seo-geo/api/builder/releases?id=draft1') return Response.json({ releases: [] })
    if (path === '/local-seo-geo/api/builder/preview') {
      const { content, page } = JSON.parse(options.body)
      assert.equal(content.formTitle, '询价')
      assert.equal(page, 'home')
      return Response.json({ html: '<p>内部预览</p>' })
    }
    assert.fail('Unexpected request ' + path)
  })
  const host = document.getElementById('workspace')
  t.after(mount(host, t.mock.fn()))
  await setImmediate()
  const root = host.shadowRoot
  async function click(label) {
    const control = [...root.querySelectorAll('button')].find((item) =>
      item.textContent === label || item.querySelector('strong')?.textContent === label)
    assert.ok(control, label)
    control.click()
    await setImmediate()
  }
  function fill(label, text) {
    const wrapper = [...root.querySelectorAll('label')].find((item) => item.firstChild.textContent === label)
    const control = wrapper.querySelector('input,textarea')
    control.value = text
    control.dispatchEvent(new window.Event('input'))
  }
  await click('开始建站')
  await click('B2C 商城站')
  assert.match(root.textContent,/商品橱窗/)
  assert.match(root.textContent,/商城结算/)
  await click('B2B 询盘站')
  await click('品牌展厅')
  const language = [...root.querySelectorAll('label')].find((item) => item.firstChild.textContent === '站点语言').querySelector('select')
  language.value = 'zh'
  language.dispatchEvent(new window.Event('change'))
  fill('公司名称', '公司名称样例')
  await click('下一步')
  await click('添加产品')
  fill('产品编号', 'P-1')
  fill('产品名称', '目录资料')
  await click('下一步')
  await click('下一步')
  fill('表单标题', '询价')
  await click('保存草稿')
  assert.match(root.textContent, /已保存/)
  await click('下一步')
  await click('生成内部预览')
  const frame = root.querySelector('iframe')
  assert.equal(frame.getAttribute('sandbox'), '')
  assert.equal(frame.srcdoc, '<p>内部预览</p>')
  assert.match(root.textContent, /待绑定正式域名/)
})
