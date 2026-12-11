/** Model configuration within Settings for a deployment with company accounts. */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconPlusOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import { providerCopy } from './ModelsSection.tsx'
import type { ModelsKey } from './locales.ts'
import type { ManagedModel, ManagedModelSettings, ManagedModelTarget, ManagedModelView } from './managed-models.ts'
import styles from './ModelsSection.module.css'

/** Settings entry props and its account-scoped data source. */
export interface ManagedModelsSectionProps extends Pick<SettingsSectionOwnerProps, 'initialAction'> {
  source: ManagedModelSettings
  t: (key: ModelsKey) => string
  /** Dialogs supply their own title and use the account selector as the introduction. */
  presentation?: 'dialog' | 'section'
}

/**
 * Render company models and the native personal provider editor.
 * @param props - managed settings source, entry action and localized copy.
 * @returns the Models section with inline edit and add cards.
 */
export function ManagedModelsSection({ source, t, initialAction, presentation = 'section' }: ManagedModelsSectionProps): ReactNode {
  const [view, setView] = useState<ManagedModelView>()
  const [company, setCompany] = useState(() => initialAction?.match(/^company:([a-zA-Z0-9_-]{1,64})$/)?.[1] ?? '')
  const [error, setError] = useState<string>()
  const [revision, reload] = useState(0)
  const [edit, setEdit] = useState<string | true | undefined>(initialAction === 'add-custom' ? true : undefined)
  const [remove, setRemove] = useState<ManagedModel>()
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const refresh = (): void => { reload(value => value + 1) }
  useEffect(() => source.subscribe(() => {
    setView(undefined)
    setCompany('')
    setEdit(undefined)
    setRemove(undefined)
    setDeleteError(undefined)
    setBusy(false)
    reload(value => value + 1)
  }), [source])
  useEffect(() => {
    const controller = new AbortController()
    setError(undefined)
    void source.read(controller.signal, company).then(
      (value) => { if (!controller.signal.aborted) setView(value) },
      (failure) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure)) },
    )
    return () => controller.abort()
  }, [source, revision, company])

  const closeEditor = (changed: boolean): void => {
    setEdit(undefined)
    if (changed) refresh()
  }
  const editor = (target: ManagedModelTarget, existing?: ManagedModel): ReactNode => <CustomProviderCard
    managed={{
      ...existing === undefined ? {} : { existing },
      enabledLabel: source.label('enabled'),
      save: draft => source.save(target, existing?.id, draft),
    }}
    focusRoute
    t={t}
    readOnly={false}
    onClose={closeEditor}
  />
  const deleteModel = async (target: ManagedModelTarget, row: ManagedModel): Promise<void> => {
    setBusy(true)
    setDeleteError(undefined)
    try {
      await source.remove(target, row.id)
      setRemove(undefined)
      refresh()
    } catch (failure) {
      setDeleteError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }
  const closeDelete = (): void => {
    if (busy) return
    setRemove(undefined)
    setDeleteError(undefined)
  }
  const deleteCopy = (key: ModelsKey, row: ManagedModel): string => providerCopy(t(key), {
    provider: row.name, displayName: row.name,
  })
  const platform = view?.kind === 'administrator' ? view : undefined
  const target: ManagedModelTarget | undefined = platform?.company === company
    ? { owner: platform.owner, ...company ? { company } : {} }
    : view?.kind === 'ready' ? { owner: view.owner } : undefined
  const rows = target && view && view.kind !== 'signed-out' ? view.rows : []
  const setDefault = async (destination: ManagedModelTarget, id: string): Promise<void> => {
    setBusy(true)
    try {
      await source.setDefault(destination, id)
      refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }

  return <div className={styles['section']}>
    {presentation === 'section' || view?.kind === 'signed-out' ? <div className={styles['sectionHeader']}>
      {presentation === 'section' ? <h2 className={styles['title']}>{t('title')}</h2> : null}
      <p className={styles['intro']}>{source.label(view?.kind === 'signed-out' ? 'signedOut' : view?.kind === 'administrator' ? 'administrator' : 'intro')}</p>
    </div> : null}
    {platform ? <label className={styles['field']}>
      <span className={styles['fieldLabel']}>{source.label('modelScope')}</span>
      <select className={`${styles['input']} ${styles['selectInput']}`} value={company}
        disabled={edit !== undefined && target !== undefined || busy || remove !== undefined}
        onChange={(event) => { setCompany(event.target.value); setEdit(undefined) }}>
        <option value="">{source.label('myModels')}</option>
        {platform.companies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label> : null}
    {error === undefined ? null : <div>
      <p className={styles['error']} role="alert">{error}</p>
      <Button variant="outline" onClick={refresh}>{t('retry')}</Button>
    </div>}
    {target && error === undefined ? <>
      {rows.length ? <ul className={styles['rows']}>
        {rows.map((row) => {
          const open = edit === row.id
          return <li key={row.id} className={`${styles['rowCard']} ${open ? styles['rowCardOpen'] : ''}`}>
            <div className={styles['rowHead']}>
              <div className={styles['rowIdentity']}>
                <span className={styles['rowName']}>{row.name}</span>
                <span className={styles['rowTag']}>{source.label(row.isDefault ? row.scope === 'company' ? 'default' : 'myDefault' : row.scope)}</span>
                <span className={styles['editorRoute']}>{row.model}</span>
                {row.enabled ? null : <span className={styles['rowTag']}>{source.label('disabled')}</span>}
              </div>
              {(target.company || row.scope === 'personal') && !open ? <div className={styles['rowActions']}>
                {platform && row.enabled && !row.isDefault ? <button type="button" className={styles['secondaryButton']}
                  disabled={busy || edit !== undefined} onClick={() => { void setDefault(target, row.id) }}>
                  {source.label(target.company ? 'setCompanyDefault' : 'setMyDefault')}
                </button> : null}
                <button type="button" className={styles['secondaryButton']} onClick={() => { setEdit(row.id) }}>{t('edit')}</button>
                <button type="button" className={styles['dangerButton']} onClick={() => { setRemove(row) }}>{t('remove')}</button>
              </div> : null}
            </div>
            {open ? editor(target, row) : null}
          </li>
        })}
      </ul> : null}
      {edit === true ? <div className={styles['addCard']}>
        <h3 className={styles['rowName']}>{t('addCustom')}</h3>
        {editor(target)}
      </div> : null}
      {remove === undefined ? null : <Modal open onClose={closeDelete}
        title={deleteCopy('deleteTitle', remove)} closeLabel={t('close')}
        description={deleteCopy('deleteDescriptionWithCredential', remove)}>
        {deleteError === undefined ? null : <p className={styles['error']} role="alert">{deleteError}</p>}
        <div className={styles['rowActions']}>
          <Button variant="outline" onClick={closeDelete} disabled={busy}>{t('cancel')}</Button>
          <Button variant="primary" onClick={() => { void deleteModel(target, remove) }} disabled={busy}>
            {deleteCopy(busy ? 'deleting' : 'deleteConfirm', remove)}
          </Button>
        </div>
      </Modal>}
    </> : null}
    {(target || platform) && (edit !== true || !target) ? <div className={styles['addActions']}>
      <Button variant="outline" className={styles['addButton']} disabled={!target || error !== undefined || busy}
        onClick={() => { setEdit(true) }}>
        <IconPlusOutlineRegular size={14} />{company && platform ? source.label('addCompanyModel') : t('add')}
      </Button>
    </div> : null}
  </div>
}
