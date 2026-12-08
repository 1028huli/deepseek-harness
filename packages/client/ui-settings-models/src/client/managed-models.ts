/** Account-scoped model settings supplied by a managed deployment. */
import type {} from '@deepseek-ai/cordis'

/** Fields supported by the managed OpenAI-compatible gateway. */
export interface ManagedModelDraft {
  name: string
  baseUrl: string
  model: string
  enabled: boolean
  apiKey?: string
}

/** A managed model with its list and editing permissions, excluding the saved key. */
export interface ManagedModel extends Omit<ManagedModelDraft, 'apiKey'> {
  id: string
  scope: 'company' | 'personal'
  isDefault: boolean
}

/** Account and optional company captured when an editor opens. */
export interface ManagedModelTarget {
  owner: string
  company?: string
}

/** Current signed-in account and only the rows it may see. */
export type ManagedModelView =
  | { kind: 'signed-out' }
  | { kind: 'administrator'; owner: string; companies: readonly { id: string; name: string }[]; company: string; rows: readonly ManagedModel[] }
  | { kind: 'ready'; owner: string; rows: readonly ManagedModel[] }

/** Operations used in place of profile settings and local credentials for managed deployments. */
export interface ManagedModelSettings {
  /**
   * Look up localized text for the managed model editor.
   * @param key - editor label to display.
   * @returns The localized label.
   */
  label(key: 'intro' | 'signedOut' | 'administrator' | 'company' | 'default' | 'personal' | 'enabled' | 'disabled'
    | 'myModels' | 'modelScope' | 'addCompanyModel' | 'setCompanyDefault' | 'myDefault' | 'setMyDefault'): string
  /**
   * Load the models visible to the signed-in account.
   * @param signal - lifetime of the loading view.
   * @param company - company selected by a platform administrator.
   * @returns The account and its visible models.
   */
  read(signal: AbortSignal, company: string): Promise<ManagedModelView>
  /**
   * Observe changes to the signed-in account.
   * @param listener - called when the account changes.
   * @returns A callback that removes the listener.
   */
  subscribe(listener: () => void): () => void
  /**
   * Create or update a model for the selected account or company.
   * @param target - account or company captured when the editor opened.
   * @param id - existing model ID, or undefined to create a model.
   * @param draft - model configuration to save.
   */
  save(target: ManagedModelTarget, id: string | undefined, draft: ManagedModelDraft): Promise<void>
  /**
   * Remove a model from the selected account or company.
   * @param target - account or company that owns the model.
   * @param id - model to remove.
   */
  remove(target: ManagedModelTarget, id: string): Promise<void>
  /**
   * Choose the default model for the selected account or company.
   * @param target - account or company whose default changes.
   * @param id - enabled model to use by default.
   */
  setDefault(target: ManagedModelTarget, id: string): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed deployment's Models section data source. */
    managedModelSettings: ManagedModelSettings
  }
}
