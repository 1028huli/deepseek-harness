/** Local first-letter review and delivery controls shared by both acquisition entry points. */
export function bindLetterPanel(root,request,node,showTask){
  const $=id=>root.getElementById(id)
  const zh=document.documentElement.lang!=='en'
  const t=(cn,en)=>zh?cn:en
  const config=t('开发信配置','Outreach settings'),policy=t('发信策略配置','Delivery rules')
  const heading=t('待发列表','Outbox'),queue=t('加入发送队列','Queue for delivery')
  const save=t('保存','Save'),cancel=t('取消','Cancel')
  const labels={draft:t('待发草稿','Drafts'),queued:t('发送队列','Queue'),sent:t('已发送','Sent'),writing:t('待生成','Preparing'),issue:t('需要处理','Attention')}
  const badges={valid:t('有效','Valid'),invalid:t('无效','Invalid'),unknown:t('无法确认','Unknown'),error:t('验证异常','Failed'),
    unconfigured:t('待配置','Not configured'),queued:t('待验证','Pending'),checking:t('验证中','Checking'),submitting:t('提交中','Submitting')}
  const controls='<div class="actions-head"><button data-settings="letters">'+config+'</button><button data-settings="policy">'+policy+'</button></div>'
  $('letterActions').innerHTML=controls
  for(const entry of root.querySelectorAll('[data-section="letters"],[data-page="letters"]'))entry.textContent=heading
  $('letters').innerHTML=`
    <header><div><h1>${heading}</h1><p id="letterSummary"></p></div>${controls}</header>
    <section class="workspace">
      <nav id="letterTabs" aria-label="${heading}"></nav>
      <div class="toolbar">
        <input type="search" id="letterSearch" placeholder="${t('搜索公司、邮箱或主题','Search companies, addresses or subjects')}" aria-label="${t('搜索邮件','Search mail')}">
        <button id="letterReload">${t('刷新','Refresh')}</button>
        <button id="letterRewrite">${t('批量重写','Rewrite drafts')}</button>
        <button id="letterQueue" class="primary">${queue}</button>
      </div>
      <div id="letterNotice" role="status"></div>
      <div class="scroll"><table><thead><tr>
        <th><input id="letterAll" type="checkbox" aria-label="${t('选择本页草稿','Select drafts on this page')}"></th>
        <th>${t('客户 / 收件邮箱','Customer / recipient')}</th><th>Geeksend</th><th>${t('邮件主题','Subject')}</th>
        <th>${t('发信状态','Delivery status')}</th><th></th>
      </tr></thead><tbody id="letterRows"></tbody></table></div>
      <footer><span id="letterCount"></span><div><button id="letterPrev">${t('上一页','Previous')}</button><button id="letterNext">${t('下一页','Next')}</button></div></footer>
    </section>
    <dialog id="letterSettings" aria-labelledby="letterTitle">
      <form class="letter-form" id="letterForm">
        <h2 id="letterTitle"></h2>
        <fieldset id="letterBasics">
          <label class="letter-check"><input type="checkbox" id="letterEnabled">${t('启用本机发信队列','Enable this device’s queue')}</label>
          <small>${t('自动为本人采集、有邮箱且尚未发信的客户生成草稿。关闭后暂停生成和投递。','Draft for your collected contacts with email and no prior send. Disable to pause writing and delivery.')}</small>
          <label id="letterSenderField" class="ot-field" hidden>${t('发件邮箱 · 邮件中心','Sender · Mail center')}<select id="letterSender"></select></label>
          <small id="letterWriter" hidden>${t('开发信、跟进和回信均使用公司模型。自动回信只提供意向类别，不上传原信正文。','The company model writes outreach, follow-ups and replies. Only the intent category is shared from incoming mail.')}</small>
          <label class="letter-check"><input type="checkbox" id="letterAuto">${t('自动发送新开发信','Automatically send new outreach')}</label>
          <small>${t('仅开启后新采集且验证有效的邮箱自动入队。历史客户和重写的草稿仍需审核。','Only new verified contacts enter automatically. Earlier contacts and rewrites still need review.')}</small>
        </fieldset>
        <fieldset id="letterRules">
          <label class="letter-check"><input type="checkbox" id="letterTimed">${t('按客户当地上班时间发送','Send during local business hours')}</label>
          <label class="letter-check"><input type="checkbox" id="letterSilent">${t('未回复时自动跟进','Follow up automatically without a reply')}</label>
          <div class="ot-grid"><label class="ot-field">${t('最多跟进次数','Follow-ups')}<input type="number" min="1" max="30" required id="letterRounds"></label>
          <label class="ot-field">${t('间隔天数','Days between emails')}<input type="number" min="1" max="365" required id="letterDays"></label></div>
          <label class="letter-check"><input type="checkbox" id="letterReply">${t('真人回复后自动回信','Automatically answer human replies')}</label>
          <small>${t('仅处理开启后、能关联到本队列且有内容的真人回复。跟进开关独立控制发送。','Only new, matched human replies with content qualify. Each follow-up switch authorizes delivery independently.')}</small>
        </fieldset>
        <fieldset id="letterWriting">
          <label class="ot-field">${t('写信技能','Writing skill')}<select id="letterKind"><option value="first">${t('首封开发信','First email')}</option><option value="silent">${t('未回复跟进','Follow-up')}</option><option value="reply">${t('已回复跟进','Reply')}</option></select></label>
          <small id="letterSkill"></small>
          <label class="ot-field">${t('导入 Markdown 技能，最大 32 KB','Import Markdown, up to 32 KB')}<input id="letterFile" type="file" accept=".md"></label>
          <div class="actions-head"><button id="letterImport" type="button">${t('保存技能','Save skill')}</button><button id="letterReset" type="button">${t('恢复默认','Reset skill')}</button></div>
        </fieldset>
        <div role="status" id="letterSettingsNotice"></div>
        <div class="actions"><button type="button" id="letterCancel">${cancel}</button><button id="letterSave" class="primary">${save}</button></div>
      </form>
    </dialog>
    <dialog id="letterEditor" aria-labelledby="letterRecipient">
      <form class="letter-form" id="letterEdit">
        <h2 id="letterRecipient"></h2>
        <label class="ot-field">${t('主题','Subject')}<input id="letterSubject" maxlength="160" required></label>
        <label class="ot-field">${t('正文','Body')}<textarea id="letterBody" rows="12" maxlength="6000" required></textarea></label>
        <div id="letterEditNotice" role="status"></div>
        <div class="actions"><button type="button" id="letterClose">${cancel}</button><button id="letterEditSave" class="primary">${save}</button></div>
      </form>
    </dialog>`
  // Settings also open from the customer directory, outside the hidden outbox.
  root.append($('letterSettings'),$('letterEditor'))
  let data,skills,editing,loading=false,busy=false,page=1,tab='draft',ticket=0
  const chosen=new Map(),size=20
  const flags={enabled:'letterEnabled',automatic:'letterAuto',timed:'letterTimed',silent:'letterSilent',reply:'letterReply'}
  function setupMessage(state){
    if(state.enterprise){
      if(!state.configured)return t('云端 Geeksend 验证未启用，请联系公司管理员','Contact your administrator to enable cloud verification')
      if(!state.senders.length)return t('可先生成草稿。发信前请在邮件中心绑定邮箱','You can draft now. Connect a mailbox in Mail center before sending.')
      if(!state.senderReady)return t('请在开发信配置中确认发件邮箱','Confirm your sender in outreach settings')
      return ''
    }
    if(!state.configured)return t('本机尚未配置 Geeksend API 凭据，暂不能验证或发信','Geeksend credentials are required for verification and sending')
    if(!state.senderReady)return t('请在邮件中心绑定 Geeksend 发件邮箱','Bind a Geeksend sender in Mail center')
    return ''
  }
  const notice=message=>{$('letterNotice').textContent=message}
  function group(row){
    if(row.at)return 'sent'
    if(['send_failed','send_uncertain','reply_pending','unsubscribed','complained','bounced_hard','manual_takeover'].includes(row.status) ||
        row.verification==='invalid')return 'issue'
    if(row.status==='replied' || row.status==='completed')return null
    if(row.status==='sending')return 'queued'
    if(row.draft?.round===row.touchCount+1 && row.draft.status==='draft')return 'draft'
    if(row.lastError && !row.lastError.startsWith('发送时间：') && row.lastError!=='等待下次跟进')return 'issue'
    return row.touchCount || row.draft?.status==='queued' ? 'queued':'writing'
  }
  const matches=r=>[r.company,r.email,r.subject,r.draft?.subject].join(' ').toLowerCase().includes($('letterSearch').value.trim().toLowerCase())
  function draw(){
    if(!data){$('letterReload').disabled=loading;return}
    const {settings,rows,sent}=data
    const mode=!settings.enabled?t('队列已暂停','Paused'):data.enterprise && !data.senderReady?t('仅生成草稿','Drafts only'):settings.automatic?t('新客户自动发送','Automatic'):t('人工审核后发送','Manual approval')
    $('letterSummary').textContent=mode+' · '+t('仅在本机发送','Sent on this device')+' · Geeksend '+(data.configured?(data.enterprise?t('云端验证','Cloud verification'):t('已配置','Configured')):badges.unconfigured)+(data.senderReady && settings.sender?' · '+settings.sender:'')
    const byEmail=new Map(rows.map(row=>[row.email,row]))
    const items=[...rows,...sent.map(item=>({...byEmail.get(item.email),...item}))]
    const entries=items.filter(r=>group(r)===tab && matches(r))
    const pages=Math.max(1,Math.ceil(entries.length/size))
    page=Math.min(page,pages)
    const visible=entries.slice((page-1)*size,page*size)
    $('letterTabs').replaceChildren(...Object.entries(labels).map(([key,label])=>{
      const button=node('button',label+' '+items.filter(r=>group(r)===key).length)
      button.setAttribute('aria-pressed',String(key===tab))
      button.onclick=()=>{tab=key;page=1;chosen.clear();draw()}
      return button
    }))
    $('letterRows').replaceChildren(...visible.map(row=>{
      const tr=node('tr')
      function cell(...children){const td=node('td');td.append(...children);tr.append(td)}
      const check=node('input');check.type='checkbox';check.checked=chosen.has(row.id)
      check.setAttribute('aria-label',row.email)
      check.disabled=busy
      check.onchange=()=>{if(check.checked)chosen.set(row.id,row);else chosen.delete(row.id);draw()}
      cell(tab==='draft'?check:'')
      cell(node('strong',row.company),node('small',row.email))
      cell(node('span',badges[row.verification] || '—','email-verification-badge'))
      tr.cells[2].firstChild.dataset.status=row.verification
      cell(row.subject || row.draft?.subject || '—')
      const next=row.at || row.nextSendAt
      const status=row.at?labels.sent:row.status==='sending'?t('发送中','Sending'):row.lastError || labels[tab]
      cell(node('span',status),node('small',next && tab!=='draft'?new Date(next).toLocaleString():''))
      const action=node('button',tab==='draft'?t('编辑','Edit'):t('详情','Details'))
      action.disabled=busy
      action.onclick=()=>tab==='draft'?edit(row):showTask(data.id,false,row.id)
      cell(action)
      return tr
    }))
    if(!visible.length){
      const tr=node('tr'),td=node('td',settings.enabled?t('暂无匹配邮件，系统每分钟检查新客户','No matches. Checking every minute.'):t('打开「开发信配置」启用本机队列，自动生成草稿','Enable the queue in outreach settings to generate drafts.'),'letter-empty')
      td.colSpan=6;tr.append(td);$('letterRows').append(tr)
    }
    $('letterAll').hidden=tab!=='draft'
    $('letterAll').disabled=!visible.length || busy
    $('letterAll').checked=!!visible.length && visible.every(r=>chosen.has(r.id))
    $('letterAll').indeterminate=!$('letterAll').checked && visible.some(r=>chosen.has(r.id))
    $('letterAll').onchange=()=>{for(const r of visible)if($('letterAll').checked)chosen.set(r.id,r);else chosen.delete(r.id);draw()}
    $('letterCount').textContent=t('共 '+entries.length+' 封','Emails '+entries.length)+' · '+page+' / '+pages
    $('letterPrev').disabled=page<=1;$('letterNext').disabled=page>=pages
    $('letterQueue').hidden=$('letterRewrite').hidden=tab!=='draft'
    $('letterQueue').textContent=queue+(chosen.size?' ('+chosen.size+')':'')
    $('letterQueue').disabled=busy || !settings.enabled || !data.configured || !data.senderReady || !chosen.size || [...chosen.values()].some(r=>r.verification!=='valid')
    $('letterQueue').title=t('只允许已验证有效的邮箱入队','Only verified addresses can be queued')
    $('letterRewrite').disabled=busy || !settings.enabled || !entries.length
    $('letterReload').disabled=busy || loading
  }
  async function load(message=''){
    if(busy || (loading && !message))return
    loading=true
    const id=++ticket
    $('letterReload').disabled=true
    try{
      const result=await request('letter-queue')
      if(id!==ticket)return
      data=result
      const available=new Map(data.rows.filter(r=>group(r)==='draft').map(r=>[r.id,r]))
      for(const [key,old] of chosen){
        const row=available.get(key)
        if(row && row.draft.revision===old.draft.revision)chosen.set(key,row)
        else chosen.delete(key)
      }
      notice(data.issue || message || setupMessage(data))
    }catch(error){notice(error.message)}
    finally{if(id===ticket){loading=false;draw()}}
  }
  $('letterReload').onclick=()=>void load()
  $('letterPrev').onclick=()=>{page--;draw()}
  $('letterNext').onclick=()=>{page++;draw()}
  $('letterSearch').oninput=()=>{page=1;chosen.clear();draw()}
  function edit(row){
    editing=row
    $('letterRecipient').textContent=row.email
    $('letterSubject').value=row.draft.subject
    $('letterBody').value=row.draft.body
    $('letterEditNotice').textContent=''
    $('letterEditor').showModal()
  }
  async function change(action,rows){
    if(busy || !rows.length)return
    if(rows.length>500){notice(t('每次最多处理 500 封，请缩小范围','Select up to 500 drafts'));return}
    if(action!=='save' && !window.confirm((action==='queue'?queue:t('确认重写','Rewrite'))+' · '+rows.length+' ?'))return
    const items=rows.map(row=>({id:row.id,revision:row.draft.revision}))
    if(action==='save')Object.assign(items[0],{subject:$('letterSubject').value,body:$('letterBody').value})
    busy=true;ticket++;draw();$('letterEditSave').disabled=true
    let message
    try{
      await request('marketing-configs/'+encodeURIComponent(data.id)+'/drafts',{action,items})
      if(action==='save')$('letterEditor').close()
      if(action==='queue')tab='queued'
      chosen.clear();page=1;message=t('操作已保存','Saved')
    }catch(error){
      if($('letterEditor').open)$('letterEditNotice').textContent=error.message
      message=error.message
    }finally{busy=false;$('letterEditSave').disabled=false;await load(message)}
  }
  $('letterClose').onclick=()=>$('letterEditor').close()
  $('letterEdit').onsubmit=e=>{e.preventDefault();void change('save',[editing])}
  $('letterQueue').onclick=()=>void change('queue',[...chosen.values()])
  $('letterRewrite').onclick=()=>void change('rewrite',chosen.size?[...chosen.values()]:data.rows.filter(r=>group(r)==='draft' && matches(r)))
  function skill(){
    const item=skills[$('letterKind').value]
    $('letterSkill').textContent=item.name || t('系统默认技能','Default skill')
    $('letterFile').value=''
    $('letterReset').disabled=!item.name
    $('letterImport').disabled=true
  }
  $('letterKind').onchange=skill
  $('letterFile').onchange=()=>{$('letterImport').disabled=!$('letterFile').files.length}
  async function setSkill(reset){
    const kind=$('letterKind').value
    const file=$('letterFile').files[0]
    $('letterWriting').disabled=true
    try{
      if(!reset && (!file || file.size>32768))throw Error(t('请选择不超过 32 KB 的 Markdown 文件','Choose a Markdown file up to 32 KB'))
      const text=reset?'':new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
      const result=await request('marketing-skills',{kind,revision:skills[kind].revision,name:reset?'':file.name,text},'PUT')
      skills[kind]=result.skill;skill()
      $('letterSettingsNotice').textContent=t('技能已保存','Skill saved')
    }catch(error){$('letterSettingsNotice').textContent=error.message}
    finally{$('letterWriting').disabled=false}
  }
  $('letterImport').onclick=()=>void setSkill(false)
  $('letterReset').onclick=()=>void setSkill(true)
  let revision,settingsRequest=0
  const dialog=$('letterSettings')
  for(const button of root.querySelectorAll('[data-settings]'))button.onclick=async()=>{
    const version=++settingsRequest
    const basic=button.dataset.settings==='letters'
    $('letterTitle').textContent=basic?config:policy
    $('letterBasics').hidden=$('letterWriting').hidden=!basic
    $('letterRules').hidden=basic
    $('letterSave').disabled=true
    $('letterSettingsNotice').textContent=t('读取配置中…','Loading…')
    for(const el of dialog.querySelectorAll('fieldset'))el.disabled=true
    dialog.showModal()
    try{
      const [state,writing]=await Promise.all([request('letter-queue?summary=1'),basic?request('marketing-skills'):null])
      if(version!==settingsRequest)return
      revision=state.settings.revision
      $('letterSenderField').hidden=$('letterWriter').hidden=!state.enterprise
      const select=$('letterSender')
      select.replaceChildren()
      if(state.enterprise){
        const empty=node('option',t('仅生成草稿','Drafts only'))
        empty.value=''
        select.append(empty,...state.senders.map(email=>node('option',email)))
        select.value=state.senders.includes(state.settings.sender) ? state.settings.sender :
          basic && state.settings.sender===undefined && state.senders.length===1 ? state.senders[0] : ''
      }
      for(const [key,id] of Object.entries(flags))$(id).checked=state.settings[key]
      $('letterDays').value=state.settings.days
      $('letterRounds').value=state.settings.rounds
      if(basic){skills=writing.skills;$('letterKind').value='first';skill()}
      $('letterSettingsNotice').textContent=setupMessage(state)
      for(const el of dialog.querySelectorAll('fieldset'))el.disabled=false
      $('letterSave').disabled=false
    }catch(error){if(version===settingsRequest)$('letterSettingsNotice').textContent=error.message}
  }
  $('letterCancel').onclick=()=>dialog.close()
  $('letterForm').onsubmit=async e=>{
    e.preventDefault()
    if($('letterSave').disabled)return
    const fields=Object.fromEntries(Object.entries(flags).map(([key,id])=>[key,$(id).checked]))
    if(!$('letterSenderField').hidden)fields.sender=$('letterSender').value
    $('letterSave').disabled=true
    try{
      await request('letter-queue',{...fields,days:Number($('letterDays').value),rounds:Number($('letterRounds').value),revision},'PUT')
      dialog.close()
      await load(t('配置已保存','Settings saved'))
    }catch(error){$('letterSettingsNotice').textContent=error.message}
    finally{$('letterSave').disabled=false}
  }
  $('letterQueue').disabled=$('letterRewrite').disabled=true
  return {load,refresh(){if(!dialog.open && !$('letterEditor').open && !chosen.size)void load()}}
}
