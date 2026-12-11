import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyDesktopClient } from './desktop-client.mjs'

test('platform sign-in uses the Web root and opens administration within the shell', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-company-entry-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const binding = { id: 'employee', teamId: 'company' }
  await mkdir(join(home, 'trade-admin'))
  await writeFile(join(home, 'trade-admin', 'desktop-binding.json'), JSON.stringify(binding))
  for (const service of ['acquisition', 'mail-center']) {
    const dir = join(home, service, 'service')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'config.json'), JSON.stringify({ env: { DATABASE_URL: 'mysql://127.0.0.1:1/test' } }))
  }

  const send = globalThis.fetch
  const cloud = 'https://company.example.invalid'
  const actor = { id: 'platform', role: 'super_admin' }
  const token = 'a'.repeat(64)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/trade-admin/api/login') return Response.json({ ok: true }, {
      headers: { 'set-cookie': 'trade_admin_session=' + token + '; Path=/' },
    })
    assert.equal(options.headers.cookie, 'trade_admin_session=' + token)
    if (path === '/trade-admin/api/desktop-sync/session') return Response.json(actor)
    if (path === '/trade-admin/api/overview') return Response.json({ actor, tenants: [] })
    if (path === '/trade-admin/api/platform/ark-keys') return Response.json({ seedream: false, seedance: true })
    if (path === '/trade-admin/api/companies/company/ark-keys/seedream') {
      assert.equal(options.headers['x-trade-key-owner'], actor.id)
      assert.equal(options.method, 'PUT')
      assert.deepEqual(JSON.parse(options.body), { apiKey: 'ark-fixture' })
      return Response.json({ ok: true })
    }
    assert.equal(path, '/trade-admin/api/logout')
    return Response.json({ ok: true })
  })

  let authenticate, intercept, route
  const cleanups = []
  const webServer = { host: '127.0.0.1', protocol: 'http:', register(value) { route = value } }
  const created = []
  const ctx = {
    webServer,
    logger: { warn(message) { assert.fail(message) } },
    effect(callback) { const done = callback(); if (typeof done === 'function') cleanups.unshift(done) },
    on(event, hook) { assert.equal(event, 'webserver/request'); intercept = hook },
    bail(_source, event, request) {
      assert.equal(event, 'webserver/authorize')
      const peer = authenticate(request)
      return peer ? { kind: 'allow', peer } : { kind: 'deny' }
    },
    connection: { createPeer(options) { created.push(options); return { ...options, async dispose() {} } } },
    'connection.authentication': { register(provider) { authenticate = provider.authenticate } },
  }
  const server = createServer((req, res) => {
    void intercept(req, res, () => {
      if (req.url.startsWith(route.path)) return route.handler(req, res)
      const peer = authenticate(req)
      res.writeHead(peer ? 200 : 401).end(peer?.principal.kind || '')
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, webServer.host, resolve)
  })
  webServer.port = server.address().port
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    for (const cleanup of cleanups) await cleanup()
  })
  applyDesktopClient(ctx, home, { home, server: cloud, syncIntervalSeconds: 3600 })

  let cookie = ''
  const get = (path, headers = {}) => send(`http://127.0.0.1:${webServer.port}${path}`, {
    redirect: 'manual', headers: { cookie, ...headers },
  })
  const mutate = (path, body, method = 'POST', headers = {}) => send(`http://127.0.0.1:${webServer.port}${path}`, {
    method, headers: { cookie, 'content-type': 'application/json', 'x-trade-request': '1', ...headers },
    body: JSON.stringify(body),
  })
  const panel = '/trade-admin/panel?section=management'
  assert.match(await (await get('/')).text(), /id="signin"/)
  assert.equal((await get(panel, { 'sec-fetch-dest': 'iframe' })).status, 401)

  const signedIn = await mutate('/trade-admin/api/login', { email: 'admin', password: 'fixture-password' })
  assert.deepEqual(await signedIn.json(), { ok: true, redirectTo: '/' })
  cookie = signedIn.headers.get('set-cookie').split(';', 1)[0]
  assert.deepEqual(created, [{ principal: { kind: 'trade-platform' }, interactions: 'none' }])
  assert.equal(await (await get('/')).text(), 'trade-platform')
  assert.deepEqual(JSON.parse(await readFile(join(home, 'trade-admin', 'desktop-binding.json'), 'utf8')), binding)

  for (const path of ['/trade-admin/platform?section=management', '/trade-admin/company', '/trade-admin/workspace', panel]) {
    const response = await get(path)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/')
  }
  assert.match(await (await get(panel, { 'sec-fetch-dest': 'iframe' })).text(), /id="areas"/)
  assert.deepEqual((await (await get('/trade-admin/api/overview')).json()).tenants, [])
  assert.equal((await get('/trade-admin/api/overview', { cookie: '' })).status, 401)
  assert.deepEqual(await (await get('/trade-admin/api/platform/ark-keys')).json(), { seedream: false, seedance: true })
  assert.equal((await get('/trade-admin/api/platform/ark-keys/seedance')).status, 404)
  const skillPath = '/trade-admin/api/companies/company/ark-keys/'
  const draft = { apiKey: 'ark-fixture' }
  const keyOwner = { 'x-trade-key-owner': actor.id }
  assert.equal((await mutate(skillPath + 'seedream', draft, 'PUT', keyOwner)).status, 200)
  assert.equal((await mutate(skillPath + 'other', draft, 'PUT', keyOwner)).status, 404)
  assert.equal((await mutate('/trade-admin/api/logout', {})).status, 200)
  assert.equal((await get('/trade-admin/api/platform/ark-keys')).status, 401)
  assert.match(await (await get('/')).text(), /id="signin"/)
})
