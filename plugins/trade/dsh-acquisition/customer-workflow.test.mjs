import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { summarizeTask } from './marketing-task-status.mjs'
import { mountDirectory } from './panel.js'

async function workbench(t, priorRecipients = [], report = {}) {
  const { window } = new JSDOM('<html lang="zh-CN"><main></main></html>')
  t.after(() => window.close())
  for (const key of ['window', 'document', 'Option']) {
    const previous = globalThis[key]
    globalThis[key] = window[key]
    t.after(() => {
      if (previous === undefined) delete globalThis[key]
      else globalThis[key] = previous
    })
  }
  t.mock.method(globalThis, 'setInterval', () => 0)
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false }
  const root = window.document.querySelector('main').attachShadow({ mode: 'open' })
  root.innerHTML = await readFile(new URL('./panel.html', import.meta.url), 'utf8')
  const owner = 'self'
  const rows = [
    { company: 'Prospect', candidate: true, candidateOwner: owner, emailVerification: { 'prospect@example.test': { status: 'valid' } } },
    { company: 'Invalid', candidate: true, candidateOwner: owner, emailVerification: { 'invalid@example.test': { status: 'invalid' } } },
    { company: 'Excluded', candidate: true, candidateOwner: owner, salesStage: 'unsuitable' },
    { company: 'Reply', customerId: 'reply', poolStatus: 'public' },
    { company: 'Pool', customerId: 'pool', poolStatus: 'public' },
    { company: 'Due', customerId: 'due', assignee: owner, nextReminder: '2020-01-01T00:00:00Z' },
    { company: 'Later', customerId: 'later', assignee: owner, nextReminder: '2099-01-01T00:00:00Z' },
    { company: 'Other', customerId: 'other', assignee: 'colleague', nextReminder: '2020-01-01T00:00:00Z' },
  ].map(row => ({ id: row.company, emails: [row.company.toLowerCase() + '@example.test'], mailStatus: 'collected', history: [], ...row }))
  const senders = ['first@example.test', 'second@example.test']
  const writes = []
  const enrollments = ['queued', 'draft'].map(status => ({
    id: status, entityId: status, company: status === 'draft' ? 'Review me' : 'In queue',
    email: status + '@example.test', status: 'pending', touchCount: 0,
    draft: { id: status, status, recipient: status + '@example.test', revision: 1, subject: 'Hello', body: 'Hi' },
  }))
  const configs = [0, 1].map(i => ({
    id: 'task' + i, name: 'Campaign ' + i, status: 'running', rules: { mode: 'manual' },
    progress: summarizeTask({}, 'running', enrollments.slice(0, i + 1)),
  }))
  let profile = { englishName: '', companyName: '', intro: '', revision: 0 }
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url.endsWith('/marketing-settings/sender-profile')) {
      if (options.method === 'PUT') {
        const data = JSON.parse(options.body)
        writes.push({ url, data })
        if (report.saveError) return Response.json({ message: report.saveError }, { status: 409 })
        profile = { ...data, revision: profile.revision + 1 }
      }
      return Response.json({ profile })
    }
    if (options.method && options.method !== 'GET') {
      writes.push({ url, data: JSON.parse(options.body) })
      const config = { id: 'new', ...writes.at(-1).data }
      configs.unshift({ ...config, progress: summarizeTask(config.rules, config.status, []) })
      return Response.json({ config })
    }
    if (url === '/local-acquisition/customers') return Response.json({ owner, rows, verificationConfigured: true })
    if (url.endsWith('/reply-reviews')) return Response.json({ replies: [{ customerId: 'reply', status: 'reply_pending', review: {} }] })
    if (url.endsWith('/marketing-configs')) return Response.json({ configs })
    if (url.endsWith('/marketing-configs/new')) return Response.json({ config: configs[0], enrollments: [] })
    if (url.endsWith('/marketing-configs/task1')) return Response.json({ config: configs[1], enrollments })
    if (url.includes('/geeksend-results?')) return Response.json({ enterprise: true, sends: [] })
    if (url.endsWith('/letter-queue?summary=customers')) return Response.json({
      enterprise: true, owner, settings: { enabled: false }, ...report,
    })
    if (url.includes('/letter-queue')) return Response.json({
      enterprise: true, senders, priorRecipients, pendingRecipients: report.pendingRecipients,
      settings: { enabled: false }, configured: true, rows: [], sent: [],
      sources: configs.map(c => ({ configId: c.id, source: 'task', taskName: c.name, taskStatus: c.status })),
    })
    if (url.endsWith('/marketing-skills')) return Response.json({ skills: { first: { name: '' } } })
    assert.fail('Unexpected request ' + url)
  })
  mountDirectory(root, async () => {})('customers')
  await setImmediate()
  return { root, get: id => root.getElementById(id), writes, configs }
}

