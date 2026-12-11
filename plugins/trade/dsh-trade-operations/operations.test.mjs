import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { companyApiAllowed } from '../dsh-acquisition/admin/desktop-api-routes.mjs'
import { operationsPermissions, readOperationsProgress } from '../dsh-acquisition/operations-progress.mjs'
import { mountOperations } from './panel.js'
import { operationsStore } from './store.mjs'

test('business progress buckets real statuses and separates empty and unavailable sources', async (t) => {
  const scope = { month: '2026-12', owner: 'owner-1', team: 'team-1', allow: operationsPermissions }
  const start = '2026-12-01 00:00:00'
  const end = '2027-01-01 00:00:00'
  const pool = {}
  pool.execute = t.mock.fn(async (sql, args) => {
    if (sql.includes('FROM suppliers')) {
      assert.deepEqual(args, [start, end, scope.owner, scope.team])
      return [[]]
    }
    assert.deepEqual(args, [scope.owner, scope.team, start, end])
    if (sql.includes('FROM orders')) {
      return [[{ status: 'pending', count: 1 }, { status: 'shipped', count: 2 },
        { status: 'completed', count: 2 }, { status: 'cancelled', count: 1 }]]
    }
    return [[{ type: 'PO', status: 'ready', count: 2, approved: 0 },
      { type: 'CONTRACT', status: 'pending_approval', count: 1, approved: 0 },
      { type: 'CONTRACT', status: 'exported', count: 2, approved: 1 },
      { type: 'CONTRACT', status: 'rejected', count: 1, approved: 0 }]]
  })
  const progress = await readOperationsProgress(pool, scope)
  assert.deepEqual(progress.orders, { total: 6, pending: 1, processing: 2, completed: 2, cancelled: 1, other: 0 })
  assert.deepEqual(progress.suppliers, { total: 0, added: 0, active: 0, evaluating: 0, paused: 0 })
  assert.equal(progress.purchaseDocuments.draft, 2)
  assert.deepEqual(progress.contracts, { total: 4, draft: 0, pending: 1, approved: 1, rejected: 1, exported: 1, other: 0 })
  const restricted = await readOperationsProgress(pool, { ...scope, allow: { orders: true } })
  assert.deepEqual(restricted, { month: scope.month, orders: progress.orders, suppliers: null, purchaseDocuments: null, contracts: null })
  assert.equal(pool.execute.mock.calls.length, 4)
})

test('company figures require both a bound account and the individual tenant read permissions', async () => {
  const { operationsProgressAccess } = await import('../dsh-acquisition/admin/dashboard-source.mjs')
  const binding = { tenantId: 'company-1', memberIds: ['member-1'], sourceOwner: 'owner-1', sourceTeam: 'source-team' }
  const member = { id: 'member-1', teamId: 'company-1' }
  const snapshot = { permissions: { 'order.read': ['tenant'], 'supplier.read': ['self'], 'document.read': [] } }
  assert.deepEqual(operationsProgressAccess(binding, member, snapshot),
    { owner: 'owner-1', team: 'source-team', allow: { orders: true, suppliers: false, documents: false } })
  assert.equal(operationsProgressAccess(binding, { ...member, id: 'member-2' }, snapshot), null)
  assert.equal(operationsProgressAccess(binding, { ...member, teamId: 'company-2' }, snapshot), null)
})

test('the company Web client forwards only the supported operations methods', () => {
  assert.equal(companyApiAllowed('GET', 'operations/plan'), true)
  assert.equal(companyApiAllowed('GET', 'operations/progress'), true)
  assert.equal(companyApiAllowed('PUT', 'operations/plan'), true)
  assert.equal(companyApiAllowed('PUT', 'operations/progress'), false)
  assert.equal(companyApiAllowed('GET', 'operations/other'), false)
})

test('quarter goals and monthly checklists use their own periods and account scope', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = operationsStore(db)
  const scope = JSON.stringify(['tenant-a', 'employee-1'])
  const other = JSON.stringify(['tenant-a', 'employee-2'])
  const goal = { title: 'Follow up on customer quotes', actual: 5, target: 12, unit: '家' }
  assert.equal(store.read(scope, '2026-12').sections.goal.value, null)
  assert.equal(store.edit(scope, { section: 'goal', revision: 0, goal, month: '2026-12' }).sections.goal.revision, 1)
  assert.deepEqual(store.read(scope, '2026-10').sections.goal.value, goal)
  assert.equal(store.read(scope, '2027-01').sections.goal.value, null)
  assert.equal(store.read(other, '2026-12').sections.goal.value, null)
  assert.equal(store.read(JSON.stringify(['tenant-b','employee-1']), '2026-12').sections.goal.value, null)
  const change = { section: 'closing', revision: 0, month: '2026-12', item: 'orders', checked: true }
  assert.deepEqual(store.edit(scope, change).sections.closing.value, ['orders'])
  assert.deepEqual(store.read(scope, '2026-11').sections.closing.value, [])
  assert.throws(() => store.edit(scope, change), { status: 409 })
  assert.throws(() => store.edit(scope, { ...change, item: 'unrecognized', revision: 1 }), { status: 400 })
  assert.deepEqual(store.edit(scope, { ...change, revision: 1, checked: false }).sections.closing.value, [])
})

