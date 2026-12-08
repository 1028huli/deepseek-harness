import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { connectArkSkills } from './install-ark-skills.mjs'
import { TradeNativeModels } from './native-models.mjs'
import { seal } from './secret.mjs'
import { join } from 'node:path'
import test from 'node:test'
import { arkKeyRoutes, ensureArkSchema, readArkKey } from './ark-keys.mjs'
import { arkRelay } from './ark-relay.mjs'
import { createPool, express, setProviderHttpTestTransport } from './runtime.mjs'

const home = process.env.TRADE_ARK_TEST_HOME

// This connection shadows the installed tables with connection-local temporary tables.
test('company and platform skill keys stay private across edits, execution and video history', { skip: !home }, async t => {
  const { uri } = JSON.parse(await readFile(join(home, 'trade-admin/database.json'), 'utf8'))
  const pool = createPool(uri)
  t.after(() => pool.end())
  const db = await pool.getConnection()
  t.after(() => db.destroy())
  await ensureArkSchema({ query: sql => db.query(sql.replace('CREATE TABLE', 'CREATE TEMPORARY TABLE')) })
  await db.query('CREATE TEMPORARY TABLE tenants (id VARCHAR(64) PRIMARY KEY)')
  await db.query("INSERT INTO tenants VALUES ('a'),('b')")
  const actors = {
    a: { id: 'admin-a', teamId: 'a', role: 'admin' }, b: { id: 'admin-b', teamId: 'b', role: 'admin' },
    employee: { id: 'member', teamId: 'a', role: 'sales' },
    platform: { id: 'platform', teamId: 'all', role: 'super_admin' },
  }
  const key = randomBytes(32)
  const tokens = new Map(Object.values(actors).map(actor => [actor, randomBytes(32).toString('hex')]))
  const seen = []
  const transport = async (url, init) => {
    const body = init.body ? JSON.parse(await new Response(init.body).text()) : null
    seen.push([url, init.method, init.headers.authorization, body])
    if (url.includes('images/generations')) return Response.json({ data: [{ url: 'https://127.0.0.1/fixture.png' }] })
    if (init.method === 'POST') return Response.json({ id: body?.content ? 'cgt-from-skill' : 'cgt-sample' })
    if (url.includes('?')) return Response.json({ items: [{ id: 'cgt-sample' }, { id: 'cgt-foreign' }] })
    return Response.json({ id: 'cgt-sample', status: 'succeeded' })
  }
  const app = express()
  app.use('/relay', arkRelay(db, key, { async authorizeArk(token) {
    const actor = Object.values(actors).find(x => tokens.get(x) === token)
    if (actor) return { actor, signal: new AbortController().signal }
  } }, transport))
  app.use(express.json(), (req, res, next) => { res.locals.actor = actors[req.get('actor')]; next() })
  const routes = arkKeyRoutes(db, key)
  app.use('/companies/:company/keys', routes)
  app.use('/platform/keys', routes)
  app.use((err, _req, res, _next) => res.status(err.status || 400).json({ message: err.message }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const manage = (actor, path, method = 'GET', body, owner = actors[actor].id) => fetch(base + path, {
    method, headers: { actor, 'content-type': 'application/json', 'x-trade-key-owner': owner },
    body: body && JSON.stringify(body),
  })
  const image = '/api/plan/v3/images/generations'
  const video = '/api/plan/v3/contents/generations/tasks'
  const run = (actor, path, method = 'POST') => fetch(base + '/relay' + path, {
    method, headers: { authorization: 'Bearer ' + tokens.get(actors[actor]), 'content-type': 'application/json' },
    body: method === 'POST' ? '{"prompt":"test"}' : undefined,
  })
  const a = '/companies/a/keys', b = '/companies/b/keys', p = '/platform/keys'
  assert.deepEqual(await (await manage('a', a)).json(), { seedream: false, seedance: false })
  assert.equal((await manage('employee', a)).status, 403)
  assert.equal((await manage('employee', a + '/seedream', 'PUT', { apiKey: 'ark-other' })).status, 403)
  assert.equal((await manage('a', b + '/seedream', 'PUT', { apiKey: 'ark-other' })).status, 403)
  assert.equal((await manage('a', p)).status, 403)
  assert.equal((await manage('a', a + '/seedream', 'PUT', { apiKey: 'ark-test' }, 'stale')).status, 409)
  assert.equal((await manage('a', a + '/seedream', 'PUT', { apiKey: 'wrong' })).status, 400)
  for (const [actor, path, skill, value] of [
    ['a', a, 'seedream', 'ark-image-a'], ['a', a, 'seedance', 'ark-video'],
    ['b', b, 'seedance', 'ark-video'], ['platform', p, 'seedream', 'ark-image-platform'],
  ]) {
    const saved = await manage(actor, path + '/' + skill, 'PUT', { apiKey: value })
    assert.deepEqual(await saved.json(), { ok: true })
  }
  assert.deepEqual(await (await manage('a', a)).json(), { seedream: true, seedance: true })
  const [encrypted] = await db.query('SELECT encrypted_key FROM trade_ark_keys')
  assert(encrypted.every(row => !row.encrypted_key.includes('ark-')))
  for (const [actor, path, value] of [
    ['employee', image, 'ark-image-a'], ['employee', video, 'ark-video'], ['platform', image, 'ark-image-platform'],
  ]) {
    assert.equal((await run(actor, path)).status, 200)
    assert.deepEqual(seen.at(-1), ['https://ark.cn-beijing.volces.com' + path, 'POST', 'Bearer ' + value, { prompt: 'test' }])
  }
  assert.equal((await run('platform', video)).status, 422)
  assert.equal((await run('b', image)).status, 422)
  assert.equal((await run('b', video + '/cgt-sample', 'GET')).status, 404)
  assert.equal((await run('b', video + '/cgt-sample', 'DELETE')).status, 404)
  assert.deepEqual(await (await run('b', video, 'GET')).json(), { total: 0, items: [] })
  assert.deepEqual(await (await run('employee', video, 'GET')).json(), { total: 1, items: [{ id: 'cgt-sample' }] })
  assert.equal((await run('employee', video + '/cgt-sample', 'GET')).status, 200)
  assert.equal((await fetch(base + '/relay' + image, { method: 'POST' })).status, 401)
  assert.equal((await manage('a', a + '/seedream', 'PUT', { apiKey: 'ark-rotated' })).status, 200)
  assert.equal(await readArkKey(db, key, actors.employee, 'seedream'), 'ark-rotated')
  await t.test('installed image and video CLI entry points use the selected database slots', async t => {
    const temporary = await mkdtemp(join(tmpdir(), 'trade-ark-skills-'))
    t.after(() => rm(temporary, { recursive: true, force: true }))
    const file = (name, entry) => join(temporary, 'skills', 'byted-ark-' + name + '-skill', 'scripts', entry)
    for (const skill of ['seedream', 'seedance']) {
      const folder = join('skills', 'byted-ark-' + skill + '-skill')
      await cp(join(home, folder), join(temporary, folder), { recursive: true })
    }
    await connectArkSkills(temporary)
    const env = {
      ...process.env, HOME: temporary, DSH_TRADE_ARK_RELAY: base + '/relay',
      DSH_TRADE_ARK_ACCOUNT: 'fixture', DSH_TRADE_ARK_GRANT: tokens.get(actors.employee),
      ARK_SEEDREAM_SAVE_PATH: temporary, ARK_API_KEY: 'ark-ambient',
    }
    const exec = (args) => promisify(execFile)(process.execPath, args, { env, cwd: temporary, timeout: 15000 })
    const imageReply = await exec([file('seedream', 'generate.js'), '--offline-models', '--prompt', 'a blue cup'])
    assert.equal(seen.at(-1)[2], 'Bearer ark-rotated')
    assert(!imageReply.stdout.includes('ark-rotated'))
    const videoReply = await exec([file('seedance', 'seedance-wrapper.js'), 'create', '--offline-models',
      '--prompt', 'a blue cup', '--wait', 'false'])
    assert.match(videoReply.stdout, /cgt-from-skill/)
    assert.equal(seen.at(-1)[2], 'Bearer ark-video')
    assert(!videoReply.stdout.includes('ark-video'))
  })
  assert.equal((await manage('a', a + '/seedream', 'DELETE', {})).status, 200)
  assert.equal((await run('employee', image)).status, 422)
  assert.equal(await readArkKey(db, key, actors.employee, 'seedance'), 'ark-video')
})

test('a native skill grant belongs to an authenticated model Session and expires on account switch or sign-out', async t => {
  const key = randomBytes(32)
  const actor = { id: 'user-a', teamId: 'a', role: 'sales' }
  const id = 'ba6b5839-14b6-45e6-8b55-6bd72cacb6ef'
  let active = true
  const db = { async execute(sql) {
    if (sql.includes('FROM trade_web_sessions')) return [active ? [{ id: actor.id }] : []]
    if (sql.includes('FROM trade_web_company_model_defaults')) return [[{ id }]]
    if (sql.includes('FROM trade_web_models')) return [[{
      id, teamId: 'a', ownerId: '', baseUrl: 'https://model.example.com', model: 'fixture',
      encryptedKey: seal(key, { id, teamId: 'a', ownerId: '' }, 'fixture'),
    }]]
    throw Error('Unexpected fixture query')
  } }
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  setProviderHttpTestTransport(async () => Response.json({ choices: [{ message: { content: 'ok' } }] }))
  t.after(() => {
    setProviderHttpTestTransport(null)
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  })
  const native = new TradeNativeModels(db, key, () => {})
  await native.bind(actor, randomBytes(32))
  assert.equal(native.arkGrant('chat-a'), undefined)
  await Array.fromAsync(native.stream({ ...native.currentSelection(), sessionId: 'chat-a', messages: [] }))
  const grant = native.arkGrant('chat-a').token
  assert.equal((await native.authorizeArk(grant)).actor.id, actor.id)
  assert.equal(native.arkGrant('chat-b'), undefined)
  active = false
  assert.equal(await native.authorizeArk(grant), undefined)
  active = true
  await native.bind({ ...actor, id: 'user-b', teamId: 'b' }, randomBytes(32))
  assert.equal(await native.authorizeArk(grant), undefined)
  assert.equal(native.arkGrant('chat-a'), undefined)
  native.clear()
  assert.equal(await native.authorizeArk(grant), undefined)
})
