/** Local owner password verification and Remote browser cookie exchange. */
import { scrypt, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute } from 'node:path'
import { performance } from 'node:perf_hooks'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { readBody } from './login-body.ts'

const record = z.object({
  version: z.literal(1), username: z.string().min(1).max(128),
  salt: z.string().regex(/^[0-9a-f]{32}$/u), hash: z.string().regex(/^[0-9a-f]{64}$/u),
  attemptIntervalMs: z.number().int().min(250).optional().default(1000),
}).strict()
const input = z.object({ username: z.string().min(1).max(128), password: z.string().min(1).max(256) }).strict()

type Login = (request: IncomingMessage, response: ServerResponse, root: URL,
  lifetime: AbortSignal, cookie: () => string | undefined) => Promise<void>

/**
 * Check whether the advertised transport supports owner password login.
 * @param url - advertised application root.
 * @returns whether the browser can submit a password over HTTPS or loopback HTTP.
 */
export function allowsPasswordLogin(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
}

/**
 * Load one scrypt verifier and limit concurrent and repeated guesses across the Host.
 * @param path - absolute local file provisioned by the Host owner.
 * @returns handler issuing an owner session after a same-origin password submission.
 */
export async function loadPasswordLogin(path: string): Promise<Login> {
  let account: z.infer<typeof record>
  try {
    if (!isAbsolute(path)) throw new Error('Expected absolute passwordFile path')
    account = record.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (cause) {
    throw new HarnessError('Cannot load owner password verifier. Check passwordFile and the verifier format.', 'REMOTE_PASSWORD_CONFIG', { cause })
  }
  const salt = Buffer.from(account.salt, 'hex')
  const expected = Buffer.from(account.hash, 'hex')
  let nextAttempt = 0
  let verifying = false
  return async (request, response, root, lifetime, cookie) => {
    const send = (status: number, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { 'cache-control': 'no-store', ...headers })
      response.end()
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      send(303, { location: '../' })
      return
    }
    if (request.method !== 'POST') {
      send(405, { allow: 'GET, HEAD, POST' })
      return
    }
    if (!allowsPasswordLogin(root) || request.headers.origin !== root.origin
      || request.headers.host !== root.host) {
      send(403)
      return
    }
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      send(415)
      return
    }
    const stopped = (): boolean => lifetime.aborted || response.destroyed
    if (stopped()) return
    const result = await readBody(request, lifetime)
    if (result.status === 'too-large') {
      send(413, { connection: 'close' })
      return
    }
    if (stopped()) return
    if (result.status !== 'body') {
      send(400)
      return
    }
    let data: unknown
    try { data = JSON.parse(result.text) } catch (_malformedBody) {
      send(400)
      return
    }
    const credentials = input.safeParse(data)
    if (!credentials.success) {
      send(400)
      return
    }
    if (verifying || performance.now() < nextAttempt) {
      send(429, { 'retry-after': String(Math.ceil(account.attemptIntervalMs / 1000)) })
      return
    }
    verifying = true
    nextAttempt = performance.now() + account.attemptIntervalMs
    try {
      const actual = await new Promise<Buffer>((resolve, reject) => {
        scrypt(credentials.data.password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
          (error, value) => { if (error) reject(error); else resolve(value) })
      })
      if (stopped()) return
      if (!timingSafeEqual(actual, expected) || credentials.data.username !== account.username) {
        send(401)
        return
      }
      const session = cookie()
      if (!session) {
        send(403)
        return
      }
      send(204, { 'set-cookie': root.protocol === 'https:' && !session.includes('; Secure') ? session + '; Secure' : session })
    } finally {
      verifying = false
    }
  }
}
