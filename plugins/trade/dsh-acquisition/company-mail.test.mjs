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

test('统一视图只批量读取一次确认投递报告，消息相同的不同收件人各自保留行为信号',async t=>{
  const paths=[]
  const settings=client(t,path=>{
    paths.push(path)
    return Response.json({logs:[
      {messageId:'shared',to:'first@example.test',subject:'First',firstOpenedAt:'seen',lastClickedAt:'click',openCount:3,clickCount:1,repliedAt:'reply',entityName:'Company'},
      {messageId:'shared',to:'second@example.test',subject:'Second',stopReason:'unsubscribed',bouncedAt:'bounce',complainedAt:'complaint'},
      {messageId:'outside',to:'other@example.test',subject:'Hidden'},
    ]})
  })
  const rows=await companyReceipts(settings,{targets:[{messageId:'shared',to:'first@example.test'},{messageId:'shared',to:'second@example.test'},{messageId:'older',to:'no@example.test'}]})
  assert.deepEqual(paths,['statistics/logs?limit=1000'])
  assert.deepEqual(rows.map(r=>[r.id,r.subject,r.recipients[0]]),[
    ['shared','First','first@example.test'],['shared','Second','second@example.test']])
  assert.equal(rows[0].company,'Company')
  assert.equal(rows[0].openedAt,'seen')
  assert.equal(rows[0].clickedAt,'click')
  assert.equal(rows[0].repliedAt,'reply')
  assert.equal(rows[0].openCount,3)
  assert.equal(rows[1].stopReason,'unsubscribed')
  assert.equal(rows[1].unsubscribedAt,undefined)
  assert.equal(rows[1].complainedAt,'complaint')
  assert.equal(rows[1].bouncedAt,'bounce')
})

test('同编号不同地址可跨页匹配，找到本机邮件后不继续请求',async t=>{
  const log={messageId:'id',to:'me@example.test',sentAt:'2026-12-14T06:45:12.004Z'}
  const calls=[]
  const settings=client(t,path=>{
    calls.push(path)
    if(path==='statistics/logs?limit=1000')return Response.json({logs:[{...log,to:'other@example.test'}],nextOffset:1,total:3})
    assert.equal(path,'statistics/logs?limit=1000&offset=1')
    return Response.json({logs:[log],nextOffset:2,total:3})
  })
  const result=await companyReceipts(settings,{targets:[log]})
  assert.equal(calls.length,2)
  assert.equal(result.length,1)
  assert.deepEqual(result[0].recipients,[log.to])
})

test('分页位置未前进时中止回执读取',async t=>{
  const settings=client(t,()=>Response.json({logs:[{messageId:'unrelated',to:'other@example.test'}],nextOffset:0,total:2}))
  await assert.rejects(companyReceipts(settings,{targets:[{messageId:'wanted',to:'buyer@example.test'}]}),{status:502})
})
