/** Shared model directory and chat serialization for both Trade Web deployments. */
import { LlmAdapter, LlmError, projectToolUpdates, ToolCallId } from '@deepseek-ai/dsh-llm'
import { z } from './http-dependencies.mjs'
import { modelReply } from './model-protocol.mjs'

/** Native provider route for company and personal model configurations. */
export const provider = 'trade-managed'

const modelId = z.string().uuid()
const unselected = 'select-model'
const modelConfig = z.object({ contextWindow: z.number().int().positive().default(131_072) })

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

/** Account-scoped model routes. Each deployment authenticates reads and dispatches separately. */
export class ManagedModels extends LlmAdapter {
  constructor(changed, config = {}) {
    super()
    this.changed = changed
    this.contextWindow = modelConfig.parse(config).contextWindow
  }

  /** @returns the signed-in account's default for a new native conversation, or the unselected route. */
  currentSelection() {
    const binding = this.binding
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
    if (!this.binding || (digest && !this.binding.digest.equals(digest))) return
    this.binding.abort.abort()
    this.binding = undefined
    this.changed()
  }

  providerInfo() {
    return { id: provider, name: '公司与个人模型' }
  }

  /** Model switches measure retained history against the target before its first request. */
  async resolveModel(route, id) {
    return { provider: route, id, name: id, inputModalities: ['text'], context: { contextWindow: this.contextWindow } }
  }

  async listModels() {
    const binding = this.binding
    if (!(await this.authenticated(binding))) return []
    const rows = await this.rows(binding)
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
    const binding = this.binding
    if (!(await this.authenticated(binding)))
      throw new LlmError('请先登录公司账号，再选择可用的模型', 'MISSING_CREDENTIAL')
    const prefix = `${binding.scope}:`
    const id = modelId.safeParse(options.model.slice(prefix.length))
    if (!options.model.startsWith(prefix) || !id.success)
      throw new LlmError('请选择当前账号可用的公司或个人模型', 'UNKNOWN_MODEL')
    const signal = options.signal
      ? AbortSignal.any([binding.abort.signal, options.signal])
      : binding.abort.signal
    signal.throwIfAborted()
    const payload = await this.request(binding, id.data, wireRequest(options), signal)
    signal.throwIfAborted()
    const parsed = modelReply.safeParse(payload)
    if (!parsed.success)
      throw new LlmError('模型服务返回的格式不支持会话回复', 'MALFORMED_RESPONSE')
    if (options.sessionId && !options.purpose) this.grantSkills?.(binding, options.sessionId)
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

/**
 * Install the managed provider and keep manual changes scoped to the selected Session.
 * @param ctx - Web host context.
 * @param nativeModels - adapter for the configured deployment.
 */
export function registerManagedModels(ctx, nativeModels) {
  ctx.effect(() => ctx.llm.registerAdapter([provider], nativeModels))
  ctx.effect(() => ctx.provide('agentDefaultModel', {
    currentSelection: () => nativeModels.currentSelection(),
    // Session model selections stay in the Session. The company default is changed in administration.
    async saveSelection() {},
  }))
  ctx.on('llm/stream', (options, next) => {
    if (options.provider === provider) return next()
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
}
