/** Replay the company model picker and a two-step tool call without a live account. */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { writeDesktopFile } from '../desktop-settings.mjs'
import { DesktopModels } from './desktop-models.mjs'
import { registerManagedModels, provider } from './managed-models.mjs'
import { modelRoutes } from './models.mjs'
import { TradeNativeModels } from './native-models.mjs'
import { express, setProviderHttpTestTransport } from './runtime.mjs'
import { seal } from './secret.mjs'

const fixture = JSON.parse(await readFile(new URL('./expected/company-chat.json', import.meta.url), 'utf8'))
const actor = { id: 'member', teamId: 'company', role: 'admin' }
const company = { id: randomUUID(), name: '火山', model: 'flash', scope: 'company', enabled: true, isDefault: false }
const personal = { ...company, id: randomUUID(), name: '备用', scope: 'personal' }
const disabled = { ...personal, id: randomUUID(), enabled: false }
const settings = { server: 'https://company.example.invalid' }
const user = { role: 'user', content: [{ type: 'text', text: '查询结果' }] }

async function desktop(t) {
  const home = await mkdtemp(join(tmpdir(), 'trade-models-'))
  await mkdir(join(home, 'trade-admin'))
  t.after(() => rm(home, { force: true, recursive: true }))
  const changed = t.mock.fn()
  const adapter = new DesktopModels({ ...settings, home }, changed)
  t.after(() => adapter.clear())
  function login(account) {
    const session = { actor: account, token: randomBytes(32).toString('hex'), expiresAt: Date.now() + 60_000 }
    writeDesktopFile(home, 'desktop-session.json', session)
    adapter.bind(session)
    return session
  }
  return { adapter, login, changed, session: login(actor) }
}

test('Web sessions select enabled company and personal models, including a company without a default', async t => {
  const { adapter, login, changed, session } = await desktop(t)
  let records = [company, personal, disabled]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, settings.server + '/trade-admin/api/models')
    assert.equal(init.headers.cookie, 'trade_admin_session=' + session.token)
    return Response.json({ owner: actor.id, platform: false, rows: records })
  })
  let defaults, registered
  const dispose = []
  registerManagedModels({
    effect(callback) { dispose.unshift(callback()) },
    llm: { registerAdapter(ids, value) { assert.deepEqual(ids, [provider]); registered = value; return () => {} } },
    provide(name, value) { assert.equal(name, 'agentDefaultModel'); defaults = value; return () => {} },
    on(name) { assert.equal(name, 'llm/stream') },
  }, adapter)
  const rows = await registered.listModels()
  const info = await registered.resolveModel(provider, rows[0].id)
  assert.equal(info.context.contextWindow, 131_072)
  assert.deepEqual(info.inputModalities, ['text'])
  assert.deepEqual(rows.map(row => ({ name: row.name, badge: row.badge.text.zh })), fixture.catalog)
  assert.equal(defaults.currentSelection().model, rows[0].id)
  await defaults.saveSelection({ provider, model: rows[1].id })
  assert.equal(defaults.currentSelection().model, rows[0].id)
  records = [company, { ...company, id: randomUUID(), name: 'B' }]
  adapter.refreshCatalog()
  await registered.listModels()
  assert.equal(defaults.currentSelection().model, 'select-model')
  records[1].isDefault = true
  const updated = await registered.listModels()
  assert.equal(defaults.currentSelection().model, updated[1].id)
  const count = changed.mock.callCount()
  login({ ...actor, id: 'other' })
  assert.ok(changed.mock.callCount() > count)
  await assert.rejects(Array.fromAsync(registered.stream({ model: rows[0].id, messages: [user] })), { code: 'UNKNOWN_MODEL' })
  login({ ...actor, role: 'super_admin' })
  assert.deepEqual(await registered.listModels(), [])
  for (const fn of dispose) fn()
})

test('model switches resolve a configurable context window before dispatch', async () => {
  const adapter = new DesktopModels(settings, () => {}, { contextWindow: 200_000 })
  assert.equal((await adapter.resolveModel(provider, 'target')).context.contextWindow, 200_000)
  assert.throws(() => new DesktopModels(settings, () => {}, { contextWindow: 0 }), { name: 'ZodError' })
})

