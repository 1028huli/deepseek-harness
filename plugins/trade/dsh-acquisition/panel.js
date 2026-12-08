import {bindRecords} from './records.js'
export function mountDirectory(root, showView) {
const $ = id => root.getElementById(id)
const labels = {all:'全部名单',collected:'已采集',queued:'已加入任务',talking:'沟通中',unsuitable:'客户不合适',negotiating:'成交中',regular:'熟客'}
let list=[], owner,team,filter='all',page=1,currentPage='search',current,serial=0,busy=false
let scope='collected',sidebar=false
const record=bindRecords(root,async action=>{
  if(['new','file','claim','release'].includes(action)){
    scope=action==='release'?'public':'mine';page=1;filter='all'
    $('query').value='';$('mail').value='';$('rating').value=''
  }
  await refresh()
})
let letters, letterStatus, policyPanel
const size=20
function node(tag,txt,cls) { const el=document.createElement(tag);if(txt!=null)el.textContent=txt;if(cls)el.className=cls;return el }
function go(mode) {
  if ($('detail').open) $('detail').close()
  currentPage=mode
  $('pages').hidden=sidebar && mode==='customers'
  for (const b of $('pages').children) {
    if(b.dataset.page===mode)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')
  }
  $('workbench').hidden=mode==='customers'
  $('directory').hidden=mode!=='customers'
  if(mode==='customers') void refresh()
  void showView(mode).catch(error => { $('notice').textContent=error.message; if(mode!=='customers') { $('workbench').hidden=true; $('directory').hidden=false } })
}
for(const b of $('pages').children)b.onclick=()=>go(b.dataset.page)
async function refresh(change) {
  const n=++serial
  try {
    const r=await fetch('/local-acquisition/customers',change?{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(change)}:{cache:'no-store'})
    const data=await r.json()
    if(!r.ok)throw Error(data.message||'读取失败')
    if(n!==serial)return
    const names=await fetch('/local-acquisition/api/customers/acquisition-contact-names',{cache:'no-store'})
      .then(response=>response.ok ? response.json() : null).then(data=>data?.names).catch(()=>null)
    if(n!==serial)return
    if ('jobIssue' in data && !letters) {
      const module=await import('./first-letter-panel.js')
      if(n!==serial)return
      letters=module.bindLetters(root,refresh);letterStatus=module.letterStatus
      $('letterConfig').hidden=false
      $('scopes').querySelector('[data-scope="letters"]').hidden=false
    }
    if(data.sendingPolicy && !policyPanel){
      const module=await import('./sending-policy-panel.js')
      if(n!==serial)return
      policyPanel=module.bindSendingPolicy(root,refresh);$('sendingPolicy').hidden=false
    }
    owner=data.owner;team=data.team;list=data.rows
    for (const row of list) {
      const candidateNames=(row.people || []).map(person=>person.name).filter(Boolean)
      row.contactNames=[...new Set([...candidateNames,...(names?.[row.customerId] || [])])]
    }
    $('letterNotice').textContent=data.jobIssue || ''
    $('notice').textContent=data.jobIssue || (names?'':'联系人姓名读取失败，请刷新名单')
    draw()
  }catch(e){ if(n===serial){$('notice').textContent=e.message;$('letterNotice').textContent=e.message};if(change)throw e }
}
function delivery(r){if(r.letter)return letterStatus(r);if(!r.emails.length&&!r.sent)return '待补邮箱';return [[r.queued,'任务名单中'],[r.taskSent,'任务已发信'],[r.manualSent,'手动已发信'],[r.registered,'已登记手动发信']].filter(([v])=>v).map(([,v])=>v).join(' · ')||(r.sent?'已有发信记录':'尚未发信')}
function draw(){
  const profiles=new Map()
  for(const r of list) if(r.customerId && !profiles.has(r.customerId))profiles.set(r.customerId,r)
  const scopes={collected:list.filter(r=>r.candidate && r.candidateOwner===owner),public:[...profiles.values()].filter(r=>r.poolStatus==='public'),mine:[...profiles.values()].filter(r=>r.assignee===owner && r.poolStatus!=='public')}
  const letterRows=new Map()
  for(const row of list){
    if(!row.letter)continue
    for(const doc of [row.letter,...(row.followups||[])]){
      if(!letterRows.has(doc.id) || row.id===doc.candidate_id)letterRows.set(doc.id,{...row,letter:doc})
    }
  }
  scopes.letters=[...letterRows.values()]
  for (const b of $('scopes').children) {
    const key=b.dataset.scope
    b.textContent=({collected:'采集总表',letters:'待发列表',public:'公海池',mine:'我的客户'})[key]+' '+(key==='letters'?scopes.letters.filter(r=>r.letter.status==='draft').length:scopes[key].length)
    b.setAttribute('aria-pressed',String(scope===key))
  }
  $('customerWorkspace').hidden=scope==='letters'
  $('lettersWorkspace').hidden=scope!=='letters'
  if(scope==='letters'){
    $('summary').textContent='开发信与跟进邮件共 '+scopes.letters.length+' 封'
    letters.draw(scopes.letters)
    return
  }
  const subset=scopes[scope]
  const counts={all:subset.length};for(const r of subset)counts[r.stage]=(counts[r.stage]||0)+1
  $('summary').textContent=scope==='collected'?`已采集 ${subset.length} 条客户记录，${subset.filter(r=>r.emails.length).length} 条有联系邮箱`:scope==='public'?`共 ${subset.length} 位待领取客户`:`我负责的客户共 ${subset.length} 位`
  $('filters').replaceChildren(...Object.entries(labels).map(([k,v])=>{
    const b=node('button',v+' '+(counts[k]||0));b.setAttribute('aria-pressed',String(k===filter));b.onclick=()=>{filter=k;page=1;draw()};return b
  }))
  const q=$('query').value.trim().toLowerCase(),mail=$('mail').value,grade=$('rating').value
  const matches=subset.filter(r=>(filter==='all'||r.stage===filter)&&(!grade||(r.stage==='regular'&&(grade==='unrated'?!r.grade:r.grade===grade)))&&
    (!mail||({replied:r.replied,awaiting:r.sent&&!r.replied,manual:r.manualSent||r.registered,unsent:!r.sent,queued:r.queued,taskSent:r.taskSent})[mail])&&
    (!q||[r.company,r.country,r.website,r.contact,r.contactInfo,r.source,...r.emails,...r.contactNames].join(' ').toLowerCase().includes(q)))
  const pages=Math.max(1,Math.ceil(matches.length/size));page=Math.max(1,Math.min(page,pages))
  const visible=matches.slice((page-1)*size,page*size)
  $('rows').replaceChildren(...visible.map(r=>{
    const tr=node('tr')
    const cell=(...children)=>{const td=node('td');td.append(...children);tr.append(td)}
    cell(node('strong',r.company),node('small',[r.country,r.source].filter(Boolean).join(' · ')))
    const matchedPeople=q ? r.contactNames.filter(name=>name.toLowerCase().includes(q)) : []
    const contactText=matchedPeople.length ? matchedPeople.join('、') : r.emails.length>1?'另有 '+(r.emails.length-1)+' 个邮箱':r.contact
    cell(node('span',r.emails[0]||r.contactInfo||'待补充'),node('small',contactText))
    cell(node('span',r.poolStatus==='public'?'公海池':r.customerId?r.ownerName||'我的客户':'待建档'))
    cell(node('span',labels[r.stage],'tag '+r.stage));cell(node('span',delivery(r)),node('small',r.letter?'':r.replied?'已回复':r.sent?'未回复':''));cell(node('span',r.grade||(r.stage==='regular'?'待评级':'—')));cell(node('span',dateText(r.nextReminder)))
    const detail=node('button','跟进');detail.onclick=()=>openDetail(r);cell(detail);return tr
  }))
  if(!visible.length){const tr=node('tr'),td=node('td','没有符合条件的客户');td.colSpan=8;tr.append(td);$('rows').append(tr)}
  $('count').textContent=`${matches.length} 条 · 第 ${page} / ${pages} 页`;$('prev').disabled=page===1;$('next').disabled=page===pages
}
function dateText(value) {
  if(!value)return '—'
  const date=new Date(value)
  return Number.isNaN(date.getTime())?value:date.toLocaleString('zh-CN',{hour12:false})
}
function profileLinks(people) {
  const fragment=document.createDocumentFragment()
  for (const person of people) {
    if (!person.name || !/^https:\/\/www\.linkedin\.com\/in\/(?:[a-zA-Z0-9_-]|%[a-fA-F0-9]{2})+\/?$/.test(person.linkedinUrl || '')) continue
    const anchor=node('a',[person.name,person.title].filter(Boolean).join(' · '))
    anchor.href=person.linkedinUrl;anchor.target='_blank';anchor.rel='noopener noreferrer'
    const value=node('dd');value.append(anchor)
    fragment.append(node('dt','个人领英'),value)
  }
  return fragment
}
function openDetail(r){
  current=r;$('company').textContent=r.company;$('location').textContent=[r.country,r.source].filter(Boolean).join(' · ')
  const format=d=>d?new Date(d).toLocaleString('zh-CN',{hour12:false}):'—'
  $('facts').replaceChildren(...Object.entries({'官网':r.website,'联系人':r.contact,'联系方式':[r.contactInfo,...r.emails].filter(Boolean).join(' · '),'业务':r.business,'采集时间':format(r.created),'发信情况':delivery(r),'最近发信':format(r.sent)}).flatMap(([k,v])=>[node('dt',k),node('dd',v||'—')]))
  if (r.customerId) {
    fetch('/local-acquisition/api/customers/'+encodeURIComponent(r.customerId)+'/acquisition-contacts')
      .then(async response => {
        if (!response.ok) throw Error('联系人读取失败，请重新打开客户详情')
        const {contacts}=await response.json()
        if (current===r && $('detail').open) $('facts').append(profileLinks(contacts))
      }).catch(error=>{if(current===r && $('detail').open) $('dialogNotice').textContent=error.message})
  } else $('facts').append(profileLinks(r.people || []))
  const publicPool=r.poolStatus==='public'
  policyPanel?.showZone(r,!publicPool && (r.assignee===owner || (!r.assignee && r.candidateOwner===owner)))
  $('stageForm').hidden=publicPool;$('profileEdit').hidden=publicPool
  $('fileCustomer').hidden=!!r.customerId;$('releaseCustomer').hidden=publicPool;$('claimCustomer').hidden=!publicPool
  $('noteForm').hidden=publicPool;$('noteText').value=''
  const next=new Date(r.nextReminder)
  $('nextTime').value=Number.isFinite(next.getTime())?new Date(next.getTime()-next.getTimezoneOffset()*60000).toISOString().slice(0,16):''
  const history=[...r.history]
  for(const [when,content] of (history.some(e=>e.kind==='mail')?[]:[[r.taskSent,'任务发信成功'],[r.manualSent,'手动发信成功']]))
    if(when)history.push({at:when,content})
  history.sort((a,b)=>b.at.localeCompare(a.at))
  $('history').replaceChildren(...history.map(e=>{const li=node('li',e.content);li.append(node('small',[format(e.at),e.actor,e.next?'下次跟进 '+dateText(e.next):''].filter(Boolean).join(' · ')));return li}))
  if(!history.length)$('history').append(node('li','暂无跟进记录'))
  const automatic=r.sent?'talking':r.queued?'queued':'collected'
  $('stage').replaceChildren(new Option(labels[automatic],'auto'),new Option(labels.unsuitable,'unsuitable'))
  $('stage').append(new Option('我谈不下来，退回公海池','handoff'))
  if(r.sent)for(const s of ['negotiating','regular'])$('stage').append(new Option(labels[s],s))
  $('stage').value=['regular','unsuitable','negotiating'].includes(r.stage)?r.stage:'auto'
  $('grade').value=r.grade||'';$('gradeLabel').hidden=$('stage').value!=='regular'
  $('register').disabled=publicPool||!!r.registered
  $('dialogNotice').textContent='';if(!$('detail').open)$('detail').showModal()
}
$('stage').onchange=()=>{$('gradeLabel').hidden=$('stage').value!=='regular'}
async function edit(values){
  if(busy)return;busy=true
  try{await refresh({id:current.id,revision:current.revision,...values});$('detail').close()}
  catch(e){$('dialogNotice').textContent=e.message;await refresh()}
  finally{busy=false}
}
$('stageForm').onsubmit=e=>{
  e.preventDefault()
  if($('stage').value==='handoff'){
    $('stage').value=['regular','negotiating','unsuitable'].includes(current.stage)?current.stage:'auto'
    $('gradeLabel').hidden=$('stage').value!=='regular'
    void record('release',current,'当前负责人暂时谈不下来，交由其他同事跟进。')
    return
  }
  void edit({action:'stage',stage:$('stage').value==='auto'?null:$('stage').value,grade:$('grade').value||null})
}
$('register').onclick=()=>{if(confirm('确认已经在其他邮箱向这位客户发过邮件？将登记本次发信。'))void edit({action:'manual'})}
$('reload').onclick=()=>refresh();$('prev').onclick=()=>{page--;draw()};$('next').onclick=()=>{page++;draw()}
for(const id of ['query','mail','rating'])$(id).oninput=()=>{page=1;draw()}
window.addEventListener('focus',()=>{if(currentPage==='customers'&&!$('detail').open&&!busy)refresh()})
setInterval(()=>{if(root.host.isConnected&&!document.hidden&&currentPage==='customers'&&!$('detail').open&&!busy)refresh()},20000)
for(const b of $('scopes').children)b.onclick=()=>{scope=b.dataset.scope;filter='all';page=1;draw()}
$('newCustomer').onclick=()=>record('new')
for(const [id,action] of [['profileEdit','edit'],['fileCustomer','file'],['claimCustomer','claim'],['releaseCustomer','release']])$(id).onclick=()=>record(action,current)
$('noteForm').onsubmit=e=>{e.preventDefault();void edit({action:'note',content:$('noteText').value.trim(),nextAt:$('nextTime').value?new Date($('nextTime').value).toISOString():null})}
return entry=>{sidebar=entry==='customers';go(entry || 'flow')}
}
