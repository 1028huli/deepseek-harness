/** Prepare the packaged company profile and own its local MySQL child. */
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const { keys, grants } = JSON.parse(readFileSync(new URL('database-setup.json', import.meta.url), 'utf8'))
const services = [
  { plugin: 'dsh-mail-center', directory: 'mail-center', database: 'mail_center' },
  { plugin: 'dsh-acquisition', directory: 'acquisition', database: 'acquisition' },
]
const bundles = [
  ['dsh-mail-center', 'dsh-mail-center'],
  ['dsh-acquisition', 'dsh-acquisition'],
  ['dsh-companies', 'dsh-companies'],
  ['dsh-trade-dashboard', 'dsh-trade-dashboard'],
  ['dsh-trade-desktop', join('dsh-acquisition', 'desktop')],
]
const secret = () => randomBytes(32).toString('hex')

async function writeJson(path, value) {
  const temporary = path + '.' + randomUUID()
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  try { await rename(temporary, path) }
  finally { await rm(temporary, { force: true }) }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function reservePorts() {
  const sockets = []
  try {
    const ports = []
    for (let count = 0; count < 5; count++) {
      const socket = createServer()
      sockets.push(socket)
      await new Promise((accept, reject) => socket.once('error', reject).listen(0, '127.0.0.1', accept))
      ports.push(socket.address().port)
    }
    return ports
  } finally {
    await Promise.all(sockets.map(socket => new Promise(accept => socket.close(accept))))
  }
}

function mysqlChild(executable, args) {
  const child = spawn(executable, args, { stdio: 'ignore', windowsHide: true })
  const exited = new Promise(resolveExit => {
    child.once('error', error => resolveExit({ error }))
    child.once('exit', (code, signal) => resolveExit({ code, signal }))
  })
  return { child, exited }
}

async function connectWhenReady(connect, child, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
  while (!deadline.aborted) {
    const status = await Promise.race([child.exited, delay(200, null, { signal: deadline })])
    if (status !== null) throw new Error('本机 MySQL 启动失败，请查看 trade-install/mysql.log', { cause: status.error })
    try { return await connect() }
    catch (error) {
      if (!['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code)) throw error
    }
  }
  deadline.throwIfAborted()
}

/** Start MySQL under the desktop Host, migrate both stores, and return its shutdown function. */
export async function startCompanyTrade({ payload, home, profile, signal, mysqlDirectory, mysqlExecutable, nodeExecutable = process.execPath }) {
  const { server } = await readJson(join(payload, 'settings.json'))
  const origin = new URL(server)
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw Error('公司服务器必须是 HTTPS 地址')
  const require = createRequire(join(payload, 'dsh-acquisition', 'package.json'))
  const { createConnection } = require('mysql2/promise')
  const stateDir = join(home, 'trade-install')
  const statePath = join(stateDir, 'instance.json')
  const companyDir = join(home, 'trade-admin')
  const datadir = join(stateDir, 'mysql')
  const basedir = mysqlDirectory ?? join(payload, 'mysql')
  const windows = process.platform === 'win32'
  const executable = mysqlExecutable ?? join(basedir, 'bin', windows ? 'mysqld.exe' : 'mysqld')
  const firstBoot = join(stateDir, 'first-boot.sql')
  const pidFile = join(stateDir, 'mysql.pid')
  const initialized = join(stateDir, 'initialized')
  await mkdir(companyDir, { recursive: true, mode: 0o700 })
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  if (!existsSync(statePath)) {
    if (existsSync(datadir)) throw Error('找不到本机 MySQL 凭据，现有数据库未修改')
    await writeJson(statePath, { root: secret(), acquisition: secret(), mail_center: secret(), ports: await reservePorts() })
  }
  const state = await readJson(statePath)
  if (!['root', 'acquisition', 'mail_center'].every(key => /^[a-f0-9]{64}$/.test(state[key]))
      || !Array.isArray(state.ports) || state.ports.length !== 5 || new Set(state.ports).size !== 5
      || !state.ports.every(port => Number.isInteger(port) && port > 1023 && port <= 65535)) {
    throw Error('本机 MySQL 安装配置无效')
  }
  const [port, mailPort, acquisitionPort, browserPort, debugPort] = state.ports
  const local = ['--no-defaults', '--basedir=' + basedir]
  if (!existsSync(datadir)) {
    const staging = join(stateDir, 'initializing-' + randomUUID())
    try {
      await exec(executable, [...local, '--initialize-insecure', '--datadir=' + staging,
        '--log-error=' + join(stateDir, 'mysql.log')], { signal, windowsHide: true, timeout: 120_000 })
      await rename(staging, datadir)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
  const init = [
    "ALTER USER 'root'@'localhost' IDENTIFIED BY '" + state.root + "';",
    "CREATE USER IF NOT EXISTS 'trade_local_admin'@'127.0.0.1' IDENTIFIED BY '" + state.root + "';",
    "GRANT ALL ON *.* TO 'trade_local_admin'@'127.0.0.1' WITH GRANT OPTION;",
  ]
  const boot = !existsSync(initialized)
  signal.throwIfAborted()
  if (boot) await writeFile(firstBoot, init.join('\n') + '\n', { mode: 0o600 })
  const socketDir = windows ? undefined : await mkdtemp(join(tmpdir(), 'dsh-mysql-'))
  const child = mysqlChild(executable, [...local, '--datadir=' + datadir, '--bind-address=127.0.0.1', '--port=' + port,
    '--pid-file=' + pidFile, '--log-error=' + join(stateDir, 'mysql.log'),
    '--skip-log-bin', '--mysqlx=OFF', '--local-infile=OFF', '--skip-name-resolve',
    ...(boot ? ['--init-file=' + firstBoot] : []),
    ...(socketDir === undefined ? [] : ['--socket=' + join(socketDir, 'mysql.sock')])])
  const connect = () => createConnection({
    host: '127.0.0.1', port, user: 'trade_local_admin', password: state.root, connectTimeout: 1_000,
  })
  let ownsDatabase = false
  let stopping
  const stop = () => stopping ??= (async () => {
    let failure
    if (ownsDatabase && child.child.exitCode === null && child.child.signalCode === null) {
      try {
        const connection = await connect()
        try { await connection.query({ sql: 'SHUTDOWN', timeout: 2_000 }) }
        finally { connection.destroy() }
      } catch (error) {
        failure = error
      }
    }
    if (ownsDatabase && await Promise.race([child.exited, delay(3_000, null, { ref: false })]) !== null) {
      if (socketDir !== undefined) await rm(socketDir, { recursive: true, force: true })
      if (failure) throw failure
      return
    }
    child.child.kill()
    if (await Promise.race([child.exited, delay(3_000, null, { ref: false })]) === null) {
      throw Error('本机 MySQL 进程未退出，请关闭客户端后再重试')
    }
    if (socketDir !== undefined) await rm(socketDir, { recursive: true, force: true })
    if (ownsDatabase) throw Error('本机 MySQL 未能正常关闭', { cause: failure })
  })()
  try {
    const connection = await connectWhenReady(connect, child, signal)
    try {
      const [rows] = await connection.query('SELECT @@datadir AS directory, @@pid_file AS pidFile')
      if (await realpath(rows[0].directory) !== await realpath(datadir)
          || await realpath(rows[0].pidFile) !== await realpath(pidFile)
          || Number(await readFile(pidFile, 'utf8')) !== child.child.pid) {
        throw Error('本机 MySQL 连接与启动的进程不匹配')
      }
      ownsDatabase = true
      if (boot) await writeFile(initialized, '', { mode: 0o600 })
      await rm(firstBoot, { force: true })
      await writeJson(join(companyDir, 'desktop.json'), { server: origin.origin })
      for (const [index, service] of services.entries()) {
        const serviceHome = join(home, service.directory, 'service')
        const runtime = join(payload, service.plugin, 'runtime')
        const configPath = join(serviceHome, 'config.json')
        const login = 'trade_' + service.database
        const servicePort = [mailPort, acquisitionPort][index]
        const address = 'http://127.0.0.1:' + servicePort
        await connection.query('CREATE DATABASE IF NOT EXISTS ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [service.database])
        await connection.query("CREATE USER IF NOT EXISTS ?@'127.0.0.1' IDENTIFIED BY ?", [login, state[service.database]])
        await connection.query("GRANT ALL ON ??.* TO ?@'127.0.0.1'", [service.database, login])
        await mkdir(join(serviceHome, 'workspace'), { recursive: true, mode: 0o700 })
        if (!existsSync(configPath)) {
          const env = Object.fromEntries(keys.map(key => [key, secret()]))
          Object.assign(env, {
            CRM_JWT_SECRET: env.JWT_SECRET, NODE_ENV: 'production', CRM_STORE: 'mysql', APP_DATABASE_PROFILE: 'production',
            PORT: String(servicePort), BACKEND_HOST: '127.0.0.1',
            DATABASE_URL: 'mysql://' + login + ':' + state[service.database] + '@127.0.0.1:' + port + '/' + service.database,
            CRM_BASE_URL: address, WEB_ORIGIN: address, CORS_ORIGINS: address, INBOUND_MAIL_ENABLED: 'false',
          })
          await writeJson(configPath, { owner: 'u_superadmin', team: 'europe', env, managedMysql: true, browserPort, debugPort })
        }
        const loader = createRequire(join(runtime, 'package.json')).resolve('tsx/esm')
        await exec(nodeExecutable, ['--import', loader, join(payload, 'setup', 'configure-runtime.mjs'),
          runtime, serviceHome, service.directory], { cwd: runtime, signal, windowsHide: true, timeout: 120_000 })
      }
      for (const [table, columns] of Object.entries(grants)) {
        const identifiers = columns.split(',').map(column => connection.escapeId(column)).join(', ')
        await connection.query(`GRANT SELECT (${identifiers}) ON mail_center.?? TO 'trade_acquisition'@'127.0.0.1'`, [table])
      }
    } finally {
      await connection.end()
    }
    const modules = join(profile, 'node_modules')
    await mkdir(modules, { recursive: true })
    for (const [name, directory] of bundles) {
      const target = resolve(payload, directory)
      const link = join(modules, name)
      try { await symlink(target, link, 'junction') }
      catch (error) {
        if (error.code !== 'EEXIST' || await realpath(link) !== await realpath(target)) throw error
      }
    }
    const manifestPath = join(profile, 'package.json')
    const manifest = await readJson(manifestPath)
    const selected = manifest.dsh.profile.bundles
    const updated = [...new Set([...selected, ...bundles.map(([name]) => name)])]
    if (updated.length !== selected.length) {
      manifest.dsh.profile.bundles = updated
      await writeJson(manifestPath, manifest)
    }
    return stop
  } catch (error) {
    try { await stop() }
    catch (stopError) { throw new AggregateError([error, stopError], '公司工作台启动失败，本机 MySQL 未能正常关闭') }
    throw error
  } finally {
    await rm(firstBoot, { force: true })
  }
}
