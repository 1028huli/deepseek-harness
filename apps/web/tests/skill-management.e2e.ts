/** The owner installs a complete local bundle and removes exactly the selected copy. */
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, writeComposerDraft, ZH_BROWSER_LOCALE } from './support.ts'

it('manages skill installations from the sidebar and updates a second open composer', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const chat = await newEnglishPage(browser)
  await chat.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(chat, scaffold.workspaceCwd)
  const input = chat.locator('[data-composer-input]').first()
  await writeComposerDraft(chat, input, '/inventory-')
  const page = await newEnglishPage(browser)
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Skill management', exact: true }).click()
  const panel = page.locator('[data-skill-manager]')
  const name = 'inventory-example'
  const uploadRoot = join(scaffold.workspaceCwd, 'example-upload')
  const data = Buffer.from([0, 48, 255])
  await mkdir(join(uploadRoot, 'assets'), { recursive: true })
  await writeFile(join(uploadRoot, 'SKILL.md'), '---\nname: inventory-example\ndescription: Uploaded skill with an asset\nmetadata:\n  display:\n    title:\n      zh: 库存核对\n    description:\n      zh: 根据附件核对库存差异。\n---\nUse the sample asset.\n')
  await writeFile(join(uploadRoot, 'assets/sample.bin'), data)
  const add = async (method: string, path: string): Promise<void> => {
    await panel.getByRole('button', { name: 'Add', exact: true }).click()
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: method }).click(),
    ])
    await chooser.setFiles(path)
  }
  const dialog = page.getByRole('dialog')
  const overview = panel.getByRole('region', { name: 'Installed', exact: true })
  const row = overview.getByRole('button', { name: /inventory-example/ })
  await add('Choose folder', uploadRoot)
  await panel.getByRole('status').filter({ hasText: 'Installed' }).waitFor()
  const chinese = await browser.newPage({ locale: ZH_BROWSER_LOCALE })
  await chinese.goto(scaffold.authenticatedUrl)
  await chinese.getByRole('button', { name: '技能管理', exact: true }).click()
  const inventory = chinese.locator('[data-skill-manager]')
  const chineseSearch = inventory.getByRole('searchbox')
  const translated = inventory.getByRole('button', { name: '库存核对 根据附件核对库存差异。', exact: true })
  for (const query of [name, '库存核对', '库存差异']) {
    await chineseSearch.fill(query)
    await translated.waitFor()
    expect(await inventory.getByText(name, { exact: true }).count()).toBe(0)
  }
  await translated.click()
  const localizedDetails = await captureStableAria(chinese, '[role="dialog"]', scaffold.workspaceCwd)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/skill-management/details.zh.expected.md', import.meta.url)), localizedDetails, webSnapshotMode())
  await chinese.close()
  const sources = panel.getByRole('region', { name: 'Sources' })
  await sources.getByRole('button', { name: 'User', exact: true }).click()
  await sources.getByRole('button', { name: /inventory-example/ }).waitFor()
  const search = panel.getByRole('searchbox')
  await search.fill('Uploaded skill with an asset')
  await row.waitFor()
  expect(await sources.count()).toBe(0)
  await panel.getByRole('button', { name: 'Display options' }).click()
  await page.getByRole('menuitem', { name: 'Show installation paths' }).click()
  await row.getByText(/SKILL\.md/).waitFor()
  const confirmRemoval = async (): Promise<void> => {
    await row.click()
    await dialog.getByText('Uploaded skill with an asset', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Uninstall' }).click()
  }
  const installed = join(scaffold.workspaceCwd, '.dsh-home/skills', name)
  expect(await readFile(join(installed, 'assets/sample.bin'))).toEqual(data)
  await writeComposerDraft(chat, input, '/inventory-example')
  await chat.getByRole('option', { name: /inventory-example/ }).waitFor()
  await add('Choose Markdown file', join(uploadRoot, 'SKILL.md'))
  await panel.getByRole('alert').filter({ hasText: /already exists/ }).waitFor()
  await confirmRemoval()
  const snapshot = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
  const fixture = fileURLToPath(new URL('./expected/skill-management/remove.expected.md', import.meta.url))
  await compareOrRefreshGolden(fixture, snapshot, webSnapshotMode())
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).last().click()
  expect(await readFile(join(installed, 'assets/sample.bin'))).toEqual(data)
  await confirmRemoval()
  await dialog.getByRole('button', { name: 'Uninstall', exact: true }).click()
  await panel.getByRole('status').filter({ hasText: 'Uninstalled' }).waitFor()
  await row.waitFor({ state: 'detached' })
  await expect(access(installed)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeComposerDraft(chat, input, '/inventory-exam')
  await expect.poll(() => chat.getByRole('option', { name: /inventory-example/ }).count()).toBe(0)
  await add('Choose Markdown file', join(uploadRoot, 'SKILL.md'))
  await row.waitFor()
  expect(await readFile(join(installed, 'SKILL.md'), 'utf8')).toContain('name: inventory-example')
  await expect(access(join(installed, 'assets'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 120_000)
