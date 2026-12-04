/** Bounded input for the anonymous sign-in endpoints. */
import type { IncomingMessage } from 'node:http'

const MAX_BODY_BYTES = 1024
type BodyResult = { readonly status: 'body'; readonly text: string } | { readonly status: 'invalid' | 'too-large' | 'unavailable' }

/**
 * Read at most one KiB of anonymous sign-in data, stopping on cancellation.
 * @param request - incoming HTTP message.
 * @param signal - request and plugin lifetime.
 * @returns body text or the reason reading stopped.
 */
export function readBody(request: IncomingMessage, signal: AbortSignal): Promise<BodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    const finish = (result: BodyResult): void => {
      request.off('data', onData)
      request.off('end', onEnd)
      signal.removeEventListener('abort', onAbort)
      if (result.status === 'too-large') request.pause()
      else request.resume()
      resolve(result)
    }
    const onData = (chunk: Buffer): void => {
      size += chunk.byteLength
      if (size > MAX_BODY_BYTES) finish({ status: 'too-large' })
      else chunks.push(chunk)
    }
    const onEnd = (): void => { finish({ status: 'body', text: Buffer.concat(chunks, size).toString('utf8') }) }
    const onError = (): void => { finish({ status: 'invalid' }) }
    const onAbort = (): void => { finish({ status: 'unavailable' }) }
    const onClose = (): void => { request.off('error', onError) }
    request.on('data', onData)
    request.once('end', onEnd)
    // A disconnected request may emit its error after the response has closed and settled the body.
    request.once('error', onError)
    request.once('close', onClose)
    signal.addEventListener('abort', onAbort, { once: true })
    const declaredLength = request.headers['content-length']
    if (declaredLength !== undefined && Number(declaredLength) > MAX_BODY_BYTES) finish({ status: 'too-large' })
  })
}
