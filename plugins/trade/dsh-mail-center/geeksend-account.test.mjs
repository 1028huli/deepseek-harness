import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp,mkdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { companyMailboxApi } from './company-inbox.mjs'
import { writeDesktopFile } from '../dsh-acquisition/desktop-settings.mjs'

test('企业版保存邮箱仅转交这次输入的授权码，普通同步和账号读取不转交',async t=>{
  const home=await mkdtemp(join(tmpdir(),'mail-account-'))
  t.after(()=>rm(home,{force:true,recursive:true}))
  await mkdir(join(home,'trade-admin'))
  writeDesktopFile(home,'desktop-session.json',{actor:{id:'user',role:'member'},token:'a'.repeat(64),expiresAt:Date.now()+60000})
  const settings={home,server:'https://company.example.test'}
  const email='one@example.test'
  const row={id:'local',key:createHash('sha256').update(email).digest('hex'),email,label:'Sender',fromName:'Sender',
    syncEnabled:true,syncIntervalMinutes:60}
  const relays=[],imports=[],writes=[]
  let saved=false,fail=false
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const body=opts.body && JSON.parse(opts.body)
    if(url.endsWith('/desktop-sync/inbox/import')){
      imports.push(body)
      return Response.json({ok:true})
    }
    if(url.endsWith('/desktop-sync/inbox/geeksend')){
      relays.push(body)
      return fail ? Response.json({message:'do-not-echo'},{status:502}) : Response.json({status:'ready'})
    }
    if(url.endsWith('/desktop-sync/inbox/bindings'))return Response.json({accounts:[{...row,geeksendStatus:'ready'}]})
    assert.fail('unexpected request')
  })
  const pool={execute:async()=>[saved?[row]:[]]}
  const service={json:async(method,path,payload)=>{
    if(method==='GET')return {status:200,data:{accounts:[row]}}
    assert.equal(payload.geeksendConsent,undefined)
    saved=true
    writes.push([method,path])
    return {status:200,data:{mailbox:{id:row.id}}}
  }}
  const route=companyMailboxApi(settings,pool,{owner:'self',team:'team'},service)
  const call=async(method,path,input)=>{
    const req=Object.assign(Readable.from(input?[Buffer.from(JSON.stringify(input))]:[]),{method})
    let data
    const res={writeHead(){return this},end(text){data=JSON.parse(text)}}
    await route(req,res,new URL(settings.server+path),path)
    return data
  }
  const path='/api/sender-mailboxes'
  const payload={email,smtpHost:'smtp.example.test',smtpPort:465,smtpSecure:true,imapHost:'',smtpPassword:'test-secret',
    geeksendConsent:true,signature:'not-shared'}
  assert.equal((await call('POST',path,payload)).geeksendStatus,'ready')
  assert.deepEqual(relays,[{key:row.key,smtpHost:payload.smtpHost,smtpPort:465,smtpSecure:true,imapHost:'',password:'test-secret'}])
  const list=await call('GET','/api/mail-center/accounts')
  assert.equal(list.enterprise,true)
  assert.equal(list.accounts[0].geeksendStatus,'ready')
  await call('PATCH','/api/mail-center/accounts/local/sync',{syncEnabled:false})
  await call('POST',path,{...payload,geeksendConsent:undefined})
  assert.equal(writes.at(-1)[0],'PUT')
  assert.equal(relays.length,1)
  fail=true
  const updated=await call('PUT',path+'/local',{...payload,smtpPassword:undefined})
  assert.equal(updated.geeksendStatus,'failed')
  assert.ok(!JSON.stringify(updated).includes('do-not-echo'))
  assert.equal(relays.length,2)
  assert.ok(!Object.hasOwn(relays[1],'password'))
  assert.ok(!JSON.stringify(imports).includes('secret'))
  assert.ok(!JSON.stringify(imports).includes('not-shared'))
  await assert.rejects(call('PUT',path+'/local',{...payload,email:'changed@example.test'}),{status:409})
})
