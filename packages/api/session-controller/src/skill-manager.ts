/** Owner inventory across registered projects and presets, with local installation commands. */
import type { Context } from '@deepseek-ai/cordis'
import { SkillError } from '@deepseek-ai/dsh-skill'
import { installSkillDirectory, localSkillRoots, removableSkillEntry, removeLocalSkill } from '@deepseek-ai/dsh-skill-filesystem'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { InstalledSkill, SkillUploadFile } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    skillManager: SkillManager
  }
}

function installError(error: unknown): never {
  if (error instanceof SkillError && error.code === 'SKILL_INSTALL_CONFLICT') {
    throw new RemoteError('skill-manager/conflict', error.message, {})
  }
  if (error instanceof SkillError && error.code === 'SKILL_INVALID_DEFINITION') {
    throw new RemoteError('skill-manager/invalid', error.message, {})
  }
  throw error
}

function translations(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || !value || Array.isArray(value)) return undefined
  const entries = Object.entries(value).flatMap(([locale, text]): [string, string][] =>
    /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale) && typeof text === 'string' && text.trim()
      ? [[locale.toLowerCase(), text.trim()]] : [])
  return entries.length ? Object.fromEntries(entries) : undefined
}

function displayText(value: unknown): Pick<InstalledSkill, 'titles' | 'descriptions'> {
  if (!value || typeof value !== 'object') return {}
  const titles = translations('title' in value ? value.title : undefined)
  const descriptions = translations('description' in value ? value.description : undefined)
  return { ...titles && { titles }, ...descriptions && { descriptions } }
}

/** Global management commands available to the host owner. */
export class SkillManager extends TypertRemoteService {
  static inject = ['skills', 'workspaceRegistry', 'workingDirectory', 'typert']

  constructor(ctx: Context) { super(ctx, 'skillManager') }

  private directories(): string[] {
    return [...new Set([this.ctx.workingDirectory.defaultDirectory, ...this.ctx.workspaceRegistry.list().map(w => w.path)])]
  }

  /**
   * Read project, user and plugin installations before same-name precedence is applied.
   * @param signal - cancels discovery when the page closes.
   * @returns installations and whether all configured providers were readable.
   */
  @Remote
  async list(signal: AbortSignal): Promise<{ skills: InstalledSkill[]; complete: boolean }> {
    const directories = this.directories()
    const roots = await localSkillRoots(directories)
    const rows = new Map<string, InstalledSkill>()
    const presets = this.ctx.get('agentPresets')
    const definitions = await presets?.list() ?? []
    let complete = definitions.every(p => !p.broken)
    const ids: (string | undefined)[] = definitions.filter(p => !p.broken).map(p => p.id)
    if (!ids.length) ids.push(undefined)
    for (const id of ids) {
      await using lease = id === undefined ? undefined : await presets?.acquireScope(id)
      for (const cwd of directories) {
        const catalog = await this.ctx.skills.inventory({ cwd, scope: lease?.key, signal })
        if (!catalog.complete) complete = false
        for (const { name, path, description, source, provider, metadata } of catalog.skills) {
          const key = JSON.stringify([source, provider, path, name])
          if (rows.has(key)) continue
          const removable = path !== undefined && await removableSkillEntry(path, roots, source) !== undefined
          rows.set(key, {
            name, source, provider, description, ...displayText(metadata?.display), ...(path === undefined ? {} : { path }), removable,
          })
        }
      }
    }
    return { skills: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)), complete }
  }

  /**
   * Install uploaded files as one user skill, preserving relative assets.
   * @param files - instruction document and optional bundle assets.
   * @returns the installed name.
   */
  @Remote
  async installSkill(files: SkillUploadFile[]): Promise<string> {
    const name = await installSkillDirectory(this.ctx, files).catch(installError)
    this.ctx.emit('skill-manager/changed')
    return name
  }

  /**
   * Remove a local copy after confirming that its name and location still match.
   * @param request - selected installation from the owner's catalog.
   */
  @Remote
  async uninstallSkill(request: { name: string; path: string; source: string }): Promise<void> {
    const roots = await localSkillRoots(this.directories())
    try {
      await removeLocalSkill(this.ctx, request.path, request.name, roots, request.source)
    } catch (error) {
      if (error instanceof SkillError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new RemoteError('skill-manager/unavailable', 'This local installation is unavailable. Refresh the list.', {})
      }
      throw error
    }
    this.ctx.emit('skill-manager/changed')
  }
}
