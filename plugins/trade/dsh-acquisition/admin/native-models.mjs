/** Routes native conversations through the signed-in employee's allowed providers. */
import { createHmac, randomBytes } from 'node:crypto'
import { LlmAdapter, LlmError, projectToolUpdates, ToolCallId } from '@deepseek-ai/dsh-llm'
import { findDefaultAccountModel, listAccountModels, requestModelResponse, resolveAllowedModel } from './models.mjs'
import { activeTradeAccount, z } from './runtime.mjs'

/** Native provider route for company and personal model configurations. */
export const provider = 'trade-managed'

const modelId = z.string().uuid()
const unselected = 'select-model'
const reply = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({
        id: z.string().min(1),
        function: z.object({ name: z.string().min(1), arguments: z.string() }),
      })).optional(),
    }),
  })).min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative().optional(),
  }).nullish(),
})

function wireRequest(options) {
  const projected = projectToolUpdates(options.messages, options.tools, undefined, options.toolHistory)
  const messages = options.system ? [{ role: 'system', content: options.system }] : []
  for (const message of projected.messages) {
    const blocks = message.content
    if (blocks.some((block) => block.type === 'image' && !block.offloaded))
      throw new LlmError('该模型接入支持文本和工具调用。图片请先转为文字。', 'UNSUPPORTED_CONTENT')
    const text = blocks.map((block) => {
      if (block.type === 'text') return block.text
      if (block.type === 'image' && block.offloaded) return '[图片已转为附件引用]'
      return ''
    }).join('')
    if (message.role === 'assistant') {
      const toolCalls = blocks.filter((block) => block.type === 'tool-call').map((block) => ({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: block.arguments },
      }))
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      })
    } else if (message.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: message.source.callId, content: text })
    } else if (message.role === 'system' || message.role === 'user') {
      messages.push({ role: message.role, content: text })
    }
  }
  return {
    messages,
    ...(projected.tools?.length ? { tools: projected.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })) } : {}),
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.stop?.length ? { stop: options.stop } : {}),
  }
}

/** Catalog and call authorization for the current native owner browser's company session. */
export class TradeNativeModels extends LlmAdapter {
  #binding
  #refresh = 0

  constructor(pool, key, changed) {
    super()
    this.pool = pool
    this.key = key
    this.changed = changed
  }

  /**
   * Replaces the local owner profile's active trade account session.
   * @param actor - employee authenticated by the administration service, or the platform administrator.
   * @param digest - digest of the validated administration session cookie.
   */
  async bind(actor, digest) {
    const previous = this.#binding
    if (!previous?.digest.equals(digest) || previous.actor.role !== actor.role || previous.actor.teamId !== actor.teamId) {
      this.#binding?.abort.abort()
      const scope = createHmac('sha256', this.key)
        .update(JSON.stringify([actor.role === 'super_admin' ? 'platform-model' : 'native-model', actor.teamId, actor.id]))
        .digest('base64url')
      this.#binding = { actor, digest, scope, arkGrants: new Map(), abort: new AbortController() }
    }
    await this.refreshCatalog()
  }

  /** Reloads the active company's default before notifying open model selectors. */
  async refreshCatalog() {
    const binding = this.#binding
    if (!binding) return
    const refresh = ++this.#refresh
    let defaultId
    try {
      defaultId = await findDefaultAccountModel(this.pool, binding.actor)
    } finally {
      if (this.#binding === binding && this.#refresh === refresh) {
        binding.defaultId = defaultId
        this.changed()
      }
    }
  }

  /** @returns the signed-in account's default for a new native conversation, or the unselected route. */
  currentSelection() {
    const binding = this.#binding
    return {
      provider,
      model: binding?.defaultId ? `${binding.scope}:${binding.defaultId}` : unselected,
    }
  }

  /**
   * Clears matching model access and cancels its pending requests.
   * @param digest - session to end, or omit to end the current binding.
   */
  clear(digest) {
    if (!this.#binding || (digest && !this.#binding.digest.equals(digest))) return
    this.#binding.abort.abort()
    this.#binding = undefined
    this.changed()
  }

  providerInfo() {
    return { id: provider, name: '公司与个人模型' }
  }

  async #authenticated(binding) {
    if (!binding || binding.abort.signal.aborted) return false
    const [[user]] = await this.pool.execute(
      `SELECT u.id FROM trade_web_sessions s
      JOIN users u ON u.id=s.user_id AND u.auth_version=s.auth_version
      WHERE s.digest=? AND u.id=? AND u.team_id=? AND u.role=? AND s.expires_at>UTC_TIMESTAMP()
        AND ${activeTradeAccount}`,
      [binding.digest, binding.actor.id, binding.actor.teamId, binding.actor.role],
    )
    return Boolean(user) && !binding.abort.signal.aborted
  }

