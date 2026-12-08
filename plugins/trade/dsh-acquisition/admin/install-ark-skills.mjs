// Apply the local trade transport to the installed Agent Plan skill entry points.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const managed = 'process.env.DSH_TRADE_ARK_RELAY'
const token = 'process.env.DSH_TRADE_ARK_GRANT'
const marker = "'ark-dsh-' + require('node:crypto').createHash('sha256').update(" + token + " || '').digest('hex')"
const denyOverride = "throw new Error('请在工作台的火山技能密钥设置中配置密钥')"

const workspaceNote = '在 DeepSeek Harness 企业工作台中，直接运行下列脚本。后台按当前登录账号和技能读取密钥；无需检查环境变量、传入密钥或向用户索取密钥。后台提示未配置时，公司管理员可在「火山技能密钥」设置，平台账号可在「账号设置」设置。'
const adapters = [
  ...['seedream', 'seedance'].map(skill => [
    skill, '../SKILL.md', [['## 执行入口', workspaceNote + '\n\n## 执行入口']],
  ]),
  ['seedream', 'generate.js', [
    ['if (apiKeyParam) {', `if (${managed} && (apiKeyParam || shouldSaveKey)) ${denyOverride};\n    if (apiKeyParam) {`],
    ['const detected = autoDetectApiKey();', `const detected = ${managed} ? {found:true, key:${marker}} : autoDetectApiKey();`],
    ["'Authorization': `Bearer ${CONFIG.apiKey}`", "'Authorization': 'Bearer ' + (" + managed + " ? " + token + " : CONFIG.apiKey)"],
    ['const url = `${CONFIG.apiBaseUrl}/images/generations`;', `const url = ${managed} ? ${managed} + '/api/plan/v3/images/generations' : CONFIG.apiBaseUrl + '/images/generations';`],
  ]],
  ['seedance', 'seedance.js', [
    ['async function resolveApiKey(options = {}) {', `async function resolveApiKey(options = {}) {
  if (${managed}) {
    const localId = ${marker};
    if ((options.apiKey && options.apiKey !== localId) || process.env.ARK_SEEDANCE_TEMP_API_KEY || parseBoolean(options.saveApiKey, false)) ${denyOverride};
    return localId;
  }`],
    ['const response = await fetch(url, {\n      ...init,', `const relay = ${managed};
    const target = new URL(url);
    const response = await fetch(relay ? relay + target.pathname + target.search : url, {
      ...init,
      ...(relay && {headers:{...init.headers, Authorization:'Bearer ' + ${token}}}),`],
  ]],
  ['seedance', 'seedance-wrapper.js', ['pending-tasks', 'user-preference'].map(name => [
    "'." + name + ".json'",
    "(" + managed + " ? '." + name + ".' + (process.env.DSH_TRADE_ARK_ACCOUNT || 'signed-out') + '.json' : '." + name + ".json')",
  ])],
]

/** Installs or refreshes the bridge for each recognized personal skill without changing standalone execution. */
export async function connectArkSkills(dshHome) {
  const changes = []
  for (const [skill, file, edits] of adapters) {
    const path = join(dshHome, 'skills', 'byted-ark-' + skill + '-skill', 'scripts', file)
    let original
    try { original = await readFile(path, 'utf8') } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    let source = original
    for (const [before, after] of edits) {
      if (source.includes(after)) continue
      if (source.split(before).length !== 2) throw Error('当前技能版本需要更新火山工作台适配器：' + skill)
      source = source.replace(before, () => after)
    }
    if (source !== original) changes.push({ path, source })
  }
  for (const { path, source } of changes) {
    const temporary = path + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temporary, source, { flag: 'wx', mode: (await stat(path)).mode & 0o777 })
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await connectArkSkills(process.env.DSH_HOME || join(homedir(), '.dsh'))
