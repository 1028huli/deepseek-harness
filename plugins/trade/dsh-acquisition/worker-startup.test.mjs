import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(new URL('./runtime/package.json', import.meta.url))

for (const occupied of [false, true]) {
  test(occupied ? 'occupied API port fails startup without announcing readiness' :
    'the first request can reach the API as soon as the worker is ready', { timeout: 25_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'acquisition-startup-'))
    const reservation = createServer()
    t.after(async () => {
      if (reservation.listening) await new Promise(resolve => reservation.close(resolve))
      await rm(home, { recursive: true, force: true })
    })
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const port = reservation.address().port
    await writeFile(join(home, 'config.json'), JSON.stringify({
      runnerEnabled: false,
      env: { NODE_ENV: 'test', CRM_STORE: 'memory', BACKEND_HOST: '127.0.0.1', PORT: String(port),
        INBOUND_MAIL_ENABLED: 'false', PROSPECT_WORKER_ENABLED: 'false', PROSPECT_SCHEDULER_ENABLED: 'false' },
    }))
    if (!occupied) await new Promise(resolve => reservation.close(resolve))
    const worker = fork(new URL('./worker.mjs', import.meta.url), [], {
      cwd: home, execArgv: ['--import', require.resolve('tsx/esm')],
      env: { PATH: process.env.PATH, HOME: home, ACQUISITION_HOME: home, ACQUISITION_GATE: 'test-gate' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let stderr = ''
    worker.stderr.on('data', chunk => { stderr += chunk })
    const stopped = once(worker, 'exit')
    t.after(async () => { worker.kill('SIGTERM'); await stopped })
    const result = await Promise.race([
      once(worker, 'message').then(([message]) => ({ ready: message.ready })),
      stopped.then(([exitCode]) => ({ exitCode })),
    ])
    if (occupied) {
      assert.deepEqual(result, { exitCode: 1 })
      assert.match(stderr, /EADDRINUSE/)
    } else {
      assert.deepEqual(result, { ready: true }, stderr)
      const response = await fetch('http://127.0.0.1:' + port + '/api/auth/me')
      assert.equal(response.status, 403)
      await response.text()
    }
  })
}