  /** Supplies a local relay grant only after this account has made a model request in that Session. */
  arkGrant(sessionId) {
    const grant = this.#binding?.arkGrants.get(sessionId)
    if (grant) return { token: grant, account: this.#binding.scope }
  }

  /** Rechecks account, membership and session lifetime for each local skill request. */
  async authorizeArk(grant) {
    const binding = this.#binding
    if (!binding || !grant || !Array.from(binding.arkGrants.values()).includes(grant)) return undefined
    if (!(await this.#authenticated(binding))) return undefined
    return { actor: binding.actor, signal: binding.abort.signal }
  }

  async listModels() {
    const binding = this.#binding
    if (!(await this.#authenticated(binding))) return []
    const rows = await listAccountModels(this.pool, binding.actor, true)
    if (binding.abort.signal.aborted) return []
    return rows.map((row) => ({
      provider,
      id: `${binding.scope}:${row.id}`,
      name: row.name,
      description: row.scope === 'personal' ? '个人提供' : '公司分配',
      inputModalities: ['text'],
      badge: {
        text: row.scope === 'personal'
          ? row.isDefault ? { en: 'My default', zh: '我的默认' } : { en: 'Personal', zh: '个人' }
          : row.isDefault ? { en: 'Company default', zh: '公司默认' } : { en: 'Company', zh: '公司' },
        tone: 'neutral',
      },
    }))
  }

  async *stream(options) {
    const binding = this.#binding
    if (!(await this.#authenticated(binding)))
      throw new LlmError('请先登录公司账号，再选择可用的模型', 'MISSING_CREDENTIAL')
    const prefix = `${binding.scope}:`
    const id = modelId.safeParse(options.model.slice(prefix.length))
    if (!options.model.startsWith(prefix) || !id.success)
      throw new LlmError('请选择当前账号可用的公司或个人模型', 'UNKNOWN_MODEL')
    const config = await resolveAllowedModel(this.pool, this.key, binding.actor, id.data)
    if (!config) throw new LlmError('模型已停用或取消授权，请重新选择', 'UNKNOWN_MODEL')
    const signal = options.signal
      ? AbortSignal.any([binding.abort.signal, options.signal])
      : binding.abort.signal
    signal.throwIfAborted()
    const body = wireRequest(options)
    let payload
    try {
      payload = await requestModelResponse({ ...config, body, signal })
    } catch (error) {
      signal.throwIfAborted()
      if (error.status === 422) throw new LlmError(error.message, 'INVALID_CREDENTIAL')
      if (error.status === 429) throw new LlmError(error.message, 'RATE_LIMIT')
      throw new LlmError(error.message, 'SERVER')
    }
    signal.throwIfAborted()
    const parsed = reply.safeParse(payload)
    if (!parsed.success)
      throw new LlmError('模型服务返回的格式不支持会话回复', 'MALFORMED_RESPONSE')
    if (options.sessionId && !options.purpose && !binding.arkGrants.has(options.sessionId))
      binding.arkGrants.set(options.sessionId, randomBytes(32).toString('hex'))
    const choice = parsed.data.choices[0]
    const blocks = []
    if (choice.message.content) blocks.push({ type: 'text', text: choice.message.content })
    for (const call of choice.message.tool_calls || []) {
      blocks.push({
        type: 'tool-call',
        id: ToolCallId(call.id),
        name: call.function.name,
        arguments: call.function.arguments,
      })
    }
    for (const [index, block] of blocks.entries()) {
      yield { type: 'block-start', index, blockType: block.type }
      if (block.type === 'text') yield { type: 'text-delta', index, text: block.text }
      if (block.type === 'tool-call') {
        yield { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }
      }
      yield { type: 'block-end', index, block }
    }
    if (parsed.data.usage) {
      const { prompt_tokens, completion_tokens, total_tokens } = parsed.data.usage
      yield {
        type: 'usage',
        usage: { inputTokens: prompt_tokens, outputTokens: completion_tokens, totalTokens: total_tokens },
      }
    }
    const kind = choice.message.tool_calls?.length ? 'tool-calls' : choice.finish_reason === 'length' ? 'max-tokens' : 'stop'
    yield { type: 'finish', reason: { kind } }
  }
}
