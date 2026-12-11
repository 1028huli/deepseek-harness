window.__ModuleLoader__.load({
  id: 'dsh-trade-operations',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const key = 'local-trade-operations'
    function Icon({ active, size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: active ? 1.9 : 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M8 5H5v15h14V5h-3M8 3.5h8V7H8zm0 8 1.5 1.5L12 10m1 5h3m-8 1 1.5 1.5L12 15' }))
    }
    return {
      inject: ['locale', 'slots', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(key, {
          zh: { title: '经营看板', loading: '正在打开经营看板…', error: '暂时无法打开经营看板。' },
          en: { title: 'Operations dashboard', loading: 'Opening the operations dashboard…', error: 'Could not open the operations dashboard.' },
        }))
        const t = ctx.locale.bind(key)
        function Panel({ t }) {
          const ref = useRef(null)
          const [revision, setRevision] = useState(0)
          useEffect(() => {
            let closed = false
            let dispose
            void import('/trade-admin/account-client.js').then(({ subscribeTradeAccount }) => {
              if (!closed) dispose = subscribeTradeAccount(() => setRevision((value) => value + 1))
            }).catch(() => {})
            return () => { closed = true; dispose?.() }
          }, [])
          useEffect(() => {
            const element = ref.current
            const lifetime = new AbortController()
            let dispose
            async function load() {
              const [{ mountOperations }, account] = await Promise.all([
                import('/local-trade-operations/panel.js'),
                fetch('/trade-admin/api/account', { signal: lifetime.signal, cache: 'no-store' }),
              ])
              let role
              if (account.ok && account.headers.get('content-type')?.startsWith('application/json')) {
                role = (await account.json()).role
              } else if (!account.ok && ![401, 404].includes(account.status)) {
                throw new Error('Account unavailable')
              }
              if (lifetime.signal.aborted) return
              dispose = mountOperations(element, {
                enterprise: Boolean(role && role !== 'super_admin'),
                open(panel) { ctx.layout.selectPanel(panel === 'business' ? 'local-trade-dashboard' : 'local-trade-knowledge') },
              })
            }
            void load().catch(() => {
              if (!lifetime.signal.aborted) element.textContent = t('error')
            })
            return () => { lifetime.abort(); dispose?.() }
          }, [t, revision])
          return h('div', { ref, style: { display: 'flex', flex: 1, minHeight: 0, minWidth: 0, height: '100%' } }, t('loading'))
        }
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key, locale: key }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: key, order: 51.5, locale: key, label: () => t('title'),
        }, Icon))
      },
    }
  },
})
