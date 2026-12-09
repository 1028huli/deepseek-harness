import assert from 'node:assert/strict'
import {test} from 'node:test'
import {geeksendClient} from './email-verification.mjs'
import {configureGeeksendSending,geeksendMessageId,geeksendReceipt,preferredGeeksendAccount,sendingOutcome} from './geeksend-sending.mjs'
import {MARKETING_OPT_OUT} from './marketing-email-format.mjs'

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
  const client=geeksendClient({clientId:'fixture',clientSecret:'fixture-secret'},async(url,request)=>{
    const path=new URL(url).pathname
    if(path==='/oauth/access_token')return Response.json({data:{access_token:'fixture-token',expire_in:1200}})
    assert.equal(path,'/send/email')
    submissions.push(request.body)
    return Response.json({success:true,results:{task_id:11}})
  })
  const pool={
    async query(){},
    async execute(sql){
      if(sql.startsWith('INSERT IGNORE INTO dsh_geeksend_sends'))return [{affectedRows:1}]
      if(sql.includes("SET status='sending',task_id=?"))return [{affectedRows:1}]
      if(sql.startsWith('SELECT * FROM dsh_geeksend_sends'))return [[{status:'sending'}]]
      assert.fail('Unexpected SQL: '+sql)
    }
  }
  const gateway=await configureGeeksendSending(pool,client)
  const owner={teamId:'team',id:'user'}
  const message={sender:{id:'sender',email:'owner@example.test'},recipients:['recipient@example.test'],subject:'A test'}
  const body=['Dear Amdad,','Could we discuss <sample> & pricing?','Best regards,\r\nJane',MARKETING_OPT_OUT].join('\r\n\r\n')
  const marketing=await gateway.submit(owner,{...message,source:'marketing',requestId:'marketing',body})
  const manualBody='<p>A manual message</p>'
  await gateway.submit(owner,{...message,source:'mail-center',requestId:'manual',body:manualBody})

  assert.equal(marketing.status,'sending')
  const html=submissions[0].get('content')
  assert.equal(html.match(/<p /g).length,4)
  assert.match(html,/>Dear Amdad,<\/p><p /)
  assert.match(html,/>Could we discuss &lt;sample&gt; &amp; pricing\?<\/p>/)
  assert.match(html,/>Best regards,<br>Jane<\/p>/)
  assert.match(html,/font-size:12px;[^>]*>If you prefer not to receive further emails, reply with &quot;unsubscribe&quot;\.<\/p><\/div>$/)
  assert.equal(submissions[0].get('is_trace_open'),'1')
  assert.equal(submissions[1].get('content'),manualBody)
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
