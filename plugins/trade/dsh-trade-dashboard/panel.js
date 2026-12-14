import { landPaths, regionPoints, worldViewBox } from './world-map.js'
import { askOwnerAssistant, mountAssistant } from './assistant.js'
export { dashboardText } from './locales.js'
export { askCompanyAssistant } from './assistant.js'

const metricIcons = {collected:'target',withEmail:'list',verified:'lock-key',sent:'arrow-up-right',replied:'users'}
const segmentColors = ['#24836e','#4f9a91','#668dab','#9d86ad','#b49252','#77a56d','#8eaa9f','#7d8d9e']
const refreshInterval = 30_000
const pageSize = 6
const iconsPath = '/local-trade-dashboard/sign-in-icons.svg#'

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}

function button(text, className, action) {
  const node = element('button',text,className)
  node.type = 'button'
  node.addEventListener('click',action)
  return node
}

function svg(name, attributes = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg',name)
  for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,value)
  return node
}

function icon(name) {
  const mark = svg('svg',{class:'icon','aria-hidden':'true',focusable:'false',viewBox:'0 0 24 24'})
  mark.append(svg('use',{href:iconsPath+name}))
  return mark
}

async function readOwnerSummary(signal) {
  const response = await fetch('/local-acquisition/api/workbench/daily',{cache:'no-store',signal})
  if (!response.ok) throw Error('Dashboard request failed')
  return response.json()
}

async function companyMailRequest(id, t, signal, content) {
  const path = '/trade-admin/api/business/dashboard/mails/' + encodeURIComponent(id)
  const sending = content !== undefined
  const response = await fetch(sending ? path + '/reply' : path, {
    method: sending ? 'POST' : 'GET',
    cache: 'no-store',
    signal,
    ...(sending && {
      headers: {'content-type':'application/json','x-trade-request':'1'},
      body: JSON.stringify({content}),
    }),
  })
  const result = await response.json().catch(()=>null)
  if (!response.ok || !result) throw Error(result?.message || t(sending ? 'replyError' : 'navigationError'))
  return result
}

function mountMailDialog(root, t, lifetime, onSent) {
  const dialog = element('dialog',null,'dashboard-mail-dialog')
  const title = element('h2')
  title.id = 'dashboard-mail-title'
  dialog.setAttribute('aria-labelledby',title.id)
  const close = button(t('closeMail'),'button',()=>dialog.close())
  const header = element('header',null,'mail-dialog-heading')
  header.append(title,close)
  const message = element('div',null,'mail-dialog-message')
  const status = element('p',null,'mail-dialog-status')
  status.setAttribute('role','status')
  const composer = element('form',null,'mail-dialog-composer')
  const label = element('label',t('replyContent'))
  const input = element('textarea')
  Object.assign(input,{required:true,maxLength:60000,rows:5})
  label.append(input)
  const submit = element('button',t('sendReply'),'button mail-dialog-send')
  submit.type = 'submit'
  composer.append(label,submit)
  dialog.append(header,message,composer,status)
  root.append(dialog)

  let active
  let sending = false
  dialog.addEventListener('close',()=>{if (!dialog.open) active?.controller.abort()})
  dialog.addEventListener('cancel',(event)=>{if (sending) event.preventDefault()})
  composer.addEventListener('submit',async (event)=>{
    event.preventDefault()
    const content = input.value.trim()
    if (sending || composer.hidden || !content) return
    sending = close.disabled = submit.disabled = input.disabled = true
    status.textContent = t('replySending')
    try {
      await companyMailRequest(active.id,t,active.signal,content)
      if (lifetime.aborted) return
      dialog.close()
      void onSent()
    } catch (error) {
      if (!lifetime.aborted) status.textContent = error.message
    } finally {
      sending = close.disabled = submit.disabled = input.disabled = false
    }
  })

  return async ({id,reply})=>{
    if (lifetime.aborted || dialog.open) return
    active?.controller.abort()
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime,controller.signal])
    active = {id,controller,signal}
    title.textContent = t('mailOriginal')
    message.replaceChildren()
    input.value = ''
    composer.hidden = true
    status.textContent = t('mailLoading')
    dialog.showModal()
    try {
      const mail = await companyMailRequest(id,t,signal)
      if (signal.aborted || !dialog.open) return
      title.textContent = mail.subject || t('noSubject')
      const at = new Date(mail.at)
      const received = Number.isNaN(at.valueOf()) ? '' : at.toLocaleString(t('language'),{timeZone:'Asia/Shanghai'})
      message.append(element('p',[mail.sender,received].filter(Boolean).join(' · '),'muted'),
        element('pre',mail.content || t('mailNoContent'),'mail-dialog-original'))
      composer.hidden = !reply || !mail.canReply
      if (!composer.hidden && mail.mailboxEmail) {
        message.append(element('p',t('replyMailbox')+' '+mail.mailboxEmail,'muted'))
      }
      status.textContent = reply && mail.pending && !mail.canReply ? t('replyUnavailable') : ''
    } catch (error) {
      if (!signal.aborted && dialog.open) status.textContent = error.message
    }
  }
}

