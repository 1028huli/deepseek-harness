import assert from 'node:assert/strict'
import test from 'node:test'
import { planManualSelection } from './backend/src/routes/marketing-selection.ts'
import { createLetterQueue } from './letter-queue.mjs'

const user = { id: 'local', teamId: 'device' }
const owner = { ownerId: user.id, teamId: user.teamId }
const email = 'buyer@example.test'
const pick = (id, recipient = email) => ({ candidateIds: [id], recipientOverrides: { [id]: recipient } })
const manual = { ...owner, id: 'mk_1', status: 'running', configJson: JSON.stringify(pick('lead')) }
const automatic = { ...owner, id: 'letters_1', status: 'paused', configJson: '{"candidateIds":[]}' }
const enrollment = { teamId: user.teamId, configId: automatic.id, entityId: 'lead', email, status: 'pending' }
const store = (configs, enrollments = []) => ({ marketingConfigs: configs, marketingEnrollments: enrollments, outboundEmailLogs: [] })
const manualSelectionConflict = (...args) => planManualSelection(...args).conflict

test('自动队列已登记的草稿保护其他客户或不同地址，原队列仍可继续处理', async () => {
  const row = { id: 'lead', emails: [email], candidate: true, candidateOwner: 'seller', emailVerification: { [email]: { status: 'valid' } } }
  const source = {
    owner: user.id, team: user.teamId, enterprise: true,
    read: async () => ({ owner: 'seller', team: 'company', verificationConfigured: true, rows: [row] }),
    contacted: async () => new Set(),
    mail: async () => [{ email: 'sender@example.test' }],
  }
  const queue = createLetterQueue(source)
  const state = { ...store([], []), outboundEmailLogs: [], persist: async () => {} }
  await queue.save(state, user, { enabled: true, revision: 0 })
  const [config] = state.marketingConfigs
  state.marketingEnrollments.push({ ...enrollment, configId: config.id })
  const selection = pick('other', 'Buyer@EXAMPLE.test')
  const setup = await queue.campaignSetup(state, user, selection, undefined, true)
  for (const input of [selection, pick('lead', 'other@example.test')]) {
    const conflict = manualSelectionConflict(state, user, input, setup.rows)
    assert.match(conflict, /发送队列.*筛选/)
    assert.doesNotMatch(conflict, /lead|@|letters_/)
  }
  assert.equal(state.marketingConfigs.length, 1)
  assert.equal(await queue.check(state, config, enrollment), row)
})

test('手选名单在生成前和暂停期间仅允许同一客户的同一地址重复选择', () => {
  for (const status of ['running', 'paused']) {
    const state = store([{ ...manual, status }])
    assert.deepEqual(planManualSelection(state, user, pick('lead')).repeatRecipients[0].previous, [manual.id])
    assert.match(manualSelectionConflict(state, user, pick('lead', 'another@example.test')), /发送队列/)
    assert.match(manualSelectionConflict(state, user, pick('other')), /发送队列/)
  }
  assert.equal(manualSelectionConflict(store([automatic], [enrollment]), user, pick('lead')), undefined)
})

test('同一批次识别重复邮箱和客户别名，兼容未指定收件地址的旧名单', () => {
  const rows = [
    { id: 'lead', customerId: 'client', emails: ['first@example.test', email], recipientEmail: email },
    { id: 'second', emails: [email] },
  ]
  for (const id of ['second', 'customer:client']) {
    const input = { candidateIds: ['lead', id], recipientOverrides: {} }
    assert.match(manualSelectionConflict(store([]), user, input, rows), /重复/)
  }
  const old = { ...manual, configJson: '{"candidateIds":["lead"]}' }
  assert.match(manualSelectionConflict(store([old]), user, pick('second'), rows), /发送队列/)
  assert.match(manualSelectionConflict(store([old]), user, pick('customer:client', 'new@example.test'), rows), /发送队列/)
})

test('不同负责人、团队、已结束任务和不相干的报名记录不阻止选客', () => {
  for (const change of [{ ownerId: 'other' }, { teamId: 'other' }, { status: 'done' }, { status: 'cancelled' }]) {
    const state = store([{ ...manual, ...change }, { ...automatic, ...change }], [enrollment])
    assert.equal(manualSelectionConflict(state, user, pick('lead')), undefined)
  }
  const state = store([manual, automatic], [enrollment])
  assert.equal(manualSelectionConflict(state, user, pick('independent', 'other@example.test')), undefined)
})