test('待办定位到本人到期客户或待确认回复的公海客户，清除筛选保留当前名单', async t => {
  const { get, writes } = await workbench(t)
  assert.match(get('nextCustomer').textContent, /Reply/)
  get('dueCustomers').click()
  assert.match(get('rows').textContent, /Due/)
  assert.doesNotMatch(get('rows').textContent, /Later|Other/)
  get('rows').querySelector('button').click()
  assert.equal(get('reminderHint').hidden, false)
  get('clearReminder').click()
  assert.equal(get('reminderHint').hidden, true)
  get('detailClose').click()
  get('clearFilters').click()
  assert.match(get('rows').textContent, /Later/)
  get('pendingReplies').click()
  assert.match(get('rows').textContent, /Reply/)
  assert.doesNotMatch(get('rows').textContent, /Pool|Due/)
  assert.deepEqual(writes, [])
})

test('工作台只有发送队列入口，任务管理中的待审筛选排除已入队草稿', async t => {
  const { root, get, writes } = await workbench(t)
  get('openLetters').click()
  await setImmediate()
  assert.equal(get('letters').hidden, false)
  assert.equal(get('directory').contains(get('openTasks')), false)
  get('openTasks').click()
  await setImmediate()
  assert.equal(get('marketing').open, true)
  assert.equal(get('mkRows').querySelectorAll('.task-name-link').length, 2)
  root.querySelector('[data-task-filter="review"]').click()
  assert.deepEqual(Array.from(get('mkRows').querySelectorAll('.task-name-link'), b => b.textContent), ['Campaign 1'])
  get('mkRows').querySelector('.task-row-actions > button:nth-child(2)').click()
  await setImmediate()
  assert.equal(get('marketing').open, false)
  assert.equal(get('letterSource').value, 'task1')
  get('returnCustomers').click()
  assert.equal(get('directory').hidden, false)
  assert.deepEqual(writes, [])
})

test('全选仅包含可开发客户，切换页面保留有效邮箱筛选并可核对收件人', async t => {
  const { get, writes } = await workbench(t)
  get('all').click()
  assert.equal(get('rows').querySelectorAll('input:checked').length, 1)
  assert.equal(get('rows').querySelectorAll('input:disabled').length, 2)
  assert.doesNotMatch(get('rows').querySelector('[data-row-id="Excluded"]').textContent, /待发信/)
  get('validOnly').click()
  assert.equal(get('selectedCustomers').hidden, true)
  get('openLetters').click()
  await setImmediate()
  get('returnCustomers').click()
  await setImmediate()
  assert.equal(get('rows').children.length, 1)
  await openTaskSettings(get)
  assert.match(get('chosenRecipients').textContent, /prospect@example.test/)
  assert.deepEqual(writes, [])
})

test('暂停任务仍可审阅和修改草稿，恢复后才能入队', async t => {
  const { get, writes, configs } = await workbench(t)
  configs[1].status = 'paused'
  get('openLetters').click()
  await setImmediate()
  get('openTasks').click()
  await setImmediate()
  get('mkRows').querySelectorAll('.task-name-link')[1].click()
  await setImmediate()
  get('mkDraftList').querySelector('input[type=checkbox]').click()
  assert.equal(get('mkDraftRewrite').disabled, false)
  assert.equal(get('mkDraftQueue').disabled, true)
  assert.equal(get('mkPausedHint').hidden, false)
  assert.deepEqual(writes, [])
})

test('从待审任务卡片进入详情后只显示待审草稿', async t => {
  const { root, get, writes } = await workbench(t)
  get('openLetters').click()
  await setImmediate()
  get('openTasks').click()
  await setImmediate()
  root.querySelector('[data-task-filter="review"]').click()
  get('mkRows').querySelector('.task-row-actions > button').click()
  await setImmediate()
  assert.equal(get('mkDetail').open, true)
  assert.equal(get('mkMessageState').value, 'review')
  assert.match(get('mkDraftList').textContent, /Review me/)
  assert.doesNotMatch(get('mkDraftList').textContent, /In queue/)
  assert.deepEqual(writes, [])
})

