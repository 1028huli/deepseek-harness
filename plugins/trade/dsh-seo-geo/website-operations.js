const inquiryStates = { new: '待处理', following: '跟进中', handled: '已处理' }

function productState(row) {
  if (row.desired && row.applied_revision < row.revision) {
    const action = row.desired === 'visible' ? '上架' : '下架'
    return [action + (row.check_error ? '待复核' : '待核验'), 'warning']
  }
  if (row.check_error) return ['核验失败', 'warning']
  if (!row.checked_at) return ['未核验', 'neutral']
  if (Date.now() - Date.parse(row.checked_at) > 10 * 60_000) return ['待重新核验', 'warning']
  return row.observed === 'visible' ? ['已上架', 'success'] : ['已下架', 'neutral']
}

function link(el, text, url) {
  const anchor = el('a', text)
  anchor.href = url
  anchor.rel = 'noopener noreferrer'
  anchor.target = '_blank'
  return anchor
}

async function crm(path, signal, data) {
  const res = await fetch('/local-acquisition' + path, {
    signal, cache: 'no-store',
    ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Acquisition-Edit': '1' }, body: JSON.stringify(data) }),
  })
  if (res.status === 403) throw new Error('当前账号无法访问客户管理')
  const result = await res.json()
  if (!res.ok) throw new Error(result.message || '客户管理暂时无法访问')
  return result
}

/**
 * Render the selected site's product or inquiry data in a website management tab.
 * @param {object} options - Panel helpers, site API and workbench navigation.
 * @returns A render function for website operations.
 */
