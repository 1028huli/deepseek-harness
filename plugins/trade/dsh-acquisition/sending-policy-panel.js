import {request} from './first-letter-panel.js'

/** Bind the account's sending policy and the customer-specific time zone correction. */
export function bindSendingPolicy(root,refresh){
  const el=id=>root.getElementById(id)
  const kinds=['reply','silent']
  let config,customer,activeReads=0
  function showImport(kind){
    const skill=config[kind+'Skill']
    el(kind+'Import').hidden=el(kind+'Mode').value!=='imported'
    el(kind+'Name').textContent=skill.name || '请选择 UTF-8 编码的 .md 文件，最大 32 KB'
    el(kind+'Text').value=skill.text
  }
  for(const kind of kinds){
    el(kind+'Mode').onchange=()=>showImport(kind)
    el(kind+'File').onchange=async e=>{
      const input=e.currentTarget
      const file=input.files[0]
      if(!file)return
      const selectedConfig=config
      activeReads++;el('policySave').disabled=true
      try{
        if(file.size>32768 || !/\.md$/i.test(file.name))throw Error('请导入 32 KB 以内的 .md 文件')
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
        if(!text.trim())throw Error('技能文件为空')
        if(config!==selectedConfig || input.files[0]!==file)return
        config[kind+'Skill']={mode:'imported',name:file.name,text}
        showImport(kind);el('policyError').textContent=''
      }catch(err){el('policyError').textContent=err.message;input.value=''}
      finally{activeReads--;el('policySave').disabled=activeReads>0}
    }
  }
  el('sendingPolicy').onclick=async()=>{
    el('sendingPolicy').disabled=true
    try{
      config=await request('sending-policy')
      el('policyTimed').checked=config.timed;el('policyReply').checked=config.reply;el('policySilent').checked=config.silent
      el('policyRounds').value=config.rounds;el('policyDays').value=config.days
      for(const kind of kinds){el(kind+'Mode').value=config[kind+'Skill'].mode;el(kind+'File').value='';showImport(kind)}
      el('policyError').textContent='';el('policyDialog').showModal()
    }catch(err){el('notice').textContent=el('letterNotice').textContent=err.message}
    finally{el('sendingPolicy').disabled=false}
  }
  el('policyCancel').onclick=()=>el('policyDialog').close()
  el('policyForm').onsubmit=async e=>{
    e.preventDefault();el('policySave').disabled=true
    try{
      for(const kind of kinds)config[kind+'Skill'].mode=el(kind+'Mode').value
      await request('sending-policy',{...config,timed:el('policyTimed').checked,reply:el('policyReply').checked,silent:el('policySilent').checked,
        rounds:el('policyRounds').valueAsNumber,days:el('policyDays').valueAsNumber})
      el('policyDialog').close();await refresh()
    }catch(err){el('policyError').textContent=err.message}
    finally{el('policySave').disabled=false}
  }
  el('zoneOptions').replaceChildren(...['UTC',...Intl.supportedValuesOf('timeZone')].map(z=>new Option(z,z)))
  function showZone(row,editable){
    customer=row
    el('customerZoneForm').hidden=!editable
    el('customerZone').value=row.zoneOverride||''
    el('zoneBasis').textContent=[row.location?.zone||'时区待确认',row.location?.basis].filter(Boolean).join(' · ')
  }
  el('customerZoneForm').onsubmit=async e=>{
    e.preventDefault()
    const row=customer,button=e.submitter
    if(button)button.disabled=true
    try{
      const zone=el('customerZone').value.trim()
      await request('customer-zone',{id:row.id,zone})
      await refresh()
      if(customer===row)el('detail').close()
    }catch(err){el('dialogNotice').textContent=err.message}
    finally{if(button)button.disabled=false}
  }
  return {showZone}
}
