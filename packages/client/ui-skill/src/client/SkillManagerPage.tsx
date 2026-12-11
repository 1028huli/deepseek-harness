/** Installed skills with local upload and confirmed per-copy removal. */
import { useId, useRef, useState } from 'react'
import { Button, Input, Menu, Modal, Tooltip, IconCheckOutlineRegular, IconChevronDownOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InstalledSkill, SkillUploadFile } from '@deepseek-ai/dsh-api-remotes/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SkillManagerActions } from './management.tsx'
import css from './SkillManagerPage.module.css'

type Props = PropsRuntime<'main'> & PropsLocale<'skillManager'> & SkillManagerActions

async function uploadFile(file: File, path: string): Promise<SkillUploadFile> {
  const reader = new FileReader()
  const data = await new Promise<string>((resolve, reject) => {
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result.slice(reader.result.indexOf(',') + 1))
      else reject(new TypeError(file.name))
    }
    reader.onerror = () => { reject(reader.error ?? new Error(file.name)) }
    reader.readAsDataURL(file)
  })
  return { path, base64: data }
}

type SkillRow = InstalledSkill & { title: string; summary: string }

function present(row: InstalledSkill, resolveText: SkillManagerActions['resolveText']): SkillRow {
  return {
    ...row,
    title: resolveText({ en: row.name, ...row.titles }),
    summary: resolveText({ en: row.description, ...row.descriptions }),
  }
}

type Group = { key: string; label: string; rank: number; rows: SkillRow[] }
type Dialog = { view: 'details' | 'remove'; row: InstalledSkill }
const previewSize = 6

function sourceGroup(row: InstalledSkill, t: Props['t']): Omit<Group, 'rows'> {
  if (row.source === 'user-dsh' || row.source === 'user-agents') return { key: 'personal', label: t('personal'), rank: 0 }
  if (row.source === 'project-dsh' || row.source === 'project-agents') {
    const path = row.path?.replaceAll('\\', '/')
    const marker = row.source === 'project-dsh' ? '/.dsh/skills/' : '/.agents/skills/'
    const index = path?.lastIndexOf(marker) ?? -1
    if (path && index >= 0) {
      const root = path.slice(0, index) || '/'
      return { key: root, label: root.split('/').at(-1) || root, rank: 1 }
    }
    return { key: 'project', label: t('project'), rank: 1 }
  }
  if (row.source === 'bundled') return { key: 'system', label: t('system'), rank: 2 }
  if (row.source === 'custom') return { key: 'custom', label: t('custom'), rank: 3 }
  return { key: 'provider:' + row.provider, label: row.provider || t('provided'), rank: 4 }
}

function groupInstallations(rows: SkillRow[], t: Props['t']): Group[] {
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const source = sourceGroup(row, t)
    const existing = groups.get(source.key)
    if (existing) existing.rows.push(row)
    else groups.set(source.key, { ...source, rows: [row] })
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
}

