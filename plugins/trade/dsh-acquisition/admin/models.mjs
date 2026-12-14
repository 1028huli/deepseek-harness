import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { randomUUID } from 'node:crypto'
import { seal, open } from './secret.mjs'
import { modelReply, nativeChat, providerTimeoutMs } from './model-protocol.mjs'
import {
  createProviderHttpClient,
  isForbiddenNetworkHostname,
  express,
  loadIamCapabilitySnapshot,
  z,
} from './runtime.mjs'

const bad = (status, message) => Object.assign(new Error(message), { status })
const route = (fn) => (req, res, next) => fn(req, res).catch(next)
const id = z.string().uuid()
const configuration = z
  .object({
    name: z.string().trim().min(1).max(100),
    baseUrl: z.string().trim().url().max(1000),
    model: z.string().trim().min(1).max(200),
    apiKey: z.string().trim().min(1).max(3000).optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
const chat = z
  .object({
    modelId: id,
    messages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().trim().min(1).max(12000),
          })
          .strict(),
      )
      .min(1)
      .max(24),
  })
  .strict()
const listFields = `m.id,m.name,m.base_url AS baseUrl,m.model,m.enabled,
  IF(m.owner_id='', 'company','personal') AS scope,
  (d.model_id IS NOT NULL AND m.enabled) AS isDefault`
const defaultJoin = 'LEFT JOIN trade_web_company_model_defaults d ON d.team_id=m.team_id AND d.model_id=m.id'
const accountDefaultJoin = 'LEFT JOIN trade_web_platform_model_defaults d ON d.owner_id=m.owner_id AND d.model_id=m.id'
const permission = 'platform.tenant.plan.manage'
const platform = (actor) => actor.role === 'super_admin'
// Platform-owned rows have an account owner and no tenant identifier.
const modelTeam = (actor) => platform(actor) ? '' : actor.teamId

