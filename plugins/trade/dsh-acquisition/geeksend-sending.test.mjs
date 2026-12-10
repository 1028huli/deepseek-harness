import assert from 'node:assert/strict'
import {test} from 'node:test'
import {geeksendClient} from './email-verification.mjs'
import {configureGeeksendSending,geeksendMessageId,geeksendReceipt,preferredGeeksendAccount,sendingOutcome} from './geeksend-sending.mjs'
import {formatMarketingEmail,MARKETING_OPT_OUT} from './marketing-email-format.mjs'

test('自动化优先使用绑定的指定邮箱，缺省时使用首个可用 Geeksend 账号',()=>{
  const unavailable={email:'a@example.test',status:'binding'}
  const first={email:'b@example.test',status:'ready'}
  const preferred={email:'c@example.test',status:'ready'}
  const accounts=[unavailable,first,preferred]
  assert.equal(preferredGeeksendAccount(accounts,['a@example.test',' C@EXAMPLE.TEST ']),preferred)
  assert.equal(preferredGeeksendAccount(accounts,['b@example.test','c@example.test']),first)
  assert.equal(preferredGeeksendAccount(accounts),first)
  assert.equal(preferredGeeksendAccount([unavailable]),null)
})

test('Geeksend 绑定、自有邮箱查询和发件结果接口使用独立编号',async()=>{
  const requests=[]
  const client=geeksendClient({clientId:'fixture',clientSecret:'fixture-secret'},async(url,request)=>{
    const path=new URL(url).pathname
    requests.push({path,body:request.body})
    switch(path){
      case '/oauth/access_token':return Response.json({data:{access_token:'fixture-token',expire_in:1200}})
      case '/mailbox/query':return Response.json({success:true,list:[]})
      case '/mailbox/create':return Response.json({success:true,id:7})
      case '/send/email':return Response.json({success:true,results:{task_id:11,request_id:'provider-request'}})
      case '/send/result':return Response.json({success:true,results:{task_id:11,data:{'recipient@example.test':'success'}}})
    }
    assert.fail('unexpected endpoint: '+path)
  })
  assert.deepEqual(await client.mailboxes('owner@example.test'),{success:true,list:[]})
  const binding=await client.bindMailbox({smtp_email:'owner@example.test',smtp_secure:'ssl'})
  const attempt=await client.sendMail({
    emails:['recipient@example.test','other@example.test'],sender:'owner@example.test',subject:'A test',content:'Test only'
  })
  const result=await client.sendResult(attempt.results.task_id)
  assert.equal(binding.id,7)
  assert.equal(result.results.task_id,11)
  assert.deepEqual(requests[3].body.getAll('emails'),['recipient@example.test','other@example.test'])
  assert.equal(requests[4].body.get('task_id'),'11')
})

test('未发送、发送中和缺失条目不能提前确认发送成功',()=>{
  const recipients=['a@example.test','b@example.test']
  for(const pending of ['unsend','sending',undefined]){
    assert.equal(sendingOutcome(recipients,{'a@example.test':'success','b@example.test':pending}).status,'sending')
  }
  assert.equal(sendingOutcome(recipients,{'A@example.test':'success','b@example.test':'failed'}).status,'partial')
  assert.equal(sendingOutcome(recipients,{'a@example.test':'failed','b@example.test':'failed'}).status,'failed')
  assert.equal(sendingOutcome(recipients,{'a@example.test':'success','b@example.test':'success'}).status,'sent')
  assert.notEqual(geeksendMessageId('request','a@example.test'),geeksendMessageId('request','b@example.test'))
})

