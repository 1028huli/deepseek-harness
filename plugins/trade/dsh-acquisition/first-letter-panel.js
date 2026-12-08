const states={writing:'待生成',rewriting:'重写中',draft:'待发草稿',queued:'发送队列',sending:'发送中',sent:'已发送',write_failed:'写信失败',send_failed:'发送失败',uncertain:'投递待核实',cancelled:'已停止跟进'}
export function letterStatus(row) {
  return row.letter.status==='sent' ? '已发送 · '+(row.replied?'已回复':'未回复') : states[row.letter.status]
}

export async function request(path,body,signal) {
  const response=await fetch('/local-acquisition/'+path,body?{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(body)}:{cache:'no-store',signal})
  const data=await response.json()
  if(!response.ok)throw Object.assign(Error(data.message || '操作失败，请刷新后重试'),{status:response.status})
  return data
}

function textNode(tag,text) {
  const node=document.createElement(tag)
  node.textContent=text
  return node
}

function webLink(raw,label) {
  if(typeof raw!=='string' || !raw.trim())return null
  let url
  try {url=new URL(raw.includes(':')?raw:'https://'+raw)} catch {return null}
  if(!['https:','http:'].includes(url.protocol) || url.username || url.password)return null
  const link=textNode('a',label || url.hostname)
  link.href=url.href;link.target='_blank';link.rel='noopener noreferrer'
  return link
}

function showProfile(list,row) {
  list.replaceChildren()
  const value=v=>typeof v==='string' && !['待维护','未知','待补充','—'].includes(v.trim())?v.trim():''
  function field(label,content) {
    if(!content)return
    const detail=document.createElement('dd')
    detail.append(content)
    list.append(textNode('dt',label),detail)
  }
  field('主营业务',value(row.business))
  if(value(row.description)!==value(row.business))field('采集说明',value(row.description))
  const place=value(row.country) || (row.location?.zone && row.location.basis!=='人工设置' && value(row.location.basis))
  field('国家 / 地区',place)
  field('官网',webLink(row.website))
  const people=(row.people||[]).filter(p=>p.kind!=='company' && value(p.name))
  const names=new Map()
  for(const raw of [row.contact,...(row.contactNames||[])]) {
    const name=value(raw)
    if(name && name.toLowerCase()!==row.company?.toLowerCase())names.set(name.toLowerCase(),name)
  }
  for(const p of people)names.set(p.name.toLowerCase(),[p.name,value(p.title)].filter(Boolean).join(' · '))
  field('联系人',[...names.values()].join('、'))
  if(!list.childElementCount)field('采集资料','暂无客户背景资料')
}

function showResearch(container,report,completedAt) {
  container.replaceChildren()
  if(!report){container.textContent='暂无背调记录';return}
  if(completedAt && Number.isFinite(Date.parse(completedAt))){
    container.append(textNode('small',new Date(completedAt).toLocaleDateString('zh-CN')+(report.crmOnly?' · 基于 CRM 资料':'')))
  }
  if(report.summary || report.verdict)container.append(textNode('p',report.summary || report.verdict))
  function group(title,items,collapsed=false) {
    if(!items.length)return
    const block=document.createElement(collapsed?'details':'section')
    block.append(textNode(collapsed?'summary':'h4',title))
    const ul=document.createElement('ul')
    for(const item of items){const li=document.createElement('li');li.append(item);ul.append(li)}
    block.append(ul);container.append(block)
  }
  group('跟进机会',(report.opportunities||[]).filter(s=>typeof s==='string' && s.trim()))
  group('背调要点',(report.facts||[]).filter(f=>f?.value).map(f=>[f.label,f.value].filter(Boolean).join(' · ')),true)
  group('风险提示',(report.risks||[]).filter(Boolean).map(r=>[r.title,r.detail].filter(Boolean).join(' · ')).filter(Boolean),true)
  group('资料来源',(report.sources||[]).map(s=>webLink(s?.url,s?.title)).filter(Boolean),true)
  if(!container.textContent)container.textContent='这份背调暂无摘要'
}