const scope = { owner: 'seller', team: 'company', sender: 'sales@example.test' }
function repeatScenario(auto = false) {
  const row = { id: 'lead', customerId: 'client', candidate: true, candidateOwner: scope.owner, assignee: scope.owner,
    emails: [email], emailVerification: { [email]: { status: 'valid' } }, sent: '2026-12-14', mailStatus: 'sent', marketingStatus: 'waiting' }
  const rules = { mode: 'manual', ...pick('lead'), companyScope: scope }
  const original = auto ? { ...automatic, status: 'running', configJson: JSON.stringify({mode: 'manual', candidateIds: [], letters: {...scope, enabled: true}}) }
    : { ...manual, configJson: JSON.stringify(rules) }
  row.marketingConfigId = original.id
  const sent = { ...enrollment, id: 'original', configId: original.id, touchCount: 1, status: 'waiting', nextSendAt: '2026-12-17' }
  const state = store([original], [sent])
  const log = { ...owner, entityId: 'lead', to: email, sequenceId: original.id, messageId: 'first', dispatchStatus: 'sent' }
  state.outboundEmailLogs.push(log)
  const history = [{ id: log.messageId, recipients: [email], status: 'sent' }]
  const queue = createLetterQueue({
    owner: user.id, team: user.teamId, enterprise: true,
    read: async () => ({ ...scope, verificationConfigured: true, rows: [row] }),
    contacted: async () => new Set(), history: async () => history, mail: async () => [{ email: scope.sender }],
    latestReply: async (id, to) => id === original.id && to === email ? state.inboxReply : null,
  })
  const input = { ...rules, ...pick('customer:client', email.toUpperCase()) }
  const plan = () => planManualSelection(state, user, input, [row], scope)
  function add() {
    const { conflict, repeatRecipients } = plan()
    assert.equal(conflict, undefined)
    assert.deepEqual(repeatRecipients, [{id: 'customer:client', email, previous: [original.id]}])
    const next = { ...manual, id: 'mk_next', configJson: JSON.stringify({ ...input, repeatRecipients }) }
    state.marketingConfigs.push(next)
    return next
  }
  return { row, original, sent, log, state, history, queue, plan, add, input }
}

test('已发的客户可再次手选，草稿审核和投递前复核都通过，原任务仍可跟进', async () => {
  for (const auto of [false, true]) {
    const { state, plan, add, original, sent, queue, row } = repeatScenario(auto)
    const next = add()
    assert.deepEqual(plan().repeatRecipients[0].previous, [original.id, next.id])
    const targets = async config => (await queue.campaignScan(state, config)).targets.map(t => t.email)
    assert.deepEqual(await targets(next), [email])
    const second = { ...enrollment, entityId: 'customer:client', id: 'second', configId: next.id, touchCount: 0 }
    state.marketingEnrollments.push(second)
    assert.equal(await queue.approval(state, next, [second]), true)
    assert.deepEqual((await queue.view(state, user, null, true)).priorRecipients, [email])
    assert.deepEqual(plan().repeatRecipients[0].previous, [original.id, next.id])
    assert.equal(second.touchCount, 0)
    for (const delivered of [false, true]) {
      if (delivered) {
        Object.assign(second, { status: 'completed', touchCount: 1 })
        state.outboundEmailLogs.push({ ...state.outboundEmailLogs[0], sequenceId: next.id, messageId: 'second' })
        next.status = 'done'
        row.marketingConfigId = next.id
        assert.deepEqual(plan().repeatRecipients[0].previous, [original.id, next.id])
      }
      if (auto) {
        assert.equal(await queue.check(state, original, sent), row)
        assert.deepEqual((await queue.scan(state, original)).targets, [])
      } else assert.deepEqual(await targets(original), [email])
      assert.equal(sent.nextSendAt, '2026-12-17')
    }
  }
})

test('仅限同一账号与收件人，投递结果不明、回复和投诉仍暂停', () => {
  const { state, sent, plan, original, input, row, log } = repeatScenario()
  for (const status of ['send_uncertain', 'reply_pending', 'complained', 'replied']) {
    sent.status = status
    assert.ok(plan().conflict)
  }
  sent.status = 'waiting'
  log.dispatchStatus = 'pending'
  assert.equal(plan().conflict, undefined)
  log.dispatchStatus = 'uncertain'
  assert.match(plan().conflict, /核对/)
  log.dispatchStatus = 'sent'
  assert.ok(planManualSelection(state, user, input, [row], { ...scope, owner: 'other' }).conflict)
  assert.ok(manualSelectionConflict(state, user, pick('lead', 'different@example.test'), [row], scope))
  assert.ok(manualSelectionConflict(state, user, pick('other'), [row], scope))
  original.status = 'done'
  sent.status = 'completed'
  assert.deepEqual(plan().repeatRecipients[0].previous, [original.id])
})

test('仅新建的手选任务可再发，其他设备、停发、退信、回复和结果不明仍阻止投递', async () => {
  const { state, queue, history, row, add, input, log } = repeatScenario()
  const next = add()
  const targets = async () => (await queue.campaignScan(state, next)).targets
  const original = next.configJson
  next.configJson = JSON.stringify(input)
  assert.deepEqual(await targets(), [])
  next.configJson = original
  for (const change of [{id: 'other-device'}, {status: 'uncertain'}, {status: 'pending'}, {repliedAt: 'now'},
    {bouncedAt: 'now'}, {stopReason: 'unsubscribed'}, {complainedAt: 'now'}, {unsubscribedAt: 'now'}]) {
    const receipt = history[0]
    history[0] = { ...receipt, ...change }
    assert.deepEqual(await targets(), [])
    history[0] = receipt
  }
  for (const change of [{dispatchStatus: 'pending'}, {dispatchStatus: 'uncertain'}, {ownerId: 'other'}, {repliedAt: 'now'}]) {
    state.outboundEmailLogs.push({ ...log, ...change })
    assert.deepEqual(await targets(), [])
    state.outboundEmailLogs.pop()
  }
  state.inboxReply = { at: '2026-12-15' }
  assert.deepEqual(await targets(), [])
  state.inboxReply = null
  assert.equal((await targets()).length, 1)
  row.emails = ['different@example.test']
  assert.deepEqual(await targets(), [])
})