test('native plugin places its sidebar entry immediately after Business Dashboard', async () => {
  const entries = []
  for (const moduleUrl of [new URL('../dsh-trade-dashboard/client.js', import.meta.url), new URL('./client.js', import.meta.url)]) {
    let plugin
    const window = { __ModuleLoader__: { load: (entry) => { plugin = entry } } }
    runInNewContext(await readFile(moduleUrl, 'utf8'), { window })
    const locales = new Map()
    plugin.factory(() => ({})).apply({
      effect: (apply) => apply(),
      locale: { register: (id, value) => locales.set(id, value), bind: (id) => (key) => locales.get(id).zh[key] },
      slots: { inject: (_name, register) => register(), register: (slot) => { if (slot.name === 'sidebar.panellist') entries.push(slot) } },
    })
  }
  entries.sort((a, b) => a.order - b.order)
  assert.deepEqual(entries.map((slot) => slot.label()), ['业务看板', '经营看板', '知识库'])
})

test('enterprise dashboard renders scoped data and updates the selected month', async (t) => {
  const { window } = new JSDOM('<main id="workspace"></main>')
  t.after(() => window.close())
  const original = globalThis.document
  globalThis.document = window.document
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = operationsStore(db)
  const requested = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requested.push(path)
    if (path === '/trade-admin/api/operations/plan' && options.method === 'PUT') {
      assert.equal(options.headers['X-Trade-Request'], '1')
      return Response.json(store.edit('enterprise', JSON.parse(options.body)))
    }
    if (path.startsWith('/trade-admin/api/operations/plan?')) {
      return Response.json(store.read('enterprise', new URL(path, 'http://localhost').searchParams.get('month')))
    }
    if (path.startsWith('/trade-admin/api/operations/progress?')) {
      const month = new URL(path, 'http://localhost').searchParams.get('month')
      return Response.json({
        month, orders: { total: 5, pending: 1, processing: 2, completed: 2, cancelled: 0, other: 0 },
        suppliers: { total: 0, added: 0, active: 0, evaluating: 0, paused: 0 }, purchaseDocuments: null,
        contracts: { total: 3, draft: 0, pending: 1, approved: 1, rejected: 0, exported: 1, other: 0 },
      })
    }
    if (path === '/trade-admin/api/business/dashboard') {
      return Response.json({ daily: { metrics: { collected: 2, replied: 0 }, trend: [
        { date: '2026-12-10', count: 0 }, { date: '2026-12-11', count: 6 },
      ] } })
    }
    if (path === '/trade-admin/api/knowledge') {
      return Response.json({ rows: [{ title: '客户入驻 SOP', updatedAt: '2026-12-10' }], more: false })
    }
    assert.fail('Unexpected request ' + path)
  })
  const opened = t.mock.fn()
  const host = document.getElementById('workspace')
  t.after(mountOperations(host, { enterprise: true, open: opened }))
  await setImmediate()
  const root = host.shadowRoot
  assert.deepEqual([...root.querySelectorAll('h2')].map(({ textContent }) => textContent),
    ['季度目标', '对账月结', '采购供应', '合同初审', '流程手册', '经营周报', '知识库'])
  assert.match(root.querySelector('.process').textContent, /客户入驻 SOP/)
  assert.match(root.querySelector('.weekly').textContent, /已发 6 封/)
  root.querySelector('.weekly .chart-mark').click()
  assert.match(root.querySelector('.chart-detail').textContent, /已发 0 封/)
  root.querySelector('.knowledge button').click()
  await setImmediate()
  assert.deepEqual(opened.mock.calls[0].arguments, ['knowledge'])
  const month = root.querySelector('input[type=month]')
  month.value = '2026-12'
  month.dispatchEvent(new window.Event('change'))
  await setImmediate()
  assert.equal(root.querySelector('.closing .actual-figures dd').textContent, '5')
  assert.equal(root.querySelector('.closing .actual-breakdown progress').value, 2)
  assert.match(root.querySelector('.procurement').textContent, /暂无供应商档案.*当前未能读取 PO 单据/)
  assert.match(root.querySelector('.contracts').textContent, /已导出待核对/)
  assert.equal(root.querySelector('.contracts .actual-breakdown progress').value, 1)
  assert.ok(requested.includes('/trade-admin/api/operations/progress?month=2026-12'))
  const checklist = root.querySelector('.closing .manual-checklist')
  checklist.open = true
  checklist.querySelector('input').click()
  await setImmediate()
  assert.match(root.querySelector('.closing .manual-checklist summary').textContent, /1 \/ 6/)
  assert.equal(store.read('enterprise', '2026-12').sections.closing.value[0], 'orders')
  assert.equal(requested.some((path) => path.startsWith('/local-acquisition/')), false)
})
