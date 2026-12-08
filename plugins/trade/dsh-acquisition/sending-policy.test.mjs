import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import mysql from 'mysql2/promise'
import {intervalElapsed,resolveLocation,deliveryWindow} from './sending-time.mjs'
import {defaultPolicy,parsePolicy,sendingPolicies} from './sending-policy.mjs'
import {firstLetters} from './first-letters.mjs'
import {followupQueue,nextFollowup} from './mail-followups.mjs'
import {readThreadStates,threadState} from '../dsh-mail-center/followup-thread.mjs'
import {deliverFirstLetter} from '../dsh-mail-center/first-letter-delivery.mjs'

test('company location uses evidenced geography and lets an owner resolve a multi-zone country',()=>{
  for(const [region,zone] of [
    ['Ossining, New York, USA','America/New_York'],['Los Angeles, CA, USA','America/Los_Angeles'],
    ['Northwest Sydney, Australia','Australia/Sydney'],['德国','Europe/Berlin'],['法国','Europe/Paris'],
    ['Dubai, UAE','Asia/Dubai'],['Japan','Asia/Tokyo'],['英国','Europe/London'],
    ['Oshkosh, Wisconsin, USA; serves US, UK, Canada and Ireland','America/Chicago'],
  ])assert.equal(resolveLocation({region}).zone,zone)
  assert.equal(resolveLocation({country:'美国'}).zone,'')
  assert.equal(resolveLocation({region:'London, England',country:'Japan'}).zone,'')
  assert.equal(resolveLocation({country:'美国',override:'America/Denver'}).zone,'America/Denver')
})

test('local weekday sending uses two half-open windows across daylight saving and date boundaries',()=>{
  const can=(zone,date)=>Boolean(deliveryWindow(true,zone,new Date(date+'Z')).windowEnds)
  for(const [zone,instant,open] of [
    ['America/New_York','2026-12-07T12:59:59',false],['America/New_York','2026-12-07T13:00:00',true],
    ['America/New_York','2026-12-07T15:00:00',false],['America/New_York','2026-12-07T18:00:00',true],
    ['America/New_York','2026-12-07T20:00:00',false],['America/New_York','2026-07-06T12:00:00',true],
    ['America/Los_Angeles','2026-12-07T16:00:00',true],['Europe/London','2026-07-06T07:00:00',true],
    ['Asia/Tokyo','2026-12-06T23:00:00',true],['Australia/Sydney','2026-12-06T21:00:00',true],
    ['Australia/Sydney','2026-12-04T21:00:00',false],
  ])assert.equal(can(zone,instant),open,zone+' '+instant)
  assert.ok(deliveryWindow(true,'').detail)
  assert.deepEqual(deliveryWindow(false,''),{})
  assert.equal(deliveryWindow(true,'America/New_York',new Date('2026-07-06T12:31:11.987Z')).windowEnds,Date.parse('2026-07-06T14:00Z'))
  const friday='2026-03-06T14:30Z',zone='America/New_York'
  assert.equal(intervalElapsed(friday,2,zone,new Date('2026-03-10T13:29:59Z')),false)
  assert.equal(intervalElapsed(friday,2,zone,new Date('2026-03-10T13:30:00Z')),true)
})

test('reply and silent follow-ups have independent skills, triggers and round limits',()=>{
  const base=defaultPolicy(),p={...base,silent:true,reply:true}
  for(const invalid of [{days:0},{rounds:31},{silent:'true'},{replySkill:{mode:'imported',name:'bad.md',text:''}}])assert.throws(()=>parsePolicy({...p,...invalid}))
  const thread={lastSentAt:'2026-01-01',lastMessageId:'a@b'}
  assert.equal(nextFollowup(base,thread,[],'UTC'),null)
  assert.equal(nextFollowup(p,thread,[{kind:'silent',status:'sent'}],'UTC').round,2)
  assert.equal(nextFollowup(p,thread,Array(2).fill({kind:'silent',status:'sent'}),'UTC'),null)
  assert.equal(nextFollowup({...p,reply:false},{...thread,replied:true},[],'UTC'),null)
  const first={source:'first-letter-queue',entity_id:'c',recipient:'c@example.invalid',sender_email:'a@example.invalid',message_id:'first@x',request_id:'first-letter:p',dispatch_status:'sent',sent_at:'2026-01-01'}
  const reply={message_id:'r@x',in_reply_to:'<first@x>',direction:'inbound',sent_at:'2026-01-02',subject:'Re: hi',body_text:'Please send details.\n> unsubscribe'}
  const state=messages=>threadState(first,[first],messages)
  assert.equal(state([{...reply,in_reply_to:'<other@x>'}]).replied,false)
  assert.equal(state([reply]).reply.body,'Please send details.')
  assert.equal(state([{...reply,body_text:'Please unsubscribe'}]).blocked,true)
  assert.equal(state([{...reply,subject:'Out of office'}]).reply,null)
  const manual={...reply,message_id:'manual@x',in_reply_to:'r@x',sent_at:'2026-01-03',direction:'outbound'}
  assert.equal(state([manual,reply]).reply,null)
  assert.equal(state([manual,reply,{...reply,message_id:'r2@x',in_reply_to:'manual@x',sent_at:'2026-01-04'}]).reply.id,'r2@x')
})