export function websiteWorkspace({ el, button, dateText, call, navigate, signal }) {
  let serial = 0
  let page = 0
  let currentSite
  let currentTab
  const badge = (label, kind) => el('span', label, 'website-pill ' + kind)

  function modal(parent, title) {
    const dialog = el('dialog', null, 'website-dialog')
    dialog.append(el('h2', title))
    dialog.setAttribute('aria-label', title)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    parent.append(dialog)
    dialog.showModal()
    return dialog
  }

  return function show(parent, tab, site, add) {
    const token = ++serial
    if (currentSite !== site?.id || currentTab !== tab) page = 0
    currentSite = site?.id
    currentTab = tab
    const surface = el('div', null, 'website-operations')
    parent.append(surface)
    const isProducts = tab === 'products'
    const heading = el('header', null, 'website-operations-heading')
    const title = isProducts ? '产品管理' : '询单收件箱'
    heading.append(el('h2', title))
    surface.append(heading)
    const message = el('p', '', 'notice')
    message.setAttribute('role', 'status')
    surface.append(message)
    const error = (err) => { if (surface.isConnected) message.textContent = err.message }
    if (!site) {
      const empty = el('section', null, 'card empty')
      empty.append(el('h3', '添加官网后开始'), el('p', isProducts ? '添加官网并接通发布接口后可管理产品上下架。' : '添加官网并接通表单接口后，客户询单会出现在这里。'), add)
      surface.append(empty)
      return
    }
    const body = el('div')
    surface.append(body)
    const post = (mode, values = {}) => call('/commerce/' + mode, { ...values, siteId: site.id })
    const refresh = () => {
      body.textContent = '正在读取…'
      return call('/commerce?' + new URLSearchParams({ siteId: site.id, page }))
        .then((data) => {
          if (!surface.isConnected || token !== serial) return
          body.replaceChildren()
          if (isProducts) renderProducts(data)
          else renderInquiries(data)
        })
        .catch((err) => { body.replaceChildren(); error(err) })
    }
    const run = (event, action, update = true) => {
      const control = event.currentTarget
      if (control.disabled) return
      control.disabled = true
      message.textContent = ''
      void Promise.resolve().then(action).then(() => update && refresh()).catch(error).finally(() => { control.disabled = false })
    }
    function connect(replacing) {
      const popup = modal(surface, '官网接入')
      const notice = el('p', replacing ? '生成新密钥后旧密钥会失效。' : '将接入密钥配置在官网服务端。')
      const generate = button(replacing ? '更换密钥' : '生成接入密钥', (event) => run(event, async () => {
        const { key, siteId } = await post('connect')
        const details = el('dl', null, 'website-inquiry-details')
        for (const [label, value] of [
          ['站点编号', siteId], ['接口路径', '/local-seo-geo/connect/website'], ['接入密钥', key],
        ]) details.append(el('dt', label), el('dd', value, 'website-copy'))
        notice.textContent = '密钥仅在这里显示一次。'
        generate.replaceWith(details)
      }), 'primary')
      popup.append(notice, generate, button('关闭', () => popup.close()))
    }
    function createProduct() {
      const popup = modal(surface, '登记官网产品')
      const form = el('form')
      for (const [key, label, max] of [
        ['sku', '官网产品编号', 120], ['name', '产品名称', 200], ['url', '官网产品网址', 2048],
        ['description', '产品简介', 2400],
      ]) {
        const field = el('label', label)
        const input = el(key === 'description' ? 'textarea' : 'input')
        input.name = key
        input.required = key !== 'description'
        input.maxLength = max
        if (key === 'url') { input.type = 'url'; input.placeholder = site.url }
        field.append(input)
        form.append(field)
      }
      const actions = el('div', null, 'actions')
      const warning = el('p', '', 'notice')
      warning.setAttribute('role', 'status')
      const save = el('button', '保存产品', 'primary')
      actions.append(button('取消', () => popup.close()), save)
      form.append(warning, actions)
      form.onsubmit = async (event) => {
        event.preventDefault()
        if (save.disabled) return
        save.disabled = true
        warning.textContent = ''
        try {
          await post('products', Object.fromEntries(new FormData(form)))
          popup.close()
          await refresh()
        } catch (err) { warning.textContent = err.message }
        finally { save.disabled = false }
      }
      popup.append(form)
      form.querySelector('input').focus()
    }
    function table(headings) {
      const frame = el('div', null, 'website-table')
      const table = el('table')
      const header = el('thead')
      const titles = el('tr')
      for (const key of headings) titles.append(el('th', key))
      header.append(titles)
      const tbody = el('tbody')
      table.append(header, tbody)
      frame.append(table)
      return { frame, tbody }
    }
    function paginate(total) {
      if (total <= 50) return
      const pages = el('div', null, 'actions')
      const prev = button('上一页', () => { page--; void refresh() })
      const next = button('下一页', () => { page++; void refresh() })
      prev.disabled = page === 0
      next.disabled = (page + 1) * 50 >= total
      pages.append(prev, el('span', '第 ' + (page + 1) + ' 页'), next)
      body.append(pages)
    }
    function renderProducts(data) {
      const ready = Boolean(data.connection?.seen_at)
      const hint = data.connection ? (ready ? '官网接口已接通' : '等待官网连接') : '官网接口未接入'
      const tools = el('div', null, 'actions')
      tools.append(badge(hint, ready ? 'success' : 'warning'), button('官网接入', () => connect(Boolean(data.connection))),
        button('登记产品', createProduct, 'primary'))
      body.append(tools)
      if (!data.products.length) {
        body.append(el('p', '暂无产品记录', 'card empty'))
        return
      }
      const { frame, tbody } = table(['产品', '官网状态', '最近核验', '操作'])
      for (const row of data.products) {
        const line = el('tr')
        const label = el('td')
        label.append(link(el, row.name, row.url), el('small', row.sku))
        const state = el('td')
        state.append(badge(...productState(row)))
        if (row.checked_at && row.applied_revision < row.revision && row.observed) {
          state.append(el('small', row.observed === 'visible' ? '官网仍在展示' : '官网尚未展示'))
        }
        if (row.check_error) state.append(el('small', row.check_error))
        const actions = el('td')
        const controls = el('div', null, 'actions')
        for (const [visibility, label] of [['visible', '上架'], ['hidden', '下架']]) {
          const item = button(label, (event) => run(event, () => post('publish', { id: row.id, visibility, revision: row.revision })))
          item.disabled = !ready || (row.applied_revision < row.revision && row.desired === visibility)
            || (!row.check_error && Boolean(row.checked_at) && row.observed === visibility && row.applied_revision === row.revision)
          controls.append(item)
        }
        controls.append(button('核验官网', (event) => run(event, () => post('verify', { id: row.id }))))
        actions.append(controls)
        line.append(label, state, el('td', dateText(row.checked_at)), actions)
        tbody.append(line)
      }
      body.append(frame)
      paginate(data.productCount)
    }

    function showInquiry(row) {
      const popup = modal(surface, '询单详情')
      const detail = el('dl', null, 'website-inquiry-details')
      for (const [name, value] of [
        ['联系人', row.contact], ['邮箱', row.email], ['公司', row.company], ['国家或地区', row.country],
        ['产品', row.product], ['收到时间', dateText(row.received_at)], ['来源网页', row.source_url],
      ]) {
        if (!value) continue
        const text = el('dd')
        text.append(name === '来源网页' ? link(el, value, value) : document.createTextNode(value))
        detail.append(el('dt', name), text)
      }
      const relationship = el('div', null, 'website-customer-controls')
      const actions = el('div', null, 'actions')
      const state = el('select')
      state.setAttribute('aria-label', '询单处理状态')
      for (const [value, label] of Object.entries(inquiryStates)) state.append(new Option(label, value))
      state.value = row.status
      state.onchange = async () => {
        state.disabled = true
        try { await post('inquiry-status', { id: row.id, status: state.value }); row.status = state.value; await refresh() }
        catch (err) { state.value = row.status; showError(err) }
        finally { state.disabled = false }
      }
      const warning = el('p', '', 'notice')
      warning.setAttribute('role', 'status')
      const showError = (err) => { warning.textContent = err.message }
      function dialogAction(action) {
        return async (event) => {
          const item = event.currentTarget
          item.disabled = true
          warning.textContent = ''
          try { await action() } catch (err) { showError(err) }
          finally { item.disabled = false }
        }
      }
      async function associate(id) {
        await post('link', { id: row.id, customerId: id })
        row.customer_id = id
        renderCustomer()
        await refresh()
      }
      function renderCustomer() {
        if (row.customer_id) {
          relationship.replaceChildren(badge('已关联客户', 'success'),
            button('打开客户跟进', dialogAction(() => navigate.customer(row.customer_id))))
          return
        }
        relationship.replaceChildren(button('关联客户', dialogAction(async () => {
          const { rows } = await crm('/customers', signal)
          const records = [...new Map(rows.filter((item) => item.customerId).map((item) => [item.customerId, item])).values()]
          const exact = records.filter((item) => item.emails.some((email) => email.toLowerCase() === row.email))
          const search = el('input')
          search.setAttribute('aria-label', '搜索已有客户')
          search.placeholder = '搜索已有客户的公司、联系人或邮箱'
          const select = el('select')
          select.setAttribute('aria-label', '已有客户')
          const match = button('关联所选客户', dialogAction(() => associate(select.value)))
          const add = button('新建客户并关联', dialogAction(async () => {
            if (exact.length) throw new Error('已有此邮箱的客户，请选择客户后关联')
            const { customer } = await crm('/api/customers', signal, {
              company: row.company || row.contact, country: row.country || '未知', contact: row.contact,
              email: row.email, nextReminder: '', source: '官网询单',
            })
            await associate(customer.id)
          }), 'primary')
          add.disabled = Boolean(exact.length)
          function results() {
            const key = search.value.trim().toLowerCase()
            const found = key ? records.filter((item) => [item.company, item.contact, ...item.emails]
              .some((text) => String(text || '').toLowerCase().includes(key))) : exact
            select.replaceChildren(new Option('选择已有客户', ''), ...found.slice(0, 30).map((item) =>
              new Option([item.company, item.country, item.emails[0]].filter(Boolean).join(' · '), item.customerId)))
            if (found.length === 1) select.value = found[0].customerId
            match.disabled = !select.value
          }
          search.oninput = results
          select.onchange = () => { match.disabled = !select.value }
          relationship.replaceChildren(search, select, match, add)
          results()
        })))
      }
      renderCustomer()
      actions.append(state, button('到邮件中心回复', dialogAction(() => navigate.mail(row)), 'primary'),
        button('关闭', () => popup.close()))
      popup.append(detail, el('h3', '询单内容'), el('p', row.message, 'website-inquiry-message'), relationship, warning, actions)
    }
    function renderInquiries(data) {
      const metrics = el('div', null, 'website-metrics website-inquiry-metrics')
      for (const [label, value] of [['全部询单', data.counts.total], ['待处理', data.counts.pending]]) {
        const card = el('div', null, 'card website-metric')
        card.append(el('span', label), el('strong', value))
        metrics.append(card)
      }
      body.append(metrics)
      if (!data.inquiries.length) {
        body.append(el('p', data.connection ? '暂无官网询单' : '请在「产品管理」接通官网接口后，再配置站点的询单表单。', 'card empty'))
        return
      }
      const { frame, tbody } = table(['联系人 / 公司', '产品 / 询单内容', '接收时间', '处理状态', '操作'])
      for (const row of data.inquiries) {
        const line = el('tr')
        const contact = el('td', row.company || row.contact)
        contact.append(el('small', [row.country, row.email].filter(Boolean).join(' · ')))
        const product = el('td', row.product || '—')
        product.append(el('small', row.message, 'website-inquiry-preview'))
        const status = el('td')
        status.append(badge(inquiryStates[row.status], row.status === 'new' ? 'warning' : 'success'))
        const actions = el('td')
        actions.append(button('查看并处理', () => showInquiry(row)))
        line.append(contact, product, el('td', dateText(row.received_at)), status, actions)
        tbody.append(line)
      }
      body.append(frame)
      paginate(data.counts.total)
    }
    heading.append(button('刷新', () => { void refresh() }))
    void refresh()
  }
}
