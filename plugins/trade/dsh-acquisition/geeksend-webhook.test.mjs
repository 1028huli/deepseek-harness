import assert from 'node:assert/strict'
import {test} from 'node:test'
import {geeksendWebhook,recordGeeksendEvent} from './geeksend-webhook.mjs'
import {geeksendMessageId} from './geeksend-sending.mjs'
import {geeksendTaskOpenId} from './geeksend-opens.mjs'

test('Geeksend 打开回调验证密钥、按发件任务与收件人关联，重复事件复用同一记录',async()=>{
  const owner={teamId:'team',id:'owner'}
  const email='contact@example.test'
  const path='/local-acquisition/webhooks/geeksend/opened'
  const secret='fixture_'+ 'A'.repeat(32)
  const opened={type:'opened',from_email:'sender@example.test',to_email:email,
    message_id:'<example@geeksend.test>',request_id:'29082317-1328-417a-9b91-95d7964446cc',flag:'request'}
  const writes=new Set()
  const events=new Map()
  let lookups=0
  const pool={async execute(sql,args){
    if(sql.startsWith('SELECT')){
      lookups++
      if(sql.endsWith('LIMIT 1')){
        assert.deepEqual(args.slice(0,2),[owner.teamId,owner.id])
        return [args[2]===email ? [{request_id:'request',context:{entityId:'customer:one'}}] : []]
      }
      const lookup=args[2]==='42'?'task_id':'request_id'
      assert.match(sql,new RegExp(` AND ${lookup}=\\?\\s`))
      assert.deepEqual(args.slice(0,2),[owner.teamId,owner.id])
      return [args[3]===email && ['42',opened.flag].includes(args[2]) ? [{request_id:'request',context:{entityId:'customer:one'}}] : []]
    }
    assert.match(sql,/ON DUPLICATE KEY UPDATE/)
    if(sql.includes('dsh_geeksend_events')){
      assert.deepEqual(args.slice(0,5),args[2] ? [owner.teamId,owner.id,geeksendMessageId('request',email),email,'customer:one'] : [owner.teamId,owner.id,'',email,''])
      events.set(args[6],[args[5],args[7],Boolean(args[2])])
      return
    }
    assert.deepEqual(args,[owner.teamId,owner.id,geeksendMessageId('request',email)])
    writes.add(JSON.stringify(args))
  }}
  const handler=geeksendWebhook({pool,owner,path,secret,ready:async()=>{},logError:assert.fail})
  const event={event_object:'campaign_email',event_action:'opened',data:{task_id:42,email}}
  async function deliver(payload,token=secret,method='POST'){
    const status={}
    const req={url:path+'/'+token,method,headers:{'content-type':'application/json'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(payload))}}
    const res={setHeader(){},writeHead(code){status.code=code;return this},end(){}}
    await handler(req,res)
    return status.code
  }
  assert.equal(await deliver(event,'invalid'),404)
  assert.equal(await deliver(undefined,'invalid','GET'),404)
  assert.equal(await deliver(undefined,secret,'GET'),200)
  assert.equal(await deliver(undefined,secret,'HEAD'),200)
  assert.equal(await deliver(undefined,secret,'DELETE'),405)
  assert.equal(await deliver({...event,event_action:'sent'}),204)
  assert.equal(await deliver({...opened,type:'sent'}),204)
  assert.equal(lookups,0)
  assert.equal(await deliver({...event,data:{task_id:42,email:'other@example.test'}}),422)
  assert.equal(await deliver({...event,data:{email}}),422)
  assert.equal(await deliver({...opened,to_email:'other@example.test'}),422)
  assert.equal(await deliver(opened),204)
  assert.equal(await deliver(opened),204)
  assert.equal(await deliver(event),204)
  assert.equal(await deliver(event),204)
  assert.equal(writes.size,1)

  const click={...opened,type:'clicked',url:'https://example.test/catalogue?a=1&b=2'}
  assert.equal(await deliver(click,'invalid'),404)
  assert.equal(await deliver(click),204)
  assert.equal(await deliver(click),204)
  assert.equal(await deliver({...click,url:'https://example.test/second'}),204)
  assert.equal(await deliver({...opened,type:'unsubscribed'}),204)
  assert.equal(await deliver({...opened,type:'complained',flag:'other'}),422)
  assert.equal(await deliver({...opened,type:'complained'}),204)
  assert.equal(await deliver({type:'clicked',to_email:email}),422)
  assert.equal(await deliver({type:'complained',to_email:'unknown@example.test'}),422)
  assert.equal(await deliver({type:'unsubscribed',to_email:email}),204)
  assert.deepEqual([...events.values()],[['click',click.url,true],['click','https://example.test/second',true],['unsubscribed','',true],['complained','',true],['unsubscribed','',false]])
})

test('公网回调只为远程发件的打开事件保留关联编号',async()=>{
  const owner={teamId:'team',id:'owner'}
  const email='contact@example.test'
  const calls=[]
  const pool={async execute(sql,args){
    if (sql.startsWith('SELECT')) return [[]]
    assert.match(sql,/INSERT INTO dsh_geeksend_opens/)
    calls.push(args)
    return [{}]
  }}
  const options={acceptRemoteOpens:true}
  const event={event_object:'campaign_email',event_action:'opened',data:{email,task_id:'42'}}
  await assert.rejects(recordGeeksendEvent(pool,owner,event),{status:422})
  await assert.rejects(recordGeeksendEvent(pool,owner,{...event,event_action:'clicked'},options),{status:422})
  await assert.rejects(recordGeeksendEvent(pool,owner,{...event,data:{email}},options),{status:422})
  await recordGeeksendEvent(pool,owner,event,options)
  await recordGeeksendEvent(pool,owner,{...event,data:{email,flag:'an-external-request'}},options)
  assert.deepEqual(calls,[
    ['team','owner',geeksendTaskOpenId('42',email)],
    ['team','owner',geeksendMessageId('an-external-request',email)],
  ])
})

test('回复回调只给匹配的原发件写入首次回复时间',async()=>{
  const recipient='contact@example.test'
  const sender='sender@example.test'
  const owner={teamId:'team',id:'owner'}
  const calls=[]
  let recipients=[recipient]
  const pool={async execute(sql,args){
    calls.push([sql,args])
    if(sql.startsWith('SELECT'))return [[{request_id:'request',source:'mail-center',recipients}]]
    return [{affectedRows:1}]
  }}
  const event={event_action:'replied',data:{task_id:'42',from_email:recipient,to_email:sender}}
  await recordGeeksendEvent(pool,owner,event)
  assert.deepEqual(calls[0][1],['team','owner','42',JSON.stringify([sender,recipient])])
  assert.match(calls[1][0],/UPDATE mail_center\.outbound_email_logs SET replied_at=COALESCE/)
  assert.deepEqual(calls[1][1],['team','owner',geeksendMessageId('request',recipient),recipient])
  recipients=[recipient,sender]
  await assert.rejects(recordGeeksendEvent(pool,owner,event),{status:422})
  await assert.rejects(recordGeeksendEvent(pool,owner,{...event,data:{from_email:recipient}}),{status:422})
  assert.equal(calls.length,3)
})
