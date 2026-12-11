import { readFile } from 'node:fs/promises'

export const inject = ['webServer']

export function apply(ctx) {
  ctx.effect(() => ctx.provide('tradeDashboard', {panelUrl:'/local-trade-dashboard/panel.js'}))
  const assets = [
    ['panel.js', 'text/javascript; charset=utf-8'],
    ['assistant.js', 'text/javascript; charset=utf-8'],
    ['locales.js', 'text/javascript; charset=utf-8'],
    ['world-map.js', 'text/javascript; charset=utf-8'],
    ['panel.css', 'text/css; charset=utf-8'],
    ['sign-in-icons.svg', 'image/svg+xml', '../dsh-acquisition/admin/web/sign-in-icons.svg'],
    ['tiancheng-logo.png', 'image/png', '../dsh-acquisition/admin/web/tiancheng-logo.png'],
    ['tiancheng-port-scene.webp', 'image/webp', '../dsh-acquisition/admin/web/tiancheng-port-scene.webp'],
  ]
  for (const [name, type, source = name] of assets) {
    const path = '/local-trade-dashboard/'+name
    ctx.effect(() => ctx.webServer.register({
      path,
      kind: 'exact',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'GET') return res.writeHead(405).end()
        const content = await readFile(new URL(source,import.meta.url))
        res.writeHead(200,{
          'Content-Type':type,
          'Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff'
        }).end(content)
      }
    }))
  }
  ctx.effect(() => ctx.webServer.register({
    path:'/local-trade-dashboard/flags', kind:'prefix', auth:'anonymous',
    async handler(req,res) {
      if (req.method!=='GET') return res.writeHead(405).end()
      const name=/^\/local-trade-dashboard\/flags\/([a-z]{2}\.svg)$/.exec(new URL(req.url,'http://local.invalid').pathname)?.[1]
      if (!name) return res.writeHead(404).end()
      const file=new URL('../dsh-acquisition/runtime/node_modules/flag-icons/flags/4x3/'+name,import.meta.url)
      try {
        const content=await readFile(file)
        res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'})
        res.end(content)
      } catch (error) {
        if (!res.headersSent && error.code==='ENOENT') return res.writeHead(404).end()
        res.destroy(error)
      }
    },
  }))
}
