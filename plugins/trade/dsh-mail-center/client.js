window.__ModuleLoader__.load({
  id: 'dsh-mail-center',
  factory(require) {
    const { createElement: h, useRef, useEffect } = require('react')
    const icons = require('@deepseek-ai/dsh-client-ui-primitives')
    const id = 'local-mail-center'
    function MailIcon({ active, size }) {
      return h(active ? icons.IconMailUnreadOutlineMedium : icons.IconMailUnreadOutlineRegular, { size })
    }
    function MailPanel({ t }) {
      const holder=useRef(null)
      useEffect(() => {
        let live=true, dispose
        const element=holder.current
        import('/local-mail-center/mount.js').then(async module => {
          if (!live) return
          const cleanup=await module.mount(element)
          if(live) dispose=cleanup
          else cleanup()
        }).catch(err=>{if(live) element.textContent=err.message})
        return () => {live=false;dispose?.()}
      },[])
      return h('div',{ref:holder,'aria-label':t('title'),style:{display:'flex',minHeight:0,minWidth:0,width:'100%',height:'100%',flex:'1 1 0'}},t('loading'))

    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, { zh: { loading: '正在加载…', title: '邮件中心' }, en: { loading: 'Loading…', title: 'Mail center' } }))
        const t = ctx.locale.bind(id)
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale: id }, MailPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id, order: 55, locale: id, label: () => t('title'),
        }, MailIcon))
      },
    }
  },
})
