window.__ModuleLoader__.load({
  id: 'dsh-companies',
  factory(require) {
    const { createElement: h, useRef, useEffect } = require('react')
    const icons = require('@deepseek-ai/dsh-client-ui-primitives')
    const key = 'local-company-directory'
    const zh = {
      title: '公司管理',
      loading: '正在读取公司资料…',
      search: '搜索公司、官网、国家或地区',
      refresh: '刷新',
      name: '公司名称',
      country: '国家 / 地区',
      region: '州省 / 城市',
      site: '公司官网',
      people: '联系人',
      business: '主营业务',
      summary: 'AI 公司摘要',
      notes: '销售备注',
      save: '保存备注',
      saved: '备注已保存',
      generate: '生成摘要',
      again: '重新生成',
      generating: '正在根据采集资料生成…',
      contacts: '公开联系方式',
      evidence: '资料来源',
      back: '返回公司列表',
      empty: '没有符合条件的公司',
      emptyDirectory: '暂无公司资料',
      emptyHint: '自动化获客采集到的公司会显示在这里',
      clearSearch: '清除搜索',
      retry: '重试',
      noPeople: '暂无具名联系人',
      previous: '上一页',
      next: '下一页',
      count: '家公司',
      countOne: '家公司',
      source: '采集渠道',
      seen: '首次采集',
      none: '暂无资料',
      error: '读取失败，请确认获客插件已启用后重试',
      noEvidence: '暂无可用于生成摘要的业务资料',
      discard: '离开并放弃未保存的备注？',
    }
    const en = {
      title: 'Companies',
      loading: 'Loading companies…',
      search: 'Search companies, websites or locations',
      refresh: 'Refresh',
      name: 'Company',
      country: 'Country / region',
      region: 'State / city',
      site: 'Website',
      people: 'Contacts',
      business: 'Business',
      summary: 'AI company summary',
      notes: 'Sales notes',
      save: 'Save notes',
      saved: 'Notes saved',
      generate: 'Generate summary',
      again: 'Regenerate',
      generating: 'Generating from collected evidence…',
      contacts: 'Public contact details',
      evidence: 'Sources',
      back: 'Back to companies',
      empty: 'No matching companies',
      emptyDirectory: 'No companies yet',
      emptyHint: 'Companies collected through Customer acquisition appear here.',
      clearSearch: 'Clear search',
      retry: 'Retry',
      noPeople: 'No named contacts',
      previous: 'Previous',
      next: 'Next',
      count: 'companies',
      countOne: 'company',
      source: 'Discovery channel',
      seen: 'First collected',
      none: 'No data',
      error:
        'Unable to read companies. Check that the acquisition plugin is enabled.',
      noEvidence: 'Business evidence is needed for a summary',
      discard: 'Leave without saving your notes?',
    }
    function Icon({ active, size }) {
      return h(
        active ? icons.IconUsersOutlineMedium : icons.IconUsersOutlineRegular,
        { size },
      )
    }
    function Panel({ t }) {
      const ref = useRef(null)
      useEffect(() => {
        let live = true,
          stop
        import('/local-company-directory/panel.js')
          .then(({ mount }) => {
            if (live) stop = mount(ref.current, t)
          })
          .catch((e) => {
            if (live) ref.current.textContent = e.message
          })
        return () => {
          live = false
          stop?.()
        }
      }, [t])
      return h(
        'div',
        {
          ref,
          style: {
            display: 'flex',
            height: '100%',
            minWidth: 0,
            width: '100%',
          },
        },
        t('loading'),
      )
    }
    return {
      inject: ['locale', 'slots'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(key, { zh, en }))
        const t = ctx.locale.bind(key)
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key, locale: key }, Panel),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: key,
              order: 52,
              locale: key,
              label: () => t('title'),
            },
            Icon,
          ),
        )
      },
    }
  },
})
