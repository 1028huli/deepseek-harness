window.__ModuleLoader__.load({
  id: 'dsh-seo-geo',
  factory(require) {
    const { createElement: h, useEffect, useRef } = require('react')
    const key = 'local-seo-geo'
    function Panel({ openSkillDraft, navigate }) {
      const ref = useRef(null)
      useEffect(() => {
        let live = true
        let stop
        const element = ref.current
        import('/local-seo-geo/panel.js').then(({ mount }) => {
          if (live) stop = mount(element, openSkillDraft, navigate)
        }).catch(() => {
          if (live) element.textContent = '网站管理加载失败'
        })
        return () => { live = false; stop?.() }
      }, [openSkillDraft, navigate])
      return h('div', { ref, style: { display: 'flex', flex: 1, minWidth: 0, minHeight: 0 } }, '正在加载…')
    }
    function Icon({ size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
      h('rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2.5 }),
      h('path', { d: 'M4 9.5h16M8 13h4m-4 3h8' }))
    }
    return {
      inject: ['locale', 'slots', 'uiWorkspace', 'layout'],
      apply(ctx) {
        const openSkillDraft = (prompt) => {
          ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
        }
        function openPanel(setTarget, target, panel) {
          setTarget(target)
          try { ctx.layout.selectPanel(panel) }
          catch (error) { setTarget(undefined); throw error }
        }
        const navigate = {
          async customer(customerId) {
            const { setWorkbenchTarget } = await import('/local-acquisition/mount.js')
            openPanel(setWorkbenchTarget, { customerId }, 'local-customers')
          },
          async mail(inquiry) {
            const { setDashboardMailTarget } = await import('/local-mail-center/mount.js')
            const subject = 'Re: ' + (inquiry.product || inquiry.company || 'Website inquiry')
            openPanel(setDashboardMailTarget, {
              inquiry: { id: inquiry.id, to: inquiry.email, message: inquiry.message, subject: subject.replace(/\s+/g, ' ') },
            }, 'local-mail-center')
          },
        }
        const t = ctx.locale.bind(key)
        ctx.effect(() => ctx.locale.register(key, { zh: { title: '网站管理' }, en: { title: 'Website management' } }))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key, locale: key, inject: () => ({ openSkillDraft, navigate }),
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: key, order: 53, locale: key, label: () => t('title'),
        }, Icon))
      },
    }
  },
})
