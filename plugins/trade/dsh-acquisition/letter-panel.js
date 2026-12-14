/** Review local outreach drafts and manage the device queue.
 * @param root Acquisition panel shadow root.
 * @param request Authenticated marketing API client.
 * @param node Panel element builder.
 * @param showTask Open delivery details for an enrollment.
 * @param openCustomers Return to customer selection.
 * @param showReceipt Open the message timeline for one confirmed delivery.
 * @returns Queue navigation, settings and refresh actions.
 */
export function bindLetterPanel(root,request,node,showTask,openCustomers,showReceipt){
  const $=id=>root.getElementById(id)
  const zh=document.documentElement.lang!=='en'
  const t=(cn,en)=>zh?cn:en
  const config=t('自动开发设置','Automatic outreach settings')
  const heading=t('发送队列','Sending queue'),queue=t('加入发送队列','Queue for delivery')
  const save=t('保存','Save'),cancel=t('取消','Cancel')
  const labels={draft:t('待审阅','Review'),queued:t('待发送','Queued'),sent:t('已发送','Sent'),writing:t('待生成','Preparing'),issue:t('需要处理','Attention')}
  const badges={valid:t('有效','Valid'),invalid:t('无效','Invalid'),unknown:t('无法确认','Unknown'),error:t('验证异常','Failed'),
    unconfigured:t('待配置','Not configured'),queued:t('待验证','Pending'),checking:t('验证中','Checking'),submitting:t('提交中','Submitting')}
  const issues={
    send_failed:t('发送失败','Delivery failed'),send_uncertain:t('投递结果待核对','Check delivery'),
    reply_pending:t('有回复待确认','Check reply'),unsubscribed:t('已退订','Unsubscribed'),
    complained:t('已投诉','Reported as spam'),bounced_hard:t('退信，已停发','Bounced, delivery stopped'),
    manual_takeover:t('已转人工跟进','Manual follow-up'),
  }
  root.querySelector('[data-page="letters"]').textContent=heading
  $('letters').innerHTML=`
    <header>
      <div><h1>${heading}</h1><p id="letterSummary"></p></div>
      <div class="actions-head">
        <button data-settings="letters">${config}</button>
        <button id="openTasks">${t('任务管理','Manage tasks')}</button>
        <button class="primary" id="mkNew">＋ ${t('新建任务','New task')}</button>
      </div>
    </header>
    <section class="workspace">
      <nav id="letterTabs" aria-label="${heading}"></nav>
      <div class="toolbar">
        <label class="search-field"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg><input type="search" id="letterSearch" placeholder="${t('搜索公司、邮箱或主题','Search companies, addresses or subjects')}" aria-label="${t('搜索邮件','Search mail')}"></label>
        <select id="letterSource" aria-label="${t('邮件来源','Source')}"></select>
        <select id="letterFrom" aria-label="${t('发件邮箱','Sender')}"></select>
        <select id="letterEvent" aria-label="${t('客户互动','Engagement')}" hidden></select>
        <button id="letterReload">${t('刷新','Refresh')}</button>
      </div>
      <div id="letterScope" hidden><span></span><button id="letterTask"></button><button id="letterResetFilters">${t('清除筛选','Clear filters')}</button></div>
      <div id="letterNotice" role="status"></div>
      <div id="letterBulk">
        <div id="letterHint" role="status"></div>
        <button id="letterRewrite" hidden>${t('批量重写','Rewrite drafts')}</button>
        <button id="letterQueue" class="primary" hidden>${queue}</button>
      </div>
      <p id="letterTracking" hidden></p>
      <div class="scroll"><table><thead id="letterHead" hidden><tr>
        <th><input id="letterAll" type="checkbox" aria-label="${t('选择本页草稿','Select drafts on this page')}"></th>
        <th>${t('客户 / 收件邮箱','Customer / recipient')}</th>
        <th id="letterSubjectTitle"></th><th>${t('操作','Actions')}</th>
      </tr></thead><tbody id="letterRows"></tbody></table></div>
      <footer hidden><span id="letterCount"></span><div><button id="letterPrev">${t('上一页','Previous')}</button><button id="letterNext">${t('下一页','Next')}</button></div></footer>
    </section>
    <dialog id="letterSettings" aria-labelledby="letterTitle">
      <form class="letter-form" id="letterForm">
        <h2 id="letterTitle">${config}</h2>
        <fieldset id="letterBasics">
          <legend>${t('发件与审阅','Sender and review')}</legend>
          <label class="letter-check"><input type="checkbox" id="letterEnabled">${t('为采集客户自动拟信','Automatically draft for collected leads')}</label>
          <small>${t('仅对本人采集、有邮箱且未发信的客户生效。关闭后暂停自动开发，手动任务不受影响。','Only collected leads with email and no prior send qualify. Manual tasks are unaffected.')}</small>
          <label id="letterSenderField" class="ot-field" hidden>${t('发件邮箱 · 邮件中心','Sender · Mail center')}<select id="letterSender"></select></label>
          <small id="letterWriter" hidden>${t('开发信、跟进和回信均使用公司模型。自动回信只提供意向类别，不上传原信正文。','The company model writes outreach, follow-ups and replies. Only the intent category is shared from incoming mail.')}</small>
          <label class="letter-check"><input type="checkbox" id="letterAuto">${t('自动发送新开发信','Automatically send new outreach')}</label>
          <small>${t('仅开启后新采集且验证有效的邮箱自动入队。历史客户和重写的草稿仍需审核。','Only new verified contacts enter automatically. Earlier contacts and rewrites still need review.')}</small>
        </fieldset>
        <fieldset id="letterRules">
          <legend>${t('发送时间与跟进','Timing and follow-ups')}</legend>
          <label class="letter-check"><input type="checkbox" id="letterTimed">${t('按客户当地上班时间发送','Send during local business hours')}</label>
          <label class="letter-check"><input type="checkbox" id="letterSilent">${t('未回复时自动跟进','Follow up automatically without a reply')}</label>
          <div class="ot-grid" id="letterFollowupLimits" hidden><label class="ot-field">${t('最多跟进次数','Follow-ups')}<input type="number" min="1" max="30" required id="letterRounds"></label>
          <label class="ot-field">${t('间隔天数','Days between emails')}<input type="number" min="1" max="365" required id="letterDays"></label></div>
          <label class="letter-check"><input type="checkbox" id="letterReply">${t('真人回复后自动回信','Automatically answer human replies')}</label>
          <small>${t('仅处理开启后、能关联到自动开发信且有内容的真人回复。跟进开关独立控制发送。','Only new, matched human replies with content qualify. Each follow-up switch authorizes delivery independently.')}</small>
        </fieldset>
        <details id="letterAdvanced">
          <summary>${t('自定义写信技能','Customize writing skills')}</summary>
          <fieldset id="letterWriting">
            <label class="ot-field">${t('邮件类型','Email type')}<select id="letterKind"><option value="first">${t('首封开发信','First email')}</option><option value="silent">${t('未回复跟进','Follow-up')}</option><option value="reply">${t('已回复跟进','Reply')}</option></select></label>
            <small id="letterSkill"></small>
            <label class="ot-field">${t('导入 Markdown 技能，最大 32 KB','Import Markdown, up to 32 KB')}<input id="letterFile" type="file" accept=".md"></label>
            <div class="actions-head"><button id="letterImport" type="button">${t('保存技能','Save skill')}</button><button id="letterReset" type="button">${t('恢复默认','Reset skill')}</button></div>
          </fieldset>
        </details>
        <div role="status" id="letterSettingsNotice"></div>
        <div class="actions"><button type="button" id="letterCancel">${cancel}</button><button id="letterSave" class="primary">${save}</button></div>
      </form>
    </dialog>
    <dialog id="letterEditor" aria-labelledby="letterRecipient">
      <form class="letter-form" id="letterEdit">
        <h2 id="letterRecipient"></h2>
        <small id="letterEditHint"></small>
        <label class="ot-field">${t('主题','Subject')}<input id="letterSubject" maxlength="160" required></label>
        <label class="ot-field">${t('正文','Body')}<textarea id="letterBody" rows="12" maxlength="6000" required></textarea></label>
        <div id="letterEditNotice" role="status"></div>
        <div class="actions">
          <button type="button" id="letterClose">${cancel}</button>
          <button id="letterEditSave">${t('保存草稿','Save draft')}</button>
          <button id="letterEditSelect" class="primary">${t('保存并选中','Save and select')}</button>
        </div>
      </form>
    </dialog>
    <dialog id="letterDelete" aria-labelledby="letterDeleteTitle" aria-describedby="letterDeleteDetails letterDeleteHint">
      <div class="letter-form">
        <h2 id="letterDeleteTitle">${t('从待发送中删除这封邮件？','Delete this queued email?')}</h2>
        <div id="letterDeleteDetails"></div>
        <small id="letterDeleteHint">${t('同时停止此任务对该收件人的后续发信。其他任务和已发送记录会保留。','This also stops future messages to this recipient in this task. Other tasks and sent mail are kept.')}</small>
        <div class="actions">
          <button type="button" id="letterKeep" autofocus>${cancel}</button>
          <button type="button" id="letterDeleteConfirm">${t('确认删除','Confirm deletion')}</button>
        </div>
      </div>
    </dialog>`
  root.append($('letterSettings'),$('letterEditor'),$('letterDelete'))
  let data,skills,editing,loading=false,busy=false,page=1,tab='draft',ticket=0,loadError=''
  const chosen=new Map(),size=20
  const flags={enabled:'letterEnabled',automatic:'letterAuto',timed:'letterTimed',silent:'letterSilent',reply:'letterReply'}
  function setupMessage(state){
    if(state.enterprise){
      if(!state.configured)return t('云端 Geeksend 验证未启用，请联系公司管理员','Contact your administrator to enable cloud verification')
      if(!state.senders.length)return t('可先生成草稿。发信前请在邮件中心绑定邮箱','You can draft now. Connect a mailbox in Mail center before sending.')
      if(!state.senderReady)return t('请在「自动开发设置」中确认发件邮箱并保存','Confirm your sender in delivery settings and save')
      return ''
    }
    if(!state.configured)return t('本机尚未配置 Geeksend API 凭据，暂不能验证或发信','Geeksend credentials are required for verification and sending')
    if(!state.senderReady)return t('请在邮件中心绑定 Geeksend 发件邮箱','Bind a Geeksend sender in Mail center')
    return ''
  }
  const notice=message=>{$('letterNotice').textContent=message}
  const sourceLabel=t('自动开发','Automatic outreach')
  const events={
    open:t('打开','Open'),click:t('点击','Click'),reply:t('回复','Reply'),
    unsubscribed:t('退订','Unsubscribe'),complained:t('投诉','Complaint'),bounce:t('退信','Bounce')
  }
  const channel=row=>row.configId || data.id
  const manual=row=>row.source==='task'
  const origin=row=>manual(row)?row.taskName||t('手动任务','Manual task'):sourceLabel
  function group(row){
    if(Object.hasOwn(issues,row.status))return 'issue'
    if(['replied','completed','cancelled','skipped'].includes(row.status))return null
    if(row.verification==='invalid')return 'issue'
    if(row.status==='sending')return 'queued'
    if(row.draft?.status==='draft' && row.draft.round===row.touchCount+1 &&
      (!row.draft.recipient || row.draft.recipient===row.email) && (!row.touchCount || row.draft.requiresAddressReview) &&
      (!row.taskStatus || ['running','paused'].includes(row.taskStatus)))return 'draft'
    if(row.lastError && !row.lastError.startsWith('发送时间：') && row.lastError!=='等待下次跟进')return 'issue'
    return row.touchCount || row.draft?.status==='queued' ? 'queued':'writing'
  }
  function signalValues(row){
    return {open:row.openedAt || row.openCount,click:row.clickedAt || row.clickCount,reply:row.repliedAt,
      unsubscribed:row.unsubscribedAt,complained:row.complainedAt,bounce:row.bouncedAt}
  }
  function option(value,label){
    const item=node('option',label)
    item.value=value
    return item
  }
  $('letterEvent').replaceChildren(option('',t('全部互动','All events')),...Object.entries(events).map(([value,label])=>option(value,label)))
  let selectedSource='',selectedSender='',exactRecipient='',preferred=false
  function inScope(row){
    return (!selectedSource || channel(row)===selectedSource) && (!selectedSender || row.sender===selectedSender)
  }
  function subject(row){
    if(row.at)return row.subject||t('无主题','No subject')
    if(row.touchCount && (!row.draft || row.draft.round<=row.touchCount)){
      if(group(row)==='issue')return t('已发送 '+row.touchCount+' 封','Sent '+row.touchCount)
      return t('第 '+(row.touchCount+1)+' 封 · 跟进邮件','Email '+(row.touchCount+1)+' · Follow-up')
    }
    return row.draft?.subject||t('主题待生成','Subject pending')
  }
  function matches(row){
    const event=$('letterEvent').value
    return inScope(row) && (!exactRecipient || row.email.toLowerCase()===exactRecipient) &&
      (tab!=='sent'||!event||!!signalValues(row)[event]) &&
      [row.company,row.email,row.sender,subject(row),origin(row)].join(' ').toLowerCase().includes($('letterSearch').value.trim().toLowerCase())
  }
  function filterChanged(){
    selectedSource=$('letterSource').value
    selectedSender=$('letterFrom').value
    chosen.clear()
    page=1
    draw()
  }
  function resetFilters(){
    selectedSource=selectedSender=exactRecipient=$('letterSearch').value=$('letterEvent').value=''
    chosen.clear()
    page=1
  }
  function openSource(id,message=''){
    resetFilters()
    selectedSource=id||''
    preferred=true
    tab='draft'
    return load(message,undefined,true)
  }
  $('letterResetFilters').onclick=()=>{resetFilters();draw()}
  $('letterSource').onchange=$('letterFrom').onchange=()=>{preferred=true;filterChanged()}
  $('letterEvent').onchange=filterChanged
  function renderFilters(rows,sent){
    const sources=new Map()
    const senders=new Set()
    for(const row of [...data.sources||[],...rows,...sent]){
      if(channel(row)&&!sources.has(channel(row)))sources.set(channel(row),row)
      if(row.sender)senders.add(row.sender)
    }
    if(selectedSource&&!sources.has(selectedSource))sources.set(selectedSource,{source:'task',taskName:t('所选任务','Selected task')})
    if(selectedSender)senders.add(selectedSender)
    const source=$('letterSource'),from=$('letterFrom'),event=$('letterEvent')
    source.replaceChildren(option('',t('全部来源','All sources')),...[...sources].map(([id,row])=>option(id,origin(row))))
    source.value=selectedSource
    from.replaceChildren(option('',t('全部发件邮箱','All senders')),...[...senders].map(email=>option(email,email)))
    from.value=selectedSender
    from.hidden=senders.size<2 && !selectedSender
    event.hidden=tab!=='sent'
    const selected=sources.get(selectedSource)
    $('letterScope').hidden=!selected&&!selectedSender&&(event.hidden||!event.value)
    $('letterScope').querySelector('span').textContent=[selected&&origin(selected),selectedSender,!event.hidden&&events[event.value]].filter(Boolean).join(' · ')
    $('letterTask').hidden=!selected
    if(selected){
      $('letterTask').textContent=manual(selected)?t('任务详情','Task details'):config
      $('letterTask').onclick=()=>manual(selected)?showTask(selectedSource):openSettings()
    }
  }
  function selectTab(key) {
    preferred=false
    $('letterEvent').value=''
    tab=key
    page=1
    chosen.clear()
    exactRecipient=$('letterSearch').value=''
    draw()
  }
  function openTab(key){
    selectTab(key)
    return load()
  }
  for(const [key,label] of Object.entries(labels)){
    const button=node('button',label+' ')
    button.dataset.tab=key
    button.append(node('b'))
    button.onclick=()=>selectTab(key)
    $('letterTabs').append(button)
  }
  function clearSearch(){
    exactRecipient=$('letterSearch').value=''
    page=1
    chosen.clear()
    draw()
    $('letterSearch').focus()
  }
  function emptyRow(groups){
    const tr=node('tr'),td=node('td',null,'letter-empty')
    td.colSpan=tab==='draft'?4:3
    tr.append(td)
    const show=(title,hint,action,click)=>{
      td.append(node('strong',title),node('small',hint))
      if(action){
        const button=node('button',action)
        button.onclick=click
        td.append(button)
      }
      return tr
    }
    if($('letterSearch').value.trim())return show(t('没有匹配的邮件','No results'),t('试试收件邮箱或主题中的关键词','Try a different email address or keyword'),t('清空搜索','Clear search'),clearSearch)
    if(tab==='sent'&&$('letterEvent').value)return show(t('没有匹配的互动','No matching events'),t('本次筛选没有对应的回执','There are no receipts for this event'),t('全部互动','All events'),()=>{$('letterEvent').value='';draw()})
    if(tab==='sent')return show(t('还没有发送记录','No emails sent yet'),t('成功发出的邮件会显示在这里','Sent messages will appear here'),labels.queued,()=>selectTab('queued'))
    if(tab==='issue')return show(t('暂时没有需要处理的邮件','No issues to resolve'),t('退信、发送失败和待确认的回复会显示在这里','Bounces, failed deliveries and replies needing review will appear here'))
    if(selectedSource && !Object.values(groups).some(items=>items.length))return show(t('这批邮件尚未就绪','No mail for this source yet'),t('可查看任务进度或清除筛选，显示其他邮件。','Open the task to check progress or clear filters.'),t('清除筛选','Clear filters'),()=>{resetFilters();draw()})
    if(!data.settings.enabled && !data.sources?.some(manual) && !data.rows.some(manual))return show(t('自动开发已暂停','Automatic outreach paused'),t('可新建手动任务，或启用自动开发为新客户拟信','Create a task or enable automatic drafting for collected leads'),config,openSettings)
    if(tab==='queued')return show(t('暂无排队中的邮件','Nothing queued'),t('审阅并勾选草稿，确认后加入发送队列','Review and select drafts, then confirm delivery'),t('查看草稿','Review drafts'),()=>selectTab('draft'))
    if(tab==='draft' && groups.writing.length)return show(t('正在准备开发信','Drafts in progress'),t('生成后可在这里审阅和编辑','Return here to review and edit drafts once they are ready'),labels.writing,()=>selectTab('writing'))
    if(tab==='draft' && groups.issue.length)return show(t('暂无待审阅的草稿','No drafts to review'),t('有邮件需要核对，请查看原因','Check the messages that need attention'),labels.issue,()=>selectTab('issue'))
    return show(tab==='draft'?t('暂无待审阅的草稿','No drafts to review'):t('暂无待生成的邮件','No drafts in progress'),t('选择客户新建任务，或在自动开发设置中启用自动拟信','Choose recipients for a new task or enable automatic drafts in settings'),t('查看客户','View customers'),openCustomers)
  }
  function updateSelection(visible,entries) {
    const review=tab==='draft',all=$('letterAll')
    all.parentElement.hidden=!review
    all.disabled=busy || !visible.length
    all.checked=review && !!visible.length && visible.every(r=>chosen.has(r.id))
    all.indeterminate=review && !all.checked && visible.some(r=>chosen.has(r.id))
    all.onchange=()=>{
      for(const r of visible)if(all.checked)chosen.set(r.id,r);else chosen.delete(r.id)
      draw()
    }
    $('letterQueue').hidden=$('letterRewrite').hidden=!review || !entries.length
    $('letterRewrite').textContent=chosen.size?t('重写所选','Rewrite selected'):entries.length===1?t('重写草稿','Rewrite draft'):t('批量重写','Rewrite drafts')
    $('letterRewrite').disabled=busy || !!loadError || !entries.length
    const selectedRows=[...chosen.values()]
    const unverified=selectedRows.filter(r=>r.verification!=='valid').length
    const hasAuto=selectedRows.some(r=>!manual(r))
    const manualPaused=selectedRows.some(r=>manual(r)&&r.taskStatus!=='running')
    const noSender=selectedRows.some(r=>manual(r)&&r.senderReady===false)
    const failed=unverified?t(unverified+' 个邮箱未通过验证，请取消勾选或等待验证',unverified+' addresses not verified. Deselect them or wait for verification.'):''
    const blocker=loadError ||
      (manualPaused && t('请在任务管理中恢复已暂停的任务','Resume paused tasks before queuing')) ||
      (hasAuto && (!data.settings.enabled?t('自动开发已暂停，请在自动开发设置中启用','Enable automatic outreach first'):data.issue || setupMessage(data))) ||
      (noSender && t('请先绑定或选择该任务的发件邮箱','Connect or select the sender for this task')) || failed
    const selected=t('已选 '+chosen.size+' 封','Selected '+chosen.size)
    const hint=$('letterHint')
    hint.dataset.tone=blocker?'warning':''
    hint.textContent=''
    if(review && entries.length){
      if(chosen.size){
        hint.textContent=selected+(blocker && blocker!==$('letterNotice').textContent?' · '+blocker:'')
        const clear=node('button',t('取消选择','Clear selection'))
        clear.disabled=busy
        clear.onclick=()=>{chosen.clear();draw()}
        hint.append(clear)
      }else if(!blocker)hint.textContent=t('先审阅草稿，再勾选要发送的邮件。仅验证有效的邮箱可以入队','Review drafts and select verified recipients to queue for delivery')
      else if($('letterNotice').textContent!==blocker)hint.textContent=blocker
    }
    $('letterQueue').disabled=busy || !!blocker || !chosen.size
    $('letterQueue').title=blocker || (chosen.size?selected:t('请先勾选草稿','Select drafts first'))
  }
  function engagement(row){
    const list=node('div',null,'mail-signals')
    const values=signalValues(row)
    for(const [key,label] of Object.entries(events)){
      const signal=values[key]
      if(!signal&&key==='bounce')continue
      const count=key==='open'?row.openCount:key==='click'?row.clickCount:null
      const text=!signal?'—':count>1?String(count):'✓'
      const badge=node('span',label+' '+text)
      badge.dataset.signal=key
      if(signal)badge.className=['bounce','unsubscribed','complained'].includes(key)?'negative':'positive'
      badge.title=label+' · '+(!signal?t('暂无记录','No data'):typeof signal==='string'?new Date(signal).toLocaleString():t('已记录','Recorded'))
      badge.setAttribute('aria-label',badge.title)
      list.append(badge)
    }
    return list
  }
  function draw(){
    $('letterReload').disabled=busy || loading
    if(!data)return
    const {settings,rows,sent}=data
    for(const id of ['letterSource','letterEvent','letterFrom','letterSearch','letterResetFilters','mkNew','openTasks','letterTask'])$(id).disabled=busy
    $('letters').querySelector('[data-settings=letters]').disabled=busy
    const mode=!settings.enabled?t('已暂停','Paused'):data.enterprise && !data.senderReady?t('仅生成草稿','Drafts only'):settings.automatic?t('自动发送','Automatic'):t('人工审阅','Manual approval')
    $('letterSummary').textContent=[t('本机发送','Sent locally'),'Geeksend '+(data.configured?(data.enterprise?t('云端验证','Cloud verification'):t('已配置','Configured')):badges.unconfigured),sourceLabel+' · '+mode].join('  /  ')
    const groups={draft:[],queued:[],sent:[],writing:[],issue:[]}
    for(const row of rows)if(inScope(row))groups[group(row)]?.push(row)
    groups.sent=sent.filter(inScope)
    const sentByAddress=new Map()
    if(tab==='sent' || preferred)for(const {email} of sent){
      const key=email.toLowerCase()
      sentByAddress.set(key,(sentByAddress.get(key) || 0)+1)
    }
    if(preferred){
      tab=groups[tab].length?tab:['draft','issue','queued','writing','sent'].find(key=>groups[key].length)||'draft'
      preferred=false
    }
    renderFilters(rows,sent)
    $('letterSubjectTitle').textContent=tab==='sent'?t('邮件主题 / 客户互动','Subject / engagement'):t('邮件主题 / 状态','Subject / status')
    $('letterTracking').hidden=tab!=='sent'||!sent.length
    $('letterTracking').textContent=t('— 表示暂无记录。普通 SMTP 邮件可能没有打开和点击数据。','A dash means no event was recorded. SMTP may not report opens or clicks.')
    for(const button of $('letterTabs').children){
      const key=button.dataset.tab
      button.setAttribute('aria-pressed',String(key===tab))
      button.querySelector('b').textContent=groups[key].length
      button.disabled=busy
    }
    const entries=groups[tab].filter(matches)
    $('letterBulk').hidden=tab!=='draft'||!entries.length
    const pages=Math.max(1,Math.ceil(entries.length/size))
    page=Math.min(page,pages)
    const visible=entries.slice((page-1)*size,page*size)
    $('letterHead').hidden=!visible.length
    $('letterRows').replaceChildren(...visible.map(row=>{
      const tr=node('tr')
      function cell(...children){const td=node('td');td.append(...children);tr.append(td);return td}
      const check=node('input');check.type='checkbox';check.checked=chosen.has(row.id)
      check.setAttribute('aria-label',row.email)
      check.disabled=busy
      tr.dataset.selected=String(check.checked)
      check.onchange=()=>{
        if(check.checked)chosen.set(row.id,row);else chosen.delete(row.id)
        tr.dataset.selected=String(check.checked)
        updateSelection(visible,entries)
      }
      cell(check).hidden=tab!=='draft'
      const originLabel=node('small',origin(row),'letter-origin')
      const recipient=cell(node('strong',row.company || '—'),node('small',row.email),originLabel)
      const count=sentByAddress.get(row.email.toLowerCase())
      if(tab==='sent' && count>1 && !exactRecipient){
        const history=node('button',t('该邮箱共 '+count+' 封','All '+count+' emails to this address'),'letter-recipient-history')
        history.disabled=busy
        history.onclick=()=>{
          resetFilters()
          exactRecipient=row.email.toLowerCase()
          $('letterSearch').value=row.email
          draw()
          $('letterSearch').focus()
        }
        recipient.append(history)
      }
      const next=row.at || row.nextSendAt
      const scheduled=row.status==='waiting' && row.touchCount>0 && Date.parse(next)>Date.now() && row.taskStatus!=='paused'
      const status=row.at?labels.sent:row.status==='sending'?t('发送中','Sending')
        :row.lastError || issues[row.status] || (scheduled?t('计划跟进，尚未到时间','Follow-up scheduled for later')
        :row.status==='waiting'?t('等待跟进','Awaiting follow-up'):labels[tab])
      const checkTime=tab==='queued' && row.lastError?.startsWith('发送时间：')
      const timeLabel=checkTime?t('下次检查 ','Next check '):''
      const showTime=next && tab!=='draft' && !(checkTime && row.taskStatus==='paused')
      const meta=node('small',status+(showTime?' · '+timeLabel+new Date(next).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'}):''))
      if(row.taskStatus==='paused'&&!row.at)meta.append(' · '+t('已暂停','Paused'))
      if(row.verification && !row.at){
        const badge=node('span',badges[row.verification] || '—','email-verification-badge')
        badge.dataset.status=row.verification
        meta.prepend(badge,' ')
      }
      const cellInfo=cell(node('span',subject(row)),meta)
      if(tab==='draft' && row.draft.body?.includes('超级管理员')){
        cellInfo.append(node('small',t('草稿中含有“超级管理员”，请编辑或重写后再发送。','Check the administrator name in this draft. Edit or rewrite before sending.'),'due'))
      }
      if(row.sender)cellInfo.append(node('small',t('发件人 ','From ')+row.sender))
      if(row.at){
        cellInfo.append(engagement(row))
        if(row.stopReason)cellInfo.append(node('small',t('此收件地址已停发','Delivery suspended for this address')+' · '+(issues[row.stopReason]||row.stopReason),'due'))
      }
      const action=node('button',tab==='draft'?t('审阅','Review'):t('详情','Details'))
      action.setAttribute('aria-label',action.textContent+' · '+row.email)
      action.disabled=busy || !!loadError
      action.onclick=()=>{
        if(tab==='draft')edit(row)
        else if(row.at && row.messageId)showReceipt(row.messageId,row.openedAt,row.email)
        else showTask(channel(row),false,row.id)
      }
      const actions=cell(action)
      if(tab==='queued' && row.status!=='sending' && ['running','paused'].includes(row.taskStatus)){
        const remove=node('button',t('删除','Delete'),'letter-remove')
        remove.setAttribute('aria-label',[remove.textContent,subject(row),row.email,origin(row)].join(' · '))
        remove.disabled=busy || !!loadError
        remove.onclick=()=>confirmRemoval(row)
        actions.append(remove)
      }
      return tr
    }))
    if(!visible.length)$('letterRows').append(emptyRow(groups))
    $('letterCount').textContent=t('共 '+entries.length+' 封','Emails '+entries.length)+' · '+page+' / '+pages
    $('letterCount').parentElement.hidden=!entries.length
    $('letterPrev').disabled=page<=1;$('letterNext').disabled=page>=pages
    updateSelection(visible,entries)
  }
  async function load(message='',saved,replace=false){
    if(busy || (loading && !message && !replace))return
    loading=true
    const id=++ticket
    $('letterReload').disabled=true
    if(!data)notice(t('正在读取发送队列…','Loading mail…'))
    else if(replace){
      data=undefined
      $('letterRows').replaceChildren()
      $('letterHead').hidden=$('letterBulk').hidden=$('letterScope').hidden=$('letterTracking').hidden=$('letterCount').parentElement.hidden=true
      notice(t('正在读取发送队列…','Loading mail…'))
    }
    try{
      const result=await request('letter-queue')
      if(id!==ticket)return
      data=result
      loadError=''
      const available=new Map(data.rows.filter(r=>group(r)==='draft').map(r=>[r.id,r]))
      for(const [key,old] of chosen){
        const row=available.get(key)
        if(row && channel(row)===channel(old) && row.email===old.email && row.sender===old.sender && row.draft.revision===old.draft.revision)chosen.set(key,row)
        else chosen.delete(key)
      }
      if(saved && tab==='draft'){
        const row=available.get(saved.id)
        if(row && channel(row)===saved.configId && row.email===saved.email && row.draft.revision===saved.revision+1 &&
            row.draft.subject===saved.subject.trim() && row.draft.body===saved.body.trim()){
          if(!matches(row))$('letterSearch').value=''
          chosen.set(row.id,row)
          message=t('草稿已保存并选中，确认入队后才会发送','Draft saved and selected. Confirm delivery to queue it.')
        }else message=t('草稿已变化，请重新审阅','This draft changed. Review it again.')
      }
      const autoIssue=data.issue || (data.settings.enabled?setupMessage(data):'')
      notice([message,data.sentNotice,autoIssue&&sourceLabel+' · '+autoIssue].filter(Boolean).join('　'))
    }catch(error){
      if(id!==ticket)return
      loadError=error.message || t('队列读取失败，请刷新','Could not load the queue. Refresh to retry.')
      notice([message,loadError].filter(Boolean).join(' · '))
    }
    finally{if(id===ticket){loading=false;draw()}}
  }
  $('letterReload').onclick=()=>void load()
  $('letterPrev').onclick=()=>{page--;draw()}
  $('letterNext').onclick=()=>{page++;draw()}
  $('letterSearch').oninput=()=>{exactRecipient='';page=1;chosen.clear();draw()}
  function edit(row){
    editing=row
    $('letterRecipient').textContent=row.company || row.email
    $('letterEditHint').textContent=[row.company && row.email, badges[row.verification], t('保存草稿不会发送邮件','Saving does not send this email')].filter(Boolean).join(' · ')
    $('letterSubject').value=row.draft.subject
    $('letterBody').value=row.draft.body
    $('letterEditNotice').textContent=''
    $('letterEditor').showModal()
  }
  const removal=$('letterDelete')
  $('letterKeep').onclick=()=>removal.close()
  function confirmRemoval(row){
    if(busy || loadError || removal.open)return
    $('letterDeleteDetails').replaceChildren(node('strong',subject(row)),node('span',row.email),node('small',origin(row)))
    $('letterDeleteConfirm').onclick=()=>{
      if(!removal.open)return
      removal.close()
      void removeQueued(row)
    }
    removal.showModal()
  }
  async function removeQueued(row){
    if(busy || loadError)return
    busy=true;loading=false;ticket++;draw()
    let message
    try{
      const revision=row.draft && (row.draft.round || 1)===row.touchCount+1 ? row.draft.revision : 0
      await request('letter-queue/cancel',{configId:channel(row),id:row.id,email:row.email,touchCount:row.touchCount,revision})
      message=t('已从待发送中删除，已停止此任务对该收件人的后续发信。','Deleted. This task will send no more mail to this recipient.')
    }catch(error){
      message=error.message || t('未能确认删除结果，请刷新核对。','Deletion unconfirmed. Refresh to check the queue.')
    }finally{
      busy=false
      await load(message)
    }
  }
  async function change(action,rows,select=false){
    if(busy || !rows.length)return
    if(rows.length>500){notice(t('每次最多处理 500 封，请缩小范围','Select up to 500 drafts'));return}
    const batches=new Map()
    for(const row of rows){
      const id=channel(row)
      if(!id){notice(t('无法确认邮件来源，请刷新','Refresh to check the source of this email'));return}
      if(!batches.has(id))batches.set(id,[])
      batches.get(id).push({id:row.id,revision:row.draft.revision})
    }
    if(action==='queue'){
      const senders=[...new Set(rows.map(row=>row.sender||(!manual(row)&&data.settings.sender)).filter(Boolean))]
      const summary=senders.length?'\n'+t('发件邮箱 ','Senders ')+senders.join('、'):''
      if(!window.confirm(t('将所选 '+rows.length+' 封邮件加入发送队列？本机会按每封邮件所属的任务和时间发送。','Queue '+rows.length+' emails using their respective delivery schedules?')+summary))return
    }
    if(action==='rewrite' && !window.confirm(t('确认重写'+(chosen.size?'所选':'当前筛选的全部')+' '+rows.length+' 封草稿？原内容将被替换。','Replace the contents of '+rows.length+' drafts?')))return
    const editItem=batches.get(channel(rows[0]))[0]
    if(action==='save')Object.assign(editItem,{subject:$('letterSubject').value,body:$('letterBody').value})
    busy=true;loading=false;ticket++;draw()
    const fields=$('letterEdit').elements
    for(const field of fields)field.disabled=true
    let message,saved,confirmed=0
    try{
      for(const [configId,items] of batches){
        await request('marketing-configs/'+encodeURIComponent(configId)+'/drafts',{action,items})
        confirmed+=items.length
        for(const item of items)chosen.delete(item.id)
      }
      if(action==='save'){
        $('letterEditor').close()
        chosen.delete(editing.id)
        if(select)saved={...editItem,email:editing.email,configId:channel(editing)}
        message=t('草稿已保存','Draft saved')
      }else{
        if(action==='queue')selectTab('queued')
        chosen.clear();page=1
        message=action==='queue'?t('已加入发送队列','Queued for delivery'):t('已提交重写，请在「待生成」查看进度','Rewriting drafts. Check Preparing for progress.')
      }
    }catch(error){
      if($('letterEditor').open)$('letterEditNotice').textContent=error.message
      if(action!=='save')chosen.clear()
      message=confirmed?t('已确认 '+confirmed+' 封，剩余邮件请刷新核对。','Confirmed '+confirmed+' emails. Check the rest. ')+error.message:error.message
    }finally{
      busy=false
      for(const field of fields)field.disabled=false
      await load(message,saved)
    }
  }
  $('letterClose').onclick=()=>$('letterEditor').close()
  $('letterEdit').onsubmit=e=>{e.preventDefault();void change('save',[editing],e.submitter===$('letterEditSelect'))}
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
    $('letterWriting').disabled=$('letterSave').disabled=$('letterCancel').disabled=true
    try{
      if(!reset && (!file || file.size>32768))throw Error(t('请选择不超过 32 KB 的 Markdown 文件','Choose a Markdown file up to 32 KB'))
      const text=reset?'':new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
      const result=await request('marketing-skills',{kind,revision:skills[kind].revision,name:reset?'':file.name,text},'PUT')
      skills[kind]=result.skill;skill()
      $('letterSettingsNotice').textContent=t('技能已保存','Skill saved')
    }catch(error){$('letterSettingsNotice').textContent=error.message}
    finally{$('letterWriting').disabled=$('letterSave').disabled=$('letterCancel').disabled=false}
  }
  $('letterImport').onclick=()=>void setSkill(false)
  $('letterReset').onclick=()=>void setSkill(true)
  let revision,settingsRequest=0
  const dialog=$('letterSettings')
  dialog.oncancel=e=>{if($('letterCancel').disabled)e.preventDefault()}
  $('letterEditor').oncancel=e=>{if(busy)e.preventDefault()}
  function updateLimits(){
    const hidden=!$('letterSilent').checked
    $('letterFollowupLimits').hidden=hidden
    for(const field of [$('letterRounds'),$('letterDays')]){
      if(hidden && !field.validity.valid)field.value=field.defaultValue
      field.disabled=hidden
    }
  }
  $('letterSilent').onchange=updateLimits
  $('letterAdvanced').ontoggle=async()=>{
    if(!$('letterAdvanced').open || skills)return
    const version=settingsRequest
    $('letterSkill').textContent=t('读取技能中…','Loading skills…')
    try{
      const result=await request('marketing-skills')
      if(version!==settingsRequest || !dialog.open)return
      skills=result.skills
      skill()
      $('letterWriting').disabled=false
    }catch(error){if(version===settingsRequest)$('letterSkill').textContent=error.message}
  }
  async function openSettings(){
    if(dialog.open || busy)return
    const version=++settingsRequest
    $('letterForm').reset()
    $('letterAdvanced').open=false
    $('letterAdvanced').hidden=true
    skills=null
    $('letterSender').replaceChildren()
    $('letterSave').disabled=true
    $('letterSettingsNotice').textContent=t('读取配置中…','Loading…')
    for(const el of dialog.querySelectorAll('fieldset'))el.disabled=true
    dialog.showModal()
    try{
      const state=await request('letter-queue?summary=1')
      if(version!==settingsRequest || !dialog.open)return
      revision=state.settings.revision
      $('letterSenderField').hidden=$('letterWriter').hidden=!state.enterprise
      const select=$('letterSender')
      select.replaceChildren()
      if(state.enterprise){
        const empty=node('option',t('仅生成草稿','Drafts only'))
        empty.value=''
        select.append(empty,...state.senders.map(email=>node('option',email)))
        select.value=state.senders.includes(state.settings.sender) ? state.settings.sender :
          state.settings.sender===undefined && state.senders.length===1 ? state.senders[0] : ''
        select.onchange=()=>{$('letterSettingsNotice').textContent=setupMessage({...state,senderReady:!!select.value})}
      }
      for(const [key,id] of Object.entries(flags))$(id).checked=state.settings[key]
      $('letterDays').defaultValue=state.settings.days
      $('letterRounds').defaultValue=state.settings.rounds
      updateLimits()
      $('letterAdvanced').hidden=false
      $('letterSettingsNotice').textContent=setupMessage({...state,senderReady:state.enterprise?!!select.value:state.senderReady})
      $('letterBasics').disabled=$('letterRules').disabled=false
      $('letterSave').disabled=false
    }catch(error){if(version===settingsRequest)$('letterSettingsNotice').textContent=error.message}
  }
  $('letters').querySelector('[data-settings=letters]').onclick=openSettings
  $('letterCancel').onclick=()=>dialog.close()
  $('letterForm').onsubmit=async e=>{
    e.preventDefault()
    if($('letterSave').disabled)return
    const fields=Object.fromEntries(Object.entries(flags).map(([key,id])=>[key,$(id).checked]))
    if(!$('letterSenderField').hidden)fields.sender=$('letterSender').value
    $('letterSave').disabled=$('letterCancel').disabled=$('letterBasics').disabled=$('letterRules').disabled=true
    $('letterAdvanced').hidden=true
    try{
      await request('letter-queue',{...fields,days:Number($('letterDays').value),rounds:Number($('letterRounds').value),revision},'PUT')
      dialog.close()
      void load(t('配置已保存','Settings saved'))
    }catch(error){$('letterSettingsNotice').textContent=error.message}
    finally{
      $('letterSave').disabled=$('letterCancel').disabled=$('letterBasics').disabled=$('letterRules').disabled=false
      $('letterAdvanced').hidden=false
    }
  }
  $('letterQueue').disabled=$('letterRewrite').disabled=true
  return {load:()=>load(),openSettings,openTab,openSource,engagement,refresh(){if(!dialog.open && !$('letterEditor').open && !chosen.size)void load()}}
}
