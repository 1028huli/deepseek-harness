import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeDesktopFile } from '../dsh-acquisition/desktop-settings.mjs'
import { companyMailStatistics } from './company-statistics.mjs'

async function fixture(t,request,local=()=>assert.fail('unexpected local read')) {
  const home=await mkdtemp(join(tmpdir(),'company-statistics-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  await mkdir(join(home,'trade-admin'))
  const token='a'.repeat(64)
  writeDesktopFile(home,'desktop-session.json',{token,expiresAt:Date.now()+60000})
  const server='https://company.example.test'
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(init.method,'GET')
    assert.equal(init.body,undefined)
    assert.equal(init.headers.cookie,'trade_admin_session='+token)
    const prefix=server+'/trade-admin/api/desktop-sync/statistics/'
    assert.ok(url.startsWith(prefix))
    return request(url.slice(prefix.length))
  })
  const route=companyMailStatistics({home,server},{json:local},(_res,data)=>data)
  return (path,method='GET')=>{
    const url=new URL(path,'http://localhost')
    return route({method},null,url,url.pathname)
  }
}

test('only report filters reach the cloud and sending, content and credentials stay local',async t=>{
  const calls=[]
  const route=await fixture(t,path=>{
    calls.push(path)
    return Response.json({totals:{sent:205}})
  })
  const data=await route('/api/development-email/reply-stats?days=90&body=private&owner=someone')
  assert.equal(data.totals.sent,205)
  await route('/api/outreach-journey?entityType=customer&entityId=one&scope=team')
  for (const path of ['/api/outreach-journey/send','/api/mail-center/geeksend/send','/api/outreach-plans']) {
    assert.equal(await route(path,'POST'),false)
  }
  for (const path of ['/api/outreach-journey/draft','/api/mail-center/messages/one','/api/mail-center/local-drafts']) {
    assert.equal(await route(path),false)
  }
  assert.deepEqual(calls,['reply-stats?days=90','profile?entityType=customer&entityId=one&scope=team'])
})

test('progress comes from the API, with controls and unsynced work kept on the original machine',async t=>{
  const progress={total:8,sentSteps:6,pendingSteps:2}
  const runs=['remote','local'].map(id=>({id,progress,engagement:{sent:6}}))
  const route=await fixture(t,()=>Response.json({runs,summary:{sent:12}}),async()=>({
    status:200,data:{batches:[{id:'local',items:[{body:'private'}],counts:{total:1}},{id:'waiting'}]},
  }))
  const {batches:[local,waiting,remote],summary}=await route('/api/prospect-outreach-batches')
  assert.equal(summary.sent,12)
  assert.equal(local.items[0].body,'private')
  assert.equal(local.counts.total,8)
  assert.equal(waiting.awaitingSync,true)
  assert.equal(remote.cloudOnly,true)
  assert.deepEqual(remote.items,[])
  assert.deepEqual(remote.cloudProgress,progress)
})

test('permission errors and outages do not fall back to local totals',async t=>{
  let denied=true
  const route=await fixture(t,()=>{
    if (denied) return Response.json({message:'denied'},{status:403})
    throw new TypeError('offline')
  })
  await assert.rejects(route('/api/outbound-emails'),{status:403})
  denied=false
  await assert.rejects(route('/api/outbound-emails'),{status:503})
})
