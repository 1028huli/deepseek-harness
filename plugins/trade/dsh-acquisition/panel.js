import {bindLetterPanel} from './letter-panel.js'
import {bindRecords} from './records.js'
import {mailLabels, deliveryLabels, customerDeliveryStatus, mailDeliveryStatus, progressLabel, scopeStatuses, matchesCustomerFilters, taskBlockReason, recipientAddress, followupMessages} from './customer-status.mjs'
import {taskStatuses, taskProgressLabels, enrollmentProgress, summarizeTask, taskRuleTags} from './marketing-task-status.mjs'
import {executionView} from './marketing-execution.mjs'
function bindSenderProfile($,request){
  const zh=document.documentElement.lang!=='en'
  const t=(cn,en)=>zh?cn:en
  const title=t('发信配置','Sender settings')
  const dialog=$('senderProfile'),form=$('senderProfileForm'),fields=$('senderFields')
  const open=$('openSenderProfile'),save=$('senderProfileSave'),cancel=$('senderProfileCancel'),status=$('senderProfileStatus')
  const path='marketing-settings/sender-profile'
  const labels={
    englishName:t('英文名','English name'),
    companyName:t('公司名称','Company name'),
    intro:t('一句话简介','Company in one sentence')
  }
  open.querySelector('span').textContent=title
  $('senderProfileTitle').textContent=title
  $('senderProfileHint').textContent=t('本机当前账号的所有发信任务共用这份资料。英文名用于发件人和落款，公司信息用于写信。已有草稿需重写才能更新正文。','All outreach tasks for this account on this device share these details. Your name appears in the From field and signature. Rewrite existing drafts to update their text.')
  for(const field of fields.elements)field.previousElementSibling.textContent=labels[field.name]
  cancel.textContent=t('取消','Cancel')
  save.textContent=t('保存','Save')
  let revision,saving=false,loadId=0
  function report(message,error=false){
    status.toggleAttribute('data-error',error)
    status.textContent=message
  }
  cancel.onclick=()=>dialog.close()
  dialog.oncancel=event=>{if(saving)event.preventDefault()}
  open.onclick=async()=>{
    const id=++loadId
    form.reset()
    revision=undefined
    fields.disabled=save.disabled=true
    report(t('正在读取…','Loading…'))
    dialog.showModal()
    try{
      const {profile}=await request(path)
      if(id!==loadId || !dialog.open)return
      if(!Number.isInteger(profile?.revision) || Object.keys(labels).some(key=>typeof profile[key]!=='string')){
        throw Error(t('无法读取发信配置，请重新打开。','Reopen sender settings to try again.'))
      }
      for(const field of fields.elements)field.value=profile[field.name]
      revision=profile.revision
      fields.disabled=save.disabled=false
      report('')
      fields.elements.namedItem('englishName').focus()
    }catch(error){
      if(id===loadId && dialog.open)report(error.message,true)
    }
  }
  form.onsubmit=async event=>{
    event.preventDefault()
    if(saving || revision===undefined)return
    const input={revision}
    for(const field of fields.elements)input[field.name]=field.value.trim()
    saving=fields.disabled=cancel.disabled=save.disabled=true
    report(t('正在保存…','Saving…'))
    try{
      await request(path,input,'PUT')
      dialog.close()
      $('notice').textContent=t('发信配置已保存','Sender settings saved')
    }catch(error){
      report(error.message,true)
    }finally{
      saving=fields.disabled=cancel.disabled=save.disabled=false
    }
  }
}

/** Mount the customer workspace and its queue and campaign flows.
 * @param root Acquisition panel shadow root.
 * @param showView Open a shared acquisition or compose view.
 * @param importCustomerSpreadsheet Import contacts through the standard customer form.
 * @returns Open an entry page or a linked customer or task.
 */
