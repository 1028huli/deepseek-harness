import assert from 'node:assert/strict'
import {test} from 'node:test'
import {geeksendOpenWebhook} from './geeksend-webhook.mjs'
import {geeksendMessageId} from './geeksend-sending.mjs'

test('Geeksend 打开回调验证密钥、按发件任务与收件人关联，重复事件复用同一记录',async()=>{
  const owner={teamId:'team',id:'owner'}
  const email='contact@example.test'
  const path='/local-acquisition/webhooks/geeksend/opened'
  const secret='fixture_'+ 'A'.repeat(32)
  const writes=new Set()
  let lookups=0
  const pool={async execute(sql,args){
    if(sql.startsWith('SELECT')){
      lookups++
      assert.match(sql,/task_id=\?\s/)
      return [[args[0]===owner.teamId && args[1]===owner.id && args[2]==='42' && args[3]===email ? {request_id:'request'} : null].filter(Boolean)]
    }
    assert.match(sql,/ON DUPLICATE KEY UPDATE/)
    assert.deepEqual(args,[owner.teamId,owner.id,geeksendMessageId('request',email)])
    writes.add(JSON.stringify(args))
  }}
  const handler=geeksendOpenWebhook({pool,owner,path,secret,ready:async()=>{},logError:assert.fail})
  const event={event_object:'campaign_email',event_action:'opened',data:{task_id:42,email}}
  async function deliver(payload,token=secret){
    const status={}
    const req={url:path+'/'+token,method:'POST',headers:{'content-type':'application/json'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(payload))}}
    const res={setHeader(){},writeHead(code){status.code=code;return this},end(){}}
    await handler(req,res)
    return status.code
  }
  assert.equal(await deliver(event,'invalid'),404)
  assert.equal(await deliver({...event,event_action:'sent'}),204)
  assert.equal(lookups,0)
  assert.equal(await deliver({...event,data:{task_id:42,email:'other@example.test'}}),422)
  assert.equal(await deliver({...event,data:{email}}),422)
  assert.equal(await deliver(event),204)
  assert.equal(await deliver(event),204)
  assert.equal(writes.size,1)
})
