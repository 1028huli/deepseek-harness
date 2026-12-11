const endpoint = '/trade-admin/api/knowledge'
const labels = {private:'仅自己',department:'所在部门',company:'全公司'}
const download = id=>`${endpoint}/${encodeURIComponent(id)}/download`

function el(tag,text,cls) {
  const node = document.createElement(tag)
  if (text!=null) node.textContent = text
  if (cls) node.className = cls
  return node
}
function button(text,action,cls) {
  const control=el('button',text,cls)
  control.type='button'
  control.onclick=action
  return control
}
async function request(path,signal,method='GET',data) {
  const response=await fetch(endpoint+path,{method,signal,cache:'no-store',
    headers:data && {'content-type':'application/json','x-trade-request':'1'},body:data && JSON.stringify(data),
  })
  const content=await response.json().catch(()=>({}))
  if (!response.ok) throw Object.assign(Error(content.message || '知识库暂时无法读取'),{status:response.status})
  return content
}
async function encoded(file) {
  const bytes=new Uint8Array(await file.arrayBuffer())
  let raw=''
  for(let at=0;at<bytes.length;at+=0x8000) raw+=String.fromCharCode(...bytes.subarray(at,at+0x8000))
  return btoa(raw)
}

/** Displays the workspace library with access granted by the signed-in business account. */
export function mountKnowledge(holder) {
  const lifetime=new AbortController()
  const surface=el('div')
  const root=surface.attachShadow({mode:'open'})
  const css=el('link')
  css.rel='stylesheet'
  css.href='/trade-admin/knowledge.css'
  const main=el('main')
  const header=el('header',null,'knowledge-header')
  const heading=el('div')
  heading.append(el('h1','知识库'),el('p','管理外贸资料，供工作台和 AI 助手检索。'))
  const upload=button('上传资料',()=>showEditor(),'primary')
  upload.hidden=true
  header.append(heading,upload)
  const toolbar=el('div',null,'toolbar')
  const active=button('资料',()=>changeState('active'))
  const archive=button('归档',()=>changeState('archived'))
  const search=el('form',null,'search')
  const term=el('input')
  term.type='search'
  term.maxLength=100
  term.placeholder='搜索标题或文件名'
  term.setAttribute('aria-label',term.placeholder)
  const find=el('button','搜索')
  search.append(term,find)
  search.onsubmit=event=>{event.preventDefault();page=1;void load()}
  toolbar.append(active,archive,search)
  const status=el('p','正在读取资料…','status')
  status.setAttribute('role','status')
  const grid=el('div',null,'grid')
  const paging=el('footer',null,'paging')
  const dialog=el('dialog')
  main.append(header,toolbar,status,grid,paging)
  root.append(css,main,dialog)
  holder.replaceChildren(surface)
  let state='active', page=1, visibility=['private'], revision=0

  function changeState(value) {
    state=value
    page=1
    void load()
  }
  function facts(row) {
    const time=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Shanghai'}).format(new Date(row.updatedAt))
    const size=row.sizeBytes>=1024*1024 ? (row.sizeBytes/(1024*1024)).toFixed(1)+' MB' : Math.max(1,Math.round(row.sizeBytes/1024))+' KB'
    return `${size} · ${time}`
  }
  async function update(row,values) {
    try {
      await request('/'+row.id,lifetime.signal,'PATCH',{version:row.version,...values})
    } catch (error) {
      if (!lifetime.signal.aborted) status.textContent=error.message
      return false
    }
    return true
  }
  function render(rows,more) {
    grid.replaceChildren()
    for (const row of rows) {
      const item=el('article',null,'document')
      const summary=el('div',null,'document-summary')
      const badge=el('span',row.filename.split('.').at(-1).toUpperCase(),'file-type')
      const copy=el('div',null,'document-copy')
      copy.append(el('h2',row.title),el('p',row.filename),el('small',facts(row)))
      summary.append(badge,copy,el('span',labels[row.visibility],'sharing'))
      const actions=el('div',null,'actions')
      const original=el('a','下载原件')
      original.href=download(row.id)
      actions.append(original)
      if (row.canEdit) {
        actions.append(button('重命名',()=>showEditor(row)),button(state==='active'?'归档':'恢复',async()=>{
          if(await update(row,{state:state==='active'?'archived':'active'})) await load()
        }))
      }
      item.append(summary,actions)
      grid.append(item)
    }
    paging.replaceChildren()
    if (page>1 || more) {
      const previous=button('上一页',()=>{page--;void load()})
      const next=button('下一页',()=>{page++;void load()})
      previous.disabled=page<=1
      next.disabled=!more
      paging.append(previous,el('span',`第 ${page} 页`),next)
    }
  }
  async function load() {
    const current=++revision
    active.setAttribute('aria-pressed',String(state==='active'))
    archive.setAttribute('aria-pressed',String(state==='archived'))
    status.textContent='正在读取资料…'
    try {
      const result=await request('?'+new URLSearchParams({state,page,q:term.value}),lifetime.signal)
      if(lifetime.signal.aborted || current!==revision) return
      if (!result.rows.length && page>1) { page--;return load() }
      visibility=result.visibility
      upload.hidden=false
      status.textContent=result.rows.length ? '' : term.value ? '没有匹配的资料' : state==='archived' ? '暂无已归档资料' : '暂无资料，可上传产品手册、报价规则或业务流程。'
      render(result.rows,result.more)
    } catch(error) {
      if(lifetime.signal.aborted || current!==revision) return
      upload.hidden=true
      grid.replaceChildren()
      if(error.status===401) {
        const signIn=el('a','登录企业或员工账号')
        signIn.href='/trade-admin/login'
        status.replaceChildren(signIn)
      } else status.textContent=error.message
    }
  }
  function showEditor(row) {
    const form=el('form')
    const file=el('input')
    file.type='file'
    file.accept='.pdf,.docx,.txt,.md,.csv'
    file.required=true
    const title=el('input')
    title.maxLength=160
    title.value=row?.title || ''
    title.required=Boolean(row)
    const share=el('select')
    visibility.forEach(option=>{
      const node=el('option',labels[option]);node.value=option;share.append(node)
    })
    const field=(text,control)=>{const label=el('label',text);label.append(control);return label}
    const error=el('p',null,'error')
    error.setAttribute('role','status')
    const actions=el('footer',null,'actions')
    const cancel=button('取消',()=>dialog.close())
    const save=el('button',row?'保存':'上传','primary')
    actions.append(cancel,save)
    form.append(el('h2',row?'重命名资料':'上传资料'))
    if (!row) form.append(field('文件',file),el('small','PDF、DOCX、TXT、MD、CSV，单份最多 5 MB。'))
    form.append(field(row?'标题':'标题（可选）',title))
    if (!row) form.append(field('可见范围',share))
    form.append(error,actions)
    form.onsubmit=async event=>{
      event.preventDefault()
      save.disabled=true
      cancel.disabled=true
      error.textContent=row?'正在保存…':'正在上传并提取文字…'
      try {
        if(row) await request('/'+row.id,lifetime.signal,'PATCH',{title:title.value,version:row.version})
        else {
          const upload=file.files[0]
          if(!upload?.size || upload.size>5*1024*1024) throw Error('请选择 5 MB 以内的非空文件')
          await request('',lifetime.signal,'POST',{title:title.value.trim() || undefined,filename:upload.name,visibility:share.value,base64:await encoded(upload)})
          state='active';page=1;term.value=''
        }
        dialog.close()
        await load()
      } catch (failure) { error.textContent=failure.message }
      finally { save.disabled=false;cancel.disabled=false }
    }
    dialog.replaceChildren(form)
    dialog.showModal()
  }
  void load()
  return ()=>{lifetime.abort();surface.remove()}
}
