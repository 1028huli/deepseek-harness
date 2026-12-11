import { pickPreset, siteModes, websitePresets } from './website-presets.js'

const sections = { hero:'主视觉', highlights:'能力或服务要点', products:'产品目录', about:'公司介绍', inquiry:'询盘表单' }
const currencies = Intl.supportedValuesOf('currency')
const blank = () => ({ company: '', language: 'en', siteType: 'b2b', template: 'industrial', email: '', market: '',
  heading: '', intro: '', about: '', logo: '', heroImage: '', heroStyle: 'auto', formTitle: '', formNote: '',
  checkoutNote: '', currency: 'USD', pages: [], highlights: [], layout: Object.keys(sections), products: [] })

/**
 * Create the draft editor for Website Management.
 * @param {object} options - DOM helpers and the owner-authorized API caller.
 * @returns A function that mounts the builder in the selected tab.
 */
export function websiteBuilderPanel({ el, button, call, dateText }) {
  let selection = ''
  let drafts = []
  const working = new Map()
  const getDraft = (record) => ({ ...record, edits: 0, savedEdits: 0, busy: false, step: 0 })
  working.set('', getDraft({ id: '', revision: 0, content: blank() }))

  return function mount(parent) {
    const root = el('div', null, 'website-operations website-builder')
    parent.append(root)
    const header = el('header', null, 'website-operations-heading')
    const title = el('div')
    title.append(el('h2', '建站'), el('p', '选择站型、模板和站点语言，再编辑内容。'))
    header.append(title)
    const feedback = el('p', '', 'notice')
    feedback.setAttribute('role', 'status')
    const editor = el('div')
    root.append(header, feedback, editor)
    let changing = 0
    let stopPreview

    async function openDraft(id) {
      const request = ++changing
      feedback.textContent = ''
      try {
        if (!working.has(id)) {
          const record = await call('/builder/draft?' + new URLSearchParams({ id }))
          working.set(id, getDraft(record))
        }
        if (request !== changing || !root.isConnected) return
        selection = id
        paint()
      } catch (error) {
        if (request === changing) { feedback.textContent = error.message; paint() }
      }
    }

    function paint() {
      stopPreview?.()
      if (!root.isConnected) return
      const draft = working.get(selection)
      const data = draft.content
      const shop = data.siteType === 'b2c'
      const steps = ['站点设置', '首页与产品', '页面与导航', shop ? '商城结算' : '询盘表单', '预览与上线']
      const controls = el('div', null, 'actions')
      if (drafts.length) {
        const dropdown = el('select')
        dropdown.setAttribute('aria-label', '切换建站草稿')
        const choices = [new Option('新建官网草稿', ''), ...drafts.map((item) => new Option(item.name, item.id))]
        dropdown.replaceChildren(...choices)
        dropdown.value = selection
        dropdown.onchange = () => { void openDraft(dropdown.value) }
        controls.append(dropdown)
      }
      if (selection) controls.append(button('新建草稿', () => { void openDraft('') }))
      header.replaceChildren(title, controls)

      const rail = el('nav', null, 'website-builder-steps')
      rail.setAttribute('aria-label', '建站步骤')
      for (const [index, label] of steps.entries()) {
        const control = button(label, () => go(index))
        if (draft.step === index) control.setAttribute('aria-current', 'step')
        rail.append(control)
      }
      const section = el('section', null, 'card website-builder-content')
      section.append(el('h3', steps[draft.step]))
      const saveLabel = el('span', '', 'website-builder-save-label')
      const save = button('保存草稿', persist, 'primary')
      const footer = el('footer', null, 'website-builder-footer')
      const actions = el('div', null, 'actions')
      if (draft.step > 0) actions.append(button('上一步', () => go(draft.step - 1)))
      if (draft.step < steps.length - 1) actions.append(button('下一步', () => go(draft.step + 1)))
      actions.append(save)
      footer.append(saveLabel, actions)
      editor.replaceChildren(rail, section, footer)

      const changed = () => { draft.edits++; syncSave() }
      function syncSave() {
        const saved = draft.id && draft.edits === draft.savedEdits
        saveLabel.textContent = saved ? '已保存 · ' + dateText(draft.updatedAt) : '有未保存的草稿内容'
        save.disabled = draft.busy || Boolean(saved)
      }
      function go(step) {
        draft.step = step
        feedback.textContent = ''
        paint()
      }
      function field(target, obj, name, label, { rows = 0, length = 200, type = 'text', required = false } = {}) {
        const wrapper = el('label', label)
        const control = el(rows ? 'textarea' : 'input')
        control.value = obj[name] ?? ''
        control.maxLength = length
        control.required = required
        if (rows) control.rows = rows
        else control.type = type
        control.oninput = () => { obj[name] = control.value; changed() }
        wrapper.append(control)
        target.append(wrapper)
        return control
      }
      function pick(target, obj, name, label, options, afterChange) {
        const wrapper = el('label', label)
        const control = el('select')
        control.append(...options.map(([value, text]) => new Option(text,value)))
        control.value = obj[name]
        control.onchange = () => { obj[name] = control.value; changed(); afterChange?.() }
        wrapper.append(control)
        target.append(wrapper)
      }
      function check(target, obj, name, label) {
        const wrapper = el('label', null, 'website-builder-checkbox')
        const control = el('input')
        control.type = 'checkbox'
        control.checked = obj[name] !== false
        control.onchange = () => { obj[name] = control.checked; changed() }
        wrapper.append(control, document.createTextNode(label))
        target.append(wrapper)
      }
      function reorder(items, index, change, label) {
        const control = button(label, () => {
          const next = index + change
          const item = items[index]
          items[index] = items[next]
          items[next] = item
          changed()
          paint()
        })
        control.disabled = index + change < 0 || index + change >= items.length
        return control
      }
      function metadata(target, fields) {
        field(target, fields, 'seoTitle', 'SEO 标题', { length: 180 })
        field(target, fields, 'seoDescription', 'SEO 描述', { length: 500, rows: 2 })
      }
      async function persist() {
        if (draft.busy) return
        const edits = draft.edits
        const original = draft.id
        draft.busy = true
        syncSave()
        feedback.textContent = ''
        try {
          const record = await call('/builder/save', { id: original, revision: draft.revision, content: data })
          if (edits === draft.edits) draft.content = record.content
          Object.assign(draft, { id: record.id, revision: record.revision, updatedAt: record.updatedAt, savedEdits: edits })
          drafts = [{ id: record.id, name: record.content.company }, ...drafts.filter((item) => item.id !== record.id)]
          working.set(record.id, draft)
          if (!original) {
            working.set('', getDraft({ id: '', revision: 0, content: blank() }))
            if (selection === original) selection = record.id
          }
        } catch (error) {
          feedback.textContent = error.message
        } finally {
          draft.busy = false
          paint()
        }
      }
      function tiles(title, options, selected, choose, thumbnails = false) {
        const group = el('fieldset', null, 'website-choice-group')
        group.append(el('legend', title))
        const choices = el('div', null, 'website-choice-grid')
        for (const choice of options) {
          const tile = button('', () => { choose(choice.id); changed(); paint() }, 'website-choice')
          tile.setAttribute('aria-pressed', String(selected === choice.id))
          if (thumbnails) {
            const sample = el('span', null, 'website-template-sample')
            sample.dataset.template = choice.id
            sample.setAttribute('aria-hidden', 'true')
            sample.append(el('i'),el('i'),el('i'),el('i'),el('i'))
            tile.append(sample)
          }
          tile.append(el('strong', choice.title), el('span', choice.description, 'website-choice-description'))
          choices.append(tile)
        }
        group.append(choices)
        section.append(group)
      }
      function profiles() {
        function usePreset(mode, template) {
          const previous = pickPreset(data.siteType, data.template)
          const next = pickPreset(mode, template)
          if (previous && data.layout.join(',') === previous.layout.join(',')) data.layout = [...next.layout]
          data.siteType = next.mode
          data.template = next.id
        }
        tiles('选择站型', siteModes, data.siteType, (value) => {
          usePreset(value, data.template)
        })
        if (data.siteType) tiles('选择模板', websitePresets.filter((preset) => preset.mode === data.siteType),
          data.template, (value) => { usePreset(data.siteType, value) }, true)
        else section.append(el('p', '这是已有草稿。选定站型并保存后可生成新的发布版本。'))
        const fields = el('div', null, 'website-builder-fields')
        pick(fields, data, 'language', '站点语言', [['en','English'],['zh','简体中文']], paint)
        field(fields, data, 'company', '公司名称', { required: true, length: 120 })
        field(fields, data, 'email', '对外联系邮箱', { length: 254, type: 'email' })
        field(fields, data, 'market', '目标市场', { length: 100 })
        field(fields, data, 'logo', '品牌 Logo 的 HTTPS 图片地址（选填）', { length: 2048, type: 'url' })
        section.append(fields)
        field(section, data, 'about', '关于公司', { length: 4000, rows: 4 })
        if (data.language === 'en') section.append(el('p', '英文站的可见文案和 SEO 内容会检查中文。请使用英文图片和 Logo。'))
      }
      function content() {
        const hero = el('label', '首页主视觉')
        const styles = el('select')
        styles.append(new Option('自动匹配主产品', 'auto'), new Option('商务产品图片', 'standard'), new Option('V8 交互 3D', 'v8'))
        styles.value = data.heroStyle || 'auto'
        styles.onchange = () => { data.heroStyle = styles.value; changed() }
        hero.append(styles)
        section.append(hero)
        field(section, data, 'heading', '首页主标题', { length: 180 })
        field(section, data, 'intro', '首页简介', { length: 800, rows: 3 })
        field(section, data, 'heroImage', '首页横幅的 HTTPS 图片地址（选填）', { length:2048,type:'url' })
        const benefits = el('div', null, 'row website-builder-products-head')
        benefits.append(el('h3', '首页要点'), button('添加要点', () => {
          if (!data.highlights.length && !data.layout.includes('highlights')) {
            data.layout.splice(data.layout.indexOf('hero') + 1, 0, 'highlights')
          }
          data.highlights.push({title:'',description:''})
          changed()
          paint()
        }))
        section.append(benefits)
        for (const [index,item] of data.highlights.entries()) {
          const group = el('fieldset', null, 'website-builder-product')
          group.append(el('legend', item.title || '首页要点'))
          field(group,item,'title','要点标题',{length:120})
          field(group,item,'description','要点说明',{length:800,rows:2})
          group.append(button('移出要点', () => { data.highlights.splice(index,1); changed(); paint() }))
          section.append(group)
        }
        if (!data.siteType) pick(section, data, 'currency', '结算币种', currencies.map((code) => [code,code]))
        const productHeader = el('div', null, 'row website-builder-products-head')
        productHeader.append(el('h3', '产品目录'), button('添加产品', () => {
          data.products.push({ sku: '', title: '', description: '', image: '', category: '', listed: true, sales: 'inquiry', price: '' })
          changed()
          paint()
          editor.querySelector('.website-builder-product:last-of-type input')?.focus()
        }))
        section.append(productHeader)
        if (!data.products.length) section.append(el('p', '草稿里还没有产品。'))
        for (const [index, product] of data.products.entries()) {
          const card = el('fieldset', null, 'website-builder-product')
          card.append(el('legend', product.title || '新产品'))
          const fields = el('div', null, 'website-builder-fields')
          field(fields, product, 'sku', '产品编号', { length: 120, required: true })
          field(fields, product, 'title', '产品名称', { length: 200, required: true })
          field(fields, product, 'slug', '产品网址别名', { length: 80 }).placeholder = '留空时根据编号生成'
          field(fields, product, 'category', '产品分类', { length: 100 })
          field(fields, product, 'image', '图片 HTTPS 地址（选填）', { length: 2048, type: 'url' })
          if (!data.siteType) pick(fields, product, 'sales', '成交方式', [['inquiry','仅询单'],['purchase','仅购买'],['both','询单和购买']])
          if (shop || !data.siteType) field(fields, product, 'price', '购买价格（按结算币种）', { length: 16 }).inputMode = 'decimal'
          check(fields, product, 'listed', '在此版本的目录中展示')
          card.append(fields)
          field(card, product, 'description', '产品详情', { length: 2400, rows: 3 })
          metadata(card, product)
          card.append(button('移出草稿目录', () => { data.products.splice(index, 1); changed(); paint() }))
          section.append(card)
        }
      }
      function pages() {
        const homepage = el('fieldset', null, 'website-builder-product')
        homepage.append(el('legend', '首页 SEO 与区块顺序'))
        metadata(homepage, data)
        for (const [index,id] of data.layout.entries()) {
          if (shop && id === 'inquiry') continue
          const line = el('div', null, 'row website-builder-page-row')
          line.append(el('span', sections[id]), reorder(data.layout,index,-1,'上移'), reorder(data.layout,index,1,'下移'))
          if (id !== 'hero') line.append(button('隐藏', () => { data.layout.splice(index,1); changed(); paint() }))
          homepage.append(line)
        }
        for (const id of Object.keys(sections).filter((id) => (!shop || id !== 'inquiry') && !data.layout.includes(id))) {
          homepage.append(button('添加「' + sections[id] + '」', () => { data.layout.push(id); changed(); paint() }))
        }
        section.append(homepage)
        const header = el('div', null, 'row website-builder-products-head')
        header.append(el('h3', '独立页面'), button('新建页面', () => {
          data.pages.push({ title:'',slug:'',inMenu:true,blocks:[{heading:'',body:'',image:''}] })
          changed()
          paint()
        }))
        section.append(header)
        for (const [index,page] of data.pages.entries()) {
          const card = el('fieldset', null, 'website-builder-product')
          card.append(el('legend', page.title || '新页面'))
          const fields = el('div', null, 'website-builder-fields')
          field(fields,page,'title','页面名称',{ length:120,required:true })
          field(fields,page,'slug','页面网址别名',{ length:80 }).placeholder = '留空时根据名称生成'
          check(fields,page,'inMenu','显示在官网导航')
          card.append(fields)
          metadata(card,page)
          const controls = el('div', null, 'actions')
          controls.append(reorder(data.pages,index,-1,'页面上移'),reorder(data.pages,index,1,'页面下移'),
            button('添加内容块', () => { page.blocks.push({heading:'',body:'',image:''}); changed(); paint() }),
            button('移出草稿页面', () => { data.pages.splice(index,1); changed(); paint() }))
          for (const [position,block] of page.blocks.entries()) {
            const contentBlock = el('fieldset', null, 'website-builder-product website-builder-block')
            contentBlock.append(el('legend', block.heading || '内容块'))
            field(contentBlock,block,'heading','区块标题',{ length:180 })
            field(contentBlock,block,'body','区块正文',{length:4000,rows:3})
            field(contentBlock,block,'image','区块图片 HTTPS 地址',{length:2048,type:'url'})
            const blockActions = el('div', null, 'actions')
            blockActions.append(reorder(page.blocks,position,-1,'区块上移'),reorder(page.blocks,position,1,'区块下移'),
              button('移出内容块', () => { page.blocks.splice(position,1); changed(); paint() }))
            contentBlock.append(blockActions)
            card.append(contentBlock)
          }
          card.append(controls)
          section.append(card)
        }
      }
      function inquiry() {
        field(section, data, 'formTitle', '表单标题', { length: 120 })
        field(section, data, 'formNote', '给访客的填写说明', { length: 1200, rows: 4 })
        section.append(el('p', '表单包含姓名、邮箱、公司、国家或地区、意向产品和采购需求。'))
      }
      function checkout() {
        pick(section, data, 'currency', '结算币种', currencies.map((code) => [code,code]))
        field(section, data, 'checkoutNote', '结算说明', { length:1200,rows:4 })
      }
      function preview() {
        const controls = el('div', null, 'actions')
        const versions = el('select')
        versions.setAttribute('aria-label', '预览版本')
        versions.append(new Option('当前草稿', ''))
        const pages = el('select')
        pages.setAttribute('aria-label', '预览页面')
        pages.append(new Option('首页', 'home'), new Option('产品目录', 'catalog'))
        pages.append(shop ? new Option('购物车与结算', 'cart') : new Option('询盘表单', 'inquiry'))
        const frame = el('iframe', null, 'website-builder-preview')
        frame.title = '官网内部预览'
        frame.setAttribute('sandbox', '')
        frame.referrerPolicy = 'no-referrer'
        frame.hidden = true
        const originWindow = document.defaultView
        const previewEvents = new originWindow.AbortController()
        stopPreview = () => previewEvents.abort()
        let revision = 0
        let routes = new Set()
        let buyable = new Set()
        let leadSku = ''
        const cart = new Map()

        async function show(page) {
          const token = ++revision
          open.disabled = true
          feedback.textContent = ''
          try {
            const dataSource = versions.value ? { release:{id:draft.id,revision:Number(versions.value)} } : {content:data}
            const basket = [...cart].map(([sku,quantity]) => ({ sku,quantity }))
            const result = await call('/builder/preview', { ...dataSource, page, cart:basket, leadSku })
            if (previewEvents.signal.aborted || token !== revision) return
            if (result.routes) {
              routes = new Set(result.routes.map((entry) => entry.route))
              buyable = new Set(result.buyable)
              pages.replaceChildren(...result.routes.map(({route,label}) => new Option(label,route)))
              pages.value = result.page
            }
            frame.setAttribute('sandbox', result.interactive ? 'allow-scripts' : '')
            frame.srcdoc = result.html
            frame.hidden = false
          } catch (error) {
            if (token === revision && !previewEvents.signal.aborted) {
              frame.hidden = true
              frame.removeAttribute('srcdoc')
              feedback.textContent = error.message
            }
          } finally { if (token === revision) open.disabled = false }
        }
        const open = button('生成内部预览', () => { void show(pages.value) }, 'primary')
        pages.onchange = () => { void show(pages.value) }
        versions.onchange = () => { cart.clear(); leadSku = ''; void show('home') }
        originWindow.addEventListener('message', (event) => {
          if (frame.hidden || event.source !== frame.contentWindow || event.origin !== 'null') return
          const command = event.data
          if (command?.type !== 'dsh-site-preview') return
          if (routes.has(command.route)) {
            leadSku = command.route === 'inquiry' && typeof command.sku === 'string' ? command.sku : ''
            void show(command.route)
          } else if (buyable.has(command.sku) && ['add','subtract','remove'].includes(command.cartAction)) {
            const current = cart.get(command.sku) ?? 0
            const count = command.cartAction === 'add' ? Math.min(9999,current+1)
              : command.cartAction === 'subtract' ? current-1 : 0
            if (count > 0) cart.set(command.sku,count)
            else cart.delete(command.sku)
            void show('cart')
          }
        }, { signal:previewEvents.signal })
        async function listReleases(selected = versions.value) {
          if (!draft.id) return
          const { releases } = await call('/builder/releases?' + new URLSearchParams({id:draft.id}))
          if (previewEvents.signal.aborted) return
          versions.replaceChildren(new Option('当前草稿',''), ...releases.map((item) =>
            new Option('版本 ' + item.revision + ' · ' + dateText(item.createdAt), String(item.revision))))
          versions.value = selected
        }
        const release = button('生成发布版本', async () => {
          release.disabled = true
          try {
            const result = await call('/builder/release', {id:draft.id,revision:draft.revision})
            await listReleases(String(result.revision))
            cart.clear()
            await show('home')
            if (!previewEvents.signal.aborted) feedback.textContent = '已生成版本 ' + result.revision + '，等待正式发布。'
          } catch (error) { feedback.textContent = error.message }
          finally { release.disabled = false }
        })
        release.disabled = !draft.id || !data.siteType || draft.edits !== draft.savedEdits
        controls.append(versions,pages,open,release)
        section.append(controls,frame)
        const launch = el('div', null, 'website-builder-launch')
        launch.append(el('span','待绑定正式域名','website-pill warning'),
          el('p', shop ? '内部预览可核对商品、购物车与结算。正式收单与收款需要绑定域名并配置服务。' : '内部预览可核对产品目录和询盘表单。接收正式询盘需要绑定域名。'))
        section.append(launch)
        void listReleases().catch((error) => { feedback.textContent = error.message })
      }
      switch (draft.step) {
        case 0: profiles(); break
        case 1: content(); break
        case 2: pages(); break
        case 3: shop ? checkout() : inquiry(); break
        case 4: preview(); break
      }
      syncSave()
    }

    paint()
    void call('/builder/drafts').then((result) => {
      if (!root.isConnected) return
      drafts = result.drafts
      paint()
    }).catch((error) => { feedback.textContent = error.message })
    return () => stopPreview?.()
  }
}
