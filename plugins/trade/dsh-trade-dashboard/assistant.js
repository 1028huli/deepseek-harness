const logoPath = '/local-trade-dashboard/tiancheng-logo.png'
const copy = {
  'zh-CN':{
    title:'外贸 AI 助手',reset:'新对话',close:'收起助手',send:'发送',
    intro:'今天想一起处理什么？',help:'查业务数据，或起草跟进邮件。',
    label:'输入问题',placeholder:'比如，今天有几个新客户？',waiting:'助手正在处理…',
    error:'助手服务暂时不可用，请稍后重试。',limit:'提问次数较多，请稍后再试。',open:'打开邮件',
    signIn:'登录已失效，请重新登录后继续对话。',timeout:'响应超时，请稍后重试。',
    modes:{chat:'对话模式',write:'读写模式'},mode:'助手模式',model:'模型',sources:'引用资料',
    draft:'存为个人资料',labelDraft:'资料标题',save:'保存',cancel:'取消',saved:'已保存到知识库',
    emailDraft:'邮件草稿',subject:'主题',copy:'复制草稿',copied:'已复制',copyError:'复制失败，可直接选中草稿文字复制。',
    prompts:['今天有几个新客户？','哪些邮件待回复？','帮我起草一封英文询价回复'],knowledgePrompt:'从知识库查找报价审批流程',
  },
  en:{
    title:'Trade AI Assistant',reset:'New chat',close:'Close assistant',send:'Send',
    intro:'What are you working on today?',help:'Look up business data or draft a follow-up email.',
    label:'Ask a question',placeholder:'How many new customers do we have today?',waiting:'Working on your request…',
    error:'The assistant is temporarily unavailable. Please try again.',limit:'Too many questions. Try again in a moment.',open:'Open email',
    signIn:'Your session has expired. Sign in again to continue.',timeout:'The request timed out. Please try again.',
    modes:{chat:'Conversation',write:'Read and write'},mode:'Assistant mode',model:'Model',sources:'Sources',
    draft:'Save to personal library',labelDraft:'Document title',save:'Save',cancel:'Cancel',saved:'Saved to the knowledge base',
    emailDraft:'Email draft',subject:'Subject',copy:'Copy draft',copied:'Copied',copyError:'Could not copy the draft. Select its text to copy.',
    prompts:['How many new customers today?','Which inquiries are pending?','Draft an English reply to a quote request'],knowledgePrompt:'Find the quote approval process in the knowledge base',
  },
}

async function fetchAnswer(path,header,input,signal) {
  const response = await fetch(path,{
    method:'POST',cache:'no-store',signal,
    headers:{'Content-Type':'application/json',[header]:'1'},body:JSON.stringify(input),
  })
  const body = await response.json().catch(()=>null)
  if (!response.ok || !body) throw Object.assign(Error(body?.message || ''),{status:response.status})
  return body
}

export const askOwnerAssistant = (input,signal) => fetchAnswer('/local-acquisition/api/workbench/assistant','x-acquisition-edit',input,signal)
export const askCompanyAssistant = (input,signal) => fetchAnswer('/trade-admin/api/business/dashboard/assistant','x-trade-request',input,signal)

