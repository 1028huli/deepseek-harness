import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'

const launch = process.env.TRADE_ADMIN_TEST_OWNER_URL
const loginFile = process.env.TRADE_ADMIN_TEST_LOGIN_FILE

test('company sign-in controls the Web entry, sign-out and restored conversations', {
  skip: !launch || !loginFile,
}, async (t) => {
  const { chromium } = createRequire(new URL('../runtime/package.json', import.meta.url))('playwright')
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const baseURL = new URL(launch).origin
  const context = await browser.newContext({ baseURL, locale: 'zh-CN' })
  const page = await context.newPage()
  const login = '/trade-admin/login'
  const ownerLogin = login + '?workspace=owner'
  const form = page.locator('#signin')
  const assertLogin = async (tab) => {
    await tab.waitForURL((url) => url.origin === baseURL && url.pathname === login)
    await tab.getByRole('heading', { name: '账号登录' }).waitFor()
    assert.equal(await tab.locator('#content').isVisible(), false)
  }
  const signIn = async () => {
    const [account, password] = (await readFile(loginFile, 'utf8')).trim().split(/\r?\n/)
    await form.getByLabel('登录账号').fill(account)
    await form.getByLabel('密码', { exact: true }).fill(password)
    await form.getByRole('button', { name: '登录' }).click()
  }
  const deniedEntry = async (path, expected = login) => {
    const response = await context.request.get(path, { maxRedirects: 0 })
    assert.equal(response.status(), 302)
    assert.equal(response.headers().location, expected)
    assert.equal(response.headers()['cache-control'], 'no-store')
  }
  await page.goto('/')
  await assertLogin(page)
  assert.equal(await page.locator('main').ariaSnapshot(), (await readFile(
    new URL('./expected/sign-in.txt', import.meta.url), 'utf8',
  )).trimEnd())
  assert.equal(await page.title(), '账号登录 · 天成教育')
  await page.getByRole('combobox', { name: '登录页语言' }).selectOption('en')
  await form.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
  assert.equal(await page.locator('.company-credit').getByRole('button').count(), 0)
  await page.getByRole('combobox', { name: 'Sign-in language' }).selectOption('zh-CN')
  const password = form.getByLabel('密码', { exact: true })
  await form.getByRole('button', { name: '显示密码' }).click()
  assert.equal(await password.getAttribute('type'), 'text')
  await form.getByRole('button', { name: '隐藏密码' }).click()
  assert.equal(await password.getAttribute('type'), 'password')
  await form.getByLabel('登录账号').fill('sign-in-regression@example.invalid')
  await password.fill('regression-test')
  await form.getByRole('button', { name: '登录', exact: true }).click()
  await form.getByRole('alert').waitFor()
  assert.equal(await page.locator('#notice').isVisible(), false)
  await signIn()
  await page.waitForURL(baseURL + '/trade-admin/platform')
  await page.locator('#logout').click()
  await assertLogin(page)

  assert.equal((await context.request.get(launch, { maxRedirects: 0 })).status(), 303)
  await deniedEntry('/', ownerLogin)
  await deniedEntry('/index.html', ownerLogin)
  await page.goto('/')
  await signIn()
  await page.waitForURL(baseURL + '/')
  const accountMenu = page.getByRole('button', { name: /公司账号菜单|Company account menu/ })
  await accountMenu.waitFor()
  const response = await context.request.get('/trade-admin/api/account')
  assert.equal(response.status(), 200)
  const { login: currentLogin } = await response.json()
  await accountMenu.getByText(currentLogin, { exact: true }).waitFor()
  assert.equal(await accountMenu.getAttribute('title'), currentLogin)

  // Existing installations issued the same session cookie only under /trade-admin.
  const [session] = (await context.cookies()).filter(({ name }) => name === 'trade_admin_session')
  await context.clearCookies({ name: session.name })
  await context.addCookies([{ ...session, path: '/trade-admin' }])
  await page.reload()
  await accountMenu.waitFor()
  assert.deepEqual((await context.cookies()).filter(({ name }) => name === session.name)
    .map(({ path }) => path), ['/'])

  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /公司账号菜单|Company account menu/ }).waitFor()
  await page.goto('/index.html')
  await accountMenu.click()
  await page.getByRole('menuitem', { name: /退出登录|Sign out/ }).click()
  await Promise.all([assertLogin(page), assertLogin(other)])
  await page.goBack()
  await assertLogin(page)
  await page.reload()
  await assertLogin(page)
  await deniedEntry('/', ownerLogin)
})
