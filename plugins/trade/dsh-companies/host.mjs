import { readFile } from 'node:fs/promises'

export const inject = ['webServer']
export function apply(ctx) {
  for (const [name, type] of [
    ['panel.js', 'text/javascript'],
    ['panel.css', 'text/css'],
  ]) {
    ctx.effect(() =>
      ctx.webServer.register({
        path: '/local-company-directory/' + name,
        kind: 'prefix',
        auth: 'required',
        async handler(req, res, peer) {
          if (peer?.principal.kind !== 'owner') return res.writeHead(403).end()
          if (req.method !== 'GET') return res.writeHead(405).end()
          const bytes = await readFile(new URL(name, import.meta.url))
          res
            .writeHead(200, {
              'Content-Type': type + '; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            })
            .end(bytes)
        },
      }),
    )
  }
}