export function mount(holder, t, navigate, {
  readSummary = readOwnerSummary, askAssistant = askOwnerAssistant, companyMail = false, initialMail, withKnowledge = false,
} = {}) {
  const surface = element('div')
  const root = surface.attachShadow({mode:'open'})
  const css = element('link')
  css.rel = 'stylesheet'
  css.href = '/local-trade-dashboard/panel.css'
  const main = element('main')
  const header = element('header',null,'dashboard-header')
  const controls = element('div',null,'header-controls')
  const updated = element('p',null,'muted updated')
  const reload = button(t('refresh'),'button',()=>void load(true))
  controls.append(updated,reload)
  const head = element('div')
  const today = element('p',null,'muted day')
  head.append(element('h1',t('title')),today)
  header.append(head,controls)
  const notice = element('p',t('loading'),'notice')
  notice.setAttribute('role','status')
  const actionNotice = element('p',null,'notice')
  actionNotice.setAttribute('role','status')
  actionNotice.hidden = true

  const cards = element('section',null,'metrics')
  cards.setAttribute('aria-label',t('title'))
  const readouts = new Map()
  for (const [metric,symbol] of Object.entries(metricIcons)) {
    const card = button(null,'metric',()=>showMetric(metric))
    card.disabled = true
    card.setAttribute('aria-haspopup','dialog')
    card.dataset.metric = metric
    const label = element('span',null,'metric-label')
    const badge = element('span',null,'metric-icon')
    badge.append(icon(symbol))
    label.append(badge,element('span',t(metric)))
    const value = element('strong','—')
    const number = element('span',null,'metric-number')
    const unit = element('span',t('customerUnit'))
    const hint = element('span',t(metric+'Hint'),'metric-note')
    number.append(value,unit)
    card.append(label,number,hint)
    cards.append(card)
    readouts.set(metric,{card,value,hint,unit})
  }

  function panel(title, symbol, className) {
    const box = element('section',null,'box '+className)
    const header = element('header',null,'box-heading')
    const body = element('div',null,'box-content')
    const heading = element('h2',null,'panel-title')
    heading.append(icon(symbol),element('span',title))
    header.append(heading)
    box.append(header,body)
    return {box,header,body}
  }

  const geography = panel(t('region'),'globe','geography')
  const business = panel(t('business'),'chart-bar','business')
  const grouping = panel(t('inquiries'),'stack','grouping')
  const messages = panel(t('mailbox'),'list','reply-queue')
  const trend = panel(t('trend'),'chart-bar','trend')
  const actions = panel(t('actions'),'target','actions')
  const geographyTotal = element('span',null,'section-meta')
  const trendTotal = element('p',null,'section-meta')
  geography.header.append(geographyTotal)
  trend.header.append(trendTotal)

  const groups = element('div',null,'switch')
  const replyTabs = element('div',null,'switch')
  const groupButtons = new Map(), replyButtons = new Map()
  for (const key of ['byCountry','byCompany']) {
    const toggle = button(t(key),'tab',()=>{groupingMode=key;groupLimit=pageSize;renderGroups()})
    groups.append(toggle)
    groupButtons.set(key,toggle)
  }
  for (const key of ['pending','answered']) {
    const toggle = button(t(key),'tab',()=>{replyMode=key;replyLimit=pageSize;renderMessages()})
    replyTabs.append(toggle)
    replyButtons.set(key,toggle)
  }
  grouping.header.append(groups)
  messages.header.append(replyTabs)
  const board = element('div',null,'board')
  board.append(geography.box,business.box,grouping.box,messages.box,trend.box,actions.box)
  main.append(header,notice,actionNotice,cards,board)
  root.append(css,main)
  holder.replaceChildren(surface)

  const details = element('dialog',null,'dashboard-mail-dialog metric-details')
  const heading = element('header',null,'mail-dialog-heading')
  const detailTitle = element('h2')
  detailTitle.id = 'metric-detail-title'
  details.setAttribute('aria-labelledby',detailTitle.id)
  heading.append(detailTitle,button(t('closeDetails'),'button',()=>details.close()))
  const detailNote = element('p',null,'muted')
  const detailRows = element('ul')
  details.append(heading,detailNote,detailRows)
  root.append(details)

  function showMetric(key) {
    const rows = data.details[key]
    const timeKey = key==='sent' ? 'lastSent' : key==='replied' ? 'lastReply' : 'collectedTime'
    detailTitle.textContent = t(key)+' · '+number(rows.length)+' '+t('customerUnit')
    detailNote.textContent = rows.length ? t(key+'Hint')+' · '+t('zoneLabel') : t('noDetails')
    detailRows.replaceChildren()
    for (const row of [...rows].sort((a,b)=>b.at.localeCompare(a.at))) {
      const item = element('li')
      const company = element('div')
      company.append(element('strong',row.company || t('unknownCompany')),element('small',countryName(row.country),'muted'))
      const activity = element('div')
      if (key==='sent') activity.append(element('strong',t('sentCount')+' '+number(row.count)+' '+t('mailUnit')))
      const time = element('time',t(timeKey)+' '+dateLabel(row.at,{hour:'2-digit',minute:'2-digit'}),'muted')
      time.dateTime = row.at
      activity.append(time)
      item.append(company,activity)
      detailRows.append(item)
    }
    details.showModal()
    details.scrollTop = 0
  }

  const lifetime = new AbortController()
  mountAssistant(root,{withKnowledge,language:t('language'),ask:askAssistant,navigate:openTarget,lifetime:lifetime.signal,element,button})
  const numeric = new Intl.NumberFormat(t('language'))
  const percent = new Intl.NumberFormat(t('language'),{style:'percent',maximumFractionDigits:1})
  let data, stamp, inflight, countryLimit=pageSize, groupLimit=pageSize, replyLimit=pageSize
  let groupingMode='byCountry', replyMode='pending', mapSelection=''
  const openMail = companyMail && mountMailDialog(root,t,lifetime.signal,async ()=>{
    await inflight
    await load(true)
    if (!lifetime.signal.aborted) {
      actionNotice.textContent = t('replySent')
      actionNotice.hidden = false
    }
  })

  function number(value) { return value==null ? '—' : numeric.format(value) }

  function dateLabel(value, options) {
    const date = typeof value==='string' && value.length===10 ? value+'T12:00:00+08:00' : value
    return new Intl.DateTimeFormat(t('language'),{...options,timeZone:data.timeZone}).format(new Date(date))
  }

  function countryName(group) {
    return (t('language')==='zh-CN' ? group.name : group.english) || t('unknownCountry')
  }

  function flag(country) {
    const slot = element('span',country.code ? String.fromCodePoint(...[...country.code].map(c=>127397+c.charCodeAt(0))) : '🌐','flag')
    slot.setAttribute('aria-hidden','true')
    if (country.code) {
      const image = element('img')
      image.alt = ''
      image.loading = 'lazy'
      image.onload = ()=>slot.replaceChildren(image)
      image.src = '/local-trade-dashboard/flags/'+country.code.toLowerCase()+'.svg'
    }
    return slot
  }

  function restoreFocus(container, key) {
    if (key) [...container.querySelectorAll('[data-key]')].find(node=>node.dataset.key===key)?.focus({preventScroll:true})
  }

  function more(container,key,action) {
    const control = button(t('more'),'button more',action)
    control.dataset.key=key
    container.append(control)
  }

  async function openTarget(target) {
    actionNotice.hidden=true
    try {
      if (target.type==='mail' && openMail) await openMail(target)
      else await navigate(target,lifetime.signal)
    }
    catch {
      if (!lifetime.signal.aborted) {
        actionNotice.textContent=t(target.type==='mail'?'navigationError':'workspaceError')
        actionNotice.hidden=false
      }
    }
  }

  function renderGeography() {
    const countries = data.countries || []
    geographyTotal.textContent = data.countries ? number(countries.filter(country=>country.code || country.name).length)+' '+t('regionCount') : ''
    const layout = element('div',null,'geo-layout')
    const map = element('div',null,'world-map')
    const plot = svg('svg',{viewBox:worldViewBox,class:'world-chart',role:'group','aria-label':t('region')})
    const background = svg('g',{'aria-hidden':'true'})
    for (const x of [116,213,311,409,507,604]) background.append(svg('line',{x1:x,x2:x,y1:20,y2:280,class:'map-grid'}))
    for (const y of [56,104,152,200,248]) background.append(svg('line',{x1:11,x2:709,y1:y,y2:y,class:'map-grid'}))
    for (const path of landPaths) background.append(svg('path',{d:path,class:'land'}))
    plot.append(background)
    const note = element('p',null,'map-note')
    note.setAttribute('role','status')
    map.append(plot,note)
    const ranking = element('div',null,'region-ranking')
    ranking.append(element('h3',t('geographyRanking')))
    const list = element('ul',null,'region-list')
    const markers = new Map(), rows = new Map()
    const regionKey = row=>row.code || row.name
    const maxCount = countries[0]?.count || 1
    const choose = row=>{
      mapSelection=row ? regionKey(row) : ''
      for (const [code,node] of markers) {
        node.classList.toggle('active',code===mapSelection)
        node.setAttribute('aria-pressed',String(code===mapSelection))
      }
      for (const [key,node] of rows) node.setAttribute('aria-pressed',String(key===mapSelection))
      note.textContent=row ? countryName(row)+' · '+number(row.count)+' '+t('customerUnit') : ''
      note.hidden=!row
    }
    for (const country of [...countries].reverse()) {
      const point=regionPoints[country.code]
      if (!point) continue
      const [x,y]=point, key=regionKey(country)
      const mark=svg('g',{class:'map-marker',role:'button',tabindex:0,transform:'translate('+x+' '+y+')',
        'aria-label':countryName(country)+' '+number(country.count)+' '+t('customerUnit'),'data-key':'map-'+key})
      const name=svg('title')
      name.textContent=countryName(country)+' · '+number(country.count)
      const radius=6+Math.sqrt(country.count/maxCount)*6
      mark.append(name,svg('circle',{r:radius+4,class:'marker-halo'}),svg('circle',{r:radius,class:'marker-core'}))
      const value=svg('text',{x:0,y:3.7,'text-anchor':'middle',class:'marker-value'})
      value.textContent=country.count>99?'99+':country.count
      mark.append(value)
      mark.addEventListener('click',()=>choose(country))
      mark.addEventListener('keydown',event=>{
        if (event.key==='Enter' || event.key===' ') {event.preventDefault();choose(country)}
      })
      markers.set(key,mark)
      plot.append(mark)
    }
    for (const country of countries.slice(0,countryLimit)) {
      const key=regionKey(country)
      const row=element('li')
      const select=button(null,'region-row',()=>choose(country))
      select.dataset.key='region-'+key
      select.append(flag(country),element('span',countryName(country)),element('strong',number(country.count)))
      rows.set(key,select)
      row.append(select)
      list.append(row)
    }
    if (countries.length) ranking.append(list)
    else ranking.append(element('p',t(data.countries?'emptyCountries':'customerUnavailable'),'muted no-region'))
    if (countryLimit<countries.length) more(ranking,'more-countries',()=>{
      const next=countryLimit
      countryLimit+=pageSize
      renderGeography()
      geography.body.querySelectorAll('.region-row')[next]?.focus()
    })
    layout.append(map,ranking)
    geography.body.replaceChildren(layout)
    choose(countries.find(country=>regionKey(country)===mapSelection) || countries[0])
  }

  function renderBusiness() {
    const {metrics,inbox,trend:dailyTrend}=data
    const list=element('dl',null,'business-summary')
    for (const [label,value,unit] of [
      ['todaySent',dailyTrend?.find(day=>day.date===data.today)?.count,'mailUnit'],
      ['todayInbox',inbox?.total,'mailUnit'], ['pendingTotal',inbox?.pendingCount,null],
    ]) {
      const row=element('div',null,'summary-row')
      const output=element('dd',number(value))
      if (value!=null && unit) output.append(element('small',t(unit)))
      row.append(element('dt',t(label)),output)
      list.append(row)
    }
    const funnel=element('div',null,'conversion')
    for (const [label,numerator,denominator,unavailable] of [
      ['emailCoverage',metrics.withEmail,metrics.collected,'customerUnavailable'],
      ['verificationRate',metrics.verified,metrics.withEmail,'verifyUnavailable'],
    ]) {
      const rate=numerator!=null && denominator>0 ? Math.min(1,numerator/denominator) : null
      const row=element('div',null,'conversion-row')
      const line=element('div',null,'conversion-label')
      line.append(element('span',t(label)),element('strong',rate==null?'—':percent.format(rate)))
      const bar=element('div',null,'conversion-track')
      if (rate!=null) {
        const fill=element('span')
        fill.style.width=rate*100+'%'
        bar.append(fill)
      }
      bar.setAttribute('aria-hidden','true')
      row.title=numerator==null ? t(unavailable) : number(numerator)+' / '+number(denominator)
      row.append(line,bar)
      funnel.append(row)
    }
    business.body.replaceChildren(list,funnel)
  }

  function renderGroups() {
    const summary=data?.inbox, buckets=summary?.[groupingMode] || []
    const layout=element('div',null,'inquiry-layout')
    const ring=element('div',null,'inquiry-ring')
    const hole=element('div',null,'ring-center')
    hole.append(element('strong',number(summary?.total)),element('span',t('todayInbox')))
    ring.append(hole)
    if (summary?.total>0 && buckets.length) {
      let angle=0
      const stops=buckets.map((group,index)=>{
        const begin=angle
        angle+=group.count/summary.total*100
        return segmentColors[index%segmentColors.length]+' '+begin+'% '+Math.min(100,angle)+'%'
      })
      ring.style.background='conic-gradient('+stops.join(',')+')'
    }
    ring.setAttribute('role','img')
    ring.setAttribute('aria-label',t('todayInbox')+' '+number(summary?.total))
    layout.append(ring)
    const groupingList=element('div',null,'inquiry-list-wrap')
    for (const [key,toggle] of groupButtons) {
      toggle.disabled=!summary
      toggle.setAttribute('aria-pressed',String(key===groupingMode))
    }
    if (!buckets.length) groupingList.append(element('p',t(summary?'noInquiries':'mailUnavailable'),'muted no-inquiries'))
    else {
      const list=element('ul',null,'inquiry-groups')
      for (const [index,group] of buckets.slice(0,groupLimit).entries()) {
        const row=element('li')
        const label=groupingMode==='byCountry' ? countryName(group) : group.name || t('unknownCompany')
        const dot=element('span',null,'segment-dot')
        dot.style.backgroundColor=segmentColors[index%segmentColors.length]
        if (groupingMode==='byCountry') row.append(dot,flag(group))
        else row.append(dot)
        row.append(element('span',label,'bucket-label'),element('strong',number(group.count)),
          element('small',summary.total>0?percent.format(group.count/summary.total):'—','bucket-share'))
        list.append(row)
      }
      groupingList.append(list)
      if (groupLimit<buckets.length) more(groupingList,'more-groups',()=>{
        groupLimit+=pageSize
        renderGroups()
        restoreFocus(grouping.body,'more-groups')
      })
    }
    layout.append(groupingList)
    grouping.body.replaceChildren(layout)
  }

  function renderMessages() {
    const summary=data?.inbox, entries=summary?.[replyMode] || []
    messages.body.replaceChildren()
    for (const [key,toggle] of replyButtons) {
      toggle.disabled=!summary
      toggle.textContent=t(key)+' '+number(summary?.[key+'Count'])
      toggle.setAttribute('aria-pressed',String(key===replyMode))
    }
    const scroller=element('div',null,'mail-scroll')
    const table=element('table',null,'mail-table')
    const headings=element('tr')
    for (const key of ['companyLabel','subject','receivedAt','status','action']) {
      const th=element('th',t(key))
      th.scope='col'
      headings.append(th)
    }
    const thead=element('thead'), tbody=element('tbody')
    thead.append(headings)
    if (!entries.length) {
      const row=element('tr')
      const cell=element('td',t(!summary?'mailUnavailable':replyMode==='pending'?'noPending':'noAnswered'),'empty-table')
      cell.colSpan=5
      row.append(cell)
      tbody.append(row)
    }
    for (const mail of entries.slice(0,replyLimit)) {
      const row=element('tr')
      const subject=mail.subject || t('noSubject')
      const pending=replyMode==='pending'
      const open=button(t(pending?'replyNow':'openMail'),'button mail-action',()=>void openTarget({type:'mail',id:mail.id,reply:pending}))
      open.setAttribute('aria-label',open.textContent+' · '+subject)
      if (openMail) open.setAttribute('aria-haspopup','dialog')
      open.dataset.key=mail.id
      const company=element('td',null,'mail-company')
      company.append(element('span',mail.company || mail.sender),element('small',countryName(mail.country),'muted'))
      const sent=element('td')
      const timestamp=element('time',dateLabel(mail.at,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))
      timestamp.dateTime=mail.at
      sent.append(timestamp)
      const state=element('td'), action=element('td')
      state.append(element('span',t(replyMode),'status-chip '+replyMode))
      action.append(open)
      row.append(company,element('td',subject,'mail-subject'),sent,state,action)
      tbody.append(row)
    }
    table.append(thead,tbody)
    scroller.append(table)
    messages.body.append(scroller)
    if (replyLimit<entries.length) more(messages.body,'more-mail',()=>{
      const next=replyLimit
      replyLimit+=pageSize
      renderMessages()
      messages.body.querySelectorAll('.mail-action')[next]?.focus()
    })
  }

  function renderTrend() {
    trend.body.replaceChildren()
    const series=data.trend
    trendTotal.textContent=series ? t('total')+' '+number(series.reduce((sum,entry)=>sum+entry.count,0))+' '+t('mailUnit') : ''
    const plot=svg('svg',{viewBox:'0 0 700 153','aria-hidden':'true',class:'trend-chart'+(series?'':' no-series')})
    const scale=series ? Math.ceil(Math.max(3,...series.map(day=>day.count))/3) : 1
    const maximum=scale*3, left=40, right=684, top=12, bottom=135
    for (let i=0;i<=3;i++) {
      const y=bottom-(bottom-top)*i/3
      plot.append(svg('line',{x1:left,x2:right,y1:y,y2:y,class:'grid-line'}))
      if (series) {
        const label=svg('text',{x:left-10,y:y+4,'text-anchor':'end'})
        label.textContent=number(i*scale)
        plot.append(label)
      }
    }
    const last=Date.parse(data.today+'T12:00:00+08:00')
    const dates=series || Array.from({length:7},(_,index)=>({date:new Date(last-(6-index)*86_400_000).toISOString()}))
    if (series) {
      const points=series.map((day,i)=>[left+(right-left)*(i+.5)/series.length,bottom-(bottom-top)*day.count/maximum])
      const coordinates=points.map(point=>point.join(',')).join(' ')
      plot.append(svg('polygon',{points:points[0][0]+','+bottom+' '+coordinates+' '+points.at(-1)[0]+','+bottom,class:'trend-fill'}))
      plot.append(svg('polyline',{points:coordinates,class:'trend-line'}))
      for (const [cx,cy] of points) plot.append(svg('circle',{cx,cy,r:4,class:'trend-dot'}))
    }
    const values=element('ul',null,'trend-values')
    for (const day of dates) {
      const item=element('li')
      const date=element('time',dateLabel(day.date,{month:'numeric',day:'numeric'}))
      date.dateTime=day.date
      item.append(date)
      if (series) item.append(element('b',number(day.count)))
      values.append(item)
    }
    const chart=element('div',null,'chart-area')
    chart.append(plot,values)
    if (!series) chart.append(element('p',t('mailUnavailable'),'chart-empty'))
    trend.body.append(element('p',t('trendCaption'),'muted chart-caption'),chart)
  }

  function renderActions() {
    const {metrics,inbox}=data
    const rows=[]
    if (inbox?.pendingCount>0 && inbox.pending[0]) rows.push({
      label:'processReplies', note:'mailToReply', count:inbox.pendingCount, icon:'list', action:'replyNow',
      target:{type:'mail',id:inbox.pending[0].id,reply:true},
    })
    if (metrics.withEmail!=null && metrics.verified!=null && metrics.withEmail>metrics.verified) rows.push({
      label:'reviewVerification',note:'waitingVerification',count:metrics.withEmail-metrics.verified,icon:'lock-key',action:'reviewCustomers',target:{type:'customers'},
    })
    if (metrics.collected!=null && metrics.withEmail!=null && metrics.collected>metrics.withEmail) rows.push({
      label:'missingEmails',note:'missingContactCount',count:metrics.collected-metrics.withEmail,icon:'users',action:'reviewCustomers',target:{type:'customers'},
    })
    actions.body.replaceChildren()
    if (!rows.length) {
      const noAction=element('div',null,'actions-empty')
      noAction.append(icon('target'),element('p',t(inbox ? 'noActions' : 'actionsUnavailable')))
      actions.body.append(noAction)
      return
    }
    const list=element('ul',null,'action-list')
    for (const row of rows) {
      const item=element('li')
      const copy=element('div',null,'action-copy')
      copy.append(element('strong',t(row.label)),element('small',number(row.count)+' '+t(row.note),'muted'))
      const control = button(t(row.action),'button action-button',()=>void openTarget(row.target))
      if (openMail && row.target.type==='mail') control.setAttribute('aria-haspopup','dialog')
      item.append(icon(row.icon),copy,control)
      list.append(item)
    }
    actions.body.append(list)
  }

  function render() {
    const focusKey=root.activeElement?.dataset.key
    for (const [key,readout] of readouts) {
      const count=data.metrics[key]
      readout.card.disabled = count==null || !data.details?.[key]
      readout.card.title = readout.card.disabled ? '' : t('detailsLabel')
      const unavailable=key==='verified'?'verifyUnavailable':key==='sent'||key==='replied'?'mailUnavailable':'customerUnavailable'
      readout.value.textContent=number(count)
      readout.unit.hidden=count==null
      readout.hint.textContent=t(count==null?unavailable:key+'Hint')
    }
    renderGeography()
    renderBusiness()
    renderGroups()
    renderMessages()
    renderTrend()
    renderActions()
    restoreFocus(main,focusKey)
  }

  function load(manual=false) {
    if (lifetime.signal.aborted || inflight || (!manual && document.hidden)) return inflight
    inflight = refresh(manual).finally(()=>{inflight=undefined})
    return inflight
  }

  async function refresh(manual) {
    reload.setAttribute('aria-busy','true')
    try {
      const summary=await readSummary(AbortSignal.any([lifetime.signal,AbortSignal.timeout(55_000)]))
      if (lifetime.signal.aborted) return
      const {updatedAt,...content}=summary
      const signature=JSON.stringify(content)
      data=summary
      updated.textContent=t('refreshed')+' '+dateLabel(updatedAt,{hour:'2-digit',minute:'2-digit'})
      today.textContent=dateLabel(data.today,{month:'long',day:'numeric',weekday:'long'})
      notice.hidden=true
      if (manual) actionNotice.hidden=true
      if (signature!==stamp) {
        render()
        stamp=signature
      }
    } catch {
      if (!lifetime.signal.aborted) {
        notice.textContent=t('error')
        notice.hidden=false
      }
    } finally {
      reload.removeAttribute('aria-busy')
    }
  }

  const interval=setInterval(()=>void load(),refreshInterval)
  document.addEventListener('visibilitychange',()=>void load(),{signal:lifetime.signal})
  void load()
  if (initialMail && openMail) void openTarget({type:'mail',...initialMail})
  return ()=>{
    lifetime.abort()
    clearInterval(interval)
    surface.remove()
  }
}