async function openTaskSettings(get) {
  get('rows').querySelector('input[type=checkbox]').click()
  get('goMarketing').click()
  await setImmediate()
  assert.equal(get('outreachTaskConfig').open, true)
  assert.equal(get('otRuleStep').hidden, false)
  assert.ok(get('otTaskName').value.trim())
}

function chooseSender(get) {
  get('otSender').value = 'second@example.test'
  get('otSender').dispatchEvent(new window.Event('change'))
}

test('从名单建任务直接设置发件邮箱，默认生成草稿并定位到发送队列的新任务', async t => {
  const { get, writes } = await workbench(t)
  await openTaskSettings(get)
  chooseSender(get)
  assert.deepEqual(writes, [])
  get('otConfirm').click()
  get('otConfirm').click()
  await setImmediate()
  assert.equal(writes.length, 1)
  const [{ url, data }] = writes
  assert.equal(url, '/local-acquisition/api/marketing-configs')
  assert.equal(data.submission, 'draft')
  assert.equal(data.rules.senderEmail, 'second@example.test')
  assert.deepEqual(data.rules.candidateIds, ['Prospect'])
  assert.equal(get('letters').hidden, false)
  assert.equal(get('letterSource').value, 'new')
  assert.match(get('letterNotice').textContent, /任务已创建/)
  get('letterTask').click()
  await setImmediate()
  assert.equal(get('mkDetail').open, true)
  assert.equal(get('mkDetailName').textContent, data.name)
})

test('多个邮箱时自动发送须先选发件人，取消确认后不创建任务', async t => {
  const { root, get, writes } = await workbench(t)
  await openTaskSettings(get)
  const confirm = t.mock.method(window, 'confirm', () => false)
  root.querySelector('[name=submission][value=execute]').click()
  const execute = get('otExecute')
  assert.equal(get('otConfirm').hidden, true)
  assert.equal(execute.hidden, false)
  assert.equal(execute.disabled, true)
  execute.click()
  assert.equal(confirm.mock.callCount(), 0)
  chooseSender(get)
  assert.equal(execute.disabled, false)
  execute.click()
  assert.equal(confirm.mock.callCount(), 1)
  assert.match(confirm.mock.calls[0].arguments[0], /second@example\.test/)
  assert.deepEqual(writes, [])
  assert.equal(get('outreachTaskConfig').open, true)
  confirm.mock.mockImplementation(() => true)
  execute.click()
  await setImmediate()
  assert.equal(writes.length, 1)
  const [{ url, data }] = writes
  assert.equal(url, '/local-acquisition/api/marketing-configs')
  assert.equal(data.submission, 'execute')
  assert.equal(data.rules.senderEmail, 'second@example.test')
  assert.deepEqual(data.rules.candidateIds, ['Prospect'])
  assert.deepEqual(data.rules.recipientOverrides, { Prospect: 'prospect@example.test' })
  assert.equal(data.rules.sendTime, 'verified_business')
  assert.equal(data.rules.followUp, false)
})

test('从任务选客可选本人客户、公海和采集名单，不展示同事的客户', async t => {
  const { get, writes } = await workbench(t)
  get('openLetters').click()
  await setImmediate()
  get('mkNew').click()
  await setImmediate()
  const picker = get('otCustomerRows')
  for (const company of ['Prospect', 'Pool', 'Due']) assert.ok(picker.textContent.includes(company))
  assert.doesNotMatch(picker.textContent, /Other/)
  assert.equal(get('otNext').disabled, true)
  picker.querySelector('input[type=checkbox]:enabled').click()
  get('otNext').click()
  await setImmediate()
  assert.equal(get('otRuleStep').hidden, false)
  assert.deepEqual(writes, [])
})

test('客户列表还未标记已发送时，新建任务仍提示再发一封并保留原跟进', async t => {
  const { root, get, writes } = await workbench(t, ['prospect@example.test'])
  await openTaskSettings(get)
  assert.equal(get('otRepeatHint').hidden, false)
  assert.match(get('otRepeatHint').textContent, /另发一封.*跟进计划保留/)
  assert.equal(root.querySelector('[name=submission][value=draft]').checked, true)
  assert.equal(get('otSendScope').selectedOptions[0].textContent, '仅发一封')
  const confirm = t.mock.method(window, 'confirm', () => false)
  chooseSender(get)
  root.querySelector('[name=submission][value=execute]').click()
  get('otExecute').click()
  assert.match(confirm.mock.calls[0].arguments[0], /另发一封/)
  assert.deepEqual(writes, [])
})