/** Mounts a keyboard-accessible side panel with in-memory conversation state. */
export function mountAssistant(root,{withKnowledge,language,ask,navigate,lifetime,element,button}) {
  const t = copy[language] || copy['zh-CN']
  function mark(className) {
    const image = element('img',null,className)
    image.src = logoPath
    image.alt = ''
    image.draggable = false
    return image
  }
  const launcher = button(null,'assistant-launcher',()=>setOpen(panel.hidden))
  launcher.title = t.title
  launcher.setAttribute('aria-label',t.title)
  launcher.setAttribute('aria-controls','trade-assistant')
  launcher.setAttribute('aria-expanded','false')
  launcher.append(mark('assistant-logo'))
  const panel = element('section',null,'assistant-panel')
  panel.id = 'trade-assistant'
  panel.setAttribute('aria-labelledby','trade-assistant-title')
  panel.hidden = true
  const header = element('header',null,'assistant-header')
  const identity = element('div',null,'assistant-identity')
  const title = element('h2',t.title)
  title.id = 'trade-assistant-title'
  identity.append(mark('assistant-header-logo'),title)
  const toolbar = element('div',null,'assistant-toolbar')
  const reset = button(t.reset,'assistant-tool',()=>resetChat())
  const close = button('×','assistant-tool assistant-close',()=>setOpen(false))
  close.setAttribute('aria-label',t.close)
  close.title = t.close
  toolbar.append(reset,close)
  header.append(identity,toolbar)

  const body = element('div',null,'assistant-body')
  const welcome = element('div',null,'assistant-welcome')
  welcome.append(mark('assistant-welcome-logo'),element('h3',t.intro),element('p',t.help))
  const prompts = element('div',null,'assistant-prompts')
  for (const prompt of withKnowledge ? [...t.prompts,t.knowledgePrompt] : t.prompts) prompts.append(button(prompt,'assistant-prompt',()=>void submit(prompt)))
  welcome.append(prompts)
  const messages = element('div',null,'assistant-messages')
  messages.setAttribute('role','log')
  messages.setAttribute('aria-label',t.title)
  const progress = element('p',t.waiting,'assistant-progress')
  progress.setAttribute('role','status')
  progress.hidden = true
  body.append(welcome,messages,progress)

  const form = element('form',null,'assistant-form')
  const input = element('textarea')
  input.rows = 2
  input.maxLength = 2000
  input.placeholder = t.placeholder
  input.setAttribute('aria-label',t.label)
  const send = element('button',t.send,'assistant-send')
  send.type = 'submit'
  send.disabled = true
  function picker(label,options) {
    const select=element('select',null,'assistant-select')
    select.setAttribute('aria-label',label)
    for (const [value,name] of Object.entries(options)) {
      const option=element('option',name)
      option.value=value
      select.append(option)
    }
    return select
  }
  const mode=picker(t.mode,t.modes)
  const model=picker(t.model,{codebuddy:'CodeBuddy'})
  const selectors=element('div',null,'assistant-selectors')
  selectors.append(mode,model)
  const bottom = element('div',null,'assistant-form-actions')
  bottom.append(selectors,send)
  form.append(input,bottom)
  panel.append(header,body,form)
  root.append(panel,launcher)

  let inflight, previous, history = []
  function setOpen(open) {
    panel.hidden = !open
    launcher.setAttribute('aria-expanded',String(open))
    if (open) {
      input.focus({preventScroll:true})
      body.scrollTop = body.scrollHeight
    } else launcher.focus({preventScroll:true})
  }
  function sync() {
    send.disabled = Boolean(inflight) || !input.value.trim()
    progress.hidden = !inflight
  }
  function resetChat() {
    inflight?.abort()
    inflight = undefined
    previous = undefined
    history = []
    messages.replaceChildren()
    welcome.hidden = false
    input.value = ''
    sync()
    input.focus()
  }
  function renderAnswer(result,canSave=false) {
    const turn = element('div',null,'assistant-turn assistant-reply')
    if (result.draft) {
      const {customer,subject,body} = result.draft
      const draft = element('section',null,'assistant-email-draft')
      const header = element('header',null,'assistant-email-heading')
      const label = element('strong',t.emailDraft)
      const copy = button(t.copy,'assistant-link',async()=>{
        try {
          await navigator.clipboard.writeText(result.text)
          copy.textContent = t.copied
        } catch { status.textContent = t.copyError }
      })
      const status = element('small',null,'assistant-source')
      status.setAttribute('role','status')
      header.append(label,copy)
      draft.append(header)
      if (customer) draft.append(element('p',customer,'assistant-email-customer'))
      draft.append(element('p',`${t.subject} · ${subject}`,'assistant-email-subject'),element('p',body),status)
      turn.append(draft)
    } else turn.append(element('p',result.text))
    if (result.rows?.length) {
      const list = element('ul',null,'assistant-rows')
      for (const row of result.rows) {
        const item = element('li',row.text)
        if (row.target) item.append(button(t.open,'assistant-link',()=>{
          setOpen(false)
          void navigate(row.target)
        }))
        list.append(item)
      }
      turn.append(list)
    }
    if (result.updatedAt) {
      const at = new Intl.DateTimeFormat(language,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:result.timeZone}).format(new Date(result.updatedAt))
      turn.append(element('small',`${result.source} · ${at}`,'assistant-source'))
    }
    if (result.skill) turn.append(element('small',`Skill · ${result.skill}`,'assistant-source'))
    if (withKnowledge && result.sources?.length) {
      const references=element('ul',null,'assistant-references')
      for (const source of result.sources) {
        const item=element('li')
        const text=source.number ? `[${source.number}] ${source.title}` : source.title
        if (source.id) {
          const link=element('a',text)
          link.href='/trade-admin/api/knowledge/'+encodeURIComponent(source.id)+'/download'
          link.title=source.filename || source.title
          item.append(link)
        } else item.textContent=text
        references.append(item)
      }
      turn.append(element('small',t.sources,'assistant-source'),references)
    }
    if (withKnowledge && canSave && result.canSave) {
      const start=button(t.draft,'assistant-link',()=>{
        const saveForm=element('form',null,'assistant-save')
        const title=element('input')
        title.required=true
        title.maxLength=160
        title.placeholder=t.labelDraft
        title.setAttribute('aria-label',t.labelDraft)
        const save=element('button',t.save,'assistant-tool')
        const cancel=button(t.cancel,'assistant-tool',()=>saveForm.replaceWith(start))
        const state=element('p',null,'assistant-source')
        state.setAttribute('role','status')
        saveForm.append(title,save,cancel,state)
        saveForm.onsubmit=async event=>{
          event.preventDefault()
          save.disabled=cancel.disabled=true
          try {
            await fetchAnswer('/trade-admin/api/knowledge/draft','x-trade-request',{
              title:title.value,text:result.text.slice(0,10000),
            },lifetime)
            saveForm.replaceWith(element('small',t.saved,'assistant-source'))
          } catch(error) {
            if(!lifetime.aborted) state.textContent=error.message || t.error
          } finally {save.disabled=cancel.disabled=false}
        }
        start.replaceWith(saveForm)
        title.focus()
      })
      turn.append(start)
    }
    messages.append(turn)
  }
  async function submit(question) {
    if (!question || inflight || lifetime.aborted) return
    const request = new AbortController()
    const writeMode = mode.value==='write'
    inflight = request
    input.value = ''
    welcome.hidden = true
    messages.append(element('p',question,'assistant-turn assistant-question'))
    if (messages.children.length > 23) {
      messages.firstElementChild.remove()
      messages.firstElementChild.remove()
    }
    sync()
    body.scrollTop = body.scrollHeight
    try {
      const signal = AbortSignal.any([lifetime,request.signal,AbortSignal.timeout(125_000)])
      const result = await ask({question,previous,language,mode:mode.value,model:model.value,history},signal)
      if (inflight!==request || lifetime.aborted) return
      if (result.intent) previous = result.intent
      history = [...history,{role:'user',content:question.slice(0,1200)},{role:'assistant',content:result.text.slice(0,1200)}].slice(-6)
      renderAnswer(result,writeMode)
    } catch (error) {
      if (inflight===request && !lifetime.aborted) renderAnswer({text:
        error.status===401 || error.status===403 ? t.signIn : error.status===429 ? t.limit : error.name==='TimeoutError' ? t.timeout : error.message || t.error})
    } finally {
      if (inflight===request) {
        inflight = undefined
        sync()
        body.scrollTop = body.scrollHeight
      }
    }
  }
  input.addEventListener('input',sync)
  input.addEventListener('keydown',event=>{
    if (event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229) {
      event.preventDefault()
      form.requestSubmit()
    }
  })
  form.addEventListener('submit',event=>{event.preventDefault();void submit(input.value.trim())})
  panel.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !event.isComposing) {
      event.stopPropagation()
      setOpen(false)
    }
  })
}