test('营销邮件按 HTML 段落提交 Geeksend，邮件中心保留原有正文',async()=>{
  const submissions=[]
  const stops=new Map()
  const client=geeksendClient({clientId:'fixture',clientSecret:'fixture-secret'},async(url,request)=>{
    const path=new URL(url).pathname
    if(path==='/oauth/access_token')return Response.json({data:{access_token:'fixture-token',expire_in:1200}})
    assert.equal(path,'/send/email')
    submissions.push(request.body)
    return Response.json({success:true,results:{task_id:11}})
  })
  const pool={
    async query(){},
    async execute(sql,args){
      if(sql.startsWith('INSERT IGNORE INTO dsh_geeksend_sends'))return [{affectedRows:1}]
      if(sql.startsWith('SELECT event_type FROM dsh_geeksend_events'))return [[...(stops.has(args[1])?[{event_type:stops.get(args[1])}]:[])]]
      if(sql.startsWith('DELETE FROM dsh_geeksend_sends'))return [{affectedRows:1}]
      if(sql.includes("SET status='sending',task_id=?"))return [{affectedRows:1}]
      if(sql.startsWith('SELECT * FROM dsh_geeksend_sends'))return [[{status:'sending'}]]
      assert.fail('Unexpected SQL: '+sql)
    }
  }
  const gateway=await configureGeeksendSending(pool,client)
  const owner={teamId:'team',id:'user'}
  const message={sender:{id:'sender',email:'owner@example.test'},recipients:['recipient@example.test'],subject:'A test'}
  const body=['Dear Amdad,','Could we discuss **<sample> & pricing**? https://example.test/catalog?a=1&b=2.','Best regards,\r\nJane',MARKETING_OPT_OUT].join('\r\n\r\n')
  const marketing=await gateway.submit(owner,{...message,source:'marketing',requestId:'marketing',body})
  const manualBody='<p>A manual message</p>'
  await gateway.submit(owner,{...message,source:'mail-center',requestId:'manual',body:manualBody})

  assert.equal(marketing.status,'sending')
  const html=submissions[0].get('content')
  assert.equal(html.match(/<p /g).length,2)
  assert.match(html,/^<table role="presentation"/)
  assert.match(html,/>Dear Amdad,<\/p><p /)
  assert.match(html,/>Could we discuss <strong[^>]*>&lt;sample&gt; &amp; pricing<\/strong>\? <a href="https:\/\/example.test\/catalog\?a=1&amp;b=2"[^>]*>[^<]+<\/a>\.<\/p>/)
  assert.match(html,/<\/p><\/td><\/tr><tr><td[^>]*>Best regards,<br>Jane<\/td><\/tr>/)
  assert.match(html,/<tr><td[^>]*border-top:1px[^>]*>If you prefer not to receive further emails, reply with &quot;unsubscribe&quot;\.<\/td><\/tr><\/tbody><\/table>$/)
  assert.equal(submissions[0].get('is_trace_open'),'1')
  assert.equal(submissions[0].get('is_trace_link'),'1')
  assert.equal(submissions[1].get('content'),manualBody)
  for(const status of ['unsubscribed','complained']){
    stops.set(message.recipients[0],status)
    await assert.rejects(gateway.submit(owner,{...message,source:'marketing',requestId:status,body}),{status:409,stopReason:status})
  }
  assert.equal(submissions.length,2)
})

test('历史草稿保留换行和签名，未标注时突出一个简短问题',()=>{
  const draft=['Hello Jane,','Please review the example.','Would Tuesday suit you?','Best,','Alex','Export sales',MARKETING_OPT_OUT,MARKETING_OPT_OUT].join('\n\n')
  const html=formatMarketingEmail(draft)
  assert.match(html,/<strong[^>]*>Would Tuesday suit you\?<\/strong>/)
  assert.match(html,/<td[^>]*>Best,<br>Alex<br>Export sales<\/td>/)
  assert.equal(html.match(/If you prefer/g).length,1)
  assert.match(formatMarketingEmail('Code <script> & a link https://example.test/sku/**A-1**'),/&lt;script&gt; &amp; a link <a href="https:\/\/example.test\/sku\/\*\*A-1\*\*"/)
})

test('查询接口只公开必要回执字段，只有存在任务编号的未决发件可再查询',()=>{
  const row={request_id:'local-request',task_id:'45',provider_request_id:'opaque',payload_hash:'private',
    context:{round:2,entityId:'internal'},status:'uncertain'}
  const view=geeksendReceipt(row)
  assert.equal(view.taskId,'45')
  assert.equal(view.round,2)
  assert.equal(view.canRefresh,true)
  assert.equal('context' in view,false)
  assert.equal('payload_hash' in view,false)
  assert.equal(geeksendReceipt({...row,task_id:null}).canRefresh,false)
  assert.equal(geeksendReceipt({...row,status:'sent'}).canRefresh,false)
})