test('旧手选名单没有指定收件人时按已经发出的地址核对', async () => {
  const { original, row, state, queue, input } = repeatScenario()
  original.configJson = JSON.stringify({ mode: 'manual', candidateIds: ['lead'], companyScope: scope })
  const rules = { ...input, ...pick('lead') }
  const selection = planManualSelection(state, user, rules, [row], scope)
  const next = { ...manual, id: 'mk_next', configJson: JSON.stringify({ ...rules, ...selection }) }
  state.marketingConfigs.push(next)
  assert.deepEqual((await queue.campaignScan(state, next)).targets.map(t => t.email), [email])
})

test('同一邮箱两次立即发送可在首轮扫描前并存，任一封先投递都不阻止另一封', async () => {
  for (const newestFirst of [false, true]) {
    const { state, queue, row, sent, original, history, add, log } = repeatScenario()
    state.marketingEnrollments.length = state.outboundEmailLogs.length = history.length = 0
    Object.assign(row, { sent: null, mailStatus: 'collected', marketingStatus: 'pending', queued: true })
    const next = add()
    const targets = async task => (await queue.campaignScan(state, task)).targets.map(t => t.email)
    const first = newestFirst ? next : original
    const second = newestFirst ? original : next
    assert.deepEqual(await targets(first), [email])
    assert.deepEqual(await targets(second), [email])
    const oldRules = original.configJson
    original.configJson = JSON.stringify({ mode: 'manual', candidateIds: ['lead'], companyScope: scope })
    assert.deepEqual(await targets(next), [email])
    original.configJson = oldRules
    const enroll = task => ({ ...sent, id: task.id + '-entry', configId: task.id,
      entityId: task === original ? 'lead' : 'customer:client', touchCount: 0, status: 'pending' })
    const a = enroll(first), b = enroll(second)
    state.marketingEnrollments.push(a, b)
    assert.equal(await queue.approval(state, first, [a]), true)
    assert.equal(await queue.approval(state, second, [b]), true)
    Object.assign(a, { status: 'completed', touchCount: 1 })
    first.status = 'done'
    state.outboundEmailLogs.push({ ...log, entityId: a.entityId, sequenceId: first.id })
    history.push({ id: log.messageId, recipients: [email], status: 'sent' })
    Object.assign(row, { sent: '2026-12-14', marketingConfigId: first.id, marketingStatus: 'completed' })
    assert.deepEqual(await targets(second), [email])
    assert.equal(await queue.approval(state, second, [b]), true)
    history[0].stopReason = 'unsubscribed'
    assert.deepEqual(await targets(second), [])
  }
})

test('旧任务在待审、排队、投递中或重试时仍能接受新的独立任务', async () => {
  for (const status of ['pending', 'sending', 'retrying']) {
    const { state, queue, row, sent, original, history, add, log } = repeatScenario()
    state.outboundEmailLogs.length = history.length = 0
    Object.assign(row, { sent: null, marketingStatus: status, queued: true })
    Object.assign(sent, { touchCount: 0, status })
    if (status === 'sending') state.outboundEmailLogs.push({ ...log, dispatchStatus: 'pending' })
    const next = add()
    if (status === 'sending') {
      assert.deepEqual((await queue.campaignScan(state, next)).targets, [])
      state.outboundEmailLogs[0].dispatchStatus = 'sent'
      Object.assign(sent, { touchCount: 1, status: 'completed' })
      row.marketingStatus = 'completed'
    }
    assert.deepEqual((await queue.campaignScan(state, next)).targets.map(t => t.email), [email])
    assert.deepEqual((await queue.campaignScan(state, original)).targets.map(t => t.email), [email])
  }
})

test('已取消的邮件不会再次自动入队，允许同一客户另建手动任务',async()=>{
  for(const auto of [true,false]){
    const {state,original,sent,row,queue,add,history}=repeatScenario(auto)
    state.persist=async()=>{}
    history.length=state.outboundEmailLogs.length=0
    Object.assign(sent,{status:'pending',touchCount:0})
    const drafts={get:()=>({status:'queued',round:1,revision:1,recipient:email}),removeQueued(){}}
    await queue.cancel(state,user,drafts,{...sent,revision:1},new Set())
    Object.assign(row,{sent:null,mailStatus:'collected',marketingStatus:'cancelled'})
    if(auto){
      assert.equal(original.status,'running')
      assert.deepEqual((await queue.scan(state,original)).targets,[])
    }
    const next=add()
    assert.deepEqual((await queue.campaignScan(state,next)).targets.map(t=>t.email),[email])
  }
})
