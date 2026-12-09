import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectPublicReplies, outboundReplies, readMailCenterReplies, selectPublicReply } from './public-replies.mjs'
import { geeksendMessageId } from './geeksend-sending.mjs'

const time='2026-12-09T03:46:43.000Z'
const owner={id:'owner',teamId:'team',status:'active'}
const email='contact@example.test'
const customer={id:'customer',teamId:owner.teamId,poolStatus:'public',email}
const sent={id:'outbound',teamId:owner.teamId,ownerId:owner.id,entityId:customer.id,entityType:'customer',
  to:email,messageId:'sent@example.test',dispatchStatus:'sent',repliedAt:time}
const inbound={teamId:owner.teamId,ownerId:owner.id,messageId:sent.messageId,contactValue:email,
  eventType:'reply',direction:'inbound',occurredAt:time,requestId:'imap:reply@example.test',content:'Please send the brochure.'}
const fixture=(log,touchpoint)=>({users:[owner],customers:[customer],leads:[],websiteOpportunities:[],
  outboundEmailLogs:[log],prospectTouchpoints:[touchpoint]})

test('手动与任务的 SMTP 和 Geeksend 发信复用相同的公海回复判断',()=>{
  for(const source of ['mail-center','marketing']){
    for(const messageId of [sent.messageId,geeksendMessageId('test-send',email)]){
      const log={...sent,source,messageId}
      const entries=collectPublicReplies(fixture(log,{...inbound,messageId})).get(customer.id)
      assert.equal(entries.length,1)
      assert.equal(selectPublicReply(entries,()=>undefined).verdict,'needs_review')
      assert.equal(selectPublicReply(entries,()=> 'human').verdict,'human')
    }
  }
  assert.equal(outboundReplies({...sent,dispatchStatus:'pending'},[inbound]).length,0)
  assert.equal(outboundReplies(sent,[{...inbound,contactValue:'other@example.test'}])[0].content,'')
  assert.equal(outboundReplies({...sent,repliedAt:undefined},[{...inbound,eventType:'bounce'}]).length,0)
})

test('公海回复检查允许补处理已有回信，且已处理的旧回信不会再次认领',()=>{
  const unlinked={...sent,entityType:'unknown',entityId:''}
  const data=fixture(unlinked,inbound)
  assert.equal(collectPublicReplies(data).size,1)
  data.customers.push({...customer,id:'other'})
  assert.equal(collectPublicReplies(data).size,0)
  data.customers=[{...customer,releasedAt:'2026-12-09T04:00:00.000Z',releaseReason:'人工退回'}]
  assert.equal(collectPublicReplies(data).size,1)
  assert.equal(collectPublicReplies(data,[],()=>time).size,0)
})

test('邮件中心独立库的回信可归并，缺少摘要权限时保留待人工确认',async()=>{
  const row={team_id:sent.teamId,owner_id:sent.ownerId,entity_id:'remote-profile',entity_type:'customer',
    recipient:email,message_id:sent.messageId,replied_at:time,inbound_at:time}
  const data=fixture(sent,inbound)
  data.outboundEmailLogs=[]
  const full=await readMailCenterReplies({execute:async()=>[[{...row,inbound_id:'reply@example.test',inbound_excerpt:'Please send the brochure.'}]]},sent.teamId)
  assert.equal(collectPublicReplies(data,full).get(customer.id)[0].reply.content,'Please send the brochure.')
  const restricted=await readMailCenterReplies({execute:async sql=>{
    if(sql.includes('m.snippet'))throw Object.assign(new Error('Access denied'),{code:'ER_COLUMNACCESS_DENIED_ERROR'})
    return [[row]]
  }},sent.teamId)
  assert.equal(selectPublicReply(collectPublicReplies(data,restricted).get(customer.id),()=>undefined).verdict,'needs_review')
})
