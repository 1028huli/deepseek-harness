/** Trade Web chat uses the company session. API keys remain on the company server. */
import { createHash } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { desktopApi, desktopApiTimeoutMs, desktopSession } from '../desktop-settings.mjs'
import { z } from './http-dependencies.mjs'
import { ManagedModels } from './managed-models.mjs'
import { providerTimeoutMs } from './model-protocol.mjs'

const catalog = z.object({
  owner: z.string().min(1),
  platform: z.literal(false),
  rows: z.array(z.object({
    id: z.string().uuid(),
    scope: z.enum(['company', 'personal']),
    name: z.string().min(1),
    model: z.string().min(1),
    enabled: z.boolean(),
    isDefault: z.boolean(),
  })),
})
const digest = value => createHash('sha256').update(value).digest()

/** The bound employee owns the local conversations. Platform management has no workspace access. */
export class DesktopModels extends ManagedModels {
  #settings

  constructor(settings, changed, config) {
    super(changed, config)
    this.#settings = settings
  }

  /**
   * Replace local access on sign-in, credential rotation or sign-out.
   * @param session - current desktop credential or an empty sign-out record.
   */
  bind(session) {
    const actor = session?.actor
    if (!actor?.id || !actor.teamId || actor.role === 'super_admin' || !session.token || session.expiresAt <= Date.now()) {
      this.clear()
      return
    }
    this.binding?.abort.abort()
    const scope = digest(JSON.stringify([this.#settings.server, actor.teamId, actor.id])).toString('base64url')
    const abort = new AbortController()
    const binding = { actor, scope, digest: digest(session.token), abort }
    this.binding = binding
    const timer = setTimeout(() => this.clear(binding.digest), session.expiresAt - Date.now()).unref()
    abort.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    this.changed()
  }

  /** Invalidate outstanding catalog reads without canceling a conversation. */
  refreshCatalog() {
    if (!this.binding) return
    this.binding.pending = undefined
    this.changed()
  }

  #session(binding) {
    if (!binding || binding.abort.signal.aborted) return
    const session = desktopSession(this.#settings.home)
    if (session && binding.digest.equals(digest(session.token)) && session.actor.id === binding.actor.id
        && session.actor.teamId === binding.actor.teamId && session.actor.role === binding.actor.role) return session
  }

  authenticated(binding) {
    return Boolean(this.#session(binding))
  }

  async #api(binding, path, signal, body) {
    const session = this.#session(binding)
    if (!session) throw new LlmError('公司登录已失效，请重新登录', 'MISSING_CREDENTIAL')
    try {
      const { json } = await desktopApi(this.#settings, path, {
        token: session.token, modelOwner: binding.actor.id, signal, body,
        timeoutMs: body ? providerTimeoutMs + desktopApiTimeoutMs : desktopApiTimeoutMs,
      })
      signal.throwIfAborted()
      if (!this.#session(binding)) throw new LlmError('公司账号已切换，请重新选择模型', 'MISSING_CREDENTIAL')
      return json
    } catch (cause) {
      signal.throwIfAborted()
      if (cause instanceof LlmError) throw cause
      const details = { cause, status: cause.status }
      switch (cause.status) {
        case 401:
          this.clear(binding.digest)
          throw new LlmError('公司登录已失效，请重新登录', 'MISSING_CREDENTIAL', details)
        case 403:
        case 409:
          throw new LlmError('当前账号无权使用该模型，请重新登录并选择模型', 'AUTH', details)
        case 404:
          if (body) this.refreshCatalog()
          throw new LlmError('公司模型不可用，请检查模型设置并重新选择', 'UNKNOWN_MODEL', details)
        case 400:
          throw new LlmError('公司服务器不接受此对话格式，请检查企业服务版本', 'INVALID_REQUEST', details)
        case 413:
          throw new LlmError('对话超过公司接口的大小限制，请精简内容或新建对话', 'CONTEXT_WINDOW_EXCEEDED', details)
        case 422:
          throw new LlmError('模型服务拒绝访问，请检查模型密钥和权限', 'INVALID_CREDENTIAL', details)
        case 429:
          throw new LlmError('模型服务暂时限流或额度不足', 'RATE_LIMIT', details)
        default:
          if (cause.name === 'TimeoutError')
            throw new LlmError('公司模型请求超时，请检查服务状态', 'TIMEOUT', details)
          throw new LlmError(body ? '公司模型请求失败，请检查模型配置和服务状态' : '无法读取模型列表，请检查公司服务并刷新',
            'SERVER', details)
      }
    }
  }

  async rows(binding) {
    const pending = binding.pending ??= this.#api(binding, 'models', binding.abort.signal)
    try {
      const result = catalog.safeParse(await pending)
      if (!result.success || result.data.owner !== binding.actor.id)
        throw new LlmError('模型列表与当前公司账号不匹配，请重新登录', 'INVALID_CATALOG')
      const rows = result.data.rows.filter(row => row.enabled)
      const company = rows.filter(row => row.scope === 'company')
      const defaultId = company.find(row => row.isDefault)?.id ?? (company.length === 1 ? company[0].id : undefined)
      if (pending === binding.pending && binding.defaultId !== defaultId) {
        binding.defaultId = defaultId
        this.changed()
      }
      return rows
    } finally {
      if (pending === binding.pending) binding.pending = undefined
    }
  }

  request(binding, modelId, request, signal) {
    return this.#api(binding, 'model-chat', signal, { modelId, request })
  }
}
