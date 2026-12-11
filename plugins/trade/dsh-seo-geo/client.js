window.__ModuleLoader__.load({
  id: 'dsh-seo-geo',
  factory(require) {
    const { createElement: h, useEffect, useRef } = require('react')
    const key = 'local-seo-geo'
    function Panel({ openSkillDraft }) {
      const ref = useRef(null)
      useEffect(() => {
        let live = true
        let stop
        const element = ref.current
        import('/local-seo-geo/panel.js').then(({ mount }) => {
          if (live) stop = mount(element, openSkillDraft)
        }).catch(() => {
          if (live) element.textContent = 'SEO / GEO 工作台加载失败'
        })
        return () => { live = false; stop?.() }
      }, [openSkillDraft])
      return h('div', { ref, style: { display: 'flex', flex: 1, minWidth: 0, minHeight: 0 } }, '正在加载…')
    }
    function Icon({ size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
      h('circle', { cx: 10, cy: 10, r: 5.5 }),
      h('path', { d: 'm14 14 5 5M7 11l2-2 2 1 2-3' }))
    }
    return {
      inject: ['locale', 'slots', 'uiWorkspace'],
      apply(ctx) {
        const openSkillDraft = (prompt) => {
          ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
        }
        ctx.effect(() => ctx.locale.register(key, { zh: { title: 'SEO / GEO' }, en: { title: 'SEO / GEO' } }))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key, locale: key, inject: () => ({ openSkillDraft }),
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: key, order: 53, locale: key, label: () => 'SEO / GEO',
        }, Icon))
      },
    }
  },
})