export function mountDirectory(root, showView, importCustomerSpreadsheet) {
const $ = id => root.getElementById(id)
const labels = {all:'全部名单',collected:'待发信',queued:'已加入任务',sent:'已发信',talking:'沟通中',unsuitable:'不合适',negotiating:'成交中',regular:'熟客'}
let list=[], owner,team,statusFilter='all',countryFilter='',page=1,currentPage='search',current,serial=0,busy=false
let scope='collected',sidebar=false
let workbenchCustomer, replyLoadFailed=false
let verificationConfigured=false
let otTargets=[], otFromTasks=false, otStep='rules',suggestedTaskName=''
let pickerRows=[], pickerPage=1, pickerRequest=0
const pickerSelected=new Set()
const record=bindRecords(root,async action=>{
  if(['new','file','claim','release'].includes(action)){
    scope=action==='release'?'public':'mine';page=1;statusFilter='all';countryFilter='';selected.clear()
    $('query').value='';$('rating').value='';$('validOnly').checked=false
  }
  await refresh()
},importCustomerSpreadsheet)
const selected=new Set(), size=20
const letters=bindLetterPanel(root,marketingRequest,node,openMkDetail,()=>go('customers'),openSentEmail)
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
  setCustomerBusy(true)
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
  }finally{setCustomerBusy(false);select.disabled=false}
}
function go(mode,args={}) {
  if ($('detail').open) $('detail').close()
  if($('marketing').open)$('marketing').close()
  if(mode==='marketing')mode='letters'
  currentPage=mode
  workbenchCustomer=mode==='customers' ? args.workbenchCustomer : null
  const inSection=['customers','letters'].includes(mode)
  $('pages').hidden=sidebar && inSection
  $('sectionNav').hidden=!sidebar || !inSection || mode==='customers'
  if(mode==='compose')$('pages').querySelector('[data-page=compose]').hidden=false
  for (const b of $('pages').children) {
    if(b.dataset.page===mode)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')
  }
  $('workbench').hidden=inSection
  $('directory').hidden=mode!=='customers'
  $('letters').hidden=mode!=='letters'
  if(mode==='letters'){
    void letters.openSource(args.configId,args.message)
    return
  }
  if(mode==='customers')void refresh()
  void showView(mode,args).catch(error=>{
    if(currentPage!==mode)return
    $('notice').textContent=error.message
    $('workbench').hidden=true
    $('directory').hidden=false
  })
}
for(const b of $('pages').children)b.onclick=()=>go(b.dataset.page)
$('openLetters').onclick=()=>go('letters')
$('openTasks').onclick=()=>{
  $('mkSummary').textContent=''
  if(!mkConfigs.length)$('mkTotals').textContent='正在加载任务…'
  $('marketing').showModal()
  void loadMkConfigs()
}
$('closeTasks').onclick=()=>$('marketing').close()
$('marketing').addEventListener('close',()=>{if(currentPage==='letters')void letters.load()})
$('returnCustomers').onclick=()=>go('customers')
$('startCampaign').onclick=()=>void openTaskPicker()
$('retryCustomers').onclick=()=>void refresh()
function showQueueSummary(report){
  const badge=$('queueMode')
  badge.hidden=false
  if(report.error || report.enterprise && (report.owner!==owner || report.team!==team)){
    badge.textContent='发信状态未更新'
    badge.title=report.error?.message || '公司账号已切换，请刷新'
    return
  }
  const {settings,senderReady,enterprise}=report
  badge.title=''
  badge.textContent='自动开发 · '+(!settings.enabled?'已暂停':enterprise&&!senderReady?'仅草稿':settings.automatic?'自动发送':'人工审阅')
  if(report.missing)badge.textContent+=' · 部分回执待同步'
  const deliveries=new Map((report.deliveries || []).map(item=>[JSON.stringify([item.id,item.email]),item]))
  for(const row of list){
    const delivery=deliveries.get(JSON.stringify([row.id,recipientAddress(row)?.toLowerCase()]))
    if(!delivery)continue
    row.queueSent=delivery.count
    row.sent ||= delivery.at
    if(row.mailStatus==='collected')row.mailStatus='sent'
  }
}
async function refresh(change) {
  const n=++serial
  try {
    const summary=marketingRequest('letter-queue?summary=customers').catch(error=>({error}))
    const [r,replyData]=await Promise.all([
      fetch('/local-acquisition/customers',change?{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(change)}:{cache:'no-store'}),
      marketingRequest('customers/reply-reviews').catch(error=>({error,replies:[]}))
    ])
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'读取失败')
    if(n!==serial)return
    $('customerLoadError').hidden=true
    owner=data.owner;team=data.team;list=data.rows;verificationConfigured=data.verificationConfigured
    void summary.then(report=>{
      if(n!==serial || currentPage!=='customers' || !root.host.isConnected)return
      showQueueSummary(report)
      if(report.deliveries?.length)draw()
    })
    replyLoadFailed=!!replyData.error
    const replies=new Map(replyData.replies.map(entry=>[entry.customerId,entry]))
    for(const row of list){
      const entry=row.poolStatus==='public' && replies.get(row.customerId)
      if(entry){row.mailStatus=entry.status;row.replyReview=entry.review}
    }
    const eligible=new Set(list.filter(canQueue).map(r=>r.id));for(const id of selected)if(!eligible.has(id))selected.delete(id)
    $('notice').textContent=replyData.error?'公海回复未加载，'+replyData.error.message:''
    draw()
    if(currentPage==='customers')void loadMkConfigs()
    if(change)return list.find(row=>row.id===change.id)
    if(workbenchCustomer && currentPage==='customers' && root.host.isConnected){
      const target=workbenchCustomer
      workbenchCustomer=null
      const row=list.find(r=>target.customerId ? r.customerId===target.customerId : r.id===target.id)
      if(!row){$('notice').textContent='这位客户已更新或移出当前可见范围。';return}
      scope=row.poolStatus==='public'?'public':row.customerId?'mine':'collected'
      statusFilter='all';countryFilter='';page=1;selected.clear()
      $('query').value='';$('rating').value='';$('validOnly').checked=false
      draw();openDetail(row)
      if(target.section==='reply' && !$('customerReplyReview').hidden) $('customerReplyReview').scrollIntoView({block:'nearest'})
      if(target.section==='history') $('history').scrollIntoView({block:'nearest'})
    }
  }catch(e){
    if(n===serial){
      $('customerLoadError').hidden=false
      $('customerLoadError').querySelector('span').textContent='客户名单未更新。'+e.message
    }
    if(change)throw e
  }
}
function canQueue(row){return !taskBlockReason(row)}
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
function customerStatus(row){
  const cell=node('div')
  const delivery=customerDeliveryStatus(row)
  const stage=labels[row.salesStage]
  const mailLabel=row.queueSent && delivery==='sent' ? '已发 '+row.queueSent+' 封' : deliveryLabels[delivery] || mailLabels[row.mailStatus]
  const progress=progressLabel(row)
  const reason=taskBlockReason(row)
  const unsent=row.mailStatus==='collected' && !delivery
  const reply=['replied','reply_pending','auto_reply'].includes(row.mailStatus)
  const primary=stage || (reply?mailLabels[row.mailStatus]:unsent?progress||reason:mailLabel) || mailLabel || '待核对'
  const tone=stage?row.salesStage:delivery?'mail-'+delivery:row.queued?'queued':row.mailStatus
  cell.append(node('span',primary,'tag '+tone))
  const secondary=[progress,unsent?null:mailLabel].find(text=>text && text!==primary)
  if(secondary)cell.append(node('small',secondary))
  if(row.marketingError)cell.title=row.marketingError
  return cell
}
function followCustomer(row){
  if(row.mailStatus==='reply_pending' && !row.replyReview && row.marketingConfigId && row.marketingEnrollmentId){
    void openMkDetail(row.marketingConfigId,false,row.marketingEnrollmentId)
    return
  }
  openDetail(row)
  const review=$('customerReplyReview')
  if(!review.hidden)review.scrollIntoView?.({block:'nearest'})
  else if(!$('noteForm').hidden)$('noteForm').scrollIntoView?.({block:'nearest'})
}
function showNextCustomer(pending,overdue){
  const first=pending[0] || overdue[0]
  const next=$('nextCustomer')
  next.hidden=!first
  if(!first)return
  const reply=!!pending.length
  next.replaceChildren(node('span',reply?'回复待确认':'跟进已到期'),
    node('strong',first.company),node('span',reply?'查看回复 →':'立即跟进 →'))
  next.onclick=()=>followCustomer(first)
}
function pickScope(key,status='all'){
  scope=key;statusFilter=status;countryFilter='';page=1;selected.clear()
  $('query').value='';$('rating').value='';$('validOnly').checked=false
  draw()
}
function draw(){
  const mine=scope==='mine',publicPool=scope==='public'
  $('rating').hidden=!mine
  const profiles=new Map()
  for(const r of list) if(r.customerId && !profiles.has(r.customerId))profiles.set(r.customerId,r)
  const scopes={collected:list.filter(r=>r.candidate && r.candidateOwner===owner && !r.customerId),public:[...profiles.values()].filter(r=>r.poolStatus==='public'),mine:[...profiles.values()].filter(r=>r.assignee===owner && r.poolStatus!=='public')}
  const now=Date.now()
  const due=row=>Date.parse(row.nextReminder)<=now
  const subset=scopes[scope]
  const choices=[...scopeStatuses[scope]]
  if(mine)choices.push(['due','到期跟进'])
  if(!choices.some(([key])=>key===statusFilter))statusFilter='all'
  const matchesState=(row,key,grade='')=>key==='due'?due(row)&&matchesCustomerFilters(row,scope,'all',grade):matchesCustomerFilters(row,scope,key,grade)
  $('statusFilter').setAttribute('aria-label',mine?'销售阶段':'客户状态')
  $('statusFilter').replaceChildren(...choices.map(([key,label])=>new Option(
    key==='all'?(mine?label:'全部状态'):label+' ('+subset.filter(row=>matchesState(row,key)).length+')',key)))
  $('statusFilter').value=statusFilter
  $('scopeCountCollected').textContent=scopes.collected.length
  $('scopeCountPublic').textContent=scopes.public.length
  $('scopeCountMine').textContent=scopes.mine.length
  const overdue=scopes.mine.filter(due).sort((a,b)=>Date.parse(a.nextReminder)-Date.parse(b.nextReminder))
  const pending=scopes.public.filter(row=>row.mailStatus==='reply_pending')
  $('dueCount').textContent=overdue.length
  $('replyCount').textContent=replyLoadFailed?'—':pending.length
  showNextCustomer(pending,overdue)
  $('pendingReplies').setAttribute('aria-pressed',String(publicPool && statusFilter==='reply_pending'))
  $('dueCustomers').setAttribute('aria-pressed',String(mine && statusFilter==='due'))
  for (const b of $('scopes').children)b.setAttribute('aria-pressed',String(scope===b.dataset.scope))
  const countries=[...new Set(subset.map(r=>String(r.country||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'))
  if(countryFilter&&!countries.includes(countryFilter))countryFilter=''
  $('countryFilter').replaceChildren(new Option('全部地区',''),...countries.map(country=>new Option(country,country)))
  $('countryFilter').value=countryFilter
  $('customerTable').dataset.scope=scope
  const headings=['','公司 / 地区','联系人 / 邮箱',mine?'等级':'主营业务','跟进状态','操作']
  $('customerHead').replaceChildren(...headings.map((title,index)=>{const th=node('th');th.scope='col';if(index===0){const all=node('input');all.type='checkbox';all.id='all';all.setAttribute('aria-label','选择本页可加入任务的客户');th.append(all)}else th.textContent=title;return th}))
  const q=$('query').value.trim().toLowerCase(),grade=$('rating').value
  const matches=subset.filter(r=>{
    return matchesState(r,statusFilter,grade)&&
    (!$('validOnly').checked||r.emailVerification?.[recipientAddress(r)]?.status==='valid')&&
    (!countryFilter||String(r.country||'').trim()===countryFilter)&&
    (!q||[r.company,r.country,r.website,r.contact,r.contactInfo,r.source,...r.emails].join(' ').toLowerCase().includes(q))
  })
  if(statusFilter==='due')matches.sort((a,b)=>Date.parse(a.nextReminder)-Date.parse(b.nextReminder))
  const filtered=!!(q||countryFilter||$('validOnly').checked||statusFilter!=='all'||(mine&&grade))
  $('clearFilters').hidden=!filtered
  const pages=Math.max(1,Math.ceil(matches.length/size));page=Math.max(1,Math.min(page,pages))
  const visible=matches.slice((page-1)*size,page*size)
  $('rows').replaceChildren(...visible.map(r=>{
    const tr=node('tr')
    tr.dataset.rowId=r.id
    const ch=node('input')
    ch.type='checkbox';ch.checked=selected.has(r.id);ch.disabled=!canQueue(r)
    ch.title=taskBlockReason(r)
    ch.setAttribute('aria-label','选择 '+r.company)
    tr.classList.toggle('is-selected',ch.checked)
    ch.onchange=()=>{
      if(ch.checked)selected.add(r.id);else selected.delete(r.id)
      tr.classList.toggle('is-selected',ch.checked)
      selectionState()
    }
    const cell=(...children)=>{const td=node('td');td.append(...children);tr.append(td);return td}
    cell(ch)
    const company=node('button',r.company,'company-link')
    company.onclick=()=>openDetail(r)
    cell(company,node('small',[r.country,r.source].filter(Boolean).join(' · ')||'—'))
    const primary=recipientAddress(r)
    const contact=cell(node('span',r.contact||(!primary?r.contactInfo:'')||'—'))
    if(primary){
      contact.append(emailLine(r,primary))
      if(r.emails.length>1){
        const others=node('details',null,'other-emails')
        others.append(node('summary','另有 '+(r.emails.length-1)+' 个邮箱'),...r.emails.filter(email=>email!==primary).map(email=>emailLine(r,email)))
        contact.append(others)
      }
    }else contact.append(node('small','缺少邮箱'))
    if(mine)cell(customerGradeSelect(r))
    else {
      const business=node('span',r.business||'—','business-summary')
      business.title=r.business||''
      cell(business)
    }
    const status=cell(customerStatus(r))
    if(mine && r.nextReminder){
      const next=node('small','跟进 '+shortDate(r.nextReminder),due(r)?'due':'')
      next.title='下次跟进 '+dateText(r.nextReminder)
      status.append(next)
    }
    const review=r.mailStatus==='reply_pending' && (r.replyReview || r.marketingConfigId && r.marketingEnrollmentId)
    const detail=node('button',review?'确认回复':'跟进','follow-action')
    detail.onclick=()=>followCustomer(r)
    cell(detail)
    return tr
  }))
  if(!visible.length){
    const tr=node('tr')
    let empty=mine?'暂无个人客户':publicPool?'公海池暂无客户':'暂无采集客户'
    if(filtered){
      empty='没有符合条件的客户'
      if(!q&&!countryFilter&&!grade&&!$('validOnly').checked){
        if(statusFilter==='due')empty='暂无到期跟进'
        if(statusFilter==='reply_pending')empty='暂无待确认的回复'
      }
    }
    const td=node('td',null,'list-empty')
    td.colSpan=6
    td.append(node('strong',replyLoadFailed && statusFilter==='reply_pending'?'回复数据暂不可用':empty))
    const action=node('button',filtered?'查看全部客户':mine?'新建客户':'查看我的客户')
    action.onclick=()=>filtered?pickScope(scope):mine?record('new'):pickScope('mine')
    td.append(action)
    tr.append(td);$('rows').append(tr)
  }
  const eligible=visible.filter(canQueue)
  function selectionState(){
    $('all').disabled=!eligible.length
    $('all').checked=!!eligible.length&&eligible.every(r=>selected.has(r.id))
    $('all').indeterminate=!$('all').checked&&eligible.some(r=>selected.has(r.id))
    $('selectedCustomers').hidden=!selected.size
    $('selectedCount').textContent='已选 '+selected.size+' 家'
    $('startCampaign').hidden=!!selected.size
  }
  selectionState()
  $('all').onchange=()=>{for(const r of eligible){if($('all').checked)selected.add(r.id);else selected.delete(r.id)}draw()}
  $('count').textContent=`共 ${matches.length} 家 · 第 ${page} / ${pages} 页`
  $('prev').disabled=page===1;$('next').disabled=page===pages
}
function shortDate(value){
  const date=new Date(value)
  if(!value||Number.isNaN(date.getTime()))return '—'
  return date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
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
  $('detail').querySelector('.detail-body').scrollTop=0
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
      if(r.emails.length){const options=node('div',null,'contact-email-options'),selectedEmail=recipientAddress(r)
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
  syncRecipientControls()
  $('register').disabled=!!r.registered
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
  $('reminderHint').hidden=!(Date.parse($('nextTime').value)<=Date.now())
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
const emailEventLabels = {reply:'收到回复',open:'检测到打开',click:'链接点击',bounce:'邮件退信',unsubscribed:'已退订',complained:'已投诉'}

function sentEmailBadge(status,log,touchpoints,geeksend){
  const delivery=mailDeliveryStatus(status,{
    bounced:log.bouncedAt || touchpoints.some(item=>item.eventType==='bounce'),
    opened:log.openCount>0 || log.firstOpenedAt || log.lastOpenedAt || touchpoints.some(item=>item.eventType==='open')
  })
  if(!delivery)return null
  const badge=otStatusBadge(delivery==='failed'||delivery==='bounced'?'failed':'sent',delivery==='sent'?'已发送':deliveryLabels[delivery])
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
  if(status==='sent'){
    body.append(letters.engagement({...log,openedAt:log.firstOpenedAt||log.lastOpenedAt,clickedAt:log.lastClickedAt}))
    if(log.stopReason)body.append(node('p',log.stopReason==='complained'?'收件地址因投诉已停发':'收件地址因退订已停发','email-detail-notice'))
  }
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
async function openSentEmail(messageId,openedAt,recipient){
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
    if(recipient && data.log?.to?.trim().toLowerCase()!==recipient.trim().toLowerCase()){
      throw Error('回执与当前收件邮箱不匹配，请刷新发送队列后核对。')
    }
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
    retry.onclick=()=>void openSentEmail(messageId,openedAt,recipient)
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
  setCustomerBusy(true)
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
    setCustomerBusy(false)
    for(const field of controls)field.disabled=false
  }
}
$('register').onclick=async()=>{
  if(busy || !confirm('确认已经在其他邮箱向这位客户发过邮件？将登记本次发信。'))return
  const row=current
  setCustomerBusy(true)
  try{
    await refresh({id:row.id,revision:row.revision,action:'manual'})
    if(current===row)$('detail').close()
  }catch(error){
    $('dialogNotice').textContent=error.message
    await refresh()
  }finally{
    setCustomerBusy(false)
  }
}
$('detailClose').onclick=()=>$('detail').close()
$('claimCustomer').onclick=()=>record(current.poolStatus==='public'?'claim':'file',current)
$('releaseCustomer').onclick=()=>record('release',current)
$('profileEdit').onclick=()=>record('edit',current)
function setCustomerBusy(value){
  busy=value
  $('startCampaign').disabled=value
  $('goMarketing').disabled=value
  if(current)syncRecipientControls()
}
function syncRecipientControls(){
  const reason=taskBlockReason(current)
  $('queue').title=busy?'正在保存客户信息':reason
  $('queue').disabled=busy||!!reason
  $('compose').disabled=busy||!current.emails.length
  for(const radio of $('facts').querySelectorAll('[name="recipient-default"]')){
    radio.disabled=busy
    if(!busy)radio.checked=radio.value===recipientAddress(current)
  }
}
async function saveRecipient(email){
  if(busy||!current)return
  const row=current
  setCustomerBusy(true)
  try{
    const updated=await refresh({id:row.id,revision:row.revision,action:'recipient',recipientEmail:email})
    if(current!==row)return
    if(!updated || recipientAddress(updated)!==email)throw Error('未确认默认邮箱变更，请刷新后核对')
    current=updated
    renderHistory(updated)
    $('dialogNotice').textContent='默认收件邮箱已更新'
  }catch(error){
    const notice=current===row && $('detail').open?$('dialogNotice'):$('notice')
    notice.textContent=error.message||'默认收件邮箱保存失败'
  }finally{
    setCustomerBusy(false)
  }
}
$('clearReminder').onclick=()=>{$('nextTime').value='';updateNoteRequirement()}
for(const button of $('noteForm').querySelectorAll('[data-followup-days]'))button.onclick=()=>{
  const date=new Date()
  date.setDate(date.getDate()+Number(button.dataset.followupDays))
  date.setHours(10,0,0,0)
  $('nextTime').value=reminderValue(date)
  updateNoteRequirement()
}
const skillKindLabels={first:'首封开发信',silent:'未回复跟进',reply:'已回复跟进'}
let taskSkills=null, taskSkillRequest=0, taskSubmitting=false
const deliveryMode=root.querySelector('[name=submission][value=execute]')
let senderRequest=0,senderState
function updateTaskButtons(){
  const choice=$('otSkillSelect').value
  const ready=otStep==='rules' && otTargets.length>0 && !!taskSkills && Object.hasOwn(skillKindLabels,choice) && !taskSubmitting
  const automatic=deliveryMode.checked
  $('otConfirm').hidden=otStep!=='rules'||automatic
  $('otExecute').hidden=otStep!=='rules'||!automatic
  $('otConfirm').disabled=!ready
  $('otExecute').disabled=!ready || !senderState || (senderState.enterprise && !$('otSender').value)
  $('otBack').disabled=$('otCancel').disabled=$('outreachTaskConfig').querySelector('.close').disabled=taskSubmitting
}
for(const radio of root.querySelectorAll('[name=submission]'))radio.onchange=updateTaskButtons
$('outreachTaskConfig').oncancel=event=>{if(taskSubmitting)event.preventDefault()}
function updateRepeatHint(){
  const hint=$('otRepeatHint')
  const prior=new Set(senderState?.priorRecipients)
  const pending=new Set(senderState?.pendingRecipients)
  const addresses=otTargets.map(row=>recipientAddress(row)?.toLowerCase())
  const count=addresses.filter(email=>prior.has(email)).length
  const zh=document.documentElement.lang!=='en'
  if(addresses.some(email=>pending.has(email))){
    hint.hidden=false
    hint.textContent=zh?'已有邮件尚未发出。本次另发一封，两封分别处理。待审草稿仍需确认。'
      :'Another email is pending. This task creates a separate email. Existing drafts still need approval.'
    return
  }
  hint.hidden=!count
  hint.textContent=!count?'':zh
    ? (otTargets.length===1?'你已向这个邮箱发过邮件。':'已向其中 '+count+' 个邮箱发过邮件。')+'本次另发一封，原任务的跟进计划保留。'
    : 'Previously contacted addresses ('+count+') will receive another email. Existing follow-ups stay scheduled.'
}
async function loadSenders(){
  const request=++senderRequest
  const select=$('otSender')
  senderState=null
  $('otSenderField').hidden=true
  select.replaceChildren()
  $('otSenderHint').textContent='正在读取发件邮箱…'
  updateTaskButtons()
  try{
    const state=await marketingRequest('letter-queue?summary=1')
    if(request!==senderRequest || !$('outreachTaskConfig').open)return
    senderState=state
    updateRepeatHint()
    $('otSenderHint').textContent=''
    if(state.enterprise){
      const addresses=state.senders
      const preferred=addresses.includes(state.settings.sender)?state.settings.sender:addresses.length===1?addresses[0]:''
      select.replaceChildren(new Option('请选择发件邮箱',''),...addresses.map(email=>new Option(email,email)))
      select.value=preferred
      $('otSenderField').hidden=!addresses.length
      select.onchange=()=>{
        $('otSenderHint').textContent=select.value?'':'自动发送前请选择发件邮箱。'
        updateTaskButtons()
      }
      if(!preferred)$('otSenderHint').textContent=addresses.length?'自动发送前请选择发件邮箱。':'可先生成草稿。发送前请在邮件中心绑定本机邮箱。'
    }
  }catch(error){
    if(request!==senderRequest)return
    $('otSenderHint').textContent='无法读取发件邮箱，暂时只能创建草稿。'+error.message
  }finally{if(request===senderRequest)updateTaskButtons()}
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
  $('otChooseStep').classList.toggle('current',choosing)
  $('otSetupStep').classList.toggle('current',!choosing)
  if(choosing)$('otConfigCount').textContent=`已选 ${pickerSelected.size} 家客户`
  else {
    $('otConfigCount').textContent='已选 '+otTargets.length+' 家客户'
    updateRepeatHint()
    $('recipientReview').open=false
    $('chosenRecipients').replaceChildren(...otTargets.map(row=>{
      const item=node('li')
      item.append(node('span',row.company),emailLine(row,recipientAddress(row)))
      return item
    }))
    const name=$('otTaskName')
    if(!name.value.trim()||name.value===suggestedTaskName){
      const group=otTargets.length===1?otTargets[0].company:otTargets[0].company+'等 '+otTargets.length+' 家'
      suggestedTaskName=(group+' · 开发信').slice(0,120)
      name.value=suggestedTaskName
    }
  }
  $('otNotice').textContent=''
  updateTaskButtons()
}
function resetTaskDialog(fromTasks){
  otFromTasks=fromTasks
  taskSkills=null
  root.querySelector('[name=submission][value=draft]').checked=true
  $('otTaskName').value=''
  $('otSkillManage').hidden=true
  $('otSkillPreview').hidden=true
  $('otSkillStatus').textContent=''
  $('otSkillSelect').disabled=true
  $('otSkillSelect').replaceChildren(new Option('读取配置中…',''))
  $('otSendScope').value='first'
  $('otSendTime').value='verified_business'
  $('outreachTaskConfig').showModal()
  void loadSenders()
}
function queue(ids){
  if(ids.length>500){$('notice').textContent='每个任务最多 500 个客户，请减少选择';return}
  otTargets=list.filter(row=>ids.includes(row.id) && canQueue(row))
  if(!otTargets.length)return
  resetTaskDialog(false)
  setTaskStep('rules')
  void loadTaskSkill()
}

function pickerSource(row,currentOwner){
  if(row.customerId)return row.poolStatus==='public'?'public':row.assignee===currentOwner?'mine':null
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
  $('otCustomerPrev').disabled=pickerPage===1
  $('otCustomerNext').disabled=pickerPage===pages
  const visible=matches.slice((pickerPage-1)*size,pickerPage*size)
  const eligible=visible.filter(canQueue)
  const all=$('otSelectPage')
  function updatePickerSelection(){
    all.disabled=!eligible.length
    all.checked=!!eligible.length && eligible.every(row=>pickerSelected.has(row.id))
    all.indeterminate=!all.checked && eligible.some(row=>pickerSelected.has(row.id))
    $('otConfigCount').textContent=`已选 ${pickerSelected.size} 家客户`
    $('otNext').disabled=!pickerSelected.size
  }
  updatePickerSelection()
  all.onchange=()=>{
    const count=eligible.filter(row=>!pickerSelected.has(row.id)).length
    if(all.checked && pickerSelected.size+count>500){
      $('otNotice').textContent='每个任务最多选择 500 家客户'
      updatePickerSelection()
      return
    }
    for(const row of eligible)if(all.checked)pickerSelected.add(row.id);else pickerSelected.delete(row.id)
    $('otNotice').textContent=''
    renderTaskPicker()
  }
  const items=visible.map(row=>{
    const label=node('label',null,'task-picker-item')
    const check=node('input')
    check.type='checkbox';check.checked=pickerSelected.has(row.id);check.disabled=!canQueue(row)
    const profile=node('span')
    profile.append(node('strong',row.company),recipientAddress(row)?emailLine(row,recipientAddress(row)):node('small','缺少收件邮箱'))
    const meta=taskBlockReason(row)||mkPoolLabel[row.sourceScope]
    check.onchange=()=>{
      if(check.checked && pickerSelected.size>=500){
        check.checked=false
        $('otNotice').textContent='每个任务最多选择 500 家客户'
        return
      }
      if(check.checked)pickerSelected.add(row.id)
      else pickerSelected.delete(row.id)
      $('otNotice').textContent=''
      updatePickerSelection()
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
  resetTaskDialog(true)
  setTaskStep('customers')
  renderTaskPicker()
  $('otCustomerRows').replaceChildren(node('p','正在读取客户…','task-empty'))
  try{
    const [response,reviews]=await Promise.all([
      fetch('/local-acquisition/customers',{cache:'no-store'}),
      marketingRequest('customers/reply-reviews')
    ])
    const data=await response.json()
    if(!response.ok)throw Error(data.message||'读取客户失败')
    if(request!==pickerRequest || !$('outreachTaskConfig').open)return
    verificationConfigured=data.verificationConfigured
    const unique=new Map()
    const pending=new Set(reviews.replies.filter(reply=>reply.status==='reply_pending').map(reply=>reply.customerId))
    for(const row of data.rows || []){
      if(row.poolStatus==='public' && pending.has(row.customerId))row.mailStatus='reply_pending'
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
  if(!window.matchMedia?.('(pointer: coarse)').matches)$('otTaskName').focus()
}
$('otBack').onclick=()=>{if(!taskSubmitting){setTaskStep('customers');renderTaskPicker()}}
$('queue').onclick=()=>queue([current.id])
$('goMarketing').onclick=()=>queue([...selected])
$('compose').onclick=()=>go('compose',{email:$('facts').querySelector('[name="recipient-default"]:checked')?.value||current?.emails[0]||'',owner,team})
$('emailDetail').addEventListener('close',()=>{if(!$('emailDetail').open) sentEmailRequest?.abort()})
$('prev').onclick=()=>{page--;draw()};$('next').onclick=()=>{page++;draw()}
for(const id of ['query','rating','validOnly'])$(id).oninput=()=>{page=1;selected.clear();draw()}
$('countryFilter').onchange=()=>{countryFilter=$('countryFilter').value;page=1;selected.clear();draw()}
$('statusFilter').onchange=()=>{statusFilter=$('statusFilter').value;page=1;selected.clear();draw()}
window.addEventListener('focus',()=>{if(currentPage==='customers'&&!$('detail').open&&!busy)refresh()})
setInterval(()=>{if(root.host.isConnected&&!document.hidden){if(currentPage==='customers'&&!$('detail').open&&!busy)refresh();if(currentPage==='letters'&&!root.querySelector('dialog[open]'))letters.refresh()}},20000)
setInterval(()=>{if($('detail').open&&current)updateLocalTime(current)},60000)
for(const b of $('scopes').children)b.onclick=()=>pickScope(b.dataset.scope)
$('clearFilters').onclick=()=>pickScope(scope)
$('clearSelection').onclick=()=>{selected.clear();draw()}
$('pendingReplies').onclick=()=>pickScope('public',statusFilter==='reply_pending'?'all':'reply_pending')
$('dueCustomers').onclick=()=>pickScope('mine',statusFilter==='due'?'all':'due')
bindSenderProfile($,marketingRequest)
$('newCustomer').onclick=()=>record('new')
async function confirmOutreachTask(submission){
  const choice=$('otSkillSelect').value
  if(otStep!=='rules' || !otTargets.length || !taskSkills || !Object.hasOwn(skillKindLabels,choice) || taskSubmitting)return
  const name=$('otTaskName').value.trim()
  if(!name){$('otNotice').textContent='请填写任务名称';$('otTaskName').focus();return}
  const ids=otTargets.map(row=>row.id)
  const recipientOverrides=Object.fromEntries(otTargets.flatMap(row=>{
    const email=recipientAddress(row)
    return email?[[row.id,email]]:[]
  }))
  const senderEmail=$('otSender').value
  if(submission==='execute'){
    if(!deliveryMode.checked || $('otExecute').disabled)return
    const timing=$('otSendTime').selectedOptions[0].textContent
    const follow=$('otSendScope').selectedOptions[0].textContent
    const recipient=ids.length===1?`收件邮箱　${recipientOverrides[ids[0]]}\n`:''
    const repeat=$('otRepeatHint').hidden?'':$('otRepeatHint').textContent+'\n'
    if(!window.confirm(`向所选 ${ids.length} 家客户自动发信？\n${recipient}${repeat}发件邮箱　${senderEmail||'默认发件邮箱'}\n${timing} · ${follow}\n邮件生成后将直接发送，无需逐封审阅。`))return
  }
  taskSubmitting=true
  updateTaskButtons()
  const firstSkill=taskSkills[choice]?.name?{mode:'configured',kind:choice,revision:taskSkills[choice].revision}:{mode:'default',kind:choice}
  const rules={
    mode:'manual',taskType:'marketing',candidateIds:ids,recipientOverrides,pool:'public',...(senderEmail?{senderEmail}:{}),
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
    $('mkQuery').value='';$('mkStatusFilter').value='';taskFilter='';draw()
    go('letters',{configId:data.config?.id,message:submission==='execute'
      ?`任务已启动，已选 ${ids.length} 家客户，将按任务设置自动发送。`
      :'任务已创建。草稿生成后，请在「待审阅」中确认入队。'})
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
let mkConfigs=[], mkEditing=null, globalControlBusy=false, taskFilter='', taskLoad=0, taskLoadFailed=false
const mkPoolLabel={public:'公海池',collected:'采集总表',mine:'我的客户'}
async function loadMkConfigs(){
  const request=++taskLoad
  try{
    const data=await marketingRequest('marketing-configs')
    if(request!==taskLoad)return false
    mkConfigs=data.configs
    if(taskLoadFailed)$('mkSummary').textContent=''
    taskLoadFailed=false
    updateAutomationControl()
    renderMkBoard()
    if($('marketing').open)renderMkList()
    return true
  }catch(error){
    if(request!==taskLoad)return false
    taskLoadFailed=true
    $('mkSummary').textContent='无法读取任务。'+error.message
    $('mkTotals').textContent=''
    $('runningCount').hidden=true
    $('taskBrief').textContent='任务进度未更新，点击重试'
    $('mkGlobalToggle').disabled=true
    for(const button of $('mkBoard').children)button.querySelector('b').textContent='—'
    renderMkList()
    return false
  }
}
function updateAutomationControl(){
  const running=mkConfigs.some(c=>c.status==='running')
  const paused=mkConfigs.some(c=>c.status==='paused')
  const master=$('mkGlobalToggle')
  master.hidden=!running&&!paused
  master.textContent=running?'暂停手动任务':'恢复手动任务'
  master.disabled=globalControlBusy||taskLoadFailed||(!running&&!paused)
}
async function toggleAllMarketing(){
  if(globalControlBusy)return
  const pause=mkConfigs.some(c=>c.status==='running')
  globalControlBusy=true;updateAutomationControl()
  try{
    if(!await loadMkConfigs())return
    const targets=mkConfigs.filter(c=>c.status===(pause?'running':'paused'))
    if(!targets.length)return
    const verb=pause?'暂停':'恢复'
    if(!window.confirm(`确认${verb} ${targets.length} 个发信任务？${pause?'':'恢复后，符合条件的邮件将按任务规则发送。'}自动开发不受影响。`))return
    for(const config of targets){
      const r=await fetch('/local-acquisition/api/marketing-configs/'+encodeURIComponent(config.id),{method:'PUT',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify({name:config.name,status:pause?'paused':'running',rules:config.rules||{}})})
      const data=await r.json()
      if(!r.ok)throw Error(data.message||`「${config.name}」控制失败`)
    }
    $('mkSummary').textContent=`已${verb} ${targets.length} 个发信任务`
    await loadMkConfigs()
  }catch(e){$('mkSummary').textContent='操作未全部完成，请核对各任务状态。'+e.message;await loadMkConfigs()}
  finally{globalControlBusy=false;updateAutomationControl()}
}
function taskMatches(config,key){
  if(key==='review'||key==='attention')return config.progress?.counts[key]>0
  return !key || config.status===key
}
function renderMkBoard(){
  const totals={review:0,attention:0,sent:0,running:0}
  for(const task of mkConfigs){
    if(task.status==='running')totals.running++
    if(!task.progress)continue
    totals.review+=task.progress.counts.review
    totals.attention+=task.progress.counts.attention
    totals.sent+=task.progress.messages
  }
  $('mkTotals').textContent=`累计发送 ${totals.sent} 封 · ${totals.review} 封待审阅 · ${totals.attention} 家需处理`
  $('runningCount').hidden=!totals.running
  $('runningCount').textContent=totals.running+' 个任务运行中'
  $('taskBrief').textContent=totals.review||totals.attention?`手动任务 · ${totals.review} 封待审阅 · ${totals.attention} 家需处理`:'统一审阅手动任务和自动开发信，查看每封邮件的发送结果'
  for(const button of $('mkBoard').children){
    button.querySelector('b').textContent=mkConfigs.filter(task=>taskMatches(task,button.dataset.taskFilter)).length
  }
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
function taskCard(config){
  const {id,name,status,rules={},progress}=config
  const card=node('article',null,'task-card workspace')
  const top=node('header')
  const identity=node('div',null,'task-identity')
  const title=node('button',name,'task-name-link')
  title.onclick=()=>void openMkDetail(id)
  identity.append(title,otStatusBadge(status==='paused'?'pending':status,taskStatuses[status]||status))
  const actions=node('div',null,'task-row-actions')
  const counts=progress?.counts
  const priority=['review','attention'].includes(taskFilter)?taskFilter:counts?.attention?'attention':counts?.review?'review':''
  const action=node('button',priority==='review'?'审阅草稿':priority==='attention'?'查看待办':'查看详情',priority?'primary':'')
  action.onclick=()=>void openMkDetail(id,false,'',priority)
  const more=node('details',null,'task-actions-menu')
  const summary=node('summary','更多')
  summary.setAttribute('aria-label','更多操作 · '+name)
  more.append(summary)
  const options=node('div',null,'task-actions-options')
  if(status==='running'||status==='paused'){
    const toggle=node('button',status==='running'?'暂停任务':'恢复任务')
    toggle.onclick=()=>{
      more.open=false
      if(status!=='paused'||window.confirm('恢复「'+name+'」？符合条件的邮件将按任务规则发送。'))void toggleMkEnabled(config)
    }
    options.append(toggle)
  }
  const edit=node('button','编辑任务')
  edit.onclick=()=>{more.open=false;openMkEditor(config)}
  const remove=node('button','删除任务','danger')
  remove.onclick=()=>{more.open=false;void deleteMk(config)}
  options.append(edit,remove);more.append(options)
  const viewMail=node('button','查看邮件')
  viewMail.onclick=()=>{
    $('marketing').close()
    void letters.openSource(id)
  }
  actions.append(action,viewMail,more)
  top.append(identity,actions)
  const meta=node('div',null,'task-meta')
  const sender=rules.senderEmail || rules.companyScope?.sender
  meta.append(node('span',[rules.mode==='manual'?'手动选客':mkPoolLabel[rules.pool]||'规则选客',sender].filter(Boolean).join(' · ')),node('time','创建于 '+shortDate(config.createdAt)))
  const timers=taskRuleTags(rules).map(item=>item.label)
  card.append(top,meta,taskProgressView(progress),node('p',timers.join(' · '),'task-policy'))
  return card
}
root.addEventListener('click',event=>{
  for(const menu of root.querySelectorAll('.task-actions-menu[open]')){
    if(!menu.contains(event.target))menu.open=false
  }
})
root.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return
  const menu=event.target.closest?.('.task-actions-menu[open]')
  if(menu){menu.open=false;menu.querySelector('summary').focus()}
})
function chooseTaskFilter(key){
  taskFilter=key
  $('mkStatusFilter').value=key==='running'?'running':''
  renderMkList()
}
function renderMkList(){
  const query=$('mkQuery').value.trim().toLowerCase(),status=$('mkStatusFilter').value
  for(const button of $('mkBoard').children){
    button.setAttribute('aria-pressed',String(button.dataset.taskFilter===taskFilter && (!status||status==='running')))
  }
  const matches=taskLoadFailed?[]:mkConfigs.filter(config=>taskMatches(config,taskFilter)&&(!status||config.status===status)&&config.name.toLowerCase().includes(query))
  $('mkRows').replaceChildren(...matches.map(taskCard))
  if(matches.length)return
  const empty=node('div',null,'workspace list-empty')
  const fresh=!mkConfigs.length
  const hint=taskLoadFailed?'任务暂时无法加载':fresh?'还没有发信任务':'没有符合条件的任务'
  const action=node('button',taskLoadFailed?'重新加载':fresh?'选择客户建任务':'查看全部任务')
  action.onclick=()=>{
    if(taskLoadFailed){void loadMkConfigs();return}
    if(fresh){$('marketing').close();void openTaskPicker();return}
    $('mkQuery').value=''
    chooseTaskFilter('')
  }
  empty.append(node('strong',hint),action)
  $('mkRows').append(empty)
}
for(const button of $('mkBoard').children)button.onclick=()=>chooseTaskFilter(button.dataset.taskFilter)
$('mkQuery').oninput=renderMkList
$('mkStatusFilter').onchange=()=>{
  taskFilter=$('mkStatusFilter').value==='running'?'running':''
  renderMkList()
}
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
const mkEnrollStatusText={pending:'待发送',waiting:'等待跟进',auto_reply:'自动回复',no_current_demand:'暂时没需求',retrying:'等待重试',send_failed:'发送失败',send_uncertain:'投递待核对',replied:'已回复',unsubscribed:'已退订',bounced_hard:'硬退信',complained:'投诉',manual_takeover:'人工接管',unsuitable:'已停止',completed:'已完成',cancelled:'已取消发送'}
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
  const activity=entry?.status!=='cancelled' && executionActivity?.id===activeMessageId ? executionActivity.value : null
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
  const showActions=!!count || detailEnrollments.some(editableDraft)
  $('mkDraftQueue').hidden=$('mkDraftRewrite').hidden=!showActions
  $('mkDraftQueue').disabled=unavailable || detailTask?.status!=='running'
  $('mkPausedHint').hidden=!showActions || detailTask?.status!=='paused'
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
      if(enterprise&&send.status==='sent'){
        const details=node('button','发信详情')
        details.type='button'
        details.onclick=()=>void openSentEmail(send.id,send.openedAt,entry.email)
        row.append(letters.engagement(send),details)
      }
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
  if(action==='queue' && !window.confirm(`确认将 ${items.length} 封草稿加入发送队列？入队后按本任务设置投递。`))return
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
$('mkDetail').addEventListener('close',()=>{
  detailRequest++
  if(currentPage==='letters'&&!$('marketing').open)void letters.load()
})

async function openMkDetail(id,refreshing=false,enrollmentId='',initialFilter=''){
  const dialog=$('mkDetail')
  if(refreshing&&!dialog.open)return
  const request=++detailRequest
  if(!refreshing){
    detailTask=null;detailEnrollments=[];activeMessageId=''
    detailRevision='';executionActivity=null;executionKey=''
    draftSelection.clear();draftEdits.clear()
    dialog.querySelector('.task-execution').open=false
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
    $('mkDetailMeta').textContent=[status,origin,config.rules?.senderEmail||config.rules?.companyScope?.sender,shortDate(config.createdAt)].filter(Boolean).join(' · ')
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
    if(counts.has(initialFilter||old))filter.value=initialFilter||old
    $('mkDraftNotice').textContent=stale?'部分草稿已更新，已显示最新版本。':''
    updateDraftButtons()
    renderMessageList()
    if(!refreshing)void pollExecution()
  }catch(e){
    if(request===detailRequest && dialog.open)$('mkDraftNotice').textContent=e.message
  }
}
setInterval(()=>void pollExecution(),2500)
setInterval(()=>{if(root.host.isConnected&&!document.hidden&&$('marketing').open&&!root.querySelector('.task-actions-menu[open]'))void loadMkConfigs()},30000)
return (entry,target)=>{
  sidebar=entry==='customers'
  if(!target){go(entry || 'search');return}
  for(const id of ['emailDetail','mkDetail','detail']) if($(id).open) $(id).close()
  if(target.type==='task'){
    go('letters',{configId:target.id})
    void openMkDetail(target.id,false,target.enrollmentId)
  } else go('customers',{workbenchCustomer:target})
}
}