function SkillGrid({ rows, t, open, showPaths, preview }: {
  rows: SkillRow[]
  t: Props['t']
  open: (row: InstalledSkill) => void
  showPaths: boolean
  preview: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const visible = preview && !expanded ? rows.slice(0, previewSize) : rows
  return <>
    <ul id={id} className={css.grid}>{visible.map(row =>
      <li key={JSON.stringify([row.source, row.provider, row.path, row.name])}>
        <button className={css.tile} type="button" onClick={() => { open(row) }}>
          <span className={css.iconWell} aria-hidden="true"><span className={css.cube} /></span>
          <span className={css.copy}><strong>{row.title}</strong><span>{row.summary}</span>
            {showPaths && row.path && <small>{row.path}</small>}</span>
          <IconCheckOutlineRegular size={16} className={css.check} aria-hidden="true" />
        </button>
      </li>)}</ul>
    {preview && rows.length > previewSize && <button type="button" className={css.more} aria-expanded={expanded}
      aria-controls={id} onClick={() => { setExpanded(!expanded) }}>
      {expanded ? t('less') : t('more', { count: String(rows.length - previewSize) })}
    </button>}
  </>
}

/**
 * Display installed skills and act on the selected installation.
 * @param props - host commands, installed inventory resource and locale.
 * @returns the management panel.
 */
export function SkillManagerPage({ useResource, install, remove, refresh, resolveText, t }: Props) {
  const catalog = useResource<'installed-skills'>('dsh-resource://installed-skills/all')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<Dialog>()
  const [menu, setMenu] = useState<'add' | 'settings'>()
  const [selected, setSelected] = useState<string>()
  const [showPaths, setShowPaths] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<'installed' | 'removed'>()
  const [failure, setFailure] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const rows = (catalog.value?.skills ?? []).map(row => present(row, resolveText))
  const detail = dialog && present(dialog.row, resolveText)
  const groups = groupInstallations(rows, t)
  const active = groups.find(group => group.key === selected) ?? groups[0]
  const search = query.trim().toLowerCase()
  const matches = search ? rows.filter(row =>
    [row.title, row.summary, row.name, row.description, row.path, row.provider, sourceGroup(row, t).label]
      .some(text => text?.toLowerCase().includes(search))) : rows
  const close = () => { if (!busy) setDialog(undefined) }
  const open = (row: InstalledSkill) => {
    setFailure('')
    setMessage(undefined)
    setDialog({ view: 'details', row })
  }
  const upload = async (files: File[], folder: boolean) => {
    if (!files.length || busy) return
    setBusy(true)
    setMessage(undefined)
    setFailure('')
    try {
      if (files.length > 256 || files.reduce((size, file) => size + file.size, 0) > 8 * 1024 * 1024)
        throw new Error(t('limits'))
      const entries = await Promise.all(files.map(file =>
        uploadFile(file, folder ? file.webkitRelativePath.split('/').slice(1).join('/') : 'SKILL.md')))
      const result = await install(entries)
      if (!result.ok) throw new Error(t(result.error.code === 'skill-manager/conflict' ? 'conflict'
        : result.error.code === 'skill-manager/invalid' ? 'invalid' : 'failed'))
      setDialog(undefined)
      setMessage('installed')
      refresh()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t('failed'))
    } finally { setBusy(false) }
  }
  const uninstall = async (row: InstalledSkill) => {
    if (busy || !row.path) return
    setBusy(true)
    setFailure('')
    try {
      const result = await remove({ name: row.name, source: row.source, path: row.path })
      if (!result.ok) throw result.error
      setDialog(undefined)
      setMessage('removed')
    } catch {
      setFailure(t('failed'))
    } finally {
      setBusy(false)
      refresh()
    }
  }
  return <section className={css.page} data-skill-manager="">
    <div className={css.content}>
      <header className={css.header}>
        <div className={css.heading}><h1>{t('pageTitle')}</h1><p>{t('subtitle')}</p></div>
        <div className={css.toolbar}>
          <Input type="search" className={css.search ?? ''} icon={<IconSearchOutlineRegular size={15} />}
            aria-label={t('search')} placeholder={t('search')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
          <Tooltip label={t('refresh')} side="bottom" portal>
            <Button className={css.iconButton} aria-label={t('refresh')} onClick={refresh}><IconRefreshOutlineRegular size={16} /></Button>
          </Tooltip>
          <Menu open={menu === 'settings'} onClose={() => { setMenu(undefined) }} align="end" portal autoFocus
            items={[{ id: 'paths', label: t('showPaths') }]} selectedIds={showPaths ? ['paths'] : []}
            onSelect={() => { setShowPaths(!showPaths); setMenu(undefined) }} anchor={
              <Tooltip label={t('settings')} side="bottom" portal disabled={menu === 'settings'}>
                <Button aria-label={t('settings')} aria-haspopup="menu" aria-expanded={menu === 'settings'} className={css.iconButton}
                  onClick={() => { setMenu(menu === 'settings' ? undefined : 'settings') }}>
                  <IconSettingsOutlineRegular size={16} /></Button>
              </Tooltip>
            } />
          <Menu open={menu === 'add'} onClose={() => { setMenu(undefined) }} align="end" portal autoFocus
            items={[{ id: 'file', label: t('file') }, { id: 'folder', label: t('folder') }]}
            onSelect={(id) => { setMenu(undefined); (id === 'file' ? fileInput : folderInput).current?.click() }} anchor={
              <Button className={css.add} disabled={busy} aria-haspopup="menu" aria-expanded={menu === 'add'}
                onClick={() => { setMenu(menu === 'add' ? undefined : 'add') }}>
                {t('add')}<IconChevronDownOutlineRegular size={12} />
              </Button>
            } />
          <input hidden ref={fileInput} type="file" accept=".md" onChange={(event) => {
            void upload(Array.from(event.target.files ?? []), false)
            event.target.value = ''
          }} />
          <input hidden ref={folderInput} type="file" {...{ webkitdirectory: '' }} onChange={(event) => {
            void upload(Array.from(event.target.files ?? []), true)
            event.target.value = ''
          }} />
        </div>
      </header>
      {message && <p className={css.notice} role="status">{t(message)}</p>}
      {busy && !dialog && <p className={css.notice} role="status">{t('working')}</p>}
      {failure && !dialog && <p className={css.notice} role="alert">{failure}</p>}
      {(catalog.status === 'failed' || catalog.value?.complete === false) && <p className={css.notice} role="alert">{t('partial')}</p>}
      <section aria-label={t('installed')} className={css.overview}>
        <h2>{t('installed')}</h2>
        {catalog.status === 'loading' && <p className={css.notice} role="status">{t('loading')}</p>}
        {catalog.status === 'live' && matches.length === 0 && <p className={css.notice}>{t(search ? 'noMatches' : 'empty')}</p>}
        <SkillGrid rows={matches} open={open} t={t} showPaths={showPaths} preview={!search} />
      </section>
      {!search && active && <section className={css.sources} aria-label={t('sources')}>
        <div className={css.tabs} role="group" aria-label={t('sources')}>{groups.map(group =>
          <button key={group.key} type="button" aria-pressed={group.key === active.key} onClick={() => { setSelected(group.key) }}>
            {group.rank === 1 && groups.some(other => other.key !== group.key && other.label === group.label) ? group.key : group.label}
          </button>)}</div>
        <SkillGrid key={active.key} rows={active.rows} open={open} t={t} showPaths={showPaths} preview />
      </section>}
    </div>
    {dialog && detail && <Modal open title={dialog.view === 'details' ? detail.title : t('remove')}
      closeLabel={t(dialog.view === 'details' ? 'close' : 'cancel')} onClose={close}
      footer={dialog.view === 'remove' ? <>
        <Button onClick={close} disabled={busy}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void uninstall(dialog.row)}>{t('remove')}</Button>
      </> : dialog.row.removable && <Button variant="outline" onClick={() => { setDialog({ view: 'remove', row: dialog.row }) }}>{t('remove')}</Button>}>
      {dialog.view === 'details' ? <div className={css.detail}>
        <p>{detail.summary}</p><p>{t('identifier')} · <code>{detail.name}</code></p><p>{t('sources')} · {sourceGroup(dialog.row, t).label}</p>
        <p className={css.path}>{dialog.row.path ?? dialog.row.provider}</p>
      </div> : <><p>{t('removeHint')}</p><strong>{detail.title}</strong><p className={css.path}>{dialog.row.path}</p></>}
      {busy && <p role="status">{t('working')}</p>}
      {failure && <p role="alert">{failure}</p>}
    </Modal>}
  </section>
}
