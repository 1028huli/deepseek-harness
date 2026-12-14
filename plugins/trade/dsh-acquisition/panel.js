import {bindLetterPanel} from './letter-panel.js'
import {bindRecords} from './records.js'
import {mailLabels, deliveryLabels, customerDeliveryStatus, mailDeliveryStatus, progressLabel, scopeStatuses, matchesCustomerFilters, scopeStatistics, followupMessages} from './customer-status.mjs'
import {taskStatuses, taskProgressLabels, enrollmentProgress, summarizeTask, taskRuleTags} from './marketing-task-status.mjs'
import {executionView} from './marketing-execution.mjs'
export function mountDirectory(root, showView, importCustomerSpreadsheet) {
const $ = id => root.getElementById(id)
const labels = {all:'全部名单',collected:'待发信',queued:'已加入任务',sent:'已发信',talking:'沟通中',unsuitable:'不合适',negotiating:'成交中',regular:'熟客'}
let list=[], owner,team,statusFilter='all',countryFilter='',page=1,currentPage='search',current,serial=0,busy=false
let scope='collected',sidebar=false
let workbenchCustomer
let verificationConfigured=false
let otTargets=[], otConfigName='自动化任务', otFromTasks=false, otStep='rules'
let pickerRows=[], pickerPage=1, pickerRequest=0
const pickerSelected=new Set()
const record=bindRecords(root,async action=>{
  if(['new','file','claim','release'].includes(action)){
    scope=action==='release'?'public':'mine';page=1;statusFilter='all';countryFilter='';selected.clear()
    $('query').value='';$('rating').value=''
  }
  await refresh()
},importCustomerSpreadsheet)
const selected=new Set(), size=20
const letters=bindLetterPanel(root,marketingRequest,node,openMkDetail)
function node(tag,txt,cls) { const el=document.createElement(tag);if(txt!=null)el.textContent=txt;if(cls)el.className=cls;return el }
function customerGradeSelect(row){
  const select=node('select',null,'inline-grade')
  select.setAttribute('aria-label',`设置 ${row.company} 的客户等级`)
  select.append(new Option('未评级',''),...['S','A','B','C'].map(value=>new Option(value,value)))
  select.value=row.grade||''
  select.onchange=()=>void saveCustomerGrade(row,select,'notice')
  return select
}
async function saveCustomerGrade(row,select,noticeId){
  if(busy){select.value=row.grade||'';return}
  busy=true
  select.disabled=true
  try{
    await refresh({id:row.id,revision:row.revision,action:'grade',grade:select.value||null})
    if(current?.id===row.id){
      current=list.find(item=>item.id===row.id)||current
      $('grade').value=current.grade||''
      renderHistory(current)
    }
    $(noticeId).textContent='客户等级已更新'
  }catch(error){
    select.value=row.grade||''
    $(noticeId).textContent=error.message||'客户等级保存失败'
  }finally{busy=false;select.disabled=false}
}
function go(mode,args={}) {
  if ($('detail').open) $('detail').close()
  currentPage=mode
  workbenchCustomer=mode==='customers' ? args.workbenchCustomer : null
  const inSection=['customers','marketing','letters'].includes(mode)
  $('pages').hidden=sidebar && inSection
  $('sectionNav').hidden=!sidebar || !inSection
  if(mode==='compose')$('pages').querySelector('[data-page=compose]').hidden=false
  for (const b of $('pages').children) {
    if(b.dataset.page===mode)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')
  }
  for (const b of $('sectionNav').children) {
    if(b.dataset.section===mode)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')
  }
  $('workbench').hidden=inSection
  $('directory').hidden=mode!=='customers'
  $('marketing').hidden=mode!=='marketing'
  $('letters').hidden=mode!=='letters'
  if(mode==='letters'){void letters.load();return}
  if(mode==='customers') void refresh()
  if(mode==='marketing'){ void loadMkConfigs(); return }
  void showView(mode,args).catch(error => { $('notice').textContent=error.message; if(mode!=='customers') { $('workbench').hidden=true; $('directory').hidden=false } })
}
for(const b of $('pages').children)b.onclick=()=>go(b.dataset.page)
for(const b of $('sectionNav').children)b.onclick=()=>go(b.dataset.section)
async function refresh(change) {
  const n=++serial
  try {
    const [r,replyData]=await Promise.all([
      fetch('/local-acquisition/customers',change?{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(change)}:{cache:'no-store'}),
      marketingRequest('customers/reply-reviews').catch(error=>({error,replies:[]}))
    ])
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'读取失败')
    if(n!==serial)return
    owner=data.owner;team=data.team;list=data.rows;verificationConfigured=data.verificationConfigured
    const replies=new Map(replyData.replies.map(entry=>[entry.customerId,entry]))
    for(const row of list){
      const entry=row.poolStatus==='public' && replies.get(row.customerId)
      if(entry){row.mailStatus=entry.status;row.replyReview=entry.review}
    }
    const eligible=new Set(list.filter(canQueue).map(r=>r.id));for(const id of selected)if(!eligible.has(id))selected.delete(id)
    $('notice').textContent=replyData.error?'公海回复未加载，'+replyData.error.message:'';draw();void refreshAutomationControl()
    if(change)return list.find(row=>row.id===change.id)
    if(workbenchCustomer && currentPage==='customers' && root.host.isConnected){
      const target=workbenchCustomer
      workbenchCustomer=null
      const row=list.find(r=>target.customerId ? r.customerId===target.customerId : r.id===target.id)
      if(!row){$('notice').textContent='这位客户已更新或移出当前可见范围。';return}
      scope=row.poolStatus==='public'?'public':row.customerId?'mine':'collected'
      statusFilter='all';countryFilter='';page=1;selected.clear()
      $('query').value='';$('rating').value=''
      draw();openDetail(row)
      if(target.section==='reply' && !$('customerReplyReview').hidden) $('customerReplyReview').scrollIntoView({block:'nearest'})
      if(target.section==='history') $('history').scrollIntoView({block:'nearest'})
    }
  }catch(e){ if(n===serial)$('notice').textContent=e.message;if(change)throw e }
}
function canQueue(r){return !!r.emails.length && !r.queued}
const verificationLabels={unconfigured:'待配置 Geeksend',queued:'待验证',submitting:'验证中',checking:'验证中',valid:'有效',invalid:'无效',unknown:'无法确认',error:'验证异常'}
function emailVerificationBadge(row,email){
  const record=row.emailVerification?.[email]
  const status=!verificationConfigured && (!record || record.status==='queued')?'unconfigured':record?.status||'queued'
  const badge=node('span',verificationLabels[status] || verificationLabels.queued,'email-verification-badge')
  badge.dataset.status=status
  if(record?.note)badge.title=record.note
  return badge
}
function emailLine(row,email,tag='small'){
  const line=node(tag,null,'email-address-line')
  line.append(node('span',email,'email-address-text'),emailVerificationBadge(row,email))
  return line
}
function delivery(r){return [[r.queued,'任务名单中'],[r.taskSent,'任务已发信'],[r.manualSent,'手动邮件已发'],[r.registered,'已记录外部邮件']].filter(([v])=>v).map(([,v])=>v).join(' · ')||(r.sent?'已有发信记录':'尚未发信')}
function customerStatus(row){
  const cell=node('div')
  const communicated=scope==='mine' && row.mailStatus==='replied'
  const delivery=customerDeliveryStatus(row)
  const mailLabel=communicated?labels.talking:deliveryLabels[delivery]||mailLabels[row.mailStatus]
  cell.append(node('span',mailLabel,'tag '+(communicated?'talking':delivery?'mail-'+delivery:row.mailStatus)))
  const progress=progressLabel(row)
  const replyLabel=delivery && ['replied','reply_pending','auto_reply'].includes(row.mailStatus)?mailLabels[row.mailStatus]:''
  if(!communicated && replyLabel && replyLabel!==progress)cell.append(node('small',replyLabel))
  if(progress && progress!==mailLabel && !(communicated && row.marketingStatus==='replied'))cell.append(node('small',progress))
  if(row.salesStage && !(communicated && row.salesStage==='talking'))cell.append(node('small',labels[row.salesStage] || row.salesStage))
  if(row.marketingError)cell.title=row.marketingError
  return cell
}
function renderScopeCard(scopeKey,rows){
  const countId={collected:'scopeCountCollected',public:'scopeCountPublic',mine:'scopeCountMine'}[scopeKey]
  const statsId={collected:'scopeStatsCollected',public:'scopeStatsPublic',mine:'scopeStatsMine'}[scopeKey]
  const stats=scopeStatistics(scopeKey,rows)
  $(countId).textContent=String(rows.length)
  $(statsId).replaceChildren(...stats.map(([label,value])=>{const chip=node('span');chip.append(node('span',label),node('b',String(value)));return chip}))
}
function draw(){
  $('rating').hidden=scope!=='mine'
  const choices=scopeStatuses[scope]
  if(!choices.some(([key])=>key===statusFilter))statusFilter='all'
  $('statusFilter').setAttribute('aria-label',scope==='mine'?'销售阶段':'客户状态')
  $('statusFilter').replaceChildren(...choices.map(([key,label])=>new Option(label,key)))
  $('statusFilter').value=statusFilter
  const profiles=new Map()
  for(const r of list) if(r.customerId && !profiles.has(r.customerId))profiles.set(r.customerId,r)
  const scopes={collected:list.filter(r=>r.candidate && r.candidateOwner===owner && !r.customerId),public:[...profiles.values()].filter(r=>r.poolStatus==='public'),mine:[...profiles.values()].filter(r=>r.assignee===owner && r.poolStatus!=='public')}
  for(const key of ['collected','public','mine'])renderScopeCard(key,scopes[key])
  for (const b of $('scopes').children) {
    const key=b.dataset.scope
    b.setAttribute('aria-pressed',String(scope===key))
  }
  const subset=scopes[scope]
  const countries=[...new Set(subset.map(r=>String(r.country||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'))
  if(countryFilter&&!countries.includes(countryFilter))countryFilter=''
  $('countryFilter').replaceChildren(new Option('全部地区',''),...countries.map(country=>new Option(country,country)))
  $('countryFilter').value=countryFilter
  const collected=scope==='collected',publicPool=scope==='public'
  const mine=scope==='mine'
  const headings=collected||publicPool?['','公司 / 地区','联系方式','业务','跟进状态','']:mine?['','公司 / 地区','联系方式','跟进状态','客户等级','下次跟进','']:['','公司 / 地区','联系方式','归属 / 负责人','跟进状态','发信记录','熟客等级','下次跟进','']
  $('customerHead').replaceChildren(...headings.map((title,index)=>{const th=node('th');if(index===0){const all=node('input');all.type='checkbox';all.id='all';all.setAttribute('aria-label','选择本页可加入任务的客户');th.append(all)}else th.textContent=title;return th}))
  const q=$('query').value.trim().toLowerCase(),grade=$('rating').value
  const matches=subset.filter(r=>{
    return matchesCustomerFilters(r,scope,statusFilter,grade)&&
    (!countryFilter||String(r.country||'').trim()===countryFilter)&&
    (!q||[r.company,r.country,r.website,r.contact,r.contactInfo,r.source,...r.emails].join(' ').toLowerCase().includes(q))
  })
  const pages=Math.max(1,Math.ceil(matches.length/size));page=Math.max(1,Math.min(page,pages))
  const visible=matches.slice((page-1)*size,page*size)
  $('rows').replaceChildren(...visible.map(r=>{
    const tr=node('tr',null,collected?'collected-row':publicPool?'public-row':mine?'mine-row':'');tr.dataset.rowId=r.id;const ch=node('input');ch.type='checkbox';ch.checked=selected.has(r.id);ch.disabled=!canQueue(r);ch.setAttribute('aria-label','选择 '+r.company)
    ch.onchange=()=>{if(ch.checked)selected.add(r.id);else selected.delete(r.id);draw()}
    const cell=(...children)=>{const td=node('td');td.append(...children);tr.append(td)}
    cell(ch)
    if(collected||publicPool){
      cell(node('strong',r.company),node('small',[r.country,r.source].filter(Boolean).join(' · ')||'—'))
      cell(node('span',r.contact||'—'),...(r.emails.length?r.emails.map(email=>emailLine(r,email)):[node('small',[r.contactInfo,'缺少邮箱'].filter(Boolean).join(' · '))]))
      cell(...[node('span',r.business||r.source||'—'),...(r.business&&r.source?[node('small',r.source)]:[])])
      cell(customerStatus(r))
    }else if(mine){
      cell(node('strong',r.company),node('small',[r.country,r.source].filter(Boolean).join(' · ')))
      const primaryEmail=r.emails.includes(r.recipientEmail)?r.recipientEmail:r.emails[0]
      cell(primaryEmail?emailLine(r,primaryEmail,'div'):node('span',r.contactInfo||'—'),
        node('small',r.emails.length>1?'另有 '+(r.emails.length-1)+' 个邮箱':primaryEmail?r.contact:[r.contact,'缺少邮箱'].filter(Boolean).join(' · ')))
      cell(customerStatus(r))
      cell(customerGradeSelect(r))
      cell(node('span',dateText(r.nextReminder)))
    }else{
      cell(node('strong',r.company),node('small',[r.country,r.source].filter(Boolean).join(' · ')))
      cell(node('span',r.emails[0]||r.contactInfo||'待补充'),node('small',r.emails.length>1?'另有 '+(r.emails.length-1)+' 个邮箱':r.contact))
      cell(node('span',r.poolStatus==='public'?'公海池':r.customerId?r.ownerName||'我的客户':'待建档'))
      cell(node('span',labels[r.stage]||r.stage,'tag '+r.stage));cell(node('span',delivery(r)),node('small',r.marketingError||({clear_demand:'明确意向',interested_nurture:'有意向',referral:'已转介绍',no_current_demand:'暂时没需求',auto_unknown:'自动/未分类回复',rejected:'明确拒绝',unsubscribed:'退订',bounced:'硬退信'}[r.replyClassification]||(r.replied?'已回复':''))));cell(node('span',r.grade||(r.stage==='regular'?'待评级':'—')));cell(node('span',dateText(r.nextReminder)))
    }
    const detail=node('button','跟进');detail.onclick=()=>openDetail(r);if(r.mailStatus==='reply_pending' && (r.replyReview || r.marketingConfigId && r.marketingEnrollmentId)){
      const review=node('button','确认回复')
      review.onclick=()=>r.replyReview?openDetail(r):void openMkDetail(r.marketingConfigId,false,r.marketingEnrollmentId)
      cell(detail,review)
    }else cell(detail)
    return tr
  }))
  if(!visible.length){const tr=node('tr'),td=node('td','没有符合条件的客户');td.colSpan=collected||publicPool?6:mine?7:9;tr.append(td);$('rows').append(tr)}
  const eligible=visible.filter(canQueue);$('all').disabled=!eligible.length;$('all').checked=!!eligible.length&&eligible.every(r=>selected.has(r.id));$('all').indeterminate=!$('all').checked&&eligible.some(r=>selected.has(r.id))
  $('all').onchange=()=>{for(const r of eligible){if($('all').checked)selected.add(r.id);else selected.delete(r.id)}draw()}
  $('goMarketing').hidden=!selected.size
  $('goMarketing').textContent='指定客户建任务（'+selected.size+'）'
  $('goMarketing').setAttribute('aria-label',$('goMarketing').textContent)
  $('count').textContent=`${matches.length} 条 · 第 ${page} / ${pages} 页`;$('prev').disabled=page===1;$('next').disabled=page===pages
}
function dateText(value) {
  if(!value)return '—'
  const date=new Date(value)
  return Number.isNaN(date.getTime())?value:date.toLocaleString('zh-CN',{hour12:false})
}
const countryTimeZones={
  'united states':'America/New_York','united states of america':'America/New_York','usa':'America/New_York','美国':'America/New_York',
  'canada':'America/Toronto','加拿大':'America/Toronto','mexico':'America/Mexico_City','墨西哥':'America/Mexico_City',
  'brazil':'America/Sao_Paulo','巴西':'America/Sao_Paulo','united kingdom':'Europe/London','uk':'Europe/London','英国':'Europe/London',
  'germany':'Europe/Berlin','德国':'Europe/Berlin','france':'Europe/Paris','法国':'Europe/Paris','italy':'Europe/Rome','意大利':'Europe/Rome',
  'spain':'Europe/Madrid','西班牙':'Europe/Madrid','netherlands':'Europe/Amsterdam','荷兰':'Europe/Amsterdam','russia':'Europe/Moscow','俄罗斯':'Europe/Moscow',
  'turkey':'Europe/Istanbul','土耳其':'Europe/Istanbul','china':'Asia/Shanghai','中国':'Asia/Shanghai','japan':'Asia/Tokyo','日本':'Asia/Tokyo',
  'south korea':'Asia/Seoul','korea':'Asia/Seoul','韩国':'Asia/Seoul','india':'Asia/Kolkata','印度':'Asia/Kolkata','united arab emirates':'Asia/Dubai','阿联酋':'Asia/Dubai',
  'singapore':'Asia/Singapore','新加坡':'Asia/Singapore','thailand':'Asia/Bangkok','泰国':'Asia/Bangkok','vietnam':'Asia/Ho_Chi_Minh','越南':'Asia/Ho_Chi_Minh',
  'malaysia':'Asia/Kuala_Lumpur','马来西亚':'Asia/Kuala_Lumpur','indonesia':'Asia/Jakarta','印度尼西亚':'Asia/Jakarta','australia':'Australia/Sydney','澳大利亚':'Australia/Sydney',
  'new zealand':'Pacific/Auckland','新西兰':'Pacific/Auckland','south africa':'Africa/Johannesburg','南非':'Africa/Johannesburg','egypt':'Africa/Cairo','埃及':'Africa/Cairo'
}
function updateLocalTime(row){
  const country=String(row?.country||'').trim().toLowerCase()
  const zone=countryTimeZones[country]||Object.entries(countryTimeZones).find(([name])=>name.length>3&&country.includes(name))?.[1]
  if(!zone){$('localTime').textContent='当地时间暂不可用';return}
  try{$('localTime').textContent='当地时间 · '+new Intl.DateTimeFormat('zh-CN',{timeZone:zone,dateStyle:'medium',timeStyle:'short',hour12:false}).format(new Date())}
  catch{$('localTime').textContent='当地时间暂不可用'}
}
function stageChoice(row){
  return ['regular','unsuitable','negotiating'].includes(row.stage)?row.stage:'auto'
}
function reminderValue(value){
  const next=new Date(value)
  return Number.isFinite(next.getTime())?new Date(next.getTime()-next.getTimezoneOffset()*60000).toISOString().slice(0,16):''
}
function openDetail(r){
  current=r;$('company').textContent=r.company;$('location').textContent=[r.country,r.source].filter(Boolean).join(' · ')
  updateLocalTime(r)
  const format=d=>d?new Date(d).toLocaleString('zh-CN',{hour12:false}):'—'
  const facts=[['联系人',r.contact],['联系方式',r.contactInfo],['业务',r.business],['官网',r.website],['采集时间',format(r.created)]]
  $('facts').replaceChildren(...facts.flatMap(([key,value])=>{
    const dd=node('dd')
    if(key==='官网'&&value){try{const url=new URL(value);if(['http:','https:'].includes(url.protocol)){const link=node('a',url.href);link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';dd.append(link)}else dd.textContent=value}catch{dd.textContent=value}}
    else if(key==='联系方式'){
      const contactText=String(value||'').replace(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi,'').replace(/[\s·,;|]+$/g,'').trim()
      if(contactText)dd.append(node('span',contactText))
      if(r.emails.length){const options=node('div',null,'contact-email-options'),selectedEmail=r.recipientEmail&&r.emails.includes(r.recipientEmail)?r.recipientEmail:r.emails[0]
        for(const email of r.emails){
          const label=node('label',null,'contact-email-option'),radio=node('input')
          radio.type='radio';radio.name='recipient-default';radio.value=email;radio.checked=email===selectedEmail
          radio.setAttribute('aria-label','设为默认收件邮箱 '+email)
          radio.onchange=()=>void saveRecipient(email)
          label.append(radio,node('span',email,'email-address-text'),emailVerificationBadge(r,email))
          options.append(label)
        }
        dd.append(options)
      }else if(!contactText)dd.textContent='—'
    }
    else dd.textContent=value||'—'
    return [node('dt',key),dd]
  }))
  const publicPool=r.poolStatus==='public'
  $('detailState').hidden=publicPool;$('poolState').hidden=!publicPool;$('profileEdit').hidden=publicPool
  $('claimCustomer').hidden=!(publicPool||(!r.customerId&&r.candidate));$('releaseCustomer').hidden=publicPool
  $('noteForm').hidden=publicPool;$('noteText').value=''
  $('nextTime').value=reminderValue(r.nextReminder)
  renderHistory(r)
  renderCustomerReplyReview(r)
  const automatic=r.sent?'talking':r.queued?'queued':'collected'
  $('stage').replaceChildren(new Option(labels[automatic],'auto'),new Option('不合适','unsuitable'))
  if(r.sent)for(const s of ['negotiating','regular'])$('stage').append(new Option(labels[s],s))
  $('stage').value=stageChoice(r)
  updateNoteRequirement()
  $('grade').value=r.grade||'';$('gradeLabel').hidden=!r.customerId || publicPool
  $('compose').disabled=!r.emails.length;$('queue').disabled=!canQueue(r);$('register').disabled=!!r.registered
  $('dialogNotice').textContent='';if(!$('detail').open)$('detail').showModal()
}
function renderCustomerReplyReview(row){
  const section=$('customerReplyReview'),review=row.replyReview
  section.hidden=!review
  section.replaceChildren()
  if(!review)return
  section.append(node('h4',review.checking?'正在判断回复':'回复待确认'))
  if(review.subject)section.append(node('p',review.subject))
  section.append(node('pre',review.excerpt||'请在邮件中心查看原信后确认。','task-preview-body'))
  const actions=node('div',null,'actions-head')
  const notice=node('p');notice.setAttribute('role','status');notice.hidden=true
  for(const [verdict,label] of [['human','确认本人回复'],['automatic','确认自动回复']]){
    const button=node('button',label);button.type='button'
    button.onclick=async()=>{
      for(const item of actions.children)item.disabled=true
      try{
        await marketingRequest('customers/'+encodeURIComponent(row.customerId)+'/reply-review',{key:review.key,verdict})
        await refresh()
        if(current?.id!==row.id || !$('detail').open)return
        const updated=list.find(item=>item.id===row.id)
        if(updated)openDetail(updated)
        else $('detail').close()
      }catch(error){
        notice.hidden=false;notice.textContent=error.message
        for(const item of actions.children)item.disabled=false
      }
    }
    actions.append(button)
  }
  section.append(actions,notice)
}
function updateNoteRequirement(){
  $('noteText').required=$('stage').value===stageChoice(current) || $('nextTime').value!==reminderValue(current.nextReminder)
}
$('stage').onchange=()=>{
  updateNoteRequirement()
  $('dialogNotice').textContent=''
}
$('nextTime').oninput=updateNoteRequirement
$('grade').onchange=()=>{if(current)void saveCustomerGrade(current,$('grade'),'dialogNotice')}
function renderHistory(row){
  const format=d=>d?new Date(d).toLocaleString('zh-CN',{hour12:false}):'—'
  const history=[...row.history]
  for(const [when,content,source] of (history.some(e=>e.kind==='mail')?[]:[[row.taskSent,'自动发送记录','自动化'],[row.manualSent,'已发送邮件','手动']]))if(when)history.push({at:when,content,kind:'mail',source})
  history.sort((a,b)=>b.at.localeCompare(a.at))
  $('history').replaceChildren(...(history.length?history.map(e=>{
    const li=node('li'),source=node('span',e.source||({mail:'手动',reply:'客户',ownership:'手动',activity:'手动',note:'手动',stage:'手动',recipient:'手动'}[e.kind]||'系统'),'history-source')
    let content
    if(e.kind==='mail'&&e.messageId){content=node('button',e.content||e.subject||'查看发信详情','mail-history-link');content.type='button';content.title='查看对应的邮件发送记录';content.onclick=()=>void openSentEmail(e.messageId,e.openedAt)}
    else content=node('span',e.content,'history-content')
    li.append(source,content,node('small',[format(e.at),e.actor,e.next?'下次跟进 '+dateText(e.next):''].filter(Boolean).join(' · ')));return li
  }):[node('li','暂无跟进记录')]))
}
const emailEventLabels = {reply:'收到回复',open:'检测到打开',click:'链接点击',bounce:'邮件退信'}

function sentEmailBadge(status,log,touchpoints,geeksend){
  const delivery=mailDeliveryStatus(status,{
    bounced:log.bouncedAt || touchpoints.some(item=>item.eventType==='bounce'),
    opened:log.openCount>0 || log.firstOpenedAt || log.lastOpenedAt || touchpoints.some(item=>item.eventType==='open')
  })
  if(!delivery)return null
  const badge=otStatusBadge(delivery==='failed'||delivery==='bounced'?'failed':'sent',delivery==='sent'?(geeksend?'未读':'已发送'):deliveryLabels[delivery])
  if(delivery==='sent' && geeksend)badge.title='尚未检测到邮件打开信号'
  if(delivery==='read')badge.title='已检测到邮件打开信号'
  return badge
}

function renderSentEmail(body,log,touchpoints,geeksend){
  const status=log.dispatchStatus || (log.sentAt?'sent':'unknown')
  body.replaceChildren(node('h4',log.subject||'无主题','email-detail-subject'))
  const badge=sentEmailBadge(status,log,touchpoints,geeksend)
  if(badge){
    const badges=node('div',null,'email-detail-badges')
    badges.append(badge)
    body.append(badges)
  }else{
    body.append(node('p',status==='pending'||status==='uncertain'?'等待确认发送结果':'暂无发送结果','email-detail-note'))
  }

  const facts=node('dl',null,'email-detail-facts')
  for(const [label,value] of [['收件人',log.to],['发件邮箱',log.senderEmail],['发送时间',status==='sent' && log.sentAt && dateText(log.sentAt)]]){
    if(value) facts.append(node('dt',label),node('dd',value))
  }
  if(facts.children.length) body.append(facts)
  if(log.dispatchError && ['failed','uncertain'].includes(status)) body.append(node('p',log.dispatchError,'email-detail-notice'))

  const events=node('section',null,'email-detail-events')
  events.append(node('h4','邮件动态'))
  const sendLabel={sent:'邮件已发送',failed:'发送失败'}[status]
  const visibleEvents=touchpoints.filter(item=>item.eventType!=='send' || sendLabel)
  if(!visibleEvents.length){
    events.append(node('p','暂无邮件动态','email-detail-note'))
  }else{
    const eventLabels={...emailEventLabels,send:sendLabel}
    const timeline=node('ol',null,'email-detail-timeline')
    for(const item of visibleEvents){
      const kind=item.eventType
      const row=node('li')
      if(kind) row.dataset.kind=kind
      const head=node('div',null,'email-detail-event-head')
      head.append(node('strong',eventLabels[kind]||'邮件事件'))
      if(item.occurredAt){
        const time=node('time',dateText(item.occurredAt))
        time.dateTime=item.occurredAt
        head.append(time)
      }
      row.append(head)
      if(kind==='reply' || kind==='bounce'){
        const excerpt=(item.content?.trim() || item.subject || '').replace(/\s+/g,' ')
        if(excerpt && excerpt!==log.subject) row.append(node('p',excerpt.length>240?excerpt.slice(0,240)+'…':excerpt))
      }
      if(kind==='click' && item.content)row.append(node('p',item.content))
      timeline.append(row)
    }
    events.append(timeline)
  }
  body.append(events)
}

let sentEmailRequest
async function openSentEmail(messageId,openedAt){
  const modal=$('emailDetail'),body=$('emailDetailBody')
  sentEmailRequest?.abort()
  const request=new AbortController()
  sentEmailRequest=request
  const loading=node('p','正在读取发信详情…','email-detail-note')
  loading.setAttribute('role','status')
  body.replaceChildren(loading)
  body.scrollTop=0
  if(!modal.open) modal.showModal()
  try{
    const path=encodeURIComponent(messageId)
    const options={cache:'no-store',signal:request.signal}
    const geeksend=/^[a-f0-9]{64}@geeksend\.local\.invalid$/.test(messageId)
    let response=await fetch('/local-acquisition/api/outbound-emails/'+path,options)
    if(geeksend && response.status===404)response=await fetch('/local-mail-center/api/outbound-emails/'+path,options)
    const data=await response.json()
    if(!response.ok) throw Error(data.message||'发信详情读取失败')
    const tracking=geeksend && !data.enterprise ? await fetch('/local-acquisition/message-events/'+path,options) : null
    const events=data.touchpoints||[]
    if(tracking?.ok)events.push(...(await tracking.json()).events)
    if(openedAt && !events.some(item=>item.eventType==='open')){
      events.push({eventType:'open',occurredAt:openedAt})
    }
    events.sort((left,right)=>(right.occurredAt||'').localeCompare(left.occurredAt||''))
    if(modal.open && !request.signal.aborted){
      renderSentEmail(body,data.log||{},events,geeksend)
      if(tracking && !tracking.ok)body.append(node('p','暂时无法读取 Geeksend 点击记录','email-detail-note'))
    }
  }catch(error){
    if(request.signal.aborted || !modal.open) return
    const notice=node('p',error.message||'发信详情读取失败')
    notice.setAttribute('role','alert')
    const retry=node('button','重新加载')
    retry.type='button'
    retry.onclick=()=>void openSentEmail(messageId,openedAt)
    body.replaceChildren(notice,retry)
  }finally{
    if(sentEmailRequest===request) sentEmailRequest=undefined
  }
}
$('noteForm').onsubmit=async e=>{
  e.preventDefault()
  if(busy || !current || $('noteForm').hidden)return
  const stage=$('stage').value,content=$('noteText').value.trim(),time=$('nextTime').value
  if(!content && $('noteText').required){
    $('noteText').value=''
    $('noteText').reportValidity()
    return
  }
  const t=followupMessages[document.documentElement.lang.startsWith('zh')?'zh':'en']
  busy=true
  let row=current,stageSaved=false
  const controls=[$('grade'),...$('noteForm').elements]
  for(const field of controls)field.disabled=true
  $('dialogNotice').textContent=''

  // The company API assigns a separate revision to each stage change and note.
  async function save(change){
    const {id,revision}=row
    const updated=await refresh({id,revision,...change})
    if(!updated || updated.revision!==revision+1)throw Error(t.unconfirmed)
    if(current===row && $('detail').open){
      current=updated
      renderHistory(updated)
      $('stage').value=stageChoice(updated)
      updateNoteRequirement()
    }
    row=updated
  }
  try{
    if(stage!==stageChoice(row)){
      await save({action:'stage',stage:stage==='auto'?null:stage})
      stageSaved=true
    }
    if(content)await save({action:'note',content,nextAt:time?new Date(time).toISOString():null})
    if(current===row && $('detail').open){
      $('noteText').value=''
      $('dialogNotice').textContent=t.saved
    }
  }catch(error){
    const notice=current===row && $('detail').open?$('dialogNotice'):$('notice')
    notice.textContent=(stageSaved?t.stageSaved:'')+error.message
  }finally{
    busy=false
    for(const field of controls)field.disabled=false
  }
}
$('register').onclick=async()=>{
  if(busy || !confirm('确认已经在其他邮箱向这位客户发过邮件？将登记本次发信。'))return
  const row=current
  busy=true
  try{
    await refresh({id:row.id,revision:row.revision,action:'manual'})
    if(current===row)$('detail').close()
  }catch(error){
    $('dialogNotice').textContent=error.message
    await refresh()
  }finally{
    busy=false
  }
}
$('detailClose').onclick=()=>$('detail').close()
$('claimCustomer').onclick=()=>record(current.poolStatus==='public'?'claim':'file',current)
$('releaseCustomer').onclick=()=>record('release',current)
$('profileEdit').onclick=()=>record('edit',current)
async function saveRecipient(email){
  if(busy||!current)return
  const id=current.id,previous=current.recipientEmail||current.emails[0]||''
  busy=true;for(const radio of $('facts').querySelectorAll('[name="recipient-default"]'))radio.disabled=true
  try{await refresh({id,revision:current.revision,action:'recipient',recipientEmail:email});current=list.find(row=>row.id===id)||current;renderHistory(current);$('dialogNotice').textContent='默认收件邮箱已更新'}
  catch(e){for(const radio of $('facts').querySelectorAll('[name="recipient-default"]'))radio.checked=radio.value===previous;$('dialogNotice').textContent=e.message||'默认收件邮箱保存失败'}
  finally{busy=false;for(const radio of $('facts').querySelectorAll('[name="recipient-default"]'))radio.disabled=false}
}
for(const button of $('noteForm').querySelectorAll('[data-followup-days]'))button.onclick=()=>{
  const date=new Date()
  date.setDate(date.getDate()+Number(button.dataset.followupDays))
  date.setHours(10,0,0,0)
  $('nextTime').value=reminderValue(date)
  updateNoteRequirement()
}
const skillKindLabels={first:'首封开发信',silent:'未回复跟进',reply:'已回复跟进'}
let taskSkills=null, taskSkillRequest=0, taskSubmitting=false
function updateTaskButtons(){
  const choice=$('otSkillSelect').value
  const ready=otStep==='rules' && otTargets.length>0 && !!taskSkills && Object.hasOwn(skillKindLabels,choice) && !taskSubmitting
  $('otConfirm').disabled=!ready
  $('otExecute').disabled=!ready
}
function showTaskSkill(){
  const value=$('otSkillSelect').value
  const skill=taskSkills?.[value]
  $('otSkillPreview').hidden=!skill?.name
  $('otSkillText').textContent=skill?.text || ''
  $('otSkillStatus').textContent=skill?.name?skill.name+' · 版本 '+skill.revision:''
  $('otSkillManage').hidden=value!=='import'
  updateTaskButtons()
}
async function loadTaskSkill(preferred){
  const request=++taskSkillRequest
  const picker=$('otSkillSelect')
  const previous=preferred ?? (picker.disabled?'':picker.value)
  taskSkills=null
  picker.replaceChildren(new Option('读取配置中…',''))
  picker.disabled=true
  updateTaskButtons()
  $('otSkillStatus').textContent=''
  $('otSkillPreview').hidden=true
  $('otSkillPreview').open=false
  try{
    const {skills}=await marketingRequest('marketing-skills')
    if(request!==taskSkillRequest || !$('outreachTaskConfig').open)return
    taskSkills=skills
    const choices=Object.entries(skillKindLabels).map(([kind,label])=>new Option(label,kind))
    picker.replaceChildren(...choices,new Option('导入自定义','import'))
    if([...picker.options].some(option=>option.value===previous))picker.value=previous
    picker.disabled=false
    showTaskSkill()
  }catch(e){
    if(request===taskSkillRequest)$('otSkillStatus').textContent='读取 Skill 失败：'+e.message+'。请关闭弹窗后重试。'
  }
}
$('otSkillSelect').onchange=()=>{
  showTaskSkill()
  if($('otSkillSelect').value==='import')void loadWritingSkills()
}
function setTaskStep(step){
  otStep=step
  const choosing=step==='customers'
  $('otCustomerStep').hidden=!choosing
  $('otRuleStep').hidden=choosing
  $('otBack').hidden=choosing || !otFromTasks
  $('otNext').hidden=!choosing
  $('otConfirm').hidden=choosing
  $('otExecute').hidden=choosing
  $('otDialogTitle').textContent=otFromTasks?'新建任务':'新建自动化任务'
  $('otConfigCount').textContent=choosing ? `已选 ${pickerSelected.size} 家客户` : `已选 ${otTargets.length} 家客户`
  $('otModeHint').textContent=choosing?'':'草稿任务先审阅入队。执行自动化后，邮件按所选时间投递。'
  $('otNotice').textContent=''
  updateTaskButtons()
}
function resetTaskDialog(fromTasks,follow){
  otFromTasks=fromTasks
  taskSkills=null
  $('otNameField').hidden=!fromTasks
  $('otTaskName').value=''
  $('otSkillManage').hidden=true
  $('otSkillPreview').hidden=true
  $('otSkillStatus').textContent=''
  $('otSkillSelect').disabled=true
  $('otSkillSelect').replaceChildren(new Option('读取配置中…',''))
  $('otSendScope').value=follow?'follow':'first'
  $('otSendTime').value='verified_business'
  $('outreachTaskConfig').showModal()
}
function queue(ids,name,followUpDefault){
  if(ids.length>500){$('notice').textContent='每个任务最多 500 个客户，请减少选择';return}
  if(!ids.length){$('notice').textContent='请先勾选客户，再点击右上角「自动化」';return}
  otTargets=ids.map(id=>list.find(row=>row.id===id)).filter(Boolean)
  otConfigName=name||'自动化任务'
  resetTaskDialog(false,followUpDefault)
  setTaskStep('rules')
  void loadTaskSkill()
}

function pickerSource(row,currentOwner){
  if(row.customerId)return row.poolStatus==='public'?'public':null
  return row.candidate && row.candidateOwner===currentOwner?'collected':null
}
function renderTaskPicker(){
  const query=$('otCustomerQuery').value.trim().toLowerCase()
  const source=$('otCustomerPool').value
  const matches=pickerRows.filter(row=>(source==='all'||row.sourceScope===source)
    && [row.company,row.country,row.contact,...row.emails].join(' ').toLowerCase().includes(query))
  const pages=Math.max(1,Math.ceil(matches.length/size))
  pickerPage=Math.min(pages,Math.max(1,pickerPage))
  $('otCustomerPage').textContent=`${matches.length} 家 · ${pickerPage} / ${pages} 页`
  $('otConfigCount').textContent=`已选 ${pickerSelected.size} 家客户`
  $('otNext').disabled=!pickerSelected.size
  $('otCustomerPrev').disabled=pickerPage===1
  $('otCustomerNext').disabled=pickerPage===pages
  const items=matches.slice((pickerPage-1)*size,pickerPage*size).map(row=>{
    const label=node('label',null,'task-picker-item')
    const check=node('input')
    check.type='checkbox';check.checked=pickerSelected.has(row.id);check.disabled=!canQueue(row)
    const profile=node('span')
    profile.append(node('strong',row.company),node('small',row.recipientEmail||row.emails[0]||'缺少收件邮箱'))
    const sourceLabel=row.sourceScope==='public'?'公海池':'采集总表'
    const meta=row.queued?'已有待发任务':sourceLabel
    check.onchange=()=>{
      if(check.checked && pickerSelected.size>=500){
        check.checked=false
        $('otNotice').textContent='每个任务最多选择 500 家客户'
        return
      }
      if(check.checked)pickerSelected.add(row.id)
      else pickerSelected.delete(row.id)
      $('otNotice').textContent=''
      $('otConfigCount').textContent=`已选 ${pickerSelected.size} 家客户`
      $('otNext').disabled=!pickerSelected.size
    }
    label.append(check,profile,node('small',meta,'task-picker-source'))
    return label
  })
  $('otCustomerRows').replaceChildren(...(items.length?items:[node('p','没有符合条件的客户','task-empty')]))
}
async function openTaskPicker(){
  const request=++pickerRequest
  pickerRows=[];pickerSelected.clear();pickerPage=1;otTargets=[]
  $('otCustomerQuery').value='';$('otCustomerPool').value='all'
  resetTaskDialog(true,false)
  setTaskStep('customers')
  renderTaskPicker()
  $('otCustomerRows').replaceChildren(node('p','正在读取客户…','task-empty'))
  try{
    const response=await fetch('/local-acquisition/customers',{cache:'no-store'})
    const data=await response.json()
    if(!response.ok)throw Error(data.message||'读取客户失败')
    if(request!==pickerRequest || !$('outreachTaskConfig').open)return
    const unique=new Map()
    for(const row of data.rows || []){
      const sourceScope=pickerSource(row,data.owner)
      const key=row.customerId?'customer:'+row.customerId:'candidate:'+row.id
      if(sourceScope && !unique.has(key))unique.set(key,{...row,sourceScope})
    }
    pickerRows=[...unique.values()]
    renderTaskPicker()
  }catch(error){
    if(request===pickerRequest && $('outreachTaskConfig').open){
      $('otCustomerRows').replaceChildren(node('p',error.message,'task-empty'))
    }
  }
}
$('mkNew').onclick=()=>{if(!$('outreachTaskConfig').open)void openTaskPicker()}
$('otCustomerQuery').oninput=()=>{pickerPage=1;renderTaskPicker()}
$('otCustomerPool').onchange=()=>{pickerPage=1;renderTaskPicker()}
$('otCustomerPrev').onclick=()=>{pickerPage--;renderTaskPicker()}
$('otCustomerNext').onclick=()=>{pickerPage++;renderTaskPicker()}
$('otNext').onclick=()=>{
  otTargets=pickerRows.filter(row=>pickerSelected.has(row.id))
  if(!otTargets.length)return
  setTaskStep('rules')
  if(!taskSkills)void loadTaskSkill()
  $('otTaskName').focus()
}
$('otBack').onclick=()=>{if(!taskSubmitting){setTaskStep('customers');renderTaskPicker()}}
$('queue').onclick=()=>queue([current.id],'自动化任务',false)
$('goMarketing').onclick=()=>void handleAutomationButton()
$('compose').onclick=()=>go('compose',{email:$('facts').querySelector('[name="recipient-default"]:checked')?.value||current?.emails[0]||'',owner,team})
$('emailDetail').addEventListener('close',()=>{if(!$('emailDetail').open) sentEmailRequest?.abort()})
$('prev').onclick=()=>{page--;draw()};$('next').onclick=()=>{page++;draw()}
for(const id of ['query','rating'])$(id).oninput=()=>{page=1;draw()}
$('countryFilter').onchange=()=>{countryFilter=$('countryFilter').value;page=1;draw()}
$('statusFilter').onchange=()=>{statusFilter=$('statusFilter').value;page=1;draw()}
window.addEventListener('focus',()=>{if(currentPage==='customers'&&!$('detail').open&&!busy)refresh()})
setInterval(()=>{if(root.host.isConnected&&!document.hidden){if(currentPage==='customers'&&!$('detail').open&&!busy)refresh();if(currentPage==='letters')letters.refresh()}},20000)
setInterval(()=>{if($('detail').open&&current)updateLocalTime(current)},60000)
for(const b of $('scopes').children)b.onclick=()=>{scope=b.dataset.scope;statusFilter='all';countryFilter='';page=1;selected.clear();draw()}
$('newCustomer').onclick=()=>record('new')
async function confirmOutreachTask(submission){
  const choice=$('otSkillSelect').value
  if(otStep!=='rules' || !otTargets.length || !taskSkills || !Object.hasOwn(skillKindLabels,choice) || taskSubmitting)return
  const name=otFromTasks?$('otTaskName').value.trim():otConfigName
  if(!name){$('otNotice').textContent='请填写任务名称';$('otTaskName').focus();return}
  const ids=otTargets.map(row=>row.id)
  const recipientOverrides=Object.fromEntries(otTargets.flatMap(row=>{
    const email=row.recipientEmail||row.emails[0]
    return email?[[row.id,email]]:[]
  }))
  taskSubmitting=true
  updateTaskButtons()
  const firstSkill=taskSkills[choice]?.name?{mode:'configured',kind:choice,revision:taskSkills[choice].revision}:{mode:'default',kind:choice}
  const rules={
    mode:'manual',taskType:'marketing',candidateIds:ids,recipientOverrides,pool:'public',
    useSendingMode:true,personalize:true,sendTime:$('otSendTime').value,businessHours:false,followUp:$('otSendScope').value==='follow',
    stopOnReply:true,suppressUnsubscribe:true,bounceToPublicPool:true,manualTakeoverPause:true,
    behaviorAware:false,followUpProgression:true
  }
  try{
    const r=await fetch('/local-acquisition/api/marketing-configs',{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify({name,status:'running',rules,firstSkill,submission})})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'创建失败')
    $('outreachTaskConfig').close()
    selected.clear()
    const msg=submission==='execute'?`已启动自动化，共 ${ids.length} 家客户`:`已创建任务草稿，共 ${ids.length} 家客户。请在邮件明细审阅并入队`
    if(currentPage==='marketing'){
      await loadMkConfigs()
      $('mkSummary').textContent=msg
      if(data.config?.id)void openMkDetail(data.config.id)
    }else{
      await refresh()
      $('notice').textContent=msg
    }
  }catch(e){$('otNotice').textContent=e.message||'创建失败'}
  finally{taskSubmitting=false;updateTaskButtons()}
}
function otStatusBadge(status,text){
  const wrap=node('span');wrap.className='ot-status '+(status||'')
  const dot=node('span');dot.className='ot-dot'
  wrap.append(dot,node('span',text))
  return wrap
}
$('otConfirm').onclick=()=>void confirmOutreachTask('draft')
$('otExecute').onclick=()=>void confirmOutreachTask('execute')
$('otCancel').onclick=()=>$('outreachTaskConfig').close()
// ---- 自动化营销 ----
let mkConfigs=[], mkEditing=null, globalControlBusy=false
const mkPoolLabel={public:'公海池',collected:'采集总表'}
async function loadMkConfigs(){
  try{
    const r=await fetch('/local-acquisition/api/marketing-configs',{cache:'no-store'})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'读取失败')
    mkConfigs=data.configs||[]
    updateAutomationControl(mkConfigs)
    renderMkList()
    renderMkBoard()
  }catch(e){$('mkSummary').textContent=e.message}
}
function updateAutomationControl(configs){
  const running=configs.some(c=>c.status==='running')
  const paused=configs.some(c=>c.status==='paused')
  const status=running?'进行中':paused?'暂停':'开始'
  const badge=$('mkAutomationState');badge.textContent=status;badge.dataset.state=running?'running':paused?'paused':'start'
  const master=$('mkGlobalToggle')
  master.title=running?'点击暂停全部运行中的自动化任务':paused?'点击继续已暂停的自动化任务':'暂无运行中的自动化任务'
  master.disabled=globalControlBusy||(!running&&!paused)
}
async function refreshAutomationControl(){
  try{
    const r=await fetch('/local-acquisition/api/marketing-configs',{cache:'no-store'})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'读取自动化状态失败')
    mkConfigs=data.configs||[]
    updateAutomationControl(mkConfigs)
  }catch(e){$('mkGlobalToggle').title=e.message||'自动化状态暂不可用'}
}
async function setAllMarketingStatus(nextStatus){
  if(globalControlBusy)return
  const targets=mkConfigs.filter(c=>['running','paused'].includes(c.status)&&c.status!==nextStatus)
  if(!targets.length)return
  globalControlBusy=true;updateAutomationControl(mkConfigs)
  try{
    for(const config of targets){
      const r=await fetch('/local-acquisition/api/marketing-configs/'+encodeURIComponent(config.id),{method:'PUT',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify({name:config.name,status:nextStatus,rules:config.rules||{}})})
      const data=await r.json()
      if(!r.ok)throw Error(data.message||`「${config.name}」控制失败`)
    }
    await loadMkConfigs()
    $('notice').textContent=nextStatus==='paused'?'已暂停所有运行中的自动化任务':'已继续所有暂停中的自动化任务'
    $('mkSummary').textContent=nextStatus==='paused'?'所有运行中的任务已暂停':'所有暂停中的任务已继续'
  }catch(e){$('notice').textContent=e.message||'任务总控制失败';$('mkSummary').textContent=e.message||'任务总控制失败';await loadMkConfigs()}
  finally{globalControlBusy=false;updateAutomationControl(mkConfigs)}
}
function handleAutomationButton(){
  if(selected.size){queue([...selected],'自动化营销',true);return}
  $('notice').textContent='请先勾选客户，再点击「自动化」创建并启动任务'
}
async function toggleAllMarketing(){
  await refreshAutomationControl()
  if(mkConfigs.some(c=>c.status==='running'))await setAllMarketingStatus('paused')
  else if(mkConfigs.some(c=>c.status==='paused'))await setAllMarketingStatus('running')
}
function renderMkBoard(){
  const progress=mkConfigs.map(task=>task.progress).filter(Boolean)
  $('mkStatTotal').textContent=String(mkConfigs.length)
  $('mkStatReview').textContent=String(progress.reduce((n,item)=>n+item.counts.review,0))
  $('mkStatSent').textContent=String(progress.reduce((n,item)=>n+item.messages,0))
  $('mkStatOther').textContent=String(progress.reduce((n,item)=>n+item.counts.attention,0))
}
function taskRulesView(rules){
  const tags=node('span',null,'mk-tags')
  for(const {label,title,type} of taskRuleTags(rules)){
    const tag=node('span',label,'task-rule task-rule-'+type)
    if(title)tag.title=title
    tags.append(tag)
  }
  return tags
}
function taskProgressView(progress){
  const box=node('div',null,'task-progress')
  if(!progress?.total){
    box.append(node('small','尚无客户进入任务'))
    return box
  }
  const caption=node('div',null,'task-progress-caption')
  caption.append(node('strong',`已发 ${progress.sent} / ${progress.total} 家`),node('small',`${progress.messages} 封 · ${progress.replied} 家回复`))
  const bar=node('div',null,'task-progress-bar')
  const legend=node('div',null,'task-progress-legend')
  for(const [key,label] of Object.entries(taskProgressLabels)){
    const count=progress.counts[key]
    if(!count)continue
    const segment=node('span',null,'task-tone-'+key)
    segment.style.flexGrow=String(count)
    bar.append(segment)
    const item=node('span',null,'task-progress-key')
    item.append(node('i',null,'task-tone-'+key),node('span',label+' '+count))
    legend.append(item)
  }
  bar.setAttribute('aria-hidden','true')
  box.append(caption,bar,legend)
  return box
}
function renderMkList(){
  const query=$('mkQuery').value.trim().toLowerCase(), status=$('mkStatusFilter').value
  const matches=mkConfigs.filter(config=>(!status||config.status===status)&&config.name.toLowerCase().includes(query))
  $('mkRows').replaceChildren(...matches.map(c=>{
    const tr=node('tr')
    const cell=(...children)=>{const td=node('td');td.append(...children);tr.append(td);return td}
    const rules=c.rules||{}
    const targetLabel=rules.mode==='manual'?'手动选客':(mkPoolLabel[rules.pool]||'规则选客')
    const identity=node('div',null,'task-identity')
    const name=node('button',c.name,'task-name-link')
    name.onclick=()=>void openMkDetail(c.id)
    identity.append(name,otStatusBadge(c.status==='paused'?'pending':c.status,taskStatuses[c.status]||c.status))
    cell(identity,node('small',targetLabel))
    cell(taskProgressView(c.progress))
    cell(taskRulesView(rules))
    cell(node('time',dateText(c.createdAt)))
    const actions=node('div',null,'task-row-actions')
    const detail=node('button','详情');detail.onclick=()=>void openMkDetail(c.id)
    actions.append(detail)
    const more=node('details',null,'task-actions-menu')
    more.append(node('summary','更多'))
    const options=node('div',null,'task-actions-options')
    if(c.status==='running'||c.status==='paused'){
      const toggle=node('button',c.status==='running'?'暂停':'继续')
      toggle.onclick=()=>{more.open=false;void toggleMkEnabled(c)}
      options.append(toggle)
    }
    const edit=node('button','编辑')
    edit.onclick=()=>{more.open=false;openMkEditor(c)}
    const remove=node('button','删除')
    remove.onclick=()=>{more.open=false;void deleteMk(c)}
    options.append(edit,remove);more.append(options);actions.append(more)
    cell(actions)
    return tr
  }))
  if(!matches.length){
    const tr=node('tr'),td=node('td',mkConfigs.length?'没有符合筛选条件的任务':'暂无任务','task-empty')
    td.colSpan=5;tr.append(td);$('mkRows').append(tr)
  }
}
$('mkQuery').oninput=renderMkList
$('mkStatusFilter').onchange=renderMkList
function openMkEditor(config){
  mkEditing=config
  const rules=config.rules||{}
  $('mkName').value=config.name
  $('mkEditScope').value=rules.followUp?'follow':'first'
  const legacy=$('mkEditTime').querySelector('[value="legacy"]')
  legacy.hidden=!!rules.sendTime||!rules.businessHours
  $('mkEditTime').value=rules.sendTime||(rules.businessHours?'legacy':'immediate')
  $('mkNotice').textContent=''
  $('mkEditor').showModal()
}
async function saveMk(event){
  event.preventDefault()
  const config=mkEditing
  const name=$('mkName').value.trim()
  if(!config||!name){$('mkNotice').textContent='请填写任务名称';return}
  const sendTime=$('mkEditTime').value
  const rules={...config.rules,followUp:$('mkEditScope').value==='follow'}
  if(sendTime!=='legacy'){rules.sendTime=sendTime;rules.businessHours=false}
  $('mkSave').disabled=true
  try{
    await marketingRequest('marketing-configs/'+encodeURIComponent(config.id),{name,status:config.status,rules},'PUT')
    $('mkEditor').close()
    await loadMkConfigs()
  }catch(error){$('mkNotice').textContent=error.message||'保存失败'}
  finally{$('mkSave').disabled=false}
}
$('mkEditForm').onsubmit=saveMk
$('mkCancel').onclick=()=>$('mkEditor').close()
async function toggleMkEnabled(config){
  try{
    const r=await fetch('/local-acquisition/api/marketing-configs/'+encodeURIComponent(config.id),{method:'PUT',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify({name:config.name,status:config.status==='running'?'paused':'running',rules:config.rules||{}})})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'操作失败')
    void loadMkConfigs()
  }catch(e){$('mkSummary').textContent=e.message}
}
$('mkGlobalToggle').onclick=()=>void toggleAllMarketing()
async function deleteMk(config){
  if(!confirm('确认删除营销「'+config.name+'」？'))return
  try{
    const r=await fetch('/local-acquisition/api/marketing-configs/'+encodeURIComponent(config.id),{method:'DELETE',headers:{'X-Acquisition-Edit':'1'}})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'删除失败')
    void loadMkConfigs()
  }catch(e){$('mkSummary').textContent=e.message}
}
const mkEnrollStatusText={pending:'待发送',waiting:'等待跟进',auto_reply:'自动回复',no_current_demand:'暂时没需求',retrying:'等待重试',send_failed:'发送失败',send_uncertain:'投递待核对',replied:'已回复',unsubscribed:'已退订',bounced_hard:'硬退信',complained:'投诉',manual_takeover:'人工接管',unsuitable:'已停止',completed:'已完成'}
async function marketingRequest(path,input,method='POST'){
  const response=await fetch('/local-acquisition/api/'+path,input===undefined?{cache:'no-store'}:{
    method,headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(input)
  })
  const data=await response.json()
  if(!response.ok)throw Error(data.message || '请求失败')
  return data
}
let writingSkills={}, importedSkill=null, skillSaving=false
function showWritingSkill(){
  const kind=$('mkSkillKind').value
  const skill=importedSkill || writingSkills[kind]
  $('mkSkillName').textContent=skill?.name || '系统默认'
  $('mkSkillText').value=skill?.text || ''
  $('mkSkillSave').disabled=skillSaving || !importedSkill
  $('mkSkillDefault').disabled=skillSaving || !writingSkills[kind]?.name
  $('mkSkillAvailability').textContent='保存后可在写信模式中选择。后续跟进仍按任务规则执行。'
}
async function loadWritingSkills(){
  try{
    writingSkills=(await marketingRequest('marketing-skills')).skills
    importedSkill=null
    showWritingSkill()
  }catch(e){$('mkSkillNotice').textContent=e.message}
}
$('mkSkillKind').onchange=()=>{
  importedSkill=null;$('mkSkillFile').value='';$('mkSkillNotice').textContent='';showWritingSkill()
}
$('mkSkillFile').onchange=async()=>{
  const file=$('mkSkillFile').files[0]
  const kind=$('mkSkillKind').value
  importedSkill=null
  try{
    if(!file)return
    if(file.size>32768 || !file.name.toLowerCase().endsWith('.md'))throw Error('请选择不超过 32 KB 的 Markdown 文件')
    const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    if(!text.trim())throw Error('Skill 内容为空')
    if(kind!==$('mkSkillKind').value)return
    importedSkill={name:file.name,text}
  }catch(e){$('mkSkillNotice').textContent=e.message}
  finally{showWritingSkill()}
}
async function saveWritingSkill(reset){
  if(skillSaving)return
  const kind=$('mkSkillKind').value
  const payload=reset?{name:'',text:''}:importedSkill
  if(!payload || !writingSkills[kind])return
  skillSaving=true;showWritingSkill()
  try{
    const data=await marketingRequest('marketing-skills',{...payload,kind,revision:writingSkills[kind].revision},'PUT')
    writingSkills[kind]=data.skill
    if(kind===$('mkSkillKind').value){
      importedSkill=null;$('mkSkillFile').value='';$('mkSkillNotice').textContent='已保存'
      void loadTaskSkill(kind)
    }
  }catch(e){$('mkSkillNotice').textContent=e.message}
  finally{skillSaving=false;showWritingSkill()}
}
$('mkSkillSave').onclick=()=>void saveWritingSkill(false)
$('mkSkillDefault').onclick=()=>void saveWritingSkill(true)

let detailRequest=0, detailTask=null, detailEnrollments=[], activeMessageId=''
let detailRevision='', executionActivity=null, executionKey='', executionPolling=false

function renderExecution(){
  const entry=detailEnrollments.find(item=>item.id===activeMessageId)
  const activity=executionActivity?.id===activeMessageId ? executionActivity.value : null
  const steps=executionView(entry,activity)
  const round=activity ? (activity.round===1?'首封':'第 '+activity.round+' 封') : ''
  const summary=entry ? [entry.company,round,messageStatus(entry)].filter(Boolean).join(' · ') : '等待客户进入任务'
  const signature=JSON.stringify([summary,steps])
  if(signature===executionKey)return
  executionKey=signature
  $('mkExecutionSummary').textContent=summary
  const labels={pending:'未开始',running:'处理中',done:'已完成',waiting:'等待',failed:'异常'}
  $('mkExecutionSteps').replaceChildren(...steps.map((step,index)=>{
    const item=node('li',null,'task-execution-step')
    item.dataset.state=step.state
    if(step.state==='running')item.setAttribute('aria-current','step')
    const indicator=node('b',step.state==='done'?'✓':String(index+1),'task-step-index')
    const info=node('div',null,'task-step-info')
    info.append(node('strong',step.label),node('small',step.detail||labels[step.state]))
    item.title=labels[step.state]+(step.detail?' · '+step.detail:'')
    item.append(indicator,info)
    return item
  }))
}

async function pollExecution(){
  if(executionPolling || draftBusy || !detailTask || !$('mkDetail').open || document.hidden || !root.host.isConnected)return
  executionPolling=true
  const id=detailTask.id, enrollment=activeMessageId, request=detailRequest
  try{
    const path='marketing-configs/'+encodeURIComponent(id)+'/execution?enrollment='+encodeURIComponent(enrollment)
    const {revision,activity}=await marketingRequest(path)
    if(request!==detailRequest || !$('mkDetail').open || enrollment!==activeMessageId)return
    executionActivity={id:enrollment,value:activity}
    renderExecution()
    if(revision!==detailRevision && !draftBusy && !draftEdits.size){
      await openMkDetail(id,true)
    }
  }catch{
    // A momentary connection issue leaves the last observed checkpoints visible.
  }finally{executionPolling=false}
}

const draftSelection=new Map(), draftEdits=new Map()
let draftBusy=false

function editableDraft(entry){
  const draft=entry?.draft
  return draft?.status==='draft' && draft.recipient===entry.email && (draft.round||1)===(entry.touchCount||0)+1
    && ['pending','waiting','auto_reply','no_current_demand','retrying'].includes(entry.status)
    && (!entry.touchCount || draft.requiresAddressReview) && ['running','paused'].includes(detailTask?.status)
}
function versionOf(draft){return {id:draft.id,revision:draft.revision}}
function updateDraftButtons(){
  const unavailable=draftBusy || !draftSelection.size
  const count=draftSelection.size
  $('mkDraftQueue').textContent=count?'所选邮件入队（'+count+'）':'所选邮件入队'
  $('mkDraftRewrite').textContent=count?'重写所选（'+count+'）':'重写所选'
  $('mkDraftQueue').disabled=unavailable
  $('mkDraftRewrite').disabled=unavailable
  $('mkDraftRefresh').disabled=draftBusy
}
function messageStatus(entry){
  if(entry.status==='sending')return '发送中'
  if(entry.status==='reply_pending')return '回复待确认'
  if(entry.lastError==='已跳过此封')return '已跳过'
  if(entry.lastError?.startsWith('Geeksend 发件账号待配置'))return '发件账号待配置'
  if(entry.draft?.requiresAddressReview && enrollmentProgress(entry)==='review')return entry.draft.status==='rewrite'?'等待重写':'邮箱无法确认 · 待审阅'
  if(entry.lastError?.startsWith('邮箱验证：'))return entry.lastError.slice('邮箱验证：'.length)
  const key=enrollmentProgress(entry)
  if(key==='attention' && entry.lastError?.startsWith('发送时间：'))return '时间待确认'
  if(entry.draft?.status==='rewrite' && key==='preparing')return '等待重写'
  if(key==='done')return mkEnrollStatusText[entry.status]||taskProgressLabels.done
  if(key==='stopped'||entry.status==='retrying')return mkEnrollStatusText[entry.status]||taskProgressLabels[key]
  return taskProgressLabels[key]
}
function visibleMessages(){
  const query=$('mkMessageQuery').value.trim().toLowerCase()
  const status=$('mkMessageState').value
  return detailEnrollments.filter(entry=>(!status||enrollmentProgress(entry)===status) &&
    String(entry.company+' '+(entry.email||'')).toLowerCase().includes(query))
}
function renderMessageList(){
  const visible=visibleMessages()
  if(!visible.some(entry=>entry.id===activeMessageId))activeMessageId=visible[0]?.id||''
  $('mkDraftList').replaceChildren(...visible.map(entry=>{
    const item=node('div',null,'task-message-row')
    item.classList.toggle('task-message-active',entry.id===activeMessageId)
    if(editableDraft(entry)){
      const check=node('input');check.type='checkbox';check.checked=draftSelection.has(entry.id)
      check.setAttribute('aria-label','勾选 '+entry.company+' 的草稿')
      check.onchange=()=>{
        if(check.checked)draftSelection.set(entry.id,versionOf(entry.draft))
        else draftSelection.delete(entry.id)
        updateDraftButtons()
      }
      item.append(check)
    }
    const button=node('button',null,'task-message-open');button.type='button'
    button.setAttribute('aria-pressed',String(entry.id===activeMessageId))
    const content=node('span',null,'task-message-recipient')
    content.append(node('strong',entry.company),node('small',entry.email||'缺少收件邮箱'))
    button.append(content,node('span',messageStatus(entry),'task-message-state'))
    button.onclick=()=>{
      activeMessageId=entry.id
      for(const row of $('mkDraftList').children){
        row.classList.toggle('task-message-active',row===item)
        row.querySelector('button').setAttribute('aria-pressed',String(row===item))
      }
      renderMessagePreview()
      renderExecution()
      void pollExecution()
    }
    item.append(button)
    return item
  }))
  if(!visible.length)$('mkDraftList').append(node('p',detailEnrollments.length?'没有符合条件的邮件':'等待任务登记客户','task-empty'))
  renderMessagePreview()
  renderExecution()
}
function showGeeksendResults(preview,entry){
  if(!detailTask)return
  const path='marketing-configs/'+encodeURIComponent(detailTask.id)+'/geeksend-results'
  const section=node('section',null,'task-message-notice')
  section.hidden=true
  preview.append(section)
  const resultLabels={submitting:'提交中',sending:'发送中',sent:'已发送',failed:'发送失败',uncertain:'结果待核对'}
  async function load(){
    const {sends,enterprise}=await marketingRequest(path+'?enrollment='+encodeURIComponent(entry.id))
    if(!section.isConnected)return
    section.hidden=!sends.length
    section.replaceChildren(node('h4',enterprise?'云端发信结果':'Geeksend 发送结果'))
    for(const send of sends){
      const row=node('div',null,'task-preview-meta')
      const status=send.results?.[entry.email]==='unsend' && send.status==='sending'?'尚未发送':resultLabels[send.status] || send.status
      row.append(node('p',[
        send.round?'第 '+send.round+' 封':'',status,send.taskId?'任务 '+send.taskId:'',
        send.checkedAt?'最近查询 '+dateText(send.checkedAt):'',
        send.canRefresh && send.nextCheckAt?'可查询时间 '+dateText(send.nextCheckAt):''
      ].filter(Boolean).join(' · ')))
      if(send.note)row.append(node('p',send.note))
      if(send.canRefresh){
        const button=node('button','查询发送结果')
        button.type='button'
        button.onclick=async()=>{
          button.disabled=true
          const warning=node('p')
          warning.setAttribute('role','status')
          row.append(warning)
          try {
            await marketingRequest(path+'/'+encodeURIComponent(send.id)+'/refresh',{})
            await load()
            void pollExecution()
          } catch(error){warning.textContent=error.message}
          finally{button.disabled=false}
        }
        row.append(button)
      }
      section.append(row)
    }
  }
  void load().catch(error=>{
    if(!section.isConnected)return
    section.hidden=false
    section.textContent=error.message
  })
}
function renderMessagePreview(){
  const entry=detailEnrollments.find(item=>item.id===activeMessageId)
  const preview=$('mkMessagePreview')
  preview.replaceChildren()
  if(!entry){preview.append(node('p','暂无可查看的邮件','task-empty'));return}
  const draft=entry.draft
  const title=node('div',null,'task-preview-title')
  title.append(node('h4',entry.company),node('small',entry.email||'缺少收件邮箱'))
  preview.append(title)
  const metadata=[messageStatus(entry),`已发 ${entry.touchCount||0} 封`]
  if(entry.nextSendAt && entry.status!=='reply_pending')metadata.push('下次检查 '+dateText(entry.nextSendAt))
  if(draft)metadata.push('Skill：'+(draft.skillName||'系统默认')+' · 版本 '+draft.skillRevision)
  preview.append(node('p',metadata.join(' · '),'task-preview-meta'))
  if(entry.lastError)preview.append(node('p',entry.lastError,'task-message-notice'))
  showGeeksendResults(preview,entry)
  if(entry.replyReview){
    const reply=entry.replyReview
    const review=node('section',null,'task-message-notice')
    review.append(node('h4','回复待确认'),node('p',reply.subject||'无主题'),node('pre',reply.excerpt||'请在邮件中心查看原信后确认。','task-preview-body'))
    const actions=node('div',null,'actions-head')
    for(const [verdict,label] of [['human','确认人工回复'],['automatic','确认自动回复']]){
      const button=node('button',label)
      button.type='button';button.disabled=draftBusy
      button.onclick=()=>void reviewReply(entry,verdict)
      actions.append(button)
    }
    review.append(actions)
    preview.append(review)
  }
  if(!draft){preview.append(node('p','暂无可预览的草稿','task-empty'));return}
  if(!editableDraft(entry)){
    const round=draft.round || 1
    if(draft.status==='skipped')preview.append(otStatusBadge('paused','已跳过'))
    else if(entry.touchCount>=round)preview.append(otStatusBadge('sent',round===1?'已发送首封':'已发送第 '+round+' 封'))
    preview.append(node('h4',draft.subject,'task-preview-subject'),node('pre',draft.body,'task-preview-body'))
    return
  }
  const editing=draftEdits.get(entry.id)
  const form=node('form',null,'task-draft-form')
  const subject=node('input');subject.value=editing?.subject??draft.subject;subject.maxLength=160;subject.required=true
  const body=node('textarea');body.value=editing?.body??draft.body;body.rows=10;body.maxLength=6000;body.required=true
  const subjectLabel=node('label','主题','ot-field'),bodyLabel=node('label','正文','ot-field')
  subjectLabel.append(subject);bodyLabel.append(body)
  const actions=node('div',null,'ot-actions')
  const save=node('button','保存草稿');save.type='submit'
  actions.append(save)
  if(draft.requiresAddressReview){
    const skip=node('button','跳过此封')
    skip.type='button';skip.disabled=draftBusy
    skip.onclick=()=>void submitDrafts('skip',[versionOf(draft)])
    actions.append(skip)
  }
  form.append(subjectLabel,bodyLabel,actions)
  const track=()=>{
    if(subject.value===draft.subject&&body.value===draft.body)draftEdits.delete(entry.id)
    else draftEdits.set(entry.id,{...versionOf(draft),subject:subject.value,body:body.value})
    save.disabled=!draftEdits.has(entry.id)||draftBusy
  }
  subject.oninput=body.oninput=track
  track()
  form.onsubmit=event=>{
    event.preventDefault()
    const edit=draftEdits.get(entry.id)
    if(edit)void submitDrafts('save',[edit])
  }
  preview.append(form)
}
async function reviewReply(entry,verdict){
  if(draftBusy || !entry.replyReview || !detailTask)return
  const id=detailTask.id
  draftBusy=true
  updateDraftButtons()
  renderMessagePreview()
  try{
    await marketingRequest('marketing-configs/'+encodeURIComponent(id)+'/reply-review',
      {id:entry.id,key:entry.replyReview.key,verdict})
    await openMkDetail(id,true)
    if($('mkDetail').open)$('mkDraftNotice').textContent=verdict==='human'?'已确认人工回复':'已确认自动回复'
    if(currentPage==='customers')await refresh()
    else void loadMkConfigs()
  }catch(error){$('mkDraftNotice').textContent=error.message}
  finally{
    draftBusy=false
    updateDraftButtons()
    if($('mkDetail').open)renderMessagePreview()
  }
}
async function submitDrafts(action,items){
  if(draftBusy || !detailTask || !items.length)return
  if(action!=='save' && items.some(item=>draftEdits.has(item.id))){
    $('mkDraftNotice').textContent='所选草稿中有未保存的修改，请先保存。'
    return
  }
  const id=detailTask.id
  draftBusy=true;updateDraftButtons()
  try{
    await marketingRequest('marketing-configs/'+encodeURIComponent(id)+'/drafts',{action,items})
    for(const item of items){
      draftEdits.delete(item.id)
      draftSelection.delete(item.id)
    }
    await openMkDetail(id,true)
    if($('mkDetail').open)$('mkDraftNotice').textContent=({save:'草稿已保存',queue:'已加入发送队列',rewrite:'已提交重写，稍后可刷新查看',skip:'已跳过此封'})[action]
    void loadMkConfigs()
  }catch(e){$('mkDraftNotice').textContent=e.message}
  finally{
    draftBusy=false
    updateDraftButtons()
    if($('mkDetail').open)renderMessagePreview()
  }
}
$('mkDraftRefresh').onclick=()=>{if(detailTask)void openMkDetail(detailTask.id,true)}
$('mkDraftQueue').onclick=()=>void submitDrafts('queue',[...draftSelection.values()])
$('mkDraftRewrite').onclick=()=>void submitDrafts('rewrite',[...draftSelection.values()])
$('mkMessageQuery').oninput=renderMessageList
$('mkMessageState').onchange=renderMessageList
$('mkDetail').addEventListener('close',()=>{detailRequest++})

async function openMkDetail(id,refreshing=false,enrollmentId=''){
  const dialog=$('mkDetail')
  if(refreshing&&!dialog.open)return
  const request=++detailRequest
  if(!refreshing){
    detailTask=null;detailEnrollments=[];activeMessageId=''
    detailRevision='';executionActivity=null;executionKey=''
    draftSelection.clear();draftEdits.clear()
    $('mkDetailName').textContent='任务详情'
    $('mkDetailMeta').textContent='正在读取…'
    $('mkDetailRules').replaceChildren()
    $('mkDetailProgress').replaceChildren()
    $('mkMessageQuery').value=''
    $('mkMessageState').replaceChildren(new Option('全部邮件状态',''))
    $('mkDraftNotice').textContent=''
    updateDraftButtons()
    renderMessageList()
    if(!dialog.open)dialog.showModal()
  }
  try{
    const {config,enrollments,revision}=await marketingRequest('marketing-configs/'+encodeURIComponent(id))
    if(request!==detailRequest || !dialog.open)return
    detailTask=config
    detailRevision=revision
    detailEnrollments=enrollments||[]
    if(enrollmentId && !detailEnrollments.some(entry=>entry.id===enrollmentId)){
      detailEnrollments=[]
      $('mkDraftNotice').textContent='这条任务邮件已更新，请刷新后重试。'
      return
    }
    if(enrollmentId)activeMessageId=enrollmentId
    const currentDrafts=new Map(detailEnrollments.filter(editableDraft).map(item=>[item.id,item.draft]))
    let stale=false
    for(const [key,item] of draftEdits){
      if(currentDrafts.get(key)?.revision===item.revision)continue
      draftEdits.delete(key);stale=true
    }
    for(const [key,item] of draftSelection){
      if(currentDrafts.get(key)?.revision!==item.revision)draftSelection.delete(key)
    }
    $('mkDetailName').textContent=config.name
    const origin=config.rules?.mode==='manual'?'手动选客':(mkPoolLabel[config.rules?.pool]||'规则选客')
    const status=taskStatuses[config.status]||config.status
    $('mkDetailMeta').textContent=[status,origin,dateText(config.createdAt)].join(' · ')
    $('mkDetailRules').replaceChildren(taskRulesView(config.rules||{}))
    const progress=config.progress || summarizeTask(config.rules,config.status,detailEnrollments)
    $('mkDetailProgress').replaceChildren(taskProgressView(progress))
    const filter=$('mkMessageState'),old=filter.value
    const counts=new Map()
    for(const entry of detailEnrollments){
      const key=enrollmentProgress(entry)
      counts.set(key,(counts.get(key)||0)+1)
    }
    filter.replaceChildren(new Option('全部邮件状态',''),...Object.entries(taskProgressLabels)
      .filter(([key])=>counts.has(key)).map(([key,label])=>new Option(label+'（'+counts.get(key)+'）',key)))
    if(counts.has(old))filter.value=old
    $('mkDraftNotice').textContent=stale?'部分草稿已更新，已显示最新版本。':''
    updateDraftButtons()
    renderMessageList()
    if(!refreshing)void pollExecution()
  }catch(e){
    if(request===detailRequest && dialog.open)$('mkDraftNotice').textContent=e.message
  }
}
setInterval(()=>void pollExecution(),2500)
setInterval(()=>{if(root.host.isConnected&&!document.hidden&&currentPage==='marketing')void loadMkConfigs()},30000)
return (entry,target)=>{
  sidebar=entry==='customers'
  if(!target){go(entry || 'search');return}
  for(const id of ['emailDetail','mkDetail','detail']) if($(id).open) $(id).close()
  if(target.type==='task'){
    go('marketing')
    void openMkDetail(target.id,false,target.enrollmentId)
  } else go('customers',{workbenchCustomer:target})
}
}
