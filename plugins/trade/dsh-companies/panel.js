const endpoint = '/local-acquisition/api/prospect-companies'
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
function link(raw, label) {
  try {
    const url = new URL(raw)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return ''
    return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(label || url.hostname)}</a>`
  } catch {
    return ''
  }
}

export function mount(holder, t) {
  const root = holder.shadowRoot || holder.attachShadow({ mode: 'open' })
  root.innerHTML =
    '<link rel="stylesheet" href="/local-company-directory/panel.css"><main></main>'
  const main = root.querySelector('main'),
    life = new AbortController()
  let rows = null,
    query = '',
    page = 0,
    current = null,
    version = 0
  const size = 25
  async function api(path = '', method = 'GET', body) {
    const res = await fetch(endpoint + path, {
      method,
      signal: life.signal,
      cache: 'no-store',
      headers:
        method === 'GET'
          ? {}
          : { 'Content-Type': 'application/json', 'X-Acquisition-Edit': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw Error(data.message || t('error'))
    return data
  }
  const button = (action, label, extra = '') =>
    `<button type="button" data-action="${action}" ${extra}>${esc(t(label))}</button>`
  const field = (label, value) =>
    `<dl><dt>${esc(t(label))}</dt><dd>${value || '—'}</dd></dl>`
  const columns = ['name', 'site', 'country', 'people', 'business']
  const cell = (key, value) =>
    `<td role="cell" class="${key}"><span class="cell-label" aria-hidden="true">${esc(t(key))}</span><span class="cell-value">${value || '—'}</span></td>`
  function drawTable() {
    if (!rows) return
    const key = query.trim().toLowerCase(),
      filtered = rows.filter((r) =>
        [r.company, r.website, r.country, r.region, r.business].some((v) =>
          v?.toLowerCase().includes(key),
        ),
      )
    const pages = Math.max(1, Math.ceil(filtered.length / size))
    page = Math.min(page, pages - 1)
    const table = main.querySelector('table')
    const empty = main.querySelector('.empty-state')
    const noResults = filtered.length === 0
    table.hidden = noResults
    empty.hidden = !noResults
    empty.querySelector('h2').textContent = t(key ? 'empty' : 'emptyDirectory')
    empty.querySelector('p').hidden = Boolean(key)
    empty.querySelector('button').hidden = !key
    main.querySelector('tbody').innerHTML =
      filtered
        .slice(page * size, (page + 1) * size)
        .map(
          (r) =>
            `<tr role="row">${cell('name', `<button type="button" class="link" data-id="${esc(r.id)}">${esc(r.company)}</button>`)}${cell('site', link(r.website))}${cell('country', esc([r.country, r.region].filter(Boolean).join(' · ')))}${cell('people', esc(r.contactCount))}${cell('business', esc(r.business))}</tr>`,
        )
        .join('')
    main.querySelector('.count').textContent = `${filtered.length} ${t(filtered.length === 1 ? 'countOne' : 'count')}`
    main.querySelector('footer').hidden = pages <= 1
    main.querySelector('.page-number').textContent = `${page + 1} / ${pages}`
    main.querySelector('[data-action="prev"]').disabled = page === 0
    main.querySelector('[data-action="next"]').disabled = page + 1 === pages
  }
  async function list() {
    const token = ++version
    current = null
    if (!main.querySelector('.directory')) {
      main.innerHTML = `<header><h1>${esc(t('title'))}</h1>${button('refresh', 'refresh')}</header>
        <section class="directory card">
          <div class="tools"><input type="search" aria-label="${esc(t('search'))}" placeholder="${esc(t('search'))}" value="${esc(query)}"><span class="count" role="status"></span></div>
          <div class="load-error" hidden><p class="error" role="alert"></p>${button('refresh', 'retry')}</div>
          <div class="skeleton" role="status" aria-label="${esc(t('loading'))}"><span></span><span></span><span></span></div>
          <div class="empty-state" hidden><h2></h2><p>${esc(t('emptyHint'))}</p>${button('clear', 'clearSearch')}</div>
          <table role="table" hidden><thead role="rowgroup"><tr role="row">${columns.map((key) => `<th scope="col" role="columnheader" class="${key}">${esc(t(key))}</th>`).join('')}</tr></thead><tbody role="rowgroup"></tbody></table>
          <footer hidden><span class="page-number" role="status"></span><div class="page-actions">${button('prev', 'previous')}${button('next', 'next')}</div></footer>
        </section>`
      drawTable()
    }
    const loading = main.querySelector('.skeleton')
    const error = main.querySelector('.load-error')
    const refresh = main.querySelector('header button')
    refresh.setAttribute('aria-disabled', 'true')
    error.hidden = true
    loading.hidden = rows !== null
    try {
      const data = await api()
      if (token !== version) return
      rows = data.companies
      drawTable()
    } catch (e) {
      if (token === version) {
        error.querySelector('p').textContent = e.message
        error.hidden = false
      }
    } finally {
      if (token === version) {
        loading.hidden = true
        refresh.removeAttribute('aria-disabled')
      }
    }
  }
  async function summary(refresh) {
    const record = current,
      status = main.querySelector('[data-summary]'),
      btn = main.querySelector('[data-action="summary"]')
    btn.disabled = true
    status.textContent = t('generating')
    try {
      const data = await api('/' + record.id + '/summary', 'POST', { refresh })
      if (record !== current) return
      record.summary = data.summary
      status.textContent = data.summary
      btn.textContent = t('again')
    } catch (e) {
      if (record === current)
        status.textContent = [record.summary, e.message]
          .filter(Boolean)
          .join('\n')
    } finally {
      btn.disabled = false
    }
  }
  async function detail(id) {
    const token = ++version
    main.innerHTML = `<header>${button('back', 'back')}</header><section class="card">${esc(t('loading'))}</section>`
    try {
      const r = await api('/' + encodeURIComponent(id))
      if (version !== token) return
      current = r
      main.innerHTML = `<header><h1>${esc(r.company)}</h1>${button('back', 'back')}</header>
        <section class="card grid">${field('site', link(r.website, r.website))}${field('country', esc(r.country))}${field('region', esc(r.region))}${field('business', esc(r.business))}${field('source', esc(r.sources.join(' · ')))}${field('seen', esc(r.firstSeen?.slice(0, 10)))}${field('contacts', esc([...r.emails, ...r.phones].join(' · ')))}</section>
        <section class="card"><div class="section-head"><h2>${esc(t('summary'))}</h2>${button('summary', r.summary ? 'again' : 'generate')}</div><p data-summary class="preserve">${esc(r.summary || t('noEvidence'))}</p></section>
        <section class="card"><h2>${esc(t('people'))}（${r.people.length}）</h2>${r.people.length ? `<ul>${r.people.map((p) => `<li><strong>${esc(p.name)}</strong> ${esc(p.title)} ${link(p.linkedin, 'LinkedIn')}<br>${esc([...p.emails, ...p.phones].join(' · '))}</li>`).join('')}</ul>` : esc(t('noPeople'))}</section>
        <section class="card"><h2><label for="notes">${esc(t('notes'))}</label></h2><textarea id="notes" rows="3" maxlength="8000">${esc(r.notes)}</textarea><div class="notes-foot">${button('notes', 'save', 'class="primary"')}<small role="status"></small></div></section>
        <section class="card"><h2>${esc(t('evidence'))}</h2>${r.evidence.length ? `<ul>${r.evidence.map((e) => `<li>${link(e.url, e.url)}<br><small>${esc(e.text)}</small></li>`).join('')}</ul>` : esc(t('none'))}</section>`
      if (!r.summary && (r.business || r.evidence.some((e) => e.text)))
        void summary(false)
    } catch (e) {
      if (token === version)
        main.querySelector('section').textContent = e.message
    }
  }
  main.addEventListener('input', (e) => {
    if (e.target.type === 'search') {
      query = e.target.value
      page = 0
      drawTable()
    }
  })
  main.addEventListener('click', async (e) => {
    const btn = e.target.closest('button')
    if (!btn || btn.getAttribute('aria-disabled') === 'true') return
    if (btn.dataset.id) {
      void detail(btn.dataset.id)
      return
    }
    switch (btn.dataset.action) {
      case 'back':
        if (
          current &&
          main.querySelector('#notes')?.value !== current.notes &&
          !window.confirm(t('discard'))
        )
          return
        void list()
        break
      case 'refresh':
        void list()
        break
      case 'clear': {
        const search = main.querySelector('input[type="search"]')
        search.value = query = ''
        page = 0
        drawTable()
        search.focus()
        break
      }
      case 'next':
        page++
        drawTable()
        break
      case 'prev':
        page--
        drawTable()
        break
      case 'summary':
        void summary(true)
        break
      case 'notes': {
        const r = current,
          notes = main.querySelector('#notes').value,
          status = main.querySelector('[role="status"]')
        btn.disabled = true
        try {
          const data = await api('/' + r.id + '/notes', 'PUT', {
            notes,
            revision: r.revision,
          })
          r.notes = notes
          r.revision = data.revision
          status.textContent = t('saved')
        } catch (error) {
          status.textContent = error.message
        } finally {
          btn.disabled = false
        }
        break
      }
    }
  })
  void list()
  return () => {
    version++
    current = null
    life.abort()
    root.replaceChildren()
  }
}
