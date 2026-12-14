/** Routes native conversations through the signed-in employee's allowed providers. */
import { createHmac, randomBytes } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { ManagedModels } from './managed-models.mjs'
import { findDefaultAccountModel, listAccountModels, requestModelResponse, resolveAllowedModel } from './models.mjs'
import { activeTradeAccount } from './runtime.mjs'

export { provider } from './managed-models.mjs'

/** Catalog and call authorization for the current native owner browser's company session. */
export class TradeNativeModels extends ManagedModels {
  #refresh = 0

  constructor(pool, key, changed, config) {
    super(changed, config)
    this.pool = pool
    this.key = key
  }

  /**
   * Replaces the local owner profile's active trade account session.
   * @param actor - employee authenticated by the administration service, or the platform administrator.
   * @param digest - digest of the validated administration session cookie.
   */
  async bind(actor, digest) {
    const previous = this.binding
    if (!previous?.digest.equals(digest) || previous.actor.role !== actor.role || previous.actor.teamId !== actor.teamId) {
      this.binding?.abort.abort()
      const scope = createHmac('sha256', this.key)
        .update(JSON.stringify([actor.role === 'super_admin' ? 'platform-model' : 'native-model', actor.teamId, actor.id]))
        .digest('base64url')
      this.binding = { actor, digest, scope, arkGrants: new Map(), abort: new AbortController() }
    }
    await this.refreshCatalog()
  }

  /** Reloads the active company's default before notifying open model selectors. */
  async refreshCatalog() {
    const binding = this.binding
    if (!binding) return
    const refresh = ++this.#refresh
    let defaultId
    try {
      defaultId = await findDefaultAccountModel(this.pool, binding.actor)
    } finally {
      if (this.binding === binding && this.#refresh === refresh) {
        binding.defaultId = defaultId
        this.changed()
      }
    }
  }

  async authenticated(binding) {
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
    const grant = this.binding?.arkGrants.get(sessionId)
    if (grant) return { token: grant, account: this.binding.scope }
  }

  /** Rechecks account, membership and session lifetime for each local skill request. */
  async authorizeArk(grant) {
    const binding = this.binding
    if (!binding || !grant || !Array.from(binding.arkGrants.values()).includes(grant)) return undefined
    if (!(await this.authenticated(binding))) return undefined
    return { actor: binding.actor, signal: binding.abort.signal }
  }

  grantSkills(binding, sessionId) {
    if (!binding.arkGrants.has(sessionId)) binding.arkGrants.set(sessionId, randomBytes(32).toString('hex'))
  }

  rows(binding) {
    return listAccountModels(this.pool, binding.actor, true)
  }

  async request(binding, id, body, signal) {
    const config = await resolveAllowedModel(this.pool, this.key, binding.actor, id)
    if (!config) throw new LlmError('模型已停用或取消授权，请重新选择', 'UNKNOWN_MODEL')
    signal.throwIfAborted()
    try {
      return await requestModelResponse({ ...config, body, signal })
    } catch (error) {
      signal.throwIfAborted()
      if (error.status === 422) throw new LlmError(error.message, 'INVALID_CREDENTIAL', { cause: error })
      if (error.status === 429) throw new LlmError(error.message, 'RATE_LIMIT', { cause: error })
      throw new LlmError(error.message, 'SERVER', { cause: error })
    }
  }
}