/** Creates persistent, independently scoped company and personal model configurations. */
export async function ensureModelSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS trade_web_models (
    id CHAR(36) PRIMARY KEY, team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL DEFAULT '',
    name VARCHAR(100) NOT NULL, base_url VARCHAR(1000) NOT NULL, model VARCHAR(200) NOT NULL,
    encrypted_key TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE KEY model_name(team_id, owner_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_web_company_model_defaults (
    team_id VARCHAR(64) PRIMARY KEY,
    model_id CHAR(36) NOT NULL,
    FOREIGN KEY (model_id) REFERENCES trade_web_models(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_web_platform_model_defaults (
    owner_id VARCHAR(64) PRIMARY KEY,
    model_id CHAR(36) NOT NULL,
    FOREIGN KEY (model_id) REFERENCES trade_web_models(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
}

/** Reads the current enabled default assigned to a company. */
export async function findDefaultCompanyModel(db, teamId) {
  const [[row]] = await db.execute(
    `SELECT m.id FROM trade_web_company_model_defaults d
    JOIN trade_web_models m ON m.id=d.model_id AND m.team_id=d.team_id AND m.owner_id='' AND m.enabled=TRUE
    WHERE d.team_id=?`,
    [teamId],
  )
  return row?.id
}

/** Reads the current enabled default for the authenticated model account. */
export async function findDefaultAccountModel(db, actor) {
  if (!platform(actor)) return findDefaultCompanyModel(db, actor.teamId)
  const [[row]] = await db.execute(
    `SELECT m.id FROM trade_web_platform_model_defaults d
    JOIN trade_web_models m ON m.id=d.model_id AND m.owner_id=d.owner_id AND m.enabled=TRUE
    WHERE d.owner_id=? AND m.team_id=?`,
    [actor.id, modelTeam(actor)],
  )
  return row?.id
}

function endpoint(value) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    isForbiddenNetworkHostname(url.hostname)
  )
    throw bad(400, '请输入不带账号、查询参数或自定义端口的公网 HTTPS 地址')
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions'
  return url
}

/** Sends a bounded OpenAI-compatible request to the configured public endpoint. */
export async function requestModelResponse({ baseUrl, model, apiKey, body, signal }) {
  const target = endpoint(baseUrl)
  const http = createProviderHttpClient({
    allowedHosts: [target.hostname],
    allowedPaths: [target.pathname],
    allowedPathPrefixes: [],
    allowedMethods: ['POST'],
    maxRedirects: 0,
    timeoutMs: providerTimeoutMs,
    maxResponseBytes: 2 * 1024 * 1024,
  })
  let response
  try {
    response = await http.fetch(target.href, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey, ...attributionHeaders() },
      body: JSON.stringify({ ...body, model, stream: false }),
    })
  } catch (cause) {
    if (cause.code === 'PROVIDER_POLICY_BLOCKED')
      throw bad(400, 'API 地址没有通过公网检查，请核对地址')
    throw bad(502, '无法连接模型服务，请检查 API 地址和服务状态')
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw bad(422, '模型服务拒绝访问，请检查密钥和模型权限')
    if (response.status === 429) throw bad(429, '模型服务暂时限流或额度不足')
    throw bad(502, '模型服务返回错误，请检查模型 ID 和 API 地址')
  }
  try {
    return await response.json()
  } catch (error) {
    throw bad(502, '模型服务没有返回有效的 JSON')
  }
}

/** Returns the text reply for the browser workbench. */
export async function completePublicModel({ baseUrl, model, apiKey, messages, signal }) {
  const payload = await requestModelResponse({ baseUrl, model, apiKey, body: { messages }, signal })
  const result = z.object({choices:z.array(z.object({message:z.object({content:z.string().trim().min(1)})})).min(1)}).safeParse(payload)
  if (!result.success) throw bad(502,'模型服务未返回可显示的文本')
  return {text:result.data.choices[0].message.content}
}

async function manageCompany(pool, actor, teamId) {
  if (actor.role !== 'super_admin') throw bad(403, '仅平台管理员可以配置公司模型')
  const snapshot = await loadIamCapabilitySnapshot(pool, actor)
  if (!snapshot.permissions[permission]?.length)
    throw bad(403, '当前平台账号没有配置公司模型的权限')
  const [[team]] = await pool.execute('SELECT id FROM tenants WHERE id=?', [teamId])
  if (!team) throw bad(404, '公司不存在')
}

function requireModelAccount(req, actor) {
  const expected = req.get('x-trade-model-owner')
  if (expected !== undefined && expected !== actor.id)
    throw bad(409, '登录账号已切换，请重新打开模型设置')
}

function publicModel(row) {
  return { ...row, enabled: Boolean(row.enabled), isDefault: Boolean(row.isDefault) }
}

/** Lists the caller's provider metadata without loading any API keys. */
export async function listAccountModels(db, actor, enabledOnly = false) {
  const isPlatform = platform(actor)
  const [rows] = await db.execute(
    `SELECT ${listFields} FROM trade_web_models m ${isPlatform ? accountDefaultJoin : defaultJoin}
    WHERE m.team_id=? AND (m.owner_id=? OR (? AND m.owner_id='' AND m.enabled=TRUE))
      AND (? OR m.enabled=TRUE)
    ORDER BY isDefault DESC,m.owner_id,m.name`,
    [modelTeam(actor), actor.id, !isPlatform, !enabledOnly],
  )
  return rows.map(publicModel)
}

async function save(pool, key, teamId, ownerId, recordId, input) {
  endpoint(input.baseUrl)
  const modelId = recordId || randomUUID()
  const scope = { id: modelId, teamId, ownerId }
  if (!recordId) {
    if (!input.apiKey) throw bad(400, '请输入 API 密钥')
    await pool.execute(
      `INSERT INTO trade_web_models
      (id,team_id,owner_id,name,base_url,model,enabled,encrypted_key) VALUES (?,?,?,?,?,?,?,?)`,
      [
        modelId,
        teamId,
        ownerId,
        input.name,
        input.baseUrl,
        input.model,
        input.enabled,
        seal(key, scope, input.apiKey),
      ],
    )
    return { id: modelId }
  }
  const sealed = input.apiKey ? seal(key, scope, input.apiKey) : null
  const [result] = await pool.execute(
    `UPDATE trade_web_models SET name=?,base_url=?,model=?,enabled=?,
    encrypted_key=COALESCE(?,encrypted_key) WHERE id=? AND team_id=? AND owner_id=? AND (? IS NOT NULL OR base_url=?)`,
    [
      input.name,
      input.baseUrl,
      input.model,
      input.enabled,
      sealed,
      modelId,
      teamId,
      ownerId,
      sealed,
      input.baseUrl,
    ],
  )
  if (result.affectedRows === 0) {
    const [[existing]] = await pool.execute(
      'SELECT id FROM trade_web_models WHERE id=? AND team_id=? AND owner_id=?',
      [modelId, teamId, ownerId],
    )
    if (!existing) throw bad(404, '模型不存在')
    throw bad(409, '更换 API 地址时请同时填写 API 密钥')
  }
  return { id: modelId }
}

async function remove(pool, teamId, ownerId, modelId) {
  const [result] = await pool.execute(
    'DELETE FROM trade_web_models WHERE id=? AND team_id=? AND owner_id=?',
    [modelId, teamId, ownerId],
  )
  if (result.affectedRows === 0) throw bad(404, '模型不存在')
  return { ok: true }
}

/** Resolves credentials for an enabled, account-scoped model request. */
export async function resolveAllowedModel(pool, key, actor, modelId) {
  const [[model]] = await pool.execute(`SELECT id,team_id AS teamId,owner_id AS ownerId,base_url AS baseUrl,model,
      encrypted_key AS encryptedKey FROM trade_web_models
      WHERE id=? AND team_id=? AND (owner_id=? OR (? AND owner_id='')) AND enabled=TRUE`,
      [modelId, modelTeam(actor), actor.id, !platform(actor)])
  if (!model) return undefined
  return {baseUrl:model.baseUrl, model:model.model, apiKey:open(key,model)}
}

/** Completes assistant chat with an enabled model visible to this business account. */
export async function completeAssistantChat(pool,key,actor,messages,signal) {
  const modelId = await findDefaultCompanyModel(pool,actor.teamId) || (await listAccountModels(pool,actor,true))[0]?.id
  if (!modelId || signal.aborted) return
  const model = await resolveAllowedModel(pool,key,actor,modelId)
  if (!model) return
  return (await completePublicModel({...model,messages,signal})).text
}

/** Installs the authenticated model configuration and chat endpoints. */
export function modelRoutes(pool, key) {
  const router = express.Router()
  router.get(
    '/companies/:id/models',
    route(async (req, res) => {
      await manageCompany(pool, res.locals.actor, req.params.id)
      const [rows] = await pool.execute(
        `SELECT ${listFields} FROM trade_web_models m ${defaultJoin}
        WHERE m.team_id=? AND m.owner_id='' ORDER BY isDefault DESC,m.name`,
        [req.params.id],
      )
      res.json({ rows: rows.map(publicModel) })
    }),
  )
  router.post(
    '/companies/:id/models',
    route(async (req, res) => {
      await manageCompany(pool, res.locals.actor, req.params.id)
      requireModelAccount(req, res.locals.actor)
      res
        .status(201)
        .json(await save(pool, key, req.params.id, '', null, configuration.parse(req.body)))
    }),
  )
  router.put(
    '/companies/:id/models/default',
    route(async (req, res) => {
      const teamId = req.params.id
      await manageCompany(pool, res.locals.actor, teamId)
      requireModelAccount(req, res.locals.actor)
      const { modelId } = z.object({ modelId: id }).strict().parse(req.body)
      const [result] = await pool.execute(
        `INSERT INTO trade_web_company_model_defaults (team_id,model_id)
        SELECT m.team_id,m.id FROM trade_web_models m
        WHERE m.id=? AND m.team_id=? AND m.owner_id='' AND m.enabled=TRUE
        ON DUPLICATE KEY UPDATE model_id=m.id`,
        [modelId, teamId],
      )
      if (result.affectedRows === 0 && await findDefaultCompanyModel(pool, teamId) !== modelId)
        throw bad(404, '请选择本公司已启用的公司模型')
      res.json({ modelId })
    }),
  )
  router.patch(
    '/companies/:id/models/:model',
    route(async (req, res) => {
      await manageCompany(pool, res.locals.actor, req.params.id)
      requireModelAccount(req, res.locals.actor)
      res.json(
        await save(
          pool,
          key,
          req.params.id,
          '',
          id.parse(req.params.model),
          configuration.parse(req.body),
        ),
      )
    }),
  )
  router.delete(
    '/companies/:id/models/:model',
    route(async (req, res) => {
      await manageCompany(pool, res.locals.actor, req.params.id)
      requireModelAccount(req, res.locals.actor)
      res.json(await remove(pool, req.params.id, '', id.parse(req.params.model)))
    }),
  )
  router.get(
    '/models',
    route(async (_req, res) => {
      const actor = res.locals.actor
      res.json({ owner: actor.id, platform: platform(actor), rows: await listAccountModels(pool, actor) })
    }),
  )
  router.post(
    '/models',
    route(async (req, res) => {
      const actor = res.locals.actor
      requireModelAccount(req, actor)
      res
        .status(201)
        .json(await save(pool, key, modelTeam(actor), actor.id, null, configuration.parse(req.body)))
    }),
  )
  router.put(
    '/models/default',
    route(async (req, res) => {
      const actor = res.locals.actor
      if (!platform(actor)) throw bad(403, '此接口仅用于平台账号自己的默认模型')
      requireModelAccount(req, actor)
      const { modelId } = z.object({ modelId: id }).strict().parse(req.body)
      const [result] = await pool.execute(
        `INSERT INTO trade_web_platform_model_defaults (owner_id,model_id)
        SELECT m.owner_id,m.id FROM trade_web_models m
        WHERE m.id=? AND m.team_id=? AND m.owner_id=? AND m.enabled=TRUE
        ON DUPLICATE KEY UPDATE model_id=m.id`,
        [modelId, modelTeam(actor), actor.id],
      )
      if (result.affectedRows === 0 && await findDefaultAccountModel(pool, actor) !== modelId)
        throw bad(404, '请选择自己已启用的模型')
      res.json({ modelId })
    }),
  )
  router.patch(
    '/models/:model',
    route(async (req, res) => {
      const actor = res.locals.actor
      requireModelAccount(req, actor)
      res.json(
        await save(
          pool,
          key,
          modelTeam(actor),
          actor.id,
          id.parse(req.params.model),
          configuration.parse(req.body),
        ),
      )
    }),
  )
  router.delete(
    '/models/:model',
    route(async (req, res) => {
      const actor = res.locals.actor
      requireModelAccount(req, actor)
      res.json(await remove(pool, modelTeam(actor), actor.id, id.parse(req.params.model)))
    }),
  )
  router.post(
    '/model-chat',
    route(async (req, res) => {
      const actor = res.locals.actor
      const input = z.union([chat, nativeChat]).parse(req.body)
      requireModelAccount(req, actor)
      const model = await resolveAllowedModel(pool,key,actor,input.modelId)
      if (!model) throw bad(404, '模型未分配给当前账号，或已停用')
      const abort = new AbortController()
      res.once('close', () => abort.abort())
      if ('request' in input) {
        const payload = await requestModelResponse({ ...model, body: input.request, signal: abort.signal })
        const parsed = modelReply.safeParse(payload)
        if (!parsed.success) throw bad(502, '模型服务返回的格式不支持会话回复')
        return res.json(parsed.data)
      }
      res.json(
        await completePublicModel({
          ...model,
          messages: input.messages,
          signal: abort.signal,
        }),
      )
    }),
  )
  return router
}
