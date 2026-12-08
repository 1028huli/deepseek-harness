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
  let rows = [],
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
  function drawTable() {
    const key = query.trim().toLowerCase(),
      filtered = rows.filter((r) =>
        [r.company, r.website, r.country, r.region, r.business].some((v) =>
          v?.toLowerCase().includes(key),
        ),
      )
    const pages = Math.max(1, Math.ceil(filtered.length / size))
    page = Math.min(page, pages - 1)
    main.querySelector('tbody').innerHTML =
      filtered
        .slice(page * size, (page + 1) * size)
        .map(
          (r) =>
            `<tr><td><button class="link" data-id="${esc(r.id)}">${esc(r.company)}</button></td><td>${link(r.website) || '—'}</td><td>${esc([r.country, r.region].filter(Boolean).join(' · ')) || '—'}</td><td>${r.contactCount}</td><td>${esc(r.business) || '—'}</td></tr>`,
        )
        .join('') || `<tr><td colspan="5">${esc(t('empty'))}</td></tr>`
    main.querySelector('footer').innerHTML =
      `<span>${filtered.length} ${esc(t('count'))} · ${page + 1}/${pages}</span><div>${button('prev', 'previous', page === 0 ? 'disabled' : '')} ${button('next', 'next', page + 1 === pages ? 'disabled' : '')}</div>`
  }
  async function list() {
    const token = ++version
    current = null
    main.innerHTML = `<header><h1>${esc(t('title'))}</h1>${button('refresh', 'refresh')}</header><section class="card"><div class="tools"><input type="search" aria-label="${esc(t('search'))}" placeholder="${esc(t('search'))}" value="${esc(query)}"></div><div class="scroll"><table><thead><tr>${['name', 'site', 'country', 'people', 'business'].map((k) => `<th>${esc(t(k))}</th>`).join('')}</tr></thead><tbody><tr><td colspan="5">${esc(t('loading'))}</td></tr></tbody></table></div><footer></footer></section>`
    try {
      const data = await api()
      if (token !== version) return
      rows = data.companies
      drawTable()
    } catch (e) {
      if (token === version)
        main.querySelector('tbody').innerHTML =
          `<tr><td class="error" colspan="5">${esc(e.message)}</td></tr>`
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
    if (!btn) return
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
