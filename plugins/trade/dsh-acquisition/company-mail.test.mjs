import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { companyMailRoute,companyReceipts,companyDetail } from './company-mail.mjs'
import { workbenchPermission } from './company-workbench.mjs'
import { replyIntent } from './reply-judgment.mjs'

function client(t,respond){
  const home=mkdtempSync(join(tmpdir(),'company-mail-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'trade-admin'))
  const session=join(home,'trade-admin/desktop-session.json')
  writeFileSync(session,JSON.stringify({actor:{role:'member',id:'employee'},token:'a'.repeat(64),expiresAt:Date.now()+60000}))
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.method,'GET')
    assert.equal(opts.body,undefined)
    const prefix='https://example.invalid/trade-admin/api/desktop-sync/'
    assert.ok(url.startsWith(prefix))
    return respond(url.slice(prefix.length),session)
  })
  return {home,server:'https://example.invalid'}
}

test('企业绑定与投递状态只读公司接口，刷新不重新提交',async t=>{
  const to='contact@example.test',id='msg@example.test'
  const settings=client(t,path=>{
    if(path==='inbox/bindings')return Response.json({accounts:[{key:'binding',email:to,smtpPassword:'private'}]})
    if(path==='state')return Response.json({sends:[{messageId:id,recipient:to,status:'pending'}]})
    if(path==='statistics/logs?limit=100')return Response.json({logs:[{messageId:'other',to}]})
    if(path==='statistics/detail?messageId=older')return Response.json({log:{messageId:'older',to},touchpoints:[{eventType:'click'}]})
    assert.fail(path)
  })
  const account=await companyMailRoute(settings,'GET','/accounts')
  assert.equal(account.enterprise,true)
  assert.equal(account.accounts[0].email,to)
  assert.ok(!JSON.stringify(account).includes('private'))
  await assert.rejects(companyMailRoute(settings,'POST','/accounts'),{status:409})
  const {send}=await companyMailRoute(settings,'POST','/results/'+encodeURIComponent(id)+'/refresh')
  assert.equal(send.status,'submitting')
  const older=await companyReceipts(settings,{messages:['older']})
  assert.deepEqual(older.map(r=>r.id),['older'])
  assert.equal((await companyDetail(settings,'older')).touchpoints[0].eventType,'click')
  assert.deepEqual(await companyReceipts(settings,{messages:['older'],recentOnly:true}),[])
  await assert.rejects(companyMailRoute(settings,'GET','/results/another'),{status:404})
})

test('公司会话变化和接口不可用均返回错误',async t=>{
  let offline=true
  const settings=client(t,(_path,session)=>{
    if(offline)return Response.json({message:'unavailable'},{status:503})
    rmSync(session)
    return Response.json({accounts:[]})
  })
  await assert.rejects(companyMailRoute(settings,'GET','/results'),{status:503})
  offline=false
  await assert.rejects(companyMailRoute(settings,'GET','/accounts'),{status:401})
})

test('获客查询、发起任务和公海回复分别校验权限，不允许客户端配置执行器',()=>{
  assert.equal(workbenchPermission('GET','ai-engine/acquire-history'),'prospect.read')
  assert.equal(workbenchPermission('GET','ai-engine/jobs/search_1'),'prospect.read')
  assert.equal(workbenchPermission('POST','ai-engine/acquire'),'prospect.execute')
  assert.equal(workbenchPermission('GET','customers/reply-reviews'),'customer.read')
  assert.equal(workbenchPermission('POST','customers/c1/reply-review'),'customer.pool.claim')
  assert.equal(workbenchPermission('POST','ai-engine/settings'),undefined)
  assert.equal(workbenchPermission('GET','ai-engine/jobs/../settings'),undefined)
})

test('公司模型的回信意向使用固定分类，不包含原始内容',()=>{
  assert.match(replyIntent('Please send a quote for PRIVATE_ITEM'),/报价/)
  assert.equal(replyIntent('Please send a quote for PRIVATE_ITEM'),replyIntent('请提供报价'))
  assert.doesNotMatch(replyIntent('PRIVATE_MESSAGE'),/PRIVATE_MESSAGE/)
})
