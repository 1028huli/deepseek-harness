import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { firstLetters, parseSettings, letterContent } from './first-letters.mjs'
import { project } from './pipeline.mjs'
import { deliverFirstLetter, selectMailbox } from '../dsh-mail-center/first-letter-delivery.mjs'

test('skills accept plain Markdown and preserve the imported document when switching back to default',()=>{
  const settings={automatic:false,mode:'imported',name:'SKILL.md',text:'# First contact',revision:0}
  assert.deepEqual(parseSettings(settings),settings)
  assert.equal(parseSettings({...settings,mode:'default'}).text,settings.text)
  for (const invalid of [{text:' '},{text:'hey\0'},{text:'中'.repeat(12000)},{name:'notes.zip'},{automatic:'false'}]) assert.throws(()=>parseSettings({...settings,...invalid}))
  assert.throws(()=>letterContent({subject:'hello\nbcc:',body:'text'}))
})

test('shared addresses use the original first-letter candidate for a reply',()=>{
  const rows=project(['a','b'].map(id=>({id,contact_info:'buyer@example.invalid'})),[],[{
    entity_id:'b',recipient:'buyer@example.invalid',source:'first-letter-queue',dispatch_status:'sent',sent_at:'2026-01-01',replied_at:'2026-01-02',
  }],[])
  assert.equal(rows[0].replied,null)
  assert.ok(rows[1].replied && rows[1].taskSent)
})

const mailboxes=[{email:'a@example.invalid',dailyLimit:1,enabled:true},{email:'b@example.invalid',dailyLimit:2,enabled:true}]
test('mailbox capacity is independent for every enabled address',()=>{
  assert.equal(selectMailbox(mailboxes,[{address:'A@example.invalid',total:1}]).email,mailboxes[1].email)
  assert.equal(selectMailbox(mailboxes,[{address:mailboxes[0].email,total:1},{address:mailboxes[1].email,total:2}]),undefined)
})

