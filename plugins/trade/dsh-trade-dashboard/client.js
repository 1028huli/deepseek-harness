window.__ModuleLoader__.load({
  id: 'dsh-trade-dashboard',
  factory(require) {
    const {createElement:h, useEffect, useRef, useState} = require('react')
    const key = 'local-trade-dashboard'
    const knowledgeKey = 'local-trade-knowledge'
    const zh = {language:'zh-CN', title:'业务看板', loading:'正在读取业务数据…', error:'暂时无法读取业务看板。'}
    const en = {language:'en', title:'Business dashboard', loading:'Loading business data…', error:'Could not load the dashboard.'}
    function Icon({active,size}) {
      return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
        strokeWidth:active ? 1.9 : 1.6,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
      h('rect',{x:3.5,y:4.5,width:17,height:15,rx:2.5}),
      h('path',{d:'M8 15v-2m4 2V9m4 6v-4'}))
    }
    return {
      inject:['locale','slots','layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(key,{zh,en}))
        ctx.effect(() => ctx.locale.register(knowledgeKey,{zh:{title:'知识库',unavailable:'当前工作台未启用知识库。'},en:{title:'Knowledge base',unavailable:'Knowledge base is unavailable in this workspace.'}}))
        const t = ctx.locale.bind(key)
        async function openTarget(target, signal) {
          if (target.type === 'customers') {
            if (!signal.aborted) ctx.layout.selectPanel('local-customers')
            return
          }
          if (target.type === 'mail') {
            const {setDashboardMailTarget} = await import('/local-mail-center/mount.js')
            if (signal.aborted) return
            setDashboardMailTarget(target)
            try { ctx.layout.selectPanel('local-mail-center') }
            catch (error) { setDashboardMailTarget(undefined); throw error }
            return
          }
          const {setWorkbenchTarget} = await import('/local-acquisition/mount.js')
          if (signal.aborted) return
          setWorkbenchTarget(target)
          try { ctx.layout.selectPanel('local-customers') }
          catch (error) { setWorkbenchTarget(undefined); throw error }
        }
        function Panel({t}) {
          const ref = useRef(null)
          const [accountRevision,setAccountRevision] = useState(0)
          useEffect(() => {
            let disposed = false, unsubscribe
            void import('/trade-admin/account-client.js').then(({subscribeTradeAccount}) => {
              if (!disposed) unsubscribe = subscribeTradeAccount(()=>setAccountRevision(value=>value+1))
            }).catch(()=>{})
            return () => { disposed = true; unsubscribe?.() }
          },[])
          useEffect(() => {
            const element = ref.current
            const lifetime = new AbortController()
            let stop
            async function load() {
              const [{mount,dashboardText,askCompanyAssistant}, account] = await Promise.all([
                import('/local-trade-dashboard/panel.js'),
                fetch('/trade-admin/api/account',{cache:'no-store',signal:lifetime.signal}),
              ])
              let role, apiClient
              if (account.ok && account.headers.get('content-type')?.startsWith('application/json')) {
                ({role,apiClient} = await account.json())
              } else if (!account.ok && ![401,404].includes(account.status)) {
                throw Error('Workplace account could not be loaded')
              }
              if (lifetime.signal.aborted) return
              const text = dashboardText(t('language'))
              if (!role || role === 'super_admin') {
                stop = mount(element,text,openTarget)
                return
              }
              const workspace = role === 'admin' ? '/trade-admin/company' : '/trade-admin/workspace'
              stop = mount(element,text,apiClient ? openTarget : (target,signal)=>{
                if (signal.aborted) return
                const query = target.type === 'customer'
                  ? new URLSearchParams({section:'dashboard',customer:target.id})
                  : new URLSearchParams({section:target.type === 'customers' ? 'customers' : 'runs'})
                window.location.assign(workspace+'?'+query)
              },{
                companyMail:!apiClient,
                askAssistant:askCompanyAssistant,
                async readSummary(signal) {
                  const response = await fetch('/trade-admin/api/business/dashboard',{cache:'no-store',signal})
                  if (!response.ok) throw Error('Company dashboard request failed')
                  return (await response.json()).daily
                }
              })
            }
            void load().catch(()=>{
              if (!lifetime.signal.aborted) element.textContent = t('error')
            })
            return () => { lifetime.abort(); stop?.() }
          },[t,accountRevision])
          return h('div',{ref,style:{display:'flex',flex:'1',height:'100%',minHeight:0,minWidth:0,width:'100%'}},t('loading'))
        }
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key,locale:key},Panel))
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({
          name:'sidebar.panellist',id:key,order:51,locale:key,label:()=>t('title')
        },Icon))
        function KnowledgeIcon({active,size}) {
          return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
            strokeWidth:active ? 1.9 : 1.6,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
          h('path',{d:'M12 5.5c-2-1.6-4.6-2-8-1v14c3.4-1 6-.6 8 1 2-1.6 4.6-2 8-1v-14c-3.4-1-6-.6-8 1Zm0 0v14'}))
        }
        function KnowledgePanel({t}) {
          const ref = useRef(null)
          useEffect(()=>{
            const holder=ref.current
            let stopped=false,dispose,unsubscribe
            void Promise.all([import('/trade-admin/knowledge.js'),import('/trade-admin/account-client.js')])
              .then(async ([{mountKnowledge},{requestTradeAccount,subscribeTradeAccount}])=>{
                const account=await requestTradeAccount('account')
                if(stopped)return
                if(account.apiClient){
                  holder.textContent=t('unavailable')
                  return
                }
                const mount=()=>{dispose?.();dispose=mountKnowledge(holder)}
                mount()
                unsubscribe=subscribeTradeAccount(mount)
              }).catch(()=>{if(!stopped)holder.textContent='暂时无法打开知识库'})
            return ()=>{stopped=true;unsubscribe?.();dispose?.()}
          },[])
          return h('div',{ref,style:{display:'flex',flex:'1',height:'100%',minHeight:0,minWidth:0,width:'100%'}})
        }
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:knowledgeKey,locale:knowledgeKey},KnowledgePanel))
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:knowledgeKey,order:52,
          locale:knowledgeKey,label:()=>ctx.locale.bind(knowledgeKey)('title')},KnowledgeIcon))
      }
    }
  }
})
