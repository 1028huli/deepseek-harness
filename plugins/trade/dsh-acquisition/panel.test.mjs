import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { mountDirectory } from './panel.js'

async function openFollowup(t, reject = () => false) {
  const { window } = new JSDOM('<html lang="zh-CN"><main></main></html>')
  t.after(() => window.close())
  for (const key of ['document', 'window', 'Option']) {
    const previous = globalThis[key]
    globalThis[key] = window[key]
    t.after(() => {
      if (previous === undefined) delete globalThis[key]
      else globalThis[key] = previous
    })
  }
  t.mock.method(globalThis, 'setInterval', () => 0)
  const root = window.document.querySelector('main').attachShadow({ mode: 'open' })
  root.innerHTML = await readFile(new URL('./panel.html', import.meta.url), 'utf8')
  const get = id => root.getElementById(id)
  get('detail').showModal = function () { this.open = true }
  get('detail').close = function () { this.open = false }
  const writes = []
  const row = {
    id: 'one', company: 'Test', candidate: true, candidateOwner: 'owner', emails: ['old@example.test', 'new@example.test'],
    emailVerification: { 'old@example.test': { status: 'invalid' }, 'new@example.test': { status: 'valid' } },
    stage: 'collected', mailStatus: 'collected', revision: 3, history: [],
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/reply-reviews')) return Response.json({ replies: [] })
    if (url.endsWith('/letter-queue?summary=customers')) return Response.json({ settings: { enabled: false } })
    if (url.endsWith('/marketing-configs')) return Response.json({ configs: [] })
    assert.equal(url, '/local-acquisition/customers')
    if (options.method === 'POST') {
      const change = JSON.parse(options.body)
      writes.push(change)
      if (reject(change)) return Response.json({ message: '保存失败' }, { status: 422 })
      if (change.action === 'recipient') row.recipientEmail = change.recipientEmail
      if (change.action === 'stage') row.stage = change.stage ?? 'collected'
      row.history.unshift({ kind: change.action, content: change.content || row.stage, at: '2026-12-14T02:00:00Z' })
      row.revision++
    }
    return Response.json({ owner: 'owner', rows: [row] })
  })
  mountDirectory(root, async () => {})('customers')
  await setImmediate()
  const open = () => get('rows').querySelector('button').click()
  open()
  function choose(stage) {
    get('stage').value = stage
    get('stage').dispatchEvent(new window.Event('change'))
  }
  return { get, writes, open, choose, save: get('noteForm').querySelector('.primary') }
}

test('修改默认收件人后按保存结果更新建任务入口，保存中不能使用旧收件人', async t => {
  const { get, choose, save } = await openFollowup(t)
  const radios = get('facts').querySelectorAll('[name=recipient-default]')
  assert.equal(get('queue').disabled, true)
  radios[1].click()
  await setImmediate()
  assert.equal(get('queue').disabled, false)
  radios[0].click()
  assert.equal(get('queue').disabled, true)
  assert.equal(get('goMarketing').disabled, true)
  await setImmediate()
  assert.equal(get('queue').disabled, true)
  radios[1].click()
  await setImmediate()
  choose('unsuitable')
  save.click()
  await setImmediate()
  assert.equal(get('queue').disabled, true)
  assert.equal(get('queue').title, '不合适')
})

test('切换跟进状态只修改草稿，关闭详情或改回原值都不新增记录', async t => {
  const { get, writes, open, choose, save } = await openFollowup(t)
  choose('unsuitable')
  await setImmediate()
  assert.deepEqual(writes, [])
  assert.equal(get('history').textContent, '暂无跟进记录')
  get('detailClose').click()
  open()
  assert.equal(get('stage').value, 'auto')
  choose('unsuitable')
  choose('auto')
  save.click()
  assert.deepEqual(writes, [])
})

test('只改状态可以直接保存，重复点击不重复写入，恢复自动状态提交空值', async t => {
  const { get, writes, choose, save } = await openFollowup(t)
  choose('unsuitable')
  save.click()
  assert.equal(save.disabled, true)
  assert.equal(get('stage').disabled, true)
  save.click()
  await setImmediate()
  save.click()
  assert.deepEqual(writes, [{ id: 'one', revision: 3, action: 'stage', stage: 'unsuitable' }])
  assert.equal(get('history').children.length, 1)
  choose('auto')
  save.click()
  await setImmediate()
  assert.deepEqual(writes[1], { id: 'one', revision: 4, action: 'stage', stage: null })
})

test('修改提醒仍需填写跟进内容，只保存备注不重复提交状态', async t => {
  const { get, writes, choose, save } = await openFollowup(t)
  choose('unsuitable')
  get('noteForm').querySelector('[data-followup-days]').click()
  save.click()
  assert.deepEqual(writes, [])
  choose('auto')
  get('noteText').value = '下次联系'
  save.click()
  await setImmediate()
  assert.deepEqual(writes, [{
    id: 'one', revision: 3, action: 'note', content: '下次联系', nextAt: new Date(get('nextTime').value).toISOString(),
  }])
})

test('状态和备注都在提交后保存，失败保留输入，重试只提交未保存的部分', async t => {
  let failure = 'stage'
  const { get, writes, choose, save } = await openFollowup(t, change => change.action === failure)
  choose('unsuitable')
  get('noteText').value = '  暂无需求  '
  get('noteForm').querySelector('[data-followup-days]').click()
  const nextAt = new Date(get('nextTime').value).toISOString()
  assert.deepEqual(writes, [])
  save.click()
  await setImmediate()
  assert.equal(writes.length, 1)
  assert.equal(get('stage').value, 'unsuitable')
  assert.match(get('dialogNotice').textContent, /保存失败/)
  failure = 'note'
  save.click()
  await setImmediate()
  assert.equal(get('noteText').value.trim(), '暂无需求')
  assert.match(get('dialogNotice').textContent, /状态已保存/)
  failure = null
  save.click()
  await setImmediate()
  const stage = { id: 'one', revision: 3, action: 'stage', stage: 'unsuitable' }
  const note = { id: 'one', revision: 4, action: 'note', content: '暂无需求', nextAt }
  assert.deepEqual(writes, [stage, stage, note, note])
  assert.equal(get('noteText').value, '')
})