test('collection, skills, manual and automatic dispatch survive restarts and share mailbox quotas',{skip:!process.env.DSH_FIRST_LETTER_TEST_URL},async t=>{
  const require=createRequire(new URL('./runtime/package.json',import.meta.url))
  const pool=require('mysql2/promise').createPool({uri:process.env.DSH_FIRST_LETTER_TEST_URL,timezone:'Z'})
  t.after(()=>pool.end())
  const [[schema]]=await pool.query('SELECT DATABASE() AS name')
  assert.match(schema.name,/^test_first_letter_[a-z0-9_]+$/)
  for(const statement of (await readFile(new URL('./schema.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await pool.query(statement)
  await pool.query('CREATE TABLE outbound_email_logs(team_id VARCHAR(64),owner_id VARCHAR(64),request_id VARCHAR(120) PRIMARY KEY,source VARCHAR(64),dispatch_status VARCHAR(20),recipient VARCHAR(254),sender_email VARCHAR(254),sent_at DATETIME(3),replied_at DATETIME,bounced_at DATETIME)')
  const account={owner:'seller',team:'team'},written=[],delivered=[]
  const row=(id,hasEmail=true)=>({id,company:id,customerId:'c-'+id,candidate:true,candidateOwner:'seller',stage:'collected',emails:hasEmail?[id+'@example.invalid']:[]})
  const rows=[row('one'),row('two',false)]
  let interrupt=false,failWrite=false
  const transport={
    mailboxes:async()=>mailboxes,
    async dispatch(box,input){
      const time=new Date()
      const status=input.to.startsWith('uncertain')?'uncertain':'sent'
      await pool.execute('INSERT INTO outbound_email_logs VALUES (?,?,?,?,?,?,?,?,NULL,NULL)',[account.team,account.owner,input.requestId,input.source,status,input.to,box.email,time])
      delivered.push([box.email,input.to])
      if(status==='uncertain')throw Error('SMTP result unknown')
      return {log:{sentAt:time.toISOString()}}
    },
    describe:()=> '投递失败',
  }
  const deps={readRows:async()=>rows,check:async()=>({ok:true}),
    write:async(r,to,s)=>{if(failWrite)throw Error('model offline');written.push([r.id,s.mode,s.text]);return {subject:r.company,body:'Message for '+to}},
    async send(d,lookup){
      const result=await deliverFirstLetter(pool,account,{...d,lookup},transport)
      if(interrupt && result.status==='sent' && !lookup){interrupt=false;throw Error('connection closed after SMTP')}
      return result
    }}
  let flow=firstLetters(pool,account,deps)
  const docs=async()=>Object.fromEntries((await flow.list()).map(d=>[d.candidate_id,d]))
  await Promise.all([flow.tick(),flow.tick()])
  let data=await docs()
  assert.deepEqual(Object.keys(data),['one'])
  assert.equal(data.one.status,'draft')
  assert.equal(written.length,1)
  const settings={...await flow.settings(),automatic:true,mode:'imported',name:'SKILL.md',text:'Write a short note.'}
  await flow.saveSettings(settings)
  await assert.rejects(flow.saveSettings(settings),/已更新/)
  rows[1].emails=['two@example.invalid']
  rows.push({...row('duplicate'),customerId:'c-one'})
  await flow.tick()
  data=await docs()
  assert.equal(data.one.status,'draft')
  assert.equal(data.two.status,'queued')
  assert.equal(written.at(-1)[2],settings.text)
  assert.equal(Object.keys(data).length,2)
  const stale=data.one
  await flow.edit({action:'save',items:[{...stale,subject:'Edited',body:'Approved manually'}]})
  await assert.rejects(flow.edit({action:'queue',items:[stale]}),/状态已变化/)
  data=await docs()
  await flow.edit({action:'queue',items:[data.one]})
  interrupt=true
  await assert.rejects(flow.tick(),/connection closed/)
  flow=firstLetters(pool,account,deps)
  await flow.tick()
  await flow.tick()
  assert.equal(delivered.length,2)
  assert.deepEqual(delivered.map(r=>r[0]),mailboxes.map(b=>b.email))
  data=await docs()
  assert.equal(data.one.status,'sent')
  assert.equal(data.two.status,'sent')
  rows.push(row('uncertain'))
  await flow.tick();await flow.tick()
  data=await docs()
  assert.equal(data.uncertain.status,'uncertain')
  await assert.rejects(flow.edit({action:'retry',items:[data.uncertain]}),/状态已变化/)
  rows.push(row('last'))
  failWrite=true
  await flow.tick();data=await docs()
  assert.equal(data.last.status,'write_failed')
  await flow.edit({action:'retry',items:[data.last]});failWrite=false
  await flow.tick();await flow.tick();data=await docs()
  assert.equal(data.last.status,'queued')
  assert.match(data.last.detail,/次日/)
  await pool.query('UPDATE outbound_email_logs SET sent_at=DATE_SUB(sent_at,INTERVAL 1 DAY)')
  await flow.tick()
  assert.equal((await docs()).last.status,'sent')
  assert.equal(delivered.length,4)
})

test('switching automatic sending during composition applies to the completed draft',{skip:!process.env.DSH_FIRST_LETTER_TEST_URL},async t=>{
  const require=createRequire(new URL('./runtime/package.json',import.meta.url))
  const pool=require('mysql2/promise').createPool(process.env.DSH_FIRST_LETTER_TEST_URL)
  t.after(()=>pool.end())
  const owner='switch',team='switch'
  const row={id:'switching',company:'Example',candidate:true,candidateOwner:owner,emails:['switch@example.invalid']}
  let flow
  flow=firstLetters(pool,{owner,team},{
    readRows:async()=>[row],
    write:async()=>{
      await flow.saveSettings({...await flow.settings(),automatic:true})
      return {subject:'Hello',body:'A newly completed first email.'}
    },
  })
  await flow.tick()
  assert.equal((await flow.list())[0].status,'queued')
})

test('batch rewriting takes the confirmed skill across restarts, preserves failed originals and returns replacements to drafts',{skip:!process.env.DSH_FIRST_LETTER_TEST_URL},async t=>{
  const require=createRequire(new URL('./runtime/package.json',import.meta.url))
  const pool=require('mysql2/promise').createPool(process.env.DSH_FIRST_LETTER_TEST_URL)
  t.after(()=>pool.end())
  const account={owner:'rewrite-test',team:'rewrite-test'},written=[]
  const rows=['a','b','c'].map(id=>({id,candidate:true,candidateOwner:account.owner,emails:[id+'@example.invalid']}))
  const deps={readRows:async()=>rows,write:async (row,_recipient,skill)=>{
    written.push([row.id,skill.mode,skill.text])
    if(row.id==='b' && skill.mode==='imported')throw Error('测试模型离线')
    return {subject:'Subject '+row.id,body:skill.text||'Original draft'}
  }}
  let flow=firstLetters(pool,account,deps)
  for(const row of rows)await flow.tick()
  const originals=await flow.list()
  const first=originals.find(d=>d.candidate_id==='a'),second=originals.find(d=>d.candidate_id==='b')
  const set=async fields=>flow.saveSettings({...await flow.settings(),...fields})
  await set({mode:'imported',name:'new.md',text:'New instructions',automatic:true})
  const revision=(await flow.settings()).revision
  const plan={items:[first,second],skillRevision:revision}
  await assert.rejects(flow.rewrite({...plan,skillRevision:revision-1}),/配置已变更/)
  await assert.rejects(flow.rewrite({...plan,items:[first,{...second,revision:second.revision-1}]}),/草稿已变化/)
  assert.ok((await flow.list()).every(d=>d.status==='draft'))
  const other=firstLetters(pool,{...account,owner:'other'},deps)
  await assert.rejects(other.rewrite({...plan,skillRevision:0}),/草稿已变化/)
  await flow.rewrite(plan)
  await assert.rejects(flow.rewrite(plan),/草稿已变化/)
  const pending=(await flow.list()).filter(d=>d.status==='rewriting')
  assert.equal(pending.length,2)
  assert.ok(pending.every(d=>d.body==='Original draft'))
  await assert.rejects(flow.edit({action:'queue',items:pending}),/状态已变化/)
  await set({mode:'default'})
  flow=firstLetters(pool,account,deps)
  await flow.tick();await flow.tick()
  const results=await flow.list()
  assert.ok(results.every(d=>d.status==='draft'))
  const replaced=results.find(d=>d.id===first.id),failed=results.find(d=>d.id===second.id)
  assert.equal(replaced.body,'New instructions');assert.equal(replaced.skill_name,'new.md')
  assert.equal(failed.body,second.body);assert.equal(failed.skill_name,second.skill_name)
  assert.match(failed.detail,/已保留原稿.*测试模型离线/)
  assert.deepEqual(written.slice(-2).map(w=>w[2]),['New instructions','New instructions'])
  await flow.rewrite({items:[failed],skillRevision:(await flow.settings()).revision})
  await flow.tick();assert.equal((await flow.list()).find(d=>d.id===second.id).detail,'')
})

test('all confirmed drafts are scheduled atomically across batches',{skip:!process.env.DSH_FIRST_LETTER_TEST_URL},async t=>{
  const require=createRequire(new URL('./runtime/package.json',import.meta.url))
  const pool=require('mysql2/promise').createPool(process.env.DSH_FIRST_LETTER_TEST_URL)
  t.after(()=>pool.end())
  const {randomUUID}=await import('node:crypto')
  const account={team:'rewrite-many',owner:'rewrite-many'}
  const items=Array.from({length:503},()=>({id:randomUUID(),revision:0}))
  const values=items.map(d=>[d.id,account.team,account.owner,d.id,'qa@example.invalid','draft','系统默认','Subject','Original'])
  await pool.query('INSERT INTO dsh_first_letters(id,team_id,owner_id,candidate_id,recipient,status,skill_name,subject,body) VALUES ?',[values])
  const flow=firstLetters(pool,account,{})
  const stale=items.map(d=>({...d})).sort((a,b)=>a.id.localeCompare(b.id))
  stale.at(-1).revision++
  await assert.rejects(flow.rewrite({items:stale,skillRevision:0}),/草稿已变化/)
  assert.equal((await flow.list()).filter(d=>d.status==='draft').length,503)
  await flow.rewrite({items,skillRevision:0})
  assert.equal((await flow.list()).filter(d=>d.status==='rewriting').length,503)
})