export function bindLetters(root,refresh) {
  const el=id=>root.getElementById(id)
  let config, editing, rows=[],page=1,working=false
  const selected=new Map()
  function skills(){
    el('importSkillFields').hidden=el('letterSkillMode').value!=='imported'
    el('letterSkillText').value=config.text
    el('letterSkillName').textContent=config.name || '请选择 SKILL.md 或其他 .md 文件，最大 32 KB'
  }
  el('letterConfig').onclick=async()=>{
    el('letterConfig').disabled=true
    try{
      config=await request('first-letter-settings')
      el('automaticLetters').checked=config.automatic
      el('letterSkillMode').value=config.mode
      el('letterSkillFile').value='';el('letterSettingsError').textContent=''
      skills();el('letterSettings').showModal()
    }catch(err){el('notice').textContent=err.message;el('letterNotice').textContent=err.message}
    finally{el('letterConfig').disabled=false}
  }
  el('letterSkillMode').onchange=skills
  el('letterSkillFile').onchange=async e=>{
    const input=e.currentTarget
    const file=input.files[0]
    if(!file)return
    el('saveLetterSettings').disabled=true
    try{
      if(!/\.md$/i.test(file.name) || file.size>32768)throw Error('请选择 32 KB 以内的 Markdown 文件')
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
      if(!text.trim())throw Error('技能文件为空')
      config={...config,name:file.name,text};skills();el('letterSettingsError').textContent=''
    }catch(err){el('letterSettingsError').textContent=err.message;input.value=''}
    finally{el('saveLetterSettings').disabled=false}
  }
  el('cancelLetterSettings').onclick=()=>el('letterSettings').close()
  el('letterSettingsForm').onsubmit=async e=>{
    e.preventDefault();el('saveLetterSettings').disabled=true
    try{
      await request('first-letter-settings',{...config,automatic:el('automaticLetters').checked,mode:el('letterSkillMode').value})
      el('letterSettings').close()
    }catch(err){el('letterSettingsError').textContent=err.message}
    finally{el('saveLetterSettings').disabled=false}
  }
  const typeName=d=>d.kind==='reply'?'回信跟进':d.kind==='silent'?'未回复跟进 · 第 '+d.round_no+' 轮':'首封开发信'
  let backgroundRead
  async function loadBackground(row){
    backgroundRead?.abort()
    const controller=new AbortController()
    backgroundRead=controller
    const content=el('letterResearch')
    content.textContent='正在读取背调…'
    try{
      const doc=row.letter
      const customerId=doc.customer_id || row.customerId
      let result=await request('api/prospect-list/'+encodeURIComponent(doc.candidate_id)+'/background-research',null,controller.signal).catch(error=>{
        if(error.status===404 && customerId)return {research:null}
        throw error
      })
      if(!result.research && customerId){
        const journey=await request('api/outreach-journey?'+new URLSearchParams({entityType:'customer',entityId:customerId}),null,controller.signal)
        const record=journey.research.latest
        result={research:record,completedAt:record?.createdAt}
      }
      if(!controller.signal.aborted)showResearch(content,result.research,result.completedAt)
    }catch(error){
      if(controller.signal.aborted)return
      content.textContent='背调读取失败，'
      const retry=textNode('button','重新读取')
      retry.type='button';retry.onclick=()=>loadBackground(row)
      content.append(retry)
    }
  }
  el('letterEditor').addEventListener('close',()=>{if(!el('letterEditor').open)backgroundRead?.abort()})
  function open(row){
    editing=row.letter
    el('letterEditorTitle').textContent=typeName(editing)
    el('letterRecipient').textContent=[row.company,editing.recipient,editing.skill_name].filter(Boolean).join(' · ')
    el('letterSubject').value=editing.subject;el('letterBody').value=editing.body
    el('letterSubject').readOnly=el('letterBody').readOnly=el('saveLetterDraft').hidden=editing.status!=='draft'
    showProfile(el('letterProfile'),row)
    el('letterBackground').open=!window.matchMedia('(max-width: 700px)').matches
    el('letterEditorError').textContent='';el('letterEditor').showModal()
    void loadBackground(row)
  }
  el('closeLetterEditor').onclick=()=>el('letterEditor').close()
  el('letterEditorForm').onsubmit=async e=>{
    e.preventDefault()
    if(editing.status!=='draft')return
    el('saveLetterDraft').disabled=true
    try{
      await request('first-letters',{action:'save',items:[{id:editing.id,revision:editing.revision,subject:el('letterSubject').value,body:el('letterBody').value}]})
      el('letterEditor').close();await refresh()
    }catch(err){el('letterEditorError').textContent=err.message}
    finally{el('saveLetterDraft').disabled=false}
  }
  async function act(action,items,followup=false){
    if(working)return
    working=true;draw(rows)
    try{await request(followup?'followup-retry':'first-letters',followup?items[0]:{action,items});selected.clear();await refresh()}
    catch(err){el('letterNotice').textContent=err.message}
    finally{working=false;draw(rows)}
  }
  const version=d=>({id:d.id,revision:d.revision})
  el('queueLetters').onclick=()=>act('queue',[...selected.values()])
  const rewriteable=d=>d.status==='draft' && !d.kind
  let rewritePlan
  el('rewriteLetters').onclick=async()=>{
    if(working)return
    const someSelected=selected.size>0
    const items=someSelected?[...selected.values()]:rows.map(r=>r.letter).filter(rewriteable).map(version)
    if(!items.length)return
    working=true;draw(rows)
    try{
      const skill=await request('first-letter-settings')
      rewritePlan={items,skillRevision:skill.revision}
      el('rewriteScope').textContent=(someSelected?'已勾选':'全部待发首封草稿（含其他分页）')+' · '+items.length+' 封'
      el('rewriteSkill').textContent='本次写信技能 · '+(skill.mode==='imported'?skill.name:'系统默认')
      el('confirmRewrite').disabled=false
      el('rewriteError').textContent=''
      el('rewriteDialog').showModal()
    }catch(err){el('letterNotice').textContent=err.message}
    finally{working=false;draw(rows)}
  }
  el('cancelRewrite').onclick=()=>el('rewriteDialog').close()
  el('rewriteDialog').oncancel=e=>{if(working)e.preventDefault()}
  el('rewriteForm').onsubmit=async e=>{
    e.preventDefault()
    if(working || !rewritePlan)return
    working=true;el('confirmRewrite').disabled=el('cancelRewrite').disabled=true
    try{
      await request('first-letter-rewrites',rewritePlan)
      const count=rewritePlan.items.length
      selected.clear();rewritePlan=null;el('rewriteDialog').close()
      await refresh();el('letterNotice').textContent='已提交 '+count+' 封草稿重写'
    }catch(err){
      el('rewriteError').textContent=err.message
      if(err.status===409){rewritePlan=null;await refresh()}
    }finally{
      working=false;el('confirmRewrite').disabled=!rewritePlan;el('cancelRewrite').disabled=false;draw(rows)
    }
  }
  function draw(data) {
    rows=data
    const mode=el('letterFilter').value
    const matches=rows.filter(({letter:d})=>mode==='all'||mode===d.status||(d.status==='rewriting' && ['writing','draft'].includes(mode))||(mode==='queued'&&d.status==='sending')||(mode==='issues'&&['write_failed','send_failed','uncertain'].includes(d.status)))
    const pages=Math.max(1,Math.ceil(matches.length/20))
    page=Math.min(pages,Math.max(1,page))
    const slice=matches.slice((page-1)*20,page*20)
    const drafts=slice.map(r=>r.letter).filter(d=>d.status==='draft')
    for(const [id,item] of selected)if(!drafts.some(d=>d.id===id && d.revision===item.revision))selected.delete(id)
    const all=el('selectLetters')
    all.checked=!!drafts.length && selected.size===drafts.length
    all.indeterminate=selected.size>0&&!all.checked
    all.disabled=working||!drafts.length
    all.onchange=()=>{selected.clear();if(all.checked)for(const d of drafts)selected.set(d.id,version(d));draw(rows)}
    el('queueLetters').disabled=working||!selected.size
    el('rewriteLetters').disabled=working||!['draft','all'].includes(mode)||!rows.some(r=>rewriteable(r.letter))
    const remaining=rows.filter(r=>r.letter.status==='rewriting').length
    el('rewriteProgress').textContent=remaining?'重写剩余 '+remaining+' 封':''
    el('letterRows').replaceChildren(...slice.map(row=>{
      const tr=document.createElement('tr'),d=row.letter
      const cell=(text='')=>{const td=tr.insertCell();td.textContent=text;return td}
      const select=cell()
      if(d.status==='draft'){
        const box=document.createElement('input');box.type='checkbox';box.checked=selected.has(d.id);box.disabled=working
        box.setAttribute('aria-label','选择 '+row.company);box.onchange=()=>{if(box.checked)selected.set(d.id,version(d));else selected.delete(d.id);draw(rows)}
        select.append(box)
      }
      const address=cell(row.company),small=document.createElement('small');small.textContent=[d.recipient,typeName(d)].join(' · ');address.append(small)
      cell(d.subject || '—');const status=cell(letterStatus(row))
      if(d.detail){const detail=document.createElement('small');detail.textContent=d.detail;status.append(detail)}
      const actions=cell()
      function button(label,click){const b=document.createElement('button');b.textContent=label;b.disabled=working;b.onclick=click;actions.append(b)}
      if(d.subject)button(d.status==='draft'?'编辑':'查看',()=>open(row))
      if(['write_failed','send_failed'].includes(d.status))button('重试',()=>act('retry',[version(d)],!!d.kind))
      return tr
    }))
    if(!slice.length){const tr=document.createElement('tr');const td=tr.insertCell();td.colSpan=5;td.textContent='暂无符合条件的开发信';el('letterRows').append(tr)}
    el('letterCount').textContent=matches.length+' 封 · 第 '+page+' / '+pages+' 页'
    el('prevLetters').disabled=page===1;el('nextLetters').disabled=page===pages
  }
  el('letterFilter').onchange=()=>{page=1;draw(rows)}
  el('prevLetters').onclick=()=>{page--;draw(rows)}
  el('nextLetters').onclick=()=>{page++;draw(rows)}
  return {draw}
}