test('a reply arriving at dispatch cancels the queued reminder and is answered once from the original mailbox',{skip:!process.env.DSH_FIRST_LETTER_TEST_URL},async t=>{
  const pool=mysql.createPool({uri:process.env.DSH_FIRST_LETTER_TEST_URL,timezone:'Z',connectionLimit:6})
  t.after(()=>pool.end())
  const [[db]]=await pool.query('SELECT DATABASE() AS name')
  assert.match(db.name,/^test_first_letter_[a-z0-9_]+$/)
  for(const statement of (await readFile(new URL('./schema.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await pool.query(statement)
  await pool.query('CREATE TABLE outbound_email_logs(team_id VARCHAR(64),owner_id VARCHAR(64),request_id VARCHAR(120) PRIMARY KEY,source VARCHAR(64),entity_id VARCHAR(120),message_id VARCHAR(255),dispatch_status VARCHAR(20),recipient VARCHAR(254),sender_email VARCHAR(254),sent_at DATETIME(3),replied_at DATETIME,bounced_at DATETIME)')
  await pool.query('CREATE TABLE mail_center_messages(id VARCHAR(80), team_id VARCHAR(64),owner_id VARCHAR(64),message_id VARCHAR(255),in_reply_to VARCHAR(255),direction VARCHAR(16),mailbox_email VARCHAR(254),from_address VARCHAR(254),to_addresses TEXT,subject TEXT,body_text TEXT,snippet TEXT,sent_at DATETIME(3),folder_kind VARCHAR(16))')
  const account={owner:'seller',team:'team'},address='buyer@example.invalid'
  const row={id:'p',candidate:true,candidateOwner:account.owner,emails:[address],location:{zone:''},zoneKey:'p',detectedZone:''}
  const policies=sendingPolicies(pool,account.owner,account.team)
  const change=async fields=>policies.save({...await policies.get(),...fields})
  const skill=name=>({mode:'imported',name:name+'.md',text:'Style for '+name})
  await change({timed:true,silent:true,reply:true,silentSkill:skill('silent'),replySkill:skill('reply')})
  await policies.setZone('p','Europe/London');assert.equal((await policies.get()).zones.p,'Europe/London')
  await policies.setZone('p','');assert.equal((await policies.get()).zones.p,undefined)
  const sent=[],written=[]
  let injectReply=false,originalLimit=5
  const original='seller@example.invalid',second='other@example.invalid'
  const transport={
    mailboxes:async()=>[original,second].map(email=>({email,enabled:true,dailyLimit:email===original?originalLimit:5})),
    dispatch:async(box,input)=>{
      const time=new Date()
      await pool.query('INSERT INTO outbound_email_logs VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL)',[account.team,account.owner,input.requestId,input.source,input.entityId,sent.length+'@sender', 'sent',input.to,box.email,time])
      sent.push({box:box.email,...input})
      return {log:{sentAt:time.toISOString()}}
    },describe:e=>e.message,
  }
  const ops={policies,readRows:async()=>[row],readThreads:parents=>readThreadStates(pool,account,parents),
    send:(doc,lookup)=>deliverFirstLetter(pool,account,{...doc,lookup},transport),
    check:async(_row,_recipient,kind)=>{
      if(kind==='silent' && injectReply){
        injectReply=false
        await pool.execute("INSERT INTO mail_center_messages VALUES ('r','team','seller','<Reply@buyer>','<0@sender>','inbound',?,?,?,'Re: Tools','What sizes?','What sizes?',UTC_TIMESTAMP(3),'inbox')",[original,address,original])
      }
      return {ok:true}
    },
    write:async(_row,_address,settings,context)=>{
      written.push({settings,context})
      return {subject:'Re: Tools',body:'Fixture body'}
    },
  }
  const follows=followupQueue(pool,account,ops)
  const flow=firstLetters(pool,account,{...ops,follows})
  await flow.tick()
  await flow.edit({action:'queue',items:await flow.list()});await flow.tick()
  assert.match((await flow.list())[0].detail,/时区/)
  await change({timed:false});await flow.tick()
  assert.equal(sent.length,1)
  await pool.query('UPDATE outbound_email_logs SET sent_at=DATE_SUB(sent_at,INTERVAL 10 DAY)')
  await flow.tick()
  assert.equal(written.at(-1).settings.text,'Style for silent')
  assert.equal((await follows.list())[0].status,'queued')
  await change({silent:false});await flow.tick()
  assert.equal(sent.length,1)
  await change({silent:true});injectReply=true;await flow.tick()
  assert.equal((await follows.list())[0].status,'cancelled')
  await flow.tick()
  assert.equal(written.at(-1).settings.text,'Style for reply')
  assert.equal(written.at(-1).context.reply.body,'What sizes?')
  originalLimit=0;await flow.tick()
  assert.equal(sent.length,1)
  originalLimit=1;await flow.tick();await flow.tick()
  assert.equal(sent.length,2);assert.equal(sent[1].box,original)
  assert.equal(sent[1].inReplyTo,'<Reply@buyer>')
  assert.equal((await follows.list()).find(d=>d.kind==='reply').status,'sent')
})