test('客户列表按云端确认回执显示已发封数，同一客户仍可手动发信', async t => {
  const deliveries = [
    {id:'Prospect', email:'prospect@example.test', count:2, at:'2026-12-14'},
    {id:'Invalid', email:'else@example.test', count:3, at:'2026-12-14'},
  ]
  const {get,writes}=await workbench(t, [], {deliveries})
  const row=get('rows').querySelector('[data-row-id="Prospect"]')
  assert.match(row.textContent,/已发 2 封/)
  assert.doesNotMatch(row.textContent,/待发信/)
  assert.doesNotMatch(get('rows').textContent,/已发 3 封/)
  assert.equal(row.querySelector('input').disabled,false)
  assert.deepEqual(writes,[])
})

test('公司成员切换时不合并上一位员工的投递记录', async t => {
  const deliveries=[{id:'Prospect',email:'prospect@example.test',count:2,at:'2026-12-14'}]
  const {get}=await workbench(t, [], {owner:'someone-else',deliveries})
  assert.doesNotMatch(get('rows').textContent,/已发 2 封/)
  assert.match(get('queueMode').textContent,/未更新/)
})

test('新建客户左侧可配置发信资料，保存后回显，取消不改资料或创建任务', async t => {
  const { get, writes } = await workbench(t)
  const open = get('newCustomer').previousElementSibling
  assert.equal(open.textContent, '发信配置')
  open.click()
  await setImmediate()
  const fields = Array.from(get('senderFields').elements)
  assert.deepEqual(fields.map(field => field.name), ['englishName', 'companyName', 'intro'])
  const values = ['Alice Li', 'Acme', 'We make packaging.']
  fields.forEach((field, i) => { field.value = values[i] })
  get('senderProfileSave').click()
  await setImmediate()
  assert.equal(get('senderProfile').open, false)
  assert.deepEqual(writes, [{
    url: '/local-acquisition/api/marketing-settings/sender-profile',
    data: { englishName: values[0], companyName: values[1], intro: values[2], revision: 0 },
  }])
  open.click()
  await setImmediate()
  assert.deepEqual(fields.map(field => field.value), values)
  fields[0].value = 'Cancelled'
  get('senderProfileCancel').click()
  open.click()
  await setImmediate()
  assert.equal(fields[0].value, 'Alice Li')
  assert.equal(writes.length, 1)
})

test('发信资料保存失败显示原因并保留编辑内容', async t => {
  const { get } = await workbench(t, [], { saveError: '请重新打开' })
  get('openSenderProfile').click()
  await setImmediate()
  const name = get('senderFields').elements.namedItem('englishName')
  name.value = 'Alex'
  get('senderProfileSave').click()
  await setImmediate()
  assert.equal(get('senderProfile').open, true)
  assert.equal(name.value, 'Alex')
  assert.equal(get('senderProfileStatus').textContent, '请重新打开')
  assert.equal(get('senderProfileSave').disabled, false)
})

test('已有草稿和跟进时，手动确认立即发送仍可新建一封，不替旧草稿入队', async t => {
  const email = 'prospect@example.test'
  const { root, get, writes } = await workbench(t, [email], { pendingRecipients: [email] })
  const confirm = t.mock.method(window, 'confirm', () => true)
  await openTaskSettings(get)
  assert.match(get('otRepeatHint').textContent, /另发一封/)
  chooseSender(get)
  get('otSendTime').value = 'immediate'
  root.querySelector('[name=submission][value=execute]').click()
  assert.equal(get('otExecute').disabled, false)
  get('otExecute').click()
  get('otExecute').click()
  await setImmediate()
  assert.equal(confirm.mock.callCount(), 1)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].url, '/local-acquisition/api/marketing-configs')
  assert.equal(writes[0].data.submission, 'execute')
  assert.equal(writes[0].data.rules.sendTime, 'immediate')
  assert.deepEqual(writes[0].data.rules.recipientOverrides, { Prospect: email })
})
