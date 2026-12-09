const prefix='/local-acquisition/api'
async function api(path,method='GET',body,headers={}) {
  const response=await fetch(prefix+path,{method,headers:{'Content-Type':'application/json','X-Acquisition-Edit':'1',...headers},body:body && JSON.stringify(body)})
  const result=await response.json()
  if(!response.ok) throw Error(result.message || '操作失败，请刷新后重试')
  return result
}

/** Bind customer profile forms to the CRM store and its versioned ownership operations. */
export function bindRecords(root,refresh,importCustomerSpreadsheet) {
  const el=id=>root.getElementById(id)
  const form=el('recordForm'), fields=form.elements
  let action,row,submitting=false,preview,chosen
  const titles={new:'新建客户',edit:'编辑客户资料',file:'转为我的客户',release:'放入公海池',claim:'领取客户'}
  async function open(mode,record) {
    if(mode==='edit' && !record.customerId) {
      try {
        const {opportunities}=await api('/tools/website-opportunities')
        const source=opportunities.find(item=>item.id===record.id)
        if(!source || source.customerId) throw Error('资料已变化，请刷新名单')
        const channels=[source.contactInfo,...(source.extractedContacts || []).flatMap(p=>p.emails || [])].join(' ')
        const emails=channels.match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi) || []
        record={...record,...source,emails,originalContact:source.contactInfo || '',people:source.extractedContacts || [],updatedAt:source.statusChangedAt || source.createdAt}
      } catch(err){el('dialogNotice').textContent=err.message;return}
    }
    action=mode;row=record;preview=null;chosen=null
    form.reset()
    const profile=mode==='new'||mode==='edit'
    el('profileFields').hidden=!profile;el('profileFields').disabled=!profile
    el('importCustomer').hidden=mode!=='new'
    el('reasonField').hidden=mode!=='release';fields.reason.disabled=mode!=='release';fields.reason.required=mode==='release'
    el('matchField').hidden=true;fields.match.disabled=true
    for(const key of ['company','country','contact','website']) fields[key].value=row?.[key] || ''
    fields.email.value=row?.emails[0] || ''
    el('recordTitle').textContent=titles[mode]+(!profile && row?' · '+row.company:'')
    el('recordError').textContent='';el('submitRecord').textContent=profile?'保存':titles[mode]
    el('editor').showModal()
  }
  async function convert() {
    let leadId=row.leadId
    if(!leadId){
      const result=await api('/tools/website-scrape/sync-opportunities','POST',{
        requestId:'directory-'+row.id,opportunities:[{id:row.id,company:row.company,website:row.website || ''}]
      })
      leadId=result.created[0]?.opportunity.leadId
      if(!leadId) throw Error('未取得线索，请刷新名单')
      row.leadId=leadId
    }
    preview ||= await api('/leads/'+encodeURIComponent(leadId)+'/conversion-preview')
    if(preview.lead.convertedCustomerId) {
      const mine=await api('/customers?scope=mine')
      const existing=mine.customers.find(c=>c.id===preview.lead.convertedCustomerId)
      if(!existing)throw Error('客户归属已变化，请刷新名单')
      return existing
    }
    if(preview.customerMatches?.length && fields.match.disabled) {
      fields.match.replaceChildren(new Option('请选择',''),...preview.customerMatches.filter(m=>m.customer.ownerId===preview.lead.ownerId).map(m=>new Option(m.customer.company,m.customer.id)),new Option('另建客户','new'))
      fields.match.disabled=false;fields.match.required=true;el('matchField').hidden=false
      throw Error('发现相似客户，请选择要关联的档案')
    }
    const existing=fields.match.disabled || fields.match.value==='new'?'':fields.match.value
    const result=preview.prospectId?await api('/prospects/'+encodeURIComponent(preview.prospectId)+'/convert-to-customer','POST',{
      operationCode:'convert_prospect_to_customer_v1',leadId,mode:existing?'link_existing':'create_new',existingCustomerId:existing || undefined
    },{'Idempotency-Key':'directory-'+leadId}):await api('/leads/'+encodeURIComponent(leadId)+'/convert','POST',{
      customerMode:existing?'existing':'create',customerId:existing
    })
    return result.customer
  }
  async function save() {
    if(action==='new'||action==='edit'){
      const profile=Object.fromEntries(['company','country','contact','email','website'].map(k=>[k,fields[k].value.trim()]))
      if(!profile.company)throw Error('请填写公司名称')
      if(action==='new' || row.customerId){
        if(!profile.contact)profile.contact='待维护'
        if(!profile.country)profile.country='未知'
        if(action==='new')await api('/customers','POST',{...profile,nextReminder:''})
        else await api('/customers/'+encodeURIComponent(row.customerId),'PATCH',profile)
      }else{
        const before=row.emails[0], changed=profile.email!==(before || '')
        let contactInfo=row.originalContact
        let contacts
        if(changed){
          const match=before && contactInfo.toLowerCase().indexOf(before.toLowerCase())
          if(before && match>=0)contactInfo=contactInfo.slice(0,match)+profile.email+contactInfo.slice(match+before.length)
          else contactInfo=[profile.email,contactInfo].filter(Boolean).join(' ')
          contacts=row.people.map((p,index)=>({...p,index,emails:(p.emails || []).map(email=>email.toLowerCase()===before?profile.email:email).filter(Boolean)}))
        }
        if(contactInfo.length>255)throw Error('联系方式过长，请缩短邮箱后重试')
        await api('/prospect-list/'+encodeURIComponent(row.id)+'/details','PATCH',{...profile,contactInfo,contacts,business:row.business || '',description:row.description || '',expectedUpdatedAt:row.updatedAt})
      }
      return
    }
    chosen ||= row.customerId?{id:row.customerId,ownershipVersion:row.ownershipVersion}:await convert()
    if(action==='file') return
    await api('/customers/'+encodeURIComponent(chosen.id)+'/'+action,'POST',{expectedVersion:chosen.ownershipVersion || 0,...(action==='release'?{reason:fields.reason.value.trim()}:{})})
  }
  el('cancelRecord').onclick=()=>el('editor').close()
  el('importCustomer').onclick=()=>el('customerImportFile').click()
  el('customerImportFile').onchange=async()=>{
    const file=el('customerImportFile').files?.[0]
    if(!file)return
    if(submitting)return
    submitting=true;el('importCustomer').disabled=true;el('cancelRecord').disabled=true;el('submitRecord').disabled=true;el('recordError').textContent=''
    try{
      if(typeof importCustomerSpreadsheet!=='function')throw Error('客户表格导入暂不可用')
      await importCustomerSpreadsheet(file)
      el('editor').close()
      await refresh('new')
    }catch(error){el('recordError').textContent=error.message||'客户导入失败';el('customerImportFile').value=''}
    finally{submitting=false;el('customerImportFile').value='';el('importCustomer').disabled=false;el('cancelRecord').disabled=false;el('submitRecord').disabled=false}
  }
  el('editor').addEventListener('cancel',e=>{if(submitting)e.preventDefault()})
  form.onsubmit=async e=>{
    e.preventDefault();if(submitting)return
    submitting=true;el('submitRecord').disabled=true;el('cancelRecord').disabled=true;el('recordError').textContent=''
    try {await save();el('editor').close();if(el('detail').open)el('detail').close();await refresh(action)}
    catch(err){el('recordError').textContent=err.message}
    finally{submitting=false;el('submitRecord').disabled=false;el('cancelRecord').disabled=false}
  }
  return open
}
