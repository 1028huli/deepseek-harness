/** Stage the company desktop resources before invoking the Harness desktop packager. */
import { spawnSync } from 'node:child_process'
import { cp, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [output, mysql, server, crt] = process.argv.slice(2)
const windows = process.platform === 'win32' && process.arch === 'x64'
const mac = process.platform === 'darwin' && process.arch === 'arm64'
if ((!windows && !mac) || ![output, mysql, server].every(Boolean) || (windows && !crt)) {
  throw Error('Usage: node prepare-desktop.mjs <new-payload-dir> <MySQL-dir> <HTTPS-company-origin> [Windows VC-CRT-dir]')
}
const origin = new URL(server)
if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw Error('Company API requires an HTTPS origin')
const source = fileURLToPath(new URL('..', import.meta.url))
const payload = resolve(output)
const mysqlDirectory = resolve(mysql)
for (const file of [windows ? 'bin/mysqld.exe' : 'bin/mysqld', 'LICENSE']) await lstat(join(mysqlDirectory, file))
await mkdir(payload)
try {
  for (const name of ['dsh-acquisition', 'dsh-mail-center', 'dsh-companies', 'dsh-trade-dashboard', 'licenses', 'setup', 'runtime-source.tar.gz']) {
    await cp(join(source, name), join(payload, name), {
      recursive: true,
      filter: path => path === join(source, name) ||
        (!basename(path).startsWith('.runtime-') &&
          !['node_modules', 'runtime', 'dist', '__pycache__', '.git', '.env'].includes(basename(path))),
    })
  }
  const result = spawnSync(windows ? 'python' : 'python3', [join(payload, 'setup', 'prepare.py')], { stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0) throw Error('Building the trade plugins failed', { cause: result.error })
  for (const name of ['dsh-acquisition', 'dsh-mail-center']) {
    const scope = join(payload, name, 'runtime', 'node_modules', '@goodjob')
    for (const entry of ['integration-connector-sdk', 'local-runner']) {
      const link = join(scope, entry)
      const info = await lstat(link)
      if (!info.isSymbolicLink()) continue
      const target = await realpath(link)
      await rm(link)
      await cp(target, link, { recursive: true, dereference: true })
    }
  }
  await cp(mysqlDirectory, join(payload, 'mysql'), { recursive: true, verbatimSymlinks: true })
  if (windows) {
    const crtDirectory = resolve(crt)
    await lstat(join(crtDirectory, 'vcruntime140.dll'))
    await cp(crtDirectory, join(payload, 'mysql', 'bin'), {
      recursive: true,
      filter: path => path === crtDirectory || path.toLowerCase().endsWith('.dll'),
    })
  }
  await writeFile(join(payload, 'settings.json'), JSON.stringify({ server: origin.origin }) + '\n')
  console.log(payload)
} catch (error) {
  await rm(payload, { force: true, recursive: true })
  throw error
}
