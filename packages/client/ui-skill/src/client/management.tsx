/** Sidebar registration and resources for the owner's installed skills. */
import type { Context } from '@deepseek-ai/cordis'
import type { InstalledSkill } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SkillManagerPage } from './SkillManagerPage.tsx'
import { managementLocales } from './management-locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { skillManager: keyof typeof managementLocales.en }
  interface ResourceProtocolMap { 'installed-skills': { skills: InstalledSkill[]; complete: boolean } }
}

function SkillIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconSkillOutlineRegular size={size} />
}

/**
 * Mount the management page when the connected host supplies its owner commands.
 * @param ctx - browser plugin context.
 */
export function registerSkillManagement(ctx: Context): void {
  ctx.inject(['resources', 'remoteAccess', 'remote.skillManager'], (scope) => {
    scope.effect(() => scope.locale.register('skillManager', managementLocales))
    const t = scope.locale.bind('skillManager')
    const manager = scope.remote.skillManager
    const id = 'skill-management' as MainPanelId
    scope.remoteAccess.whenAccess('skillManager/list', function* () {
      const readers = new Set<() => void>()
      const refresh = (): void => { for (const wake of readers) wake() }
      yield scope.remote.$on('skill-manager/changed', refresh)
      yield scope.remote.$on('plugin-manager/changed', refresh)
      yield scope.on('connection/reset', refresh)
      yield scope.resources.register<'installed-skills'>({
        protocol: 'installed-skills',
        async *open(_address, { signal }) {
          let changed = Promise.withResolvers<void>()
          const wake = (): void => { changed.resolve() }
          readers.add(wake)
          signal.addEventListener('abort', wake, { once: true })
          try {
            while (!signal.aborted) {
              const pending = changed.promise
              yield await manager.list(signal)
              await pending
              changed = Promise.withResolvers<void>()
            }
          } finally {
            signal.removeEventListener('abort', wake)
            readers.delete(wake)
          }
        },
      })
      yield scope.slots.inject('main', () => scope.slots.register({
        name: 'main', key: id, locale: 'skillManager',
        inject: () => ({
          refresh,
          resolveText: text => scope.locale.resolveText(text),
          install: files => manager.installSkill(files),
          remove: entry => manager.uninstallSkill(entry),
        }) satisfies SkillManagerActions,
      }, SkillManagerPage))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist', id, locale: 'skillManager', order: 2, label: () => t('title'),
      }, SkillIcon))
    })
  })
}

/** Page actions bound to the current host connection. */
export type SkillManagerActions = {
  install: Context['remote']['skillManager']['installSkill']
  remove: Context['remote']['skillManager']['uninstallSkill']
  resolveText: Context['locale']['resolveText']
  refresh: () => void
}