test('company API authorizes each model call, keeps keys on the server and returns tool results to the model', async t => {
  const { adapter, session } = await desktop(t)
  const key = randomBytes(32)
  const config = { id: company.id, ownerId: '', teamId: actor.teamId, model: company.model, baseUrl: 'https://model.example.com/v1' }
  const record = { ...config, encryptedKey: seal(key, config, 'sample-key') }
  const pool = {
    async execute(sql, args) {
      if (sql.includes('FROM trade_web_sessions')) return [[{ id: actor.id }]]
      if (sql.includes('FROM trade_web_company_model_defaults')) return [[{ id: company.id }]]
      if (sql.includes('AS encryptedKey')) {
        assert.match(sql, /enabled=TRUE/)
        assert.deepEqual(args.slice(1), [actor.teamId, actor.id, true])
        return [args[0] === company.id ? [record] : []]
      }
      assert.match(sql, /FROM trade_web_models/)
      return [[company]]
    },
  }
  const app = express()
  app.use(express.json(), (req, res, next) => {
    if (req.get('cookie') !== 'trade_admin_session=' + session.token) return res.sendStatus(401)
    res.locals.actor = actor
    next()
  }, modelRoutes(pool, key))
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ message: 'rejected' }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const send = globalThis.fetch
  const base = 'http://127.0.0.1:' + server.address().port
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(url.startsWith(settings.server + '/trade-admin/api/'))
    assert.equal(init.headers['x-trade-model-owner'], actor.id)
    assert.ok(!init.body?.includes('sample-key'))
    const response = await send(base + url.split('/api')[1], init)
    const raw = await response.clone().text()
    assert.doesNotMatch(raw, /sample-key|internal-field|reasoning_content/)
    return response
  })
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  t.after(() => {
    setProviderHttpTestTransport(null)
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  })
  const requests = []
  setProviderHttpTestTransport(async (url, init) => {
    assert.equal(url, config.baseUrl + '/chat/completions')
    assert.equal(init.headers.get('authorization'), 'Bearer sample-key')
    const body = JSON.parse(init.body)
    assert.equal(body.model, company.model)
    requests.push(body)
    const reply = structuredClone(body.tools && body.messages.at(-1).role !== 'tool' ? fixture.tool : fixture.answer)
    reply.choices[0].message.reasoning_content = 'internal-field'
    return Response.json(reply)
  })
  const [item] = await adapter.listModels()
  const call = {
    model: item.id, system: 'Look up the result', messages: [user], sessionId: 'local-only',
    tools: [{ name: 'read_fixture', description: 'Read the result', parameters: { type: 'object' } }],
  }
  const chunks = await Array.fromAsync(adapter.stream(call))
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  assert.equal(requests[0].messages[0].role, 'system')
  assert.equal(requests[0].tools[0].function.name, 'read_fixture')
  assert.ok(!JSON.stringify(requests[0]).includes(call.sessionId))
  const block = chunks.find(event => event.type === 'block-end').block
  const messages = [user, { role: 'assistant', content: [block] },
    { role: 'tool', source: { callId: block.id }, content: [{ type: 'text', text: '2' }] }]
  assert.deepEqual(await Array.fromAsync(adapter.stream({ ...call, messages })), fixture.events)
  assert.deepEqual(requests[1].messages.at(-1), { role: 'tool', tool_call_id: 'call-1', content: '2' })
  assert.equal(requests[1].messages.at(-2).tool_calls[0].id, 'call-1')
  const submit = (body, owner = actor.id) => send(base + '/model-chat', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: 'trade_admin_session=' + session.token,
      'x-trade-model-owner': owner }, body: JSON.stringify({ modelId: company.id, ...body }),
  })
  const text = { messages: [{ role: 'user', content: 'Hello' }] }
  assert.equal((await submit({ request: { ...text, model: 'override' } })).status, 400)
  assert.equal((await submit({ request: text }, 'other')).status, 409)
  assert.equal((await submit({ request: text, modelId: disabled.id })).status, 404)
  assert.equal(requests.length, 2)
  assert.deepEqual(await (await submit(text)).json(), { text: '结果是 2' })
  const standalone = new TradeNativeModels(pool, key, () => {})
  await standalone.bind(actor, randomBytes(32))
  const [native] = await standalone.listModels()
  assert.deepEqual(await Array.fromAsync(standalone.stream({ ...call, model: native.id })), chunks)
  assert.ok(standalone.arkGrant(call.sessionId))
  standalone.clear()
})

test('logout cancels in-flight calls and stale models never cross a login', async t => {
  const { adapter, login } = await desktop(t)
  const started = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url.endsWith('/models')) return Response.json({ owner: actor.id, platform: false, rows: [company] })
    started.resolve()
    await once(signal, 'abort')
    signal.throwIfAborted()
  })
  const [item] = await adapter.listModels()
  const pending = Array.fromAsync(adapter.stream({ model: item.id, messages: [user] }))
  await started.promise
  adapter.bind({})
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(await adapter.listModels(), [])
  login({ ...actor, id: 'another' })
  await assert.rejects(adapter.listModels(), { code: 'INVALID_CATALOG' })
  login(actor)
  assert.equal((await adapter.listModels())[0].id, item.id)
})

test('the host reports company authorization errors and malformed replies without publishing secrets', async t => {
  const { adapter, login } = await desktop(t)
  let status = 200
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/models')
    ? Response.json({ owner: actor.id, platform: false, rows: [company] })
    : Response.json({ message: 'private upstream message' }, { status }))
  const [item] = await adapter.listModels()
  for (const [httpStatus, code] of [[200, 'MALFORMED_RESPONSE'], [404, 'UNKNOWN_MODEL'], [429, 'RATE_LIMIT'],
    [422, 'INVALID_CREDENTIAL'], [403, 'AUTH'], [401, 'MISSING_CREDENTIAL']]) {
    status = httpStatus
    await assert.rejects(Array.fromAsync(adapter.stream({ model: item.id, messages: [user] })), error =>
      error.code === code && !error.message.includes('private'))
  }
  assert.deepEqual(await adapter.listModels(), [])
  login(actor)
  await assert.rejects(Array.fromAsync(adapter.stream({ model: item.id,
    messages: [{ role: 'user', content: [{ type: 'image' }] }] })), { code: 'UNSUPPORTED_CONTENT' })
})
