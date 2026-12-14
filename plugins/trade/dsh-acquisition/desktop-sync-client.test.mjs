import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createDesktopSync } from './desktop-sync-client.mjs'

test('营销发信和跟进时间按本机数据库写入时区同步，即刻达回执保留 UTC',async t=>{
  const home=mkdtempSync(join(tmpdir(),'queue-time-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  for(const service of ['acquisition','mail-center']){
    const directory=join(home,service,'service')
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'config.json'),JSON.stringify({team:'team',owner:'user',
      env:{DATABASE_URL:'mysql://127.0.0.1/'+service}}))
  }
  mkdirSync(join(home,'trade-admin'))
  writeFileSync(join(home,'trade-admin','desktop-session.json'),JSON.stringify({
    actor:{role:'member',id:'user'},token:'b'.repeat(64),expiresAt:Date.now()+60000,
  }))
  const address='buyer@example.test',writes=[],errors=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url.endsWith('/suppressions'))return Response.json({items:[]})
    assert.ok(url.endsWith('/records'))
    writes.push(JSON.parse(opts.body))
    return Response.json({opens:[]})
  })
  const localTime=new Date(2026,11,14,14,45,12)
  const utcTime=new Date('2026-12-14T14:45:12.000Z')
  function createPool({uri,timezone}){
    const stamp=timezone==='Z'?utcTime:localTime
    return {
      query:async()=>[[]],end:async()=>{},
      async execute(sql){
        if(uri.endsWith('/mail-center'))return [sql.includes('FROM outbound_email_logs') ? [{
          id:'mail',message_id:'two',recipient:address,sent_at:stamp,
        }] : []]
        if(sql.includes('FROM dsh_geeksend_sends'))return [[{
          request_id:'provider',recipients:[address],status:'sent',created_at:stamp,
        }]]
        if(sql.includes('FROM outbound_email_logs'))return [[{
          id:'local',message_id:'one',recipient:address,sent_at:stamp,
        }]]
        if(sql.includes('FROM marketing_enrollments'))return [[{
          id:'progress',email:address,last_sent_at:stamp,updated_at:stamp,
        }]]
        return [[]]
      },
    }
  }
  const sync=createDesktopSync({home,server:'https://example.invalid'},createPool,error=>errors.push(error))
  t.after(()=>sync.close())
  await sync.refresh()
  assert.deepEqual(errors,[])
  const sent=writes.flatMap(item=>item.sends)
  assert.equal(sent.find(s=>s.id==='mail').sentAt,localTime.toISOString())
  assert.equal(sent.find(s=>s.id==='local').sentAt,localTime.toISOString())
  assert.equal(sent.find(s=>s.requestId==='provider').sentAt,utcTime.toISOString())
  assert.equal(writes.flatMap(item=>item.progress)[0].lastSentAt,localTime.toISOString())
})
