window.__ModuleLoader__.load({
  id: 'dsh-acquisition',
  factory(require) {
    const { createElement: h, useRef, useEffect } = require('react')
    const icons = require('@deepseek-ai/dsh-client-ui-primitives')
    const id = 'local-acquisition'
    function AcquisitionIcon({ active, size }) {
      return h(active ? icons.IconSearchOutlineMedium : icons.IconSearchOutlineRegular, { size })
    }
    function Panel({ t, page = "search" }) {
      const holder=useRef(null)
      useEffect(() => {
        let live=true, dispose
        const element=holder.current
        import('/local-acquisition/mount.js').then(async module => {
          if (!live) return
          const cleanup=await module.mount(element,page)
          if(live) dispose=cleanup
          else cleanup()
        }).catch(err=>{if(live) element.textContent=err.message})
        return () => {live=false;dispose?.()}
      },[page])
      return h('div',{ref:holder,'aria-label':t('title'),style:{display:'flex',minHeight:0,minWidth:0,width:'100%',height:'100%',flex:'1 1 0'}},t('loading'))

    }
    const AcquisitionPanel = props => h(Panel, props)
    const CustomersPanel = props => h(Panel, {...props, page:'customers'})
    function CustomersIcon({active,size}) {return h(active?icons.IconUsersOutlineMedium:icons.IconUsersOutlineRegular,{size})}
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, { zh: { loading: '正在加载…', title: '自动化获客' }, en: { loading: 'Loading…', title: 'Customer acquisition' } }))
        const customerId='local-customers'
        ctx.effect(()=>ctx.locale.register(customerId,{zh:{title:'客户管理',loading:'正在加载…'},en:{title:'Customers',loading:'Loading…'}}))
        const customerText=ctx.locale.bind(customerId)
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:customerId,locale:customerId},CustomersPanel))
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:customerId,order:53,locale:customerId,label:()=>customerText('title')},CustomersIcon))
        const t = ctx.locale.bind(id)
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale: id }, AcquisitionPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id, order: 54, locale: id, label: () => t('title'),
        }, AcquisitionIcon))
      },
    }
  },
})
