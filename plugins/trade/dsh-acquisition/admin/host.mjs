import { applyDesktopClient } from './desktop-client.mjs'
import { desktopSettings } from '../desktop-settings.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { createPool, express, rateLimit, z } from './http-dependencies.mjs'

export const inject = ['webServer', 'llm', 'shellEnv', 'connection', 'connection.authentication']
const base = '/trade-admin'
const loginPage = base + '/login'
const ownerLoginPage = loginPage + '?workspace=owner'
const platformPage = base + '/platform'
const companyPage = base + '/company'
const employeePage = base + '/workspace'
function landingPage(role) {
  if (role === 'super_admin') return platformPage
  if (role === 'admin') return companyPage
  return employeePage
}
const cookie = 'trade_admin_session'
const digest = (value) => createHash('sha256').update(value).digest()
const readSessionToken = (req) =>
  /(?:^|;\s*)trade_admin_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next)
const bad = (status, message) => Object.assign(new Error(message), { status })
const seats = z.number().int().min(1).max(10000)
// Keep the email field on the wire and in existing rows for all login identifiers.
const loginName = z.string().trim().toLowerCase().min(1).max(180).regex(/^[^\s\p{Cc}\p{Cf}]+$/u)
const newAccountPassword = z.string().min(6).max(128)
const account = z.object({
  name: z.string().trim().min(1).max(100),
  email: loginName,
  password: newAccountPassword,
})
const login = z.object({
  email: z.string().trim().toLowerCase().min(1).max(180),
  password: z.string().min(1).max(128),
  workspace: z.literal('owner').optional(),
})
const memberUpdate = z.union([
  z.object({ email: loginName }).strict(),
  z.object({ status: z.enum(['active', 'suspended']) }).strict(),
])
const memberPasswordReset = z.object({
  password: z.union([z.literal(''), newAccountPassword]).optional(),
}).strict()
const platformLoginConfig = z.object({
  alias: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
  userId: z.string().min(1).max(64),
})
const publicDir = fileURLToPath(new URL('./web/', import.meta.url))

