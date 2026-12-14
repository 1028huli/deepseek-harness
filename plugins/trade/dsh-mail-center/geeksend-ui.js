const base='/local-mail-center/api/mail-center/geeksend'
const statuses={sending:'发送中',submitting:'提交中',sent:'已发送',partial:'部分发送成功',failed:'发送失败',uncertain:'发送结果待核对'}
const bindingStatus={unlinked:'待同步，编辑邮箱并填写授权码后保存',pending:'创建结果待核对',failed:'同步失败，请编辑后重试',smtp_error:'发信验证失败',imap_error:'收信验证失败',ready:'已绑定',binding:'绑定中',uncertain:'绑定待核对'}

async function request(path,body) {
  const response=await fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1'},body:JSON.stringify(body)}:{cache:'no-store'})
  const result=await response.json()
  if(!response.ok)throw Error(result.message || '无法读取发件账号')
  return result
}

export function mountGeeksend(root) {
  function node(tag,text,className){
    const element=document.createElement(tag)
    if(text)element.textContent=text
    if(className)element.className=className
    return element
  }
  const dialog=node('dialog',null,'geeksend-dialog')
  dialog.setAttribute('aria-label','发件账号')
  const header=node('header')
  const title=node('h2','发件账号')
  const close=node('button','关闭','btn')
  close.type='button'
  close.onclick=()=>dialog.close()
  header.append(title,close)
  const instruction=node('p','绑定时，Geeksend 会使用所选邮箱的 SMTP 和 IMAP 设置检查连接。')
  const chooser=node('select')
  chooser.setAttribute('aria-label','选择要绑定的邮箱')
  const bind=node('button','绑定到 Geeksend','btn primary')
  bind.type='button'
  const controls=node('div',null,'geeksend-controls')
  controls.append(chooser,bind)
  controls.hidden=instruction.hidden=true
  const note=node('p')
  note.setAttribute('role','status')
  const accounts=node('ul',null,'geeksend-list')
  const results=node('ul',null,'geeksend-list')
  dialog.append(header,instruction,controls,note,accounts,node('h3','发件结果'),results)
  root.append(dialog)

  let data,agentLoading,refreshing=false
  const checking=new Set()
  function options(){
    const mailbox=root.getElementById('mcComposeMailbox'),channel=root.getElementById('mcGeeksendChannel')
    if(!mailbox || !channel)return
    const binding=!data?.enterprise && data?.configured && data.accounts.find(item=>item.mailboxId===mailbox.value && item.status==='ready')
    channel.disabled=!binding
    channel.closest('label').hidden=!binding
    if(!binding)channel.value='smtp'
  }
  function accountLabel(){
    return data?.enterprise ? '即刻达与发信记录' : data ? 'Geeksend 发件账号' : '发件账号'
  }
  function readAccounts(){
    if(!agentLoading)agentLoading=request('/accounts').then(result=>{
      data=result
      title.textContent=accountLabel()
      dialog.setAttribute('aria-label',title.textContent)
      const button=root.querySelector('[data-geeksend-account]')
      if(button)button.textContent=title.textContent
      controls.hidden=instruction.hidden=false
      if(data.enterprise){
        controls.hidden=true
        instruction.textContent='每个邮箱对应一个即刻达自有邮箱。编辑后保存即可重新同步并验证，邮件仍由本机发送。'
      }
      options()
      return result
    })
      .finally(()=>{agentLoading=null})
    return agentLoading
  }
  async function drawAccounts(){
    const state=await readAccounts()
    const available=state.enterprise?[]:state.mailboxes.filter(mailbox=>!state.accounts.some(item=>item.mailboxId===mailbox.id && item.status==='ready'))
    chooser.replaceChildren(...available.map(mailbox=>new Option(mailbox.email,mailbox.id)))
    if(!available.length)chooser.append(new Option('没有待绑定的邮箱',''))
    chooser.disabled=bind.disabled=!state.configured || !available.length
    if(state.enterprise && !state.accounts.length)note.textContent='请先在邮件中心添加邮箱'
    if(!state.configured)note.textContent='请先配置 Geeksend API 凭据'
    accounts.replaceChildren(...state.accounts.map(account=>node('li',account.email+' · '+(bindingStatus[account.status] || account.status))))
  }
  function drawResults(sends){
    results.replaceChildren(...sends.map(send=>{
      const item=node('li')
      item.append(node('strong',send.subject || '发信记录'))
      if(send.createdAt)item.append(node('small',new Date(send.createdAt).toLocaleString('zh-CN',{hour12:false})))
      for(const email of send.recipients){
        const delivered=send.results?.[email]
        const state=({success:'已发送',failed:'发送失败',unsend:'尚未发送'})[delivered] || statuses[send.status] || send.status
        item.append(node('small',email+' · '+state))
      }
      if(send.taskId)item.append(node('small','Geeksend 任务 '+send.taskId))
      if(send.checkedAt)item.append(node('small','最近查询 '+new Date(send.checkedAt).toLocaleString('zh-CN',{hour12:false})))
      if(send.canRefresh && send.nextCheckAt)item.append(node('small','可查询时间 '+new Date(send.nextCheckAt).toLocaleString('zh-CN',{hour12:false})))
      if(send.note)item.append(node('small',send.note))
      if(send.canRefresh){
        const button=node('button','查询发送结果','btn')
        button.type='button'
        button.disabled=checking.has(send.id)
        button.onclick=async()=>{
          if(checking.has(send.id))return
          checking.add(send.id)
          button.disabled=true
          try {
            await request('/results/'+encodeURIComponent(send.id)+'/refresh',{})
          } catch(error) { note.textContent=error.message }
          finally {checking.delete(send.id);button.disabled=false}
          await pollResults()
        }
        item.append(button)
      }
      return item
    }))
    if(!sends.length)results.append(node('li','暂无发件记录'))
  }
  async function pollResults(){
    if(!root.host.isConnected || !dialog.open || refreshing)return
    refreshing=true
    try{drawResults((await request('/results')).sends)}
    catch(error){results.replaceChildren(node('li',error.message))}
    finally{refreshing=false}
  }
  bind.onclick=async()=>{
    if(!chooser.value)return
    bind.disabled=true
    try {
      await request('/accounts',{mailboxId:chooser.value})
      note.textContent='邮箱已绑定'
      await drawAccounts()
    } catch(error){note.textContent=error.message;bind.disabled=false}
  }
  root.addEventListener('change',event=>{if(event.target?.id==='mcComposeMailbox')options()})
  function rendered(){
    const toolbar=root.querySelector('.mc-head-actions')
    if(toolbar && !toolbar.querySelector('[data-geeksend-account]')){
      const button=node('button',accountLabel(),'btn')
      button.type='button'
      button.dataset.geeksendAccount=''
      button.onclick=()=>{
        note.textContent=''
        accounts.replaceChildren()
        dialog.showModal()
        void drawAccounts().catch(error=>{note.textContent=error.message})
        void pollResults()
      }
      toolbar.querySelector('[data-mc-action=add-account]')?.after(button)
      if(!data)void readAccounts().catch(error=>{button.title=error.message})
    }
    const channel=root.getElementById('mcGeeksendChannel')
    if(channel && !channel.dataset.ready){
      channel.dataset.ready='true'
      options()
      void readAccounts().catch(()=>{})
    }
  }
  const observer=new MutationObserver(rendered)
  observer.observe(root,{childList:true,subtree:true})
  dialog.addEventListener('close',()=>{results.replaceChildren()})
  setInterval(()=>void pollResults(),8000)
  rendered()
}
