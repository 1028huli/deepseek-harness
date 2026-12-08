/** Opens the installed model settings page from the conversation picker. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { OwnerOf, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SettingsRootComponentProps } from './shell-contract.ts'

/**
 * Render a configuration action while a models settings page is registered.
 * @param props - picker dismissal, settings navigation, available sections and localized copy.
 * @returns the settings button, or null when the models page is unavailable.
 */
export function ModelSetupAction({ dismiss, inMenu, openModels, useSections, t }:
  OwnerOf<'conversation.input.model.setup'> & PropsLocale<'settings'>
  & Pick<SettingsRootComponentProps, 'useSections'> & { openModels: () => void }) {
  const available = useSections(rows => rows.some(row => row.id === 'models'))
  if (!available) return null
  return <Button size="sm" variant={inMenu ? 'ghost' : 'outline'} role={inMenu ? 'menuitem' : undefined} onClick={() => {
    dismiss()
    openModels()
  }}>{t('models.addCustom')}</Button>
}