/** Serves company administration under a separate login from the local DSH owner. */
export async function apply(ctx) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const desktop = desktopSettings(dshHome)
  if (desktop) {
    return applyDesktopClient(ctx, dshHome, desktop)
  }
  const [
    { arkKeyRoutes }, { arkRelay }, { connectArkSkills },
    { TradeNativeModels, provider: nativeProvider }, { completeAssistantChat, modelRoutes },
    { businessRoutes }, { loadDashboardBinding, operationsProgressAccess }, { ensureKnowledgeSchema, workspaceKnowledge },
    { desktopHookRoutes, desktopSyncRoutes, ensureDesktopSyncSchema },
    { activeTradeAccount, verifyPassword, hashPassword, createIamManagementService,
      loadIamCapabilitySnapshot, createPlatformOperationsService },
  ] = await Promise.all([
    import('./ark-keys.mjs'), import('./ark-relay.mjs'), import('./install-ark-skills.mjs'),
    import('./native-models.mjs'), import('./models.mjs'), import('./business.mjs'),
    import('./dashboard-source.mjs'), import('./knowledge.mjs'), import('./desktop-sync.mjs'),
    import('./runtime.mjs'),
  ])
  const refreshArkSkills = () => connectArkSkills(dshHome).catch(error => {
    ctx.logger.warn('火山技能接入失败：' + error.message)
  })
  await refreshArkSkills()
  ctx.on('skill-filesystem/changed', (file) => {
    if (['seedream', 'seedance'].some(skill =>
      file === join(dshHome, 'skills', 'byted-ark-' + skill + '-skill', 'SKILL.md')))
      void refreshArkSkills()
  })
  const home = join(dshHome, 'trade-admin')
  const { uri, platformLogin, desktopSync } = z
    .object({
      uri: z.string().min(1),
      platformLogin: platformLoginConfig.optional(),
      desktopSync: z.boolean().optional(),
    })
    .parse(JSON.parse(readFileSync(join(home, 'database.json'), 'utf8')))
  const modelKey = readFileSync(join(home, 'model-key'), 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(modelKey)) throw Error('Invalid trade model encryption key')
  const pool = createPool({ uri, timezone: 'Z' })
  await ensureKnowledgeSchema(pool)
  if (desktopSync) await ensureDesktopSyncSchema(pool)
  const knowledge = workspaceKnowledge(pool)
  const dashboardBinding = await loadDashboardBinding(home,pool).catch(error=>{
    ctx.logger.warn('Dashboard source configuration failed: '+(error.code || error.name))
    return null
  })
  const encryptionKey = Buffer.from(modelKey, 'hex')
  const nativeModels = new TradeNativeModels(pool, encryptionKey, () => {
    ctx.emit('llm/models-updated', nativeProvider)
  })
  const platform = createPlatformOperationsService(pool)
  const members = createIamManagementService(pool)
  const app = express()
  app.disable('x-powered-by')
  const requestUrl = (req) =>
    new URL(req.originalUrl || req.url || '/', (ctx.webServer.protocol || 'http:') + '//' + (req.headers.host || 'localhost'))
  const authorizeWorkspace = (req, url = requestUrl(req)) =>
    ctx.bail(
      ctx.webServer,
      'webserver/authorize',
      { headers: req.headers, method: req.method, url, socket: req.socket, transport: 'http' },
      'required',
    )
  const isOwner = (admission) =>
    admission?.kind === 'allow' && admission.peer?.principal.kind === 'owner'
  app.use(base + '/ark', (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    next()
  }, arkRelay(pool, encryptionKey, nativeModels))
  if (desktopSync) app.use(base + '/desktop-hooks', desktopHookRoutes(pool, encryptionKey))
  ctx.effect(() => ctx.shellEnv.register({
    name: 'trade-ark-skills',
    variables: {
      DSH_TRADE_ARK_RELAY: { description: 'Local transport for the managed Seedream and Seedance skills.' },
      DSH_TRADE_ARK_ACCOUNT: { description: 'Account scope for local skill preferences and pending video tasks.' },
      DSH_TRADE_ARK_GRANT: { description: 'Private authorization for this Session’s local skill transport.' },
    },
    resolve(execution) {
      const grant = nativeModels.arkGrant(execution.agent?.session.header.id)
      const server = ctx.webServer
      const host = server.host.includes(':') ? '[' + server.host + ']' : server.host
      return {
        DSH_TRADE_ARK_RELAY: server.protocol + '//' + host + ':' + server.port + base + '/ark',
        DSH_TRADE_ARK_GRANT: grant?.token || 'unavailable',
        DSH_TRADE_ARK_ACCOUNT: grant?.account || 'signed-out',
      }
    },
  }))
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
    })
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (!req.is('application/json') || req.get('x-trade-request') !== '1')
    ) {
      return res.sendStatus(403)
    }
    next()
  })
  app.use(base, express.static(publicDir, { redirect: false, index: false }))
  const api = base + '/api'
  app.post(api + '/model-chat', express.json({ limit: '1mb' }))
  app.post(api + '/business/dashboard/assistant', express.json({ limit: '48kb' }))
  app.post(api + '/knowledge', express.json({ limit: '7mb' }))
  app.post(api + '/knowledge/draft', express.json({ limit: '64kb' }))
  app.post(api + '/business/dashboard/mails/:id/reply', express.json({ limit: '384kb' }))
  if (desktopSync) {
    app.post(api + '/desktop-sync/records', express.json({ limit: '96kb' }))
    app.post(api + '/desktop-sync/inbox/import', express.json({ limit: '256kb' }))
  }
  app.post(api + '/business/workbench/lead-finder/excel-imports', express.json({ limit: '12mb' }))
  app.use(api + '/business/workbench', express.json({ limit: '2mb' }))
  app.use(express.json({ limit: '8kb' }))
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: process.env.TRADE_ADMIN_HTTPS === '1',
  }
  const issueCookie = (res, token, lifetime = { maxAge: 8 * 3600000 }) =>
    res.cookie(cookie, token, { ...cookieOptions, ...lifetime })
      .clearCookie(cookie, { ...cookieOptions, path: base })
  async function readSession(req) {
    const token = readSessionToken(req)
    if (!token) return
    const sessionDigest = digest(token)
    const [[session]] = await pool.execute(
      `SELECT u.id,u.name,u.role,u.team_id AS teamId,u.auth_version AS authVersion,s.expires_at AS expires
      FROM trade_web_sessions s JOIN users u ON u.id=s.user_id AND u.auth_version=s.auth_version
      WHERE s.digest=? AND s.expires_at>UTC_TIMESTAMP() AND ` + activeTradeAccount,
      [sessionDigest],
    )
    if (!session) return
    const { expires, ...actor } = session
    return { actor, digest: sessionDigest, token, expires }
  }
  app.get(loginPage, handle(async (req, res) => {
    const session = await readSession(req)
    if (!session) return res.sendFile(join(publicDir, 'index.html'))
    const useOwner = req.query.workspace === 'owner' && isOwner(authorizeWorkspace(req))
    // Move an existing /trade-admin cookie to the Web root without extending its session.
    issueCookie(res, session.token, { expires: session.expires })
      .redirect(useOwner ? '/' : landingPage(session.actor.role))
  }))
  app.get(base + '/panel', handle(async (req, res) => {
    if (req.get('sec-fetch-dest') !== 'iframe') return res.redirect('/')
    if (!await readSession(req)) return res.status(401).send('请先登录公司账号')
    res.sendFile(join(publicDir, 'index.html'))
  }))
  app.get([base, platformPage, companyPage, employeePage], handle(async (req, res) => {
    const session = await readSession(req)
    if (!session) return res.redirect(loginPage)
    const destination = landingPage(session.actor.role)
    if (req.path !== destination) {
      // The native shell uses the legacy URL when opening its staff or models iframe.
      const section = ['staff', 'models'].includes(req.query.section) ? '?section=' + req.query.section : ''
      return res.redirect(destination + section)
    }
    res.sendFile(join(publicDir, 'index.html'))
  }))
  const writeSession = (db, token, userId, version) =>
    db.execute('INSERT INTO trade_web_sessions VALUES (?,?,?,UTC_TIMESTAMP()+INTERVAL 8 HOUR)', [
      digest(token),
      userId,
      version,
    ])
  function checkLoginName(data) {
    if (platformLogin && data.email === platformLogin.alias) throw bad(409, '该登录账号已被使用')
    return data
  }
  const aliasFor = (actor) => (platformLogin?.userId === actor.id ? platformLogin.alias : undefined)
  app.post(
    api + '/login',
    rateLimit({
      windowMs: 60000,
      limit: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { message: '登录请求过多，请稍后再试' },
    }),
    handle(async (req, res) => {
      const body = login.parse(req.body)
      const isAlias = platformLogin && body.email === platformLogin.alias
      const [[user]] = isAlias
        ? await pool.execute(
            "SELECT u.id,u.role,u.password_hash,u.auth_version FROM users u WHERE u.id=? AND u.role='super_admin' AND " +
              activeTradeAccount,
            [platformLogin.userId],
          )
        : await pool.execute(
            'SELECT u.id,u.role,u.password_hash,u.auth_version FROM users u WHERE u.email=? AND u.id<>? AND ' +
              activeTradeAccount,
            [body.email, platformLogin?.userId || ''],
          )
      if (!user || !(await verifyPassword(user.password_hash, body.password)).valid)
        throw bad(401, '账号或密码错误，或账号已停用')
      const token = randomBytes(32).toString('hex')
      await pool.query('DELETE FROM trade_web_sessions WHERE expires_at <= UTC_TIMESTAMP()')
      await writeSession(pool, token, user.id, user.auth_version)
      const previous = readSessionToken(req)
      if (previous) {
        const previousDigest = digest(previous)
        await pool.execute('DELETE FROM trade_web_sessions WHERE digest=?', [previousDigest])
        nativeModels.clear(previousDigest)
      }
      const useOwner = body.workspace === 'owner' && isOwner(authorizeWorkspace(req))
      issueCookie(res, token).json({ ok: true, redirectTo: useOwner ? '/' : landingPage(user.role) })
    }),
  )
  app.use(
    api,
    handle(async (req, res, next) => {
      const session = await readSession(req)
      if (!session) throw bad(401, readSessionToken(req) ? '登录已失效' : '请先登录')
      res.locals.actor = session.actor
      res.locals.digest = session.digest
      next()
    }),
  )
  app.post(
    api + '/logout',
    handle(async (_req, res) => {
      await pool.execute('DELETE FROM trade_web_sessions WHERE digest=?', [res.locals.digest])
      nativeModels.clear(res.locals.digest)
      res.clearCookie(cookie, cookieOptions)
        .clearCookie(cookie, { ...cookieOptions, path: base })
        .json({ ok: true })
    }),
  )
  app.get(
    api + '/account',
    handle(async (_req, res) => {
      const actor = res.locals.actor
      const [[user]] = await pool.execute(
        `SELECT u.name,u.email,t.name AS companyName
      FROM users u LEFT JOIN tenants t ON t.id=u.team_id WHERE u.id=? AND u.auth_version=?`,
        [actor.id, actor.authVersion],
      )
      if (!user) throw bad(401, '登录已失效')
      const alias = aliasFor(actor)
      res.json({
        name: user.name,
        login: alias || user.email,
        canChangeLogin: !alias,
        companyName: user.companyName,
        role: actor.role,
      })
    }),
  )
  app.patch(
    api + '/account',
    handle(async (req, res) => {
      const { actor, digest: sessionDigest } = res.locals
      const input = z
        .object({
          currentPassword: z.string().min(1).max(128),
          email: loginName.optional(),
          newPassword: newAccountPassword.optional(),
        })
        .strict()
        .parse(req.body)
      if (input.email !== undefined && aliasFor(actor)) throw bad(400, '此账号使用固定登录名')
      const [[user]] = await pool.execute(
        "SELECT email,password_hash FROM users WHERE id=? AND auth_version=? AND status='active'",
        [actor.id, actor.authVersion],
      )
      if (!user) throw bad(401, '登录已失效')
      if (!(await verifyPassword(user.password_hash, input.currentPassword)).valid)
        throw bad(422, '当前密码不正确')
      checkLoginName(input)
      const email = input.email ?? user.email
      if (email === user.email && input.newPassword === undefined) return res.json({ ok: true })
      const passwordHash = input.newPassword
        ? await hashPassword(input.newPassword)
        : user.password_hash
      const newVersion = Number(actor.authVersion) + 1
      const token = randomBytes(32).toString('hex')
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const [updated] = await conn.execute(
          `UPDATE users SET email=?,password_hash=?,auth_version=?
        WHERE id=? AND auth_version=? AND status='active' AND EXISTS(
          SELECT 1 FROM trade_web_sessions WHERE digest=? AND user_id=? AND expires_at>UTC_TIMESTAMP()
        )`,
          [email, passwordHash, newVersion, actor.id, actor.authVersion, sessionDigest, actor.id],
        )
        if (updated.affectedRows !== 1) throw bad(401, '登录已失效，请重新登录')
        await conn.execute('DELETE FROM trade_web_sessions WHERE user_id=?', [actor.id])
        await writeSession(conn, token, actor.id, newVersion)
        await conn.commit()
      } catch (error) {
        await conn.rollback()
        throw error
      } finally {
        conn.release()
      }
      nativeModels.clear(sessionDigest)
      issueCookie(res, token).json({ ok: true })
    }),
  )
  app.get(
    api + '/platform/members',
    handle(async (req, res) => {
      const actor = res.locals.actor
      if (actor.role !== 'super_admin') throw bad(403, '仅平台管理员可以查看所有员工')
      const snapshot = await loadIamCapabilitySnapshot(pool, actor)
      if (!snapshot.permissions['platform.tenant.member.manage']?.length)
        throw bad(403, '当前账号无权查看所有员工')
      const query = z
        .object({
          page: z.coerce.number().int().min(1).max(100000).default(1),
          q: z.string().trim().max(120).default(''),
        })
        .parse(req.query)
      const numberPerPage = 50
      const offset = (query.page - 1) * numberPerPage
      const keyword = '%' + query.q.replace(/[!%_]/g, (match) => '!' + match) + '%'
      const from = `FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id
      JOIN users u ON u.id=m.user_id AND u.team_id=m.tenant_id
      WHERE u.role<>'super_admin' AND u.status IN ('active','disabled') AND m.status IN ('active','suspended')
        AND (u.name LIKE ? ESCAPE '!' OR u.email LIKE ? ESCAPE '!' OR t.name LIKE ? ESCAPE '!')`
      const parameters = [keyword, keyword, keyword]
      const [[[summary]], [rows]] = await Promise.all([
        pool.execute('SELECT COUNT(*) AS count ' + from, parameters),
        pool.execute(
          `SELECT u.id,u.name,u.email,u.role,m.status,t.name AS companyName,t.id AS teamId ${from}
        ORDER BY t.name,u.name,u.id LIMIT ${numberPerPage} OFFSET ${offset}`,
          parameters,
        ),
      ])
      res.json({ total: Number(summary.count), page: query.page, pageSize: numberPerPage, rows })
    }),
  )
  const dashboard = () => ctx.get('tradeDashboard')?.panelUrl
  app.get(
    api + '/overview',
    handle(async (req, res) => {
      const actor = res.locals.actor
      if (actor.role === 'super_admin' && !req.query.company)
        return res.json({ actor, ...(await platform.listTenants(actor)) })
      if (actor.role !== 'super_admin' && actor.role !== 'admin') {
        const [[company]] = await pool.execute('SELECT name FROM tenants WHERE id=?', [
          actor.teamId,
        ])
        return res.json({ actor, workspaceName: company.name, dashboard:dashboard() })
      }
      const {
        company,
        metrics,
        roles,
        members: staff,
      } = await members.getOverview(actor, req.query.company)
      const canResetPasswords =
        actor.role === 'super_admin' &&
        Boolean(
          (await loadIamCapabilitySnapshot(pool, actor)).permissions[
            'platform.tenant.member.manage'
          ]?.length,
        )
      res.json({
        actor,
        company,
        canResetPasswords,
        workspaceName: actor.role !== 'super_admin' ? company.name : undefined,
        dashboard: actor.role === 'super_admin' ? undefined : dashboard(),
        operations: actor.role === 'super_admin' ? undefined : ctx.get('tradeOperations')?.panelUrl,
        metrics,
        roles: roles.filter((r) => r.status === 'active'),
        members: staff.map(({ id, name, email, status, roleName, roleCode }) => ({
          id,
          name,
          email,
          status,
          roleName,
          roleCode,
        })),
      })
    }),
  )
  app.post(
    api + '/companies',
    handle(async (req, res) => {
      const body = z
        .object({
          name: z.string().trim().min(2).max(200),
          code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
          seatLimit: seats,
        })
        .parse(req.body)
      res.status(201).json(await platform.createTenant(res.locals.actor, body))
    }),
  )
  app.patch(
    api + '/companies/:id/seats',
    handle(async (req, res) => {
      res.json(
        await platform.setSeatLimit(
          res.locals.actor,
          req.params.id,
          seats.parse(req.body.seatLimit),
        ),
      )
    }),
  )
  app.post(
    api + '/companies/:id/admin',
    handle(async (req, res) => {
      res
        .status(201)
        .json(
          await platform.bootstrapTenantAdmin(
            res.locals.actor,
            req.params.id,
            checkLoginName(account.parse(req.body)),
          ),
        )
    }),
  )
  app.post(
    api + '/companies/:id/members',
    handle(async (req, res) => {
      const body = checkLoginName(account.extend({ roleId: z.string().min(1).max(90) }).parse(req.body))
      res.status(201).json(
        await members.mutate(res.locals.actor, 'member.create', {
          ...body,
          tenantId: req.params.id,
        }),
      )
    }),
  )
  app.post(
    api + '/companies/:id/members/:user/reset-password',
    handle(async (req, res) => {
      const { password } = memberPasswordReset.parse(req.body)
      res.json(
        await platform.resetMemberPassword(res.locals.actor, req.params.id, req.params.user,
          { ip: req.ip }, password || undefined),
      )
    }),
  )
  app.patch(
    api + '/companies/:id/members/:user',
    handle(async (req, res) => {
      const input = memberUpdate.parse(req.body)
      if ('email' in input) {
        checkLoginName(input)
        return res.json(await platform.changeMemberLoginEmail(
          res.locals.actor, req.params.id, req.params.user, input.email, { ip: req.ip },
        ))
      }
      const { status } = input
      if (res.locals.actor.id === req.params.user && status === 'suspended')
        throw bad(409, '不能停用当前账号')
      res.json(
        await members.mutate(res.locals.actor, 'member.update', {
          userId: req.params.user,
          tenantId: req.params.id,
          status,
        }),
      )
    }),
  )
  app.post(
    api + '/native-models/activate',
    handle(async (req, res) => {
      if (!isOwner(authorizeWorkspace(req)))
        throw bad(403, '请从本机 DSH 工作区启用原生模型')
      await nativeModels.bind(res.locals.actor, res.locals.digest)
      res.json({ ok: true })
    }),
  )
  app.use((req, res, next) => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      /^\/trade-admin\/api\/(?:companies\/[^/]+\/)?models(?:\/[^/]+)?$/.test(req.path)
    ) {
      res.once('finish', () => {
        if (res.statusCode < 300) {
          void nativeModels.refreshCatalog().catch((error) => {
            ctx.logger.warn('Company model catalog refresh failed: ' + (error.code || error.name))
          })
        }
      })
    }
    next()
  })
  const arkKeys = arkKeyRoutes(pool, encryptionKey)
  app.use(api + '/platform/ark-keys', arkKeys)
  app.use(api + '/companies/:company/ark-keys', arkKeys)
  app.use(api, modelRoutes(pool, encryptionKey))
  app.use(api + '/knowledge', knowledge.router)
  if (desktopSync) app.use(api + '/desktop-sync', desktopSyncRoutes(pool, encryptionKey, {binding:dashboardBinding,source:()=>ctx.get('tradeDashboardSource')}))
  function operations(res) {
    if (res.locals.actor.role === 'super_admin') throw bad(403, '请使用企业或员工账号访问经营看板')
    const service = ctx.get('tradeOperations')
    if (!service) throw bad(404, '经营看板插件未启用')
    return service
  }
  app.get(api + '/operations/plan', handle(async (req, res) => {
    res.json(operations(res).read(res.locals.actor, req.query.month))
  }))
  app.put(api + '/operations/plan', handle(async (req, res) => {
    res.json(operations(res).edit(res.locals.actor, req.body))
  }))
  app.get(api + '/operations/progress', handle(async (req, res) => {
    const service = operations(res)
    const actor = res.locals.actor
    const snapshot = await loadIamCapabilitySnapshot(pool, actor)
    res.json(await service.progress(req.query.month, operationsProgressAccess(dashboardBinding, actor, snapshot)))
  }))
  app.use(api + '/business', businessRoutes(pool, dashboard, {
    binding:dashboardBinding, acquisition:()=>ctx.get('tradeDashboardSource'), mail:()=>ctx.get('tradeDashboardMail'),
    complete:(actor,messages,signal)=>completeAssistantChat(pool,encryptionKey,actor,messages,signal),
    knowledge:()=>knowledge,
  }))
  app.use((_req, res) => res.sendStatus(404))
  app.use((err, _req, res, _next) => {
    if (err.name === 'ZodError')
      return res.status(400).json({ message: '请检查输入格式、长度和人数上限' })
    if (err.code === 'ER_DUP_ENTRY')
      return res.status(409).json({ message: '公司编码或登录账号已被使用' })
    if (!err.status || err.status >= 500)
      ctx.logger.warn('Company administration failed: ' + (err.code || err.name))
    res.status(err.status || 500).json({
      message:
        err.status && (err.status < 500 || err.status === 502)
          ? err.message
          : '后台暂时无法完成请求',
    })
  })
  ctx.effect(() =>
    ctx.on('webserver/request', async (req, res, next) => {
      const url = requestUrl(req)
      if (
        !['GET', 'HEAD'].includes(req.method) ||
        !['/', '/index.html'].includes(url.pathname) ||
        (url.pathname === '/' && (url.searchParams.has('token') ||
          (url.searchParams.getAll('login').length === 1 && url.searchParams.get('login') === 'qr')))
      )
        return next()
      const admission = authorizeWorkspace(req, url)
      if (!admission || (admission.kind === 'deny' && (admission.status !== 401 ||
          (url.pathname === '/' && url.searchParams.get('login') === 'owner')))) return next()
      res.setHeader('Cache-Control', 'no-store')
      const session = await readSession(req)
      if (session && admission.kind === 'allow') return next()
      const destination = session ? landingPage(session.actor.role) : isOwner(admission) ? ownerLoginPage : loginPage
      res.writeHead(302, { Location: destination }).end()
    }),
  )
  ctx.effect(() => () => pool.end())
  ctx.effect(() => ctx.llm.registerAdapter([nativeProvider], nativeModels))
  ctx.effect(() => ctx.provide('agentDefaultModel', {
    currentSelection: () => nativeModels.currentSelection(),
    // Session model selections stay in the Session. The company default is changed in administration.
    async saveSelection() {},
  }))
  ctx.on('llm/stream', (options, next) => {
    if (options.provider === nativeProvider) return next()
    return (async function* () {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { code: 'UNKNOWN_MODEL', message: '请选择公司分配或个人添加的模型' },
        },
      }
    })()
  })
  ctx.effect(() => () => nativeModels.clear())
  ctx.effect(() =>
    ctx.webServer.register({
      path: base,
      kind: 'prefix',
      auth: 'anonymous',
      handler: (req, res) => app(req, res),
    }),
  )
}
