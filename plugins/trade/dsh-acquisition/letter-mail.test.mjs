import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync,rmSync,mkdirSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleLetterMail,localLetterMail,requestLetterMail } from './letter-mail.mjs'

test('本机邮件通道不回传授权码，收到投诉、核对失败或邮箱失效时不投递',async t=>{
  const home=mkdtempSync(join(tmpdir(),'mail-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'trade-admin'))
  const sessionFile=join(home,'trade-admin/desktop-session.json')
  writeFileSync(sessionFile,JSON.stringify({actor:{role:'member',id:'u'},token:'a'.repeat(64),expiresAt:Date.now()+60000}))
  const desktop={home,server:'https://example.invalid'}
  const box={enabled:true,smtpUser:'user',smtpPassword:'local-only',smtpHost:'example.test',email:'a@example.test',dailyLimit:2}
  const letter={action:'send',sender:box.email,to:'b@example.test',subject:'Subject',body:'test',messageId:'test@example.test'}
  const forwarded=[],names=[]
  let bound=true
  let items=[{reason:'complained'}]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url.endsWith('/desktop-sync/inbox/bindings'))return Response.json({accounts:bound?[{email:box.email}]:[]})
    assert.equal(url,'https://example.invalid/trade-admin/api/desktop-sync/suppressions')
    assert.deepEqual(JSON.parse(opts.body),{addresses:[letter.to],beforeSend:true})
    return Response.json({items})
  })
  const handler=request=>localLetterMail(request,{
    desktop,user:{id:'u',teamId:'t',status:'active',name:'超级管理员'},overrides:row=>({...row,emailSenderName:row.fromName}),
    mailboxes:{list:async(owner,team)=>{assert.deepEqual([owner,team],['u','t']);return [box]}},
    send:async(sender,message)=>{names.push(sender.emailSenderName);forwarded.push(message);return {accepted:[message.to]}}
  })
  const peer=Object.assign(new EventEmitter(),{connected:true,send(data){this.emit('message',data)}})
  const close=handleLetterMail(peer,handler)
  t.after(close)
  const call=request=>requestLetterMail(peer,request)
  assert.deepEqual(await call({action:'list'}),[{email:box.email,label:'',dailyLimit:2}])
  assert.equal((await call(letter)).reason,'complained')
  items=null
  assert.equal((await call(letter)).blocked,true)
  items=[]
  bound=false
  assert.deepEqual(await call({action:'list'}),[])
  assert.equal((await call(letter)).blocked,true)
  bound=true
  box.enabled=false
  assert.equal((await call(letter)).blocked,true)
  assert.equal(forwarded.length,0)
  box.enabled=true
  assert.deepEqual(await call(letter),{sent:true})
  assert.equal(forwarded.length,1)
  assert.match(forwarded[0].body,/unsubscribe/)
  box.fromName='Mailbox'
  await call({...letter,senderName:'Alice Li'})
  await call(letter)
  await assert.rejects(handler({...letter,senderName:'Alice\r\nCc: other@example.test'}))
  assert.deepEqual(names,[box.email,'Alice Li','Mailbox'])
  rmSync(sessionFile)
  await assert.rejects(handler(letter))
  assert.equal(forwarded.length,3)
  assert.equal(peer.listenerCount('message'),1)
})
