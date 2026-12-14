import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { modelRoutes } from './models.mjs'
import { TradeNativeModels, provider } from './native-models.mjs'
import { createPool, express, setProviderHttpTestTransport } from './runtime.mjs'

const base = process.env.TRADE_ADMIN_TEST_URL
// Use a disposable administration database. Each run provisions two companies.
test(
  'company scope, concurrent admission, account recovery and business ownership',
  { skip: !base },
  async () => {
    const suffix = randomBytes(6).toString('hex')
    const [email, password] = (await readFile(process.env.TRADE_ADMIN_TEST_LOGIN_FILE, 'utf8'))
      .trim()
      .split('\n')
    async function request(cookie, path, method = 'GET', data, owner) {
      const r = await fetch(base + '/api/' + path, {
        method,
        headers: {
          'content-type': 'application/json', 'x-trade-request': '1', cookie,
          ...(owner ? { 'x-trade-model-owner': owner } : {}),
        },
        body: data && JSON.stringify(data),
      })
      const obj = await r.json()
      return { status: r.status, body: obj, cookie: r.headers.get('set-cookie')?.split(';')[0] }
    }
    function check(result, status) {
      assert.equal(
        result.status,
        status,
        'unexpected response ' + JSON.stringify(result.body).slice(0, 180),
      )
      return result
    }
    const login = async (u, page) => {
      const result = check(await request('', 'login', 'POST', u), 200)
      assert.equal(result.body.redirectTo, '/trade-admin/' + page)
      return result.cookie
    }
    async function entry(cookie, path, status, destination) {
      const response = await fetch(new URL(path, base), { headers: { cookie }, redirect: 'manual' })
      assert.equal(response.status, status)
      if (destination) assert.equal(response.headers.get('location'), destination)
      await response.body?.cancel()
    }
    check(await request('', 'overview'), 401)
    await entry('', '/trade-admin/workspace', 302, '/trade-admin/login')
    const admin = await login({ email, password }, 'platform')
    await entry(admin, '/trade-admin/login', 302, '/trade-admin/platform')
    await entry(admin, '/trade-admin/platform', 200)
    const accounts = Object.fromEntries(
      ['a', 'b', 'x', 'y'].map((k) => [
        k,
        {
          email: k + '-' + suffix + '@example.invalid',
          password: randomBytes(18).toString('base64url'),
          name: 'Test ' + k,
        },
      ]),
    )
    accounts.a.email = '业务组-' + suffix
    accounts.a.password = randomBytes(3).toString('hex')
    for (const member of [accounts.x, accounts.y]) member.password = randomBytes(3).toString('hex')
    const companies = {}
    for (const [k, seats] of [
      ['a', 2],
      ['b', 5],
    ]) {
      const code = 'test-' + suffix + '-' + k
      const old = (await request(admin, 'overview')).body.tenants.find((t) => t.code === code)
      const id =
        old?.id ||
        check(
          await request(admin, 'companies', 'POST', {
            code,
            name: k.toUpperCase() + ' 公司',
            seatLimit: seats,
          }),
          201,
        ).body.tenant.id
      if (k === 'a') {
        const path = 'companies/' + id + '/admin'
        check(await request(admin, path, 'POST', { ...accounts.a, password: 'short' }), 400)
        check(await request(admin, path, 'POST', { ...accounts.a, email: 'bad name' }), 400)
      }
      if (!old?.memberCount)
        check(await request(admin, 'companies/' + id + '/admin', 'POST', accounts[k]), 201)
      companies[k] = id
    }
    const [a, b] = await Promise.all([login(accounts.a, 'company'), login(accounts.b, 'company')])
    await entry(a, '/', 302, '/trade-admin/company')
    await entry(a, '/trade-admin/?section=staff', 302, '/trade-admin/company?section=staff')
    await entry(a, '/trade-admin/platform', 302, '/trade-admin/company')
    await entry(a, '/trade-admin/company', 200)
    const own = check(await request(a, 'overview'), 200).body
    assert.equal(own.company.id, companies.a)
    const roleId = own.roles.find((r) => r.code === 'sales_rep').id
    check(await request(a, 'overview?company=' + companies.b), 404)
    check(
      await request(a, 'companies/' + companies.b + '/members', 'POST', { ...accounts.x, roleId }),
      404,
    )
    check(await request(a, 'companies/' + companies.a + '/seats', 'PATCH', { seatLimit: 99 }), 403)
    const memberPath = 'companies/' + companies.a + '/members'
    check(await request(a, memberPath, 'POST', { ...accounts.x, password: 'short', roleId }), 400)
    check(await request(a, memberPath, 'POST', { ...accounts.x, email: accounts.a.email.toUpperCase(), roleId }), 409)
    const both = await Promise.all(
      [accounts.x, accounts.y].map((d) => request(a, memberPath, 'POST', { ...d, roleId })),
    )
    assert.deepEqual(
      both.map((r) => r.status).sort(),
      [201, 409],
      JSON.stringify(both.map((r) => r.body)).slice(0, 160),
    )
    const winner = both[0].status === 201 ? accounts.x : accounts.y
    const employee = await login({ ...winner, workspace: 'owner' }, 'workspace')
    await entry(employee, '/trade-admin/login?workspace=owner', 302, '/trade-admin/workspace')
    await entry(employee, '/trade-admin/company', 302, '/trade-admin/workspace')
    await entry(employee, '/trade-admin/workspace', 200)
    check(await request(employee, 'native-models/activate', 'POST', {}), 403)
    check(await request(employee, memberPath, 'POST', { ...accounts.x, roleId }), 403)
    const active = check(await request(a, 'overview'), 200).body.members.find(
      (m) => m.email === winner.email,
    )
    check(
      await request(admin, 'companies/' + companies.a + '/seats', 'PATCH', { seatLimit: 1 }),
      409,
    )
    check(await request(a, memberPath + '/' + active.id, 'PATCH', { status: 'suspended' }), 200)
    check(await request(employee, 'overview'), 401)
    check(
      await request(admin, 'companies/' + companies.a + '/seats', 'PATCH', { seatLimit: 1 }),
      200,
    )
    check(await request(a, memberPath + '/' + active.id, 'PATCH', { status: 'active' }), 409)
    check(
      await request(admin, 'companies/' + companies.a + '/seats', 'PATCH', { seatLimit: 3 }),
      200,
    )
    check(await request(a, memberPath + '/' + active.id, 'PATCH', { status: 'active' }), 200)
    assert.equal(check(await request(b, 'overview'), 200).body.metrics.activeMemberCount, 1)
    const extra = {
      name: '平台添加的员工',
      email: 'extra-' + suffix + '@example.invalid',
      password: randomBytes(18).toString('base64url'),
      roleId,
    }
    check(await request(admin, memberPath, 'POST', extra), 201)
    assert.equal(check(await request(a, 'overview'), 200).body.metrics.activeMemberCount, 3)
    const reactivated = await login(winner, 'workspace')
    const otherRole = check(await request(b, 'overview'), 200).body.roles.find(
      (role) => role.code === 'sales_rep',
    ).id
    const other = {
      ...extra,
      name: 'B 公司业务员',
      email: 'other-' + suffix + '@example.invalid',
      roleId: otherRole,
    }
    check(await request(b, 'companies/' + companies.b + '/members', 'POST', other), 201)
    const otherEmployee = await login(other, 'workspace')
    check(await request('', 'business/customers'), 401)
    check(await request(admin, 'business/customers'), 403)
    const [selfCustomer, otherCustomer] = await Promise.all([
      request(reactivated, 'business/customers', 'POST', {
        company: 'A 客户',
        teamId: companies.b,
        ownerId: other.email,
      }),
      request(otherEmployee, 'business/customers', 'POST', { company: 'B 客户' }),
    ])
    check(selfCustomer, 201)
    check(otherCustomer, 201)
    const customerB = otherCustomer.body.id
    const aRows = check(await request(reactivated, 'business/customers'), 200).body.rows
    assert.deepEqual(
      aRows.map((row) => [row.id, row.owner]),
      [[selfCustomer.body.id, winner.name]],
    )
    assert.equal(check(await request(a, 'business/customers'), 200).body.rows.length, 1)
    check(
      await request(reactivated, 'business/customers/' + customerB, 'PATCH', {
        stage: '沟通中',
        note: '',
      }),
      404,
    )
    if (own.dashboard || process.env.TRADE_ADMIN_TEST_DASHBOARD === '1') {
      assert.equal(own.dashboard,'/local-trade-dashboard/panel.js')
      assert.equal(check(await request(reactivated,'overview'),200).body.dashboard,own.dashboard)
      assert.equal(check(await request(admin,'overview'),200).body.dashboard,undefined)
      check(await request('', 'business/dashboard'), 401)
      check(await request(admin, 'business/dashboard'), 403)
      for (const [cookie,id] of [[reactivated,selfCustomer.body.id],[otherEmployee,customerB]]) {
        check(await request(cookie,'business/customers/'+id,'PATCH',{
          stage:'沟通中',note:'',nextReminder:'2001-01-23T16:30',
        }),200)
      }
      check(await request(reactivated,'business/customers/'+selfCustomer.body.id,'PATCH',{
        stage:'沟通中',note:'',nextReminder:'2026-02-31T16:30',
      }),400)
      const otherSeat = check(await request(a,'business/customers','POST',{company:'A 团队客户'}),201).body.id
      check(await request(a,'business/customers/'+otherSeat,'PATCH',{
        stage:'待跟进',note:'',nextReminder:'2001-02-23T16:30',
      }),200)
      const adminBoard = check(await request(a,'business/dashboard'),200).body
      assert.deepEqual(adminBoard.metrics,{today:0,overdue:2,reply:null,automation:null})
      assert.deepEqual(adminBoard.daily.metrics,{collected:0,withEmail:0,verified:null,sent:null,replied:null})
      const employeeBoard = check(await request(reactivated,'business/dashboard?company='+companies.b),200).body
      assert.equal(employeeBoard.metrics.overdue,1)
      assert.deepEqual(employeeBoard.items.map(item=>item.company),['A 客户'])
      assert.ok(employeeBoard.activity.every(event=>event.company==='A 客户'))
      check(await request(reactivated,'business/customers/'+customerB),404)
      check(await request(reactivated,'business/customers/'+otherSeat),404)
      const detail = check(await request(reactivated,'business/customers/'+selfCustomer.body.id),200).body
      assert.equal(detail.row.nextReminder,'2001-01-23T16:30:00+08:00')
      assert.equal(detail.canUpdate,true)
      assert.deepEqual(check(await request(b,'business/dashboard'),200).body.items.map(item=>item.company),['B 客户'])
      const {uri} = JSON.parse(await readFile(join(dirname(process.env.TRADE_ADMIN_TEST_LOGIN_FILE),'database.json'),'utf8'))
      const dashboardDb = createPool(uri)
      try {
        await dashboardDb.execute('UPDATE customers SET country=?,email=? WHERE id=? AND team_id=?',
          ['United Kingdom','inquiry@example.invalid',selfCustomer.body.id,companies.a])
        await dashboardDb.execute('INSERT INTO trade_web_customer_domains VALUES (?,?,?)',
          [companies.a,'customer-a.example.invalid',selfCustomer.body.id])
        const ownDaily = check(await request(reactivated,'business/dashboard'),200).body.daily
        assert.equal(ownDaily.metrics.collected,1)
        assert.equal(ownDaily.metrics.withEmail,1)
        assert.equal(ownDaily.countries[0].code,'GB')
        assert.equal(check(await request(b,'business/dashboard'),200).body.daily.metrics.collected,0)
      } finally { await dashboardDb.end() }
    }
    const site = process.env.TRADE_ADMIN_TEST_ACQUISITION_SITE
    if (site) {
      const first = check(
        await request(reactivated, 'business/runs', 'POST', { mode: 'website', target: site }),
        201,
      ).body
      const second = check(
        await request(otherEmployee, 'business/runs', 'POST', { mode: 'website', target: site }),
        201,
      ).body
      assert.equal(first.captured, 1)
      assert.equal(second.captured, 1)
      const retry = check(
        await request(reactivated, 'business/runs', 'POST', { mode: 'website', target: site }),
        201,
      ).body
      assert.equal(retry.duplicates, 1)
      const directoryA = check(await request(reactivated, 'business/directory'), 200).body.rows
      const directoryB = check(await request(otherEmployee, 'business/directory'), 200).body.rows
      assert.deepEqual(
        directoryA.map((row) => row.owner),
        [winner.name],
      )
      assert.deepEqual(
        directoryB.map((row) => row.owner),
        [other.name],
      )
      assert.equal(directoryA[0].website, directoryB[0].website)
      assert.notEqual(directoryA[0].id, directoryB[0].id)
      check(
        await request(reactivated, 'business/directory/' + directoryB[0].id, 'PATCH', {
          notes: '禁止跨公司修改',
        }),
        404,
      )
      assert(
        !check(await request(reactivated, 'business/runs'), 200).body.rows.some(
          (run) => run.id === second.id,
        ),
      )
    }
    const sharedPath = 'companies/' + companies.a + '/models'
    const spec = {
      name: '试用模型',
      baseUrl: 'https://model.example.com/v1',
      model: 'sample-model',
      apiKey: 'fixture-key-do-not-send',
      enabled: true,
    }
    check(await request(a, sharedPath, 'POST', spec), 403)
    check(
      await request(reactivated, 'models', 'POST', { ...spec, baseUrl: 'https://127.0.0.1/v1' }),
      400,
    )
    const shared = check(await request(admin, sharedPath, 'POST', spec), 201).body.id
    const personalSpec = { ...spec, name: '私有模型', baseUrl: 'https://personal.example.com/v1', apiKey: 'personal-fixture-key' }
    const personal = check(
      await request(reactivated, 'models', 'POST', personalSpec),
      201,
    ).body.id
    const operatorSpec = { ...spec, name: '平台自用模型', baseUrl: 'https://operator.example.com/v1', apiKey: 'operator-fixture-key' }
    const operatorModels = check(await request(admin, 'models'), 200).body
    assert.equal(operatorModels.platform, true)
    assert.deepEqual(operatorModels.rows, [])
    const operatorModel = check(await request(admin, 'models', 'POST', operatorSpec, operatorModels.owner), 201).body.id
    check(await request(admin, 'models/default', 'PUT', { modelId: shared }), 404)
    check(await request(reactivated, 'models/default', 'PUT', { modelId: personal }), 403)
    check(await request(admin, 'models/default', 'PUT', { modelId: operatorModel }, operatorModels.owner), 200)
    const myOperatorRows = check(await request(admin, 'models'), 200).body.rows
    assert.deepEqual(myOperatorRows.map(row => [row.id, row.scope, row.isDefault]), [[operatorModel, 'personal', true]])
    assert(!JSON.stringify(myOperatorRows).includes(operatorSpec.apiKey))
    const defaultPath = sharedPath + '/default'
    check(await request(a, defaultPath, 'PUT', { modelId: shared }), 403)
    check(await request(reactivated, defaultPath, 'PUT', { modelId: shared }), 403)
    check(await request(admin, defaultPath, 'PUT', { modelId: personal }), 404)
    check(await request(admin, 'companies/' + companies.b + '/models/default', 'PUT', { modelId: shared }), 404)
    check(await request(admin, defaultPath, 'PUT', { modelId: shared }), 200)
    check(await request(admin, defaultPath, 'PUT', { modelId: shared }), 200)
    const alternate = check(
      await request(admin, sharedPath, 'POST', { ...spec, name: '备用模型' }),
      201,
    ).body.id
    check(await request(admin, defaultPath, 'PUT', { modelId: alternate }), 200)
    assert.deepEqual(
      check(await request(a, 'models'), 200).body.rows.filter((row) => row.isDefault).map((row) => row.id),
      [alternate],
    )
    check(await request(admin, defaultPath, 'PUT', { modelId: shared }), 200)
    check(await request(admin, sharedPath + '/' + alternate, 'DELETE', {}), 200)
    const platformModels = check(await request(admin, sharedPath), 200).body.rows
    const myModels = check(await request(reactivated, 'models'), 200).body.rows
    const staleOwner = check(await request(otherEmployee, 'models'), 200).body.owner
    check(await request(admin, sharedPath, 'POST', spec, staleOwner), 409)
    check(await request(admin, defaultPath, 'PUT', { modelId: shared }, staleOwner), 409)
    check(await request(reactivated, 'models', 'POST', personalSpec, staleOwner), 409)
    check(await request(reactivated, 'models/' + personal, 'PATCH', personalSpec, staleOwner), 409)
    check(await request(reactivated, 'models/' + personal, 'DELETE', {}, staleOwner), 409)
    assert.deepEqual(
      platformModels.map((row) => row.id),
      [shared],
    )
    assert.deepEqual(
      myModels.map((row) => [row.id, row.scope, row.isDefault]),
      [
        [shared, 'company', true],
        [personal, 'personal', false],
      ],
    )
    assert(!JSON.stringify(myModels).includes(spec.apiKey))
    assert.equal(check(await request(a, 'models'), 200).body.rows.length, 1)
    assert.equal(check(await request(otherEmployee, 'models'), 200).body.rows.length, 0)
    check(await request(reactivated, 'models/' + shared, 'DELETE', {}), 404)
    check(
      await request(otherEmployee, 'model-chat', 'POST', {
        modelId: shared,
        messages: [{ role: 'user', content: 'Test' }],
      }),
      404,
    )
    check(
      await request(a, 'model-chat', 'POST', {
        modelId: personal,
        messages: [{ role: 'user', content: 'Test' }],
      }),
      404,
    )
    for (const [cookie, modelId] of [[admin, shared], [reactivated, operatorModel]]) {
      check(await request(cookie, 'model-chat', 'POST', { modelId, messages: [{ role: 'user', content: 'Test' }] }), 404)
    }
    const testHome = dirname(process.env.TRADE_ADMIN_TEST_LOGIN_FILE)
    const { uri } = JSON.parse(await readFile(join(testHome, 'database.json'), 'utf8'))
    const key = Buffer.from((await readFile(join(testHome, 'model-key'), 'utf8')).trim(), 'hex')
    const pool = createPool(uri)
    const digest = (cookie) => createHash('sha256').update(cookie.split('=')[1]).digest()
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'test'
    setProviderHttpTestTransport(async (url, init) => {
      const target = [spec, personalSpec, operatorSpec].find(candidate => url === candidate.baseUrl + '/chat/completions')
      assert(target, 'unexpected provider URL')
      assert.equal(url, target.baseUrl + '/chat/completions')
      assert.equal(init.headers.get('authorization'), 'Bearer ' + target.apiKey)
      const request = JSON.parse(init.body)
      assert.equal(request.model, spec.model)
      if (request.tools) {
        assert.equal(request.tools[0].function.name, 'fixture_tool')
        return Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
          content: '模型已连接', tool_calls: [{ id: 'call-fixture', function: {
            name: 'fixture_tool', arguments: '{"value":1}',
          } }],
        } }] })
      }
      return Response.json({ choices: [{ message: { content: target.name } }] })
    })
    const app = express()
    const employeeActor = check(await request(reactivated, 'overview'), 200).body.actor
    app.use(
      express.json(),
      (_req, res, next) => {
        res.locals.actor = employeeActor
        next()
      },
      modelRoutes(pool, key),
    )
    const fixture = app.listen(0, '127.0.0.1')
    try {
      await once(fixture, 'listening')
      const [[stored]] = await pool.execute(
        'SELECT encrypted_key FROM trade_web_models WHERE id=?',
        [shared],
      )
      assert(!stored.encrypted_key.includes(spec.apiKey))
      const port = fixture.address().port
      for (const modelId of [shared, personal]) {
        const reply = await fetch('http://127.0.0.1:' + port + '/model-chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ modelId, messages: [{ role: 'user', content: 'Test' }] }),
        })
        assert.equal(reply.status, 200)
        assert.deepEqual(await reply.json(), { text: modelId === personal ? personalSpec.name : spec.name })
      }
      check(await request(reactivated, 'native-models/activate', 'POST', {}), 403)
      const native = new TradeNativeModels(pool, key, () => {})
      assert.deepEqual(await native.listModels(), [])
      await native.bind(employeeActor, digest(reactivated))
      const catalog = await native.listModels()
      assert.equal(catalog.length, 2)
      assert.equal(native.currentSelection().model, catalog[0].id)
      const call = {
        provider, model: catalog[0].id,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Test' }] }],
        tools: [{ name: 'fixture_tool', description: 'Test tool', parameters: { type: 'object' } }],
      }
      const chunks = await Array.fromAsync(native.stream(call))
      assert.equal(chunks.find((chunk) => chunk.type === 'text-delta').text, '模型已连接')
      assert.equal(chunks.find((chunk) => chunk.type === 'tool-call-delta').id, 'call-fixture')
      assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
      await native.bind(check(await request(admin, 'overview'), 200).body.actor, digest(admin))
      const operatorCatalog = await native.listModels()
      assert.deepEqual(operatorCatalog.map(row => row.name), [operatorSpec.name])
      assert.equal(native.currentSelection().model, operatorCatalog[0].id)
      const operatorChunks = await Array.fromAsync(native.stream({ ...call, model: operatorCatalog[0].id, tools: [] }))
      assert.equal(operatorChunks.find(chunk => chunk.type === 'text-delta').text, operatorSpec.name)
      await assert.rejects(Array.fromAsync(native.stream(call)), { code: 'UNKNOWN_MODEL' })
      await native.bind(check(await request(otherEmployee, 'overview'), 200).body.actor, digest(otherEmployee))
      assert.deepEqual(await native.listModels(), [])
      assert.notEqual(native.currentSelection().model, catalog[0].id)
      await assert.rejects(Array.fromAsync(native.stream(call)), { code: 'UNKNOWN_MODEL' })
      await native.bind(employeeActor, digest(reactivated))
      native.clear(digest(reactivated))
      assert.deepEqual(await native.listModels(), [])
      await assert.rejects(Array.fromAsync(native.stream(call)), { code: 'MISSING_CREDENTIAL' })
    } finally {
      await new Promise((resolve, reject) =>
        fixture.close((error) => (error ? reject(error) : resolve())),
      )
      setProviderHttpTestTransport(null)
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
      await pool.end()
    }
    const withoutKey = {
      name: spec.name,
      baseUrl: 'https://elsewhere.example.com/v1',
      model: spec.model,
      enabled: true,
    }
    check(await request(admin, sharedPath + '/' + shared, 'PATCH', withoutKey), 409)
    check(
      await request(admin, sharedPath + '/' + shared, 'PATCH', {
        ...withoutKey,
        baseUrl: spec.baseUrl,
        enabled: false,
      }),
      200,
    )
    assert.equal(check(await request(a, 'models'), 200).body.rows.length, 0)
    check(await request(admin, defaultPath, 'PUT', { modelId: shared }), 404)
    check(
      await request(reactivated, 'model-chat', 'POST', {
        modelId: shared,
        messages: [{ role: 'user', content: 'Test' }],
      }),
      404,
    )
    const resetPath = memberPath + '/' + active.id + '/reset-password'
    assert.equal(
      check(await request(admin, 'overview?company=' + companies.a), 200).body.canResetPasswords,
      true,
    )
    assert.equal(check(await request(a, 'overview'), 200).body.canResetPasswords, false)
    check(await request(a, resetPath, 'POST', {}), 403)
    check(await request(reactivated, resetPath, 'POST', {}), 403)
    check(
      await request(
        admin,
        'companies/' + companies.b + '/members/' + active.id + '/reset-password',
        'POST',
        {},
      ),
      404,
    )
    let credentials = check(await request(admin, resetPath, 'POST', {}), 200).body
    assert.equal(credentials.email, winner.email)
    assert.notEqual(credentials.password, winner.password)
    check(await request(reactivated, 'overview'), 401)
    check(await request('', 'login', 'POST', winner), 401)
    const generatedSession = await login(credentials, 'workspace')
    assert.equal(check(await request(generatedSession, 'overview'), 200).body.actor.id, active.id)
    const refreshed = check(await request(admin, 'overview?company=' + companies.a), 200).body
    assert(!JSON.stringify(refreshed).includes(credentials.password))
    assert.equal(refreshed.metrics.memberCount, 3)
    const memberLoginPath = memberPath + '/' + active.id
    const platformEmail = 'platform-renamed-' + suffix + '@example.invalid'
    check(await request(a, memberLoginPath, 'PATCH', { email: platformEmail }), 403)
    check(await request(admin, 'companies/' + companies.b + '/members/' + active.id, 'PATCH', { email: platformEmail }), 404)
    check(await request(admin, memberLoginPath, 'PATCH', { email: accounts.b.email }), 409)
    check(await request(admin, memberLoginPath, 'PATCH', { email: 'invalid login' }), 400)
    check(await request(generatedSession, 'account'), 200)
    assert.equal(check(await request(admin, memberLoginPath, 'PATCH', { email: platformEmail.toUpperCase() }), 200).body.email, platformEmail)
    check(await request(generatedSession, 'account'), 401)
    check(await request('', 'login', 'POST', credentials), 401)
    const renamedSession = await login({ ...credentials, email: platformEmail }, 'workspace')
    assert.equal(check(await request(renamedSession, 'account'), 200).body.login, platformEmail)
    const chosenPassword = randomBytes(4).toString('base64url')
    check(await request(admin, resetPath, 'POST', { password: 'short' }), 400)
    check(await request(renamedSession, 'account'), 200)
    const priorPassword = credentials.password
    credentials = check(await request(admin, resetPath, 'POST', { password: chosenPassword }), 200).body
    assert.deepEqual(credentials, { email: platformEmail, password: chosenPassword })
    check(await request(renamedSession, 'account'), 401)
    check(await request('', 'login', 'POST', { email: platformEmail, password: priorPassword }), 401)
    const current = await login(credentials, 'workspace')
    const priorSession = await login(credentials, 'workspace')
    check(await request(current, 'account'), 200)
    check(await request(current, 'platform/members'), 403)
    check(await request(a, 'platform/members'), 403)
    const allStaff = check(
      await request(admin, 'platform/members?q=' + encodeURIComponent(suffix)),
      200,
    ).body
    assert(allStaff.rows.some((member) => member.teamId === companies.a))
    assert(allStaff.rows.some((member) => member.teamId === companies.b))
    assert(!JSON.stringify(allStaff).includes(credentials.password))
    const newPassword = randomBytes(3).toString('hex')
    for (const [session, currentPassword] of [
      [admin, password],
      [a, accounts.a.password],
      [current, credentials.password],
    ]) {
      check(await request(session, 'account', 'PATCH', { currentPassword, newPassword: 'short' }), 400)
    }
    const companyUpdate = check(
      await request(a, 'account', 'PATCH', {
        currentPassword: accounts.a.password,
        newPassword: randomBytes(3).toString('hex'),
      }),
      200,
    )
    check(await request(companyUpdate.cookie, 'account'), 200)
    const newEmail = '1' + String(parseInt(suffix, 16)).padStart(10, '0').slice(-10)
    check(
      await request(current, 'account', 'PATCH', {
        email: newEmail,
        currentPassword: 'wrong-password',
        newPassword,
      }),
      422,
    )
    check(
      await request(current, 'account', 'PATCH', {
        email: accounts.b.email,
        currentPassword: credentials.password,
        newPassword,
      }),
      409,
    )
    const updated = check(
      await request(current, 'account', 'PATCH', {
        email: newEmail,
        currentPassword: credentials.password,
        newPassword,
      }),
      200,
    )
    assert.equal(check(await request(updated.cookie, 'account'), 200).body.login, newEmail)
    check(await request(priorSession, 'account'), 401)
    check(await request(current, 'account'), 401)
    check(await request('', 'login', 'POST', credentials), 401)
    assert.equal(
      check(await request(await login({ email: newEmail, password: newPassword }, 'workspace'), 'overview'), 200)
        .body.actor.id,
      active.id,
    )
  },
)
