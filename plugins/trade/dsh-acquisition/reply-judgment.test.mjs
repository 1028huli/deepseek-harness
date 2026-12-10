import assert from 'node:assert/strict'
import {test} from 'node:test'
import {judgeReply,replyEvidenceKey,replyExcerpt,replyOutcome} from './reply-judgment.mjs'

test('已知 IMAP 自动回复保留公海归属，并保留后续跟进',async()=>{
  const result=await judgeReply({classification:'auto_unknown',requestId:'imap:auto123',content:'Out of office'},()=>{
    assert.fail('recognizable automatic reply does not require model')
  })
  assert.equal(result,'automatic')
  assert.deepEqual(replyOutcome(result),{status:'auto_reply',pause:false,claim:false,suppress:false})
})

test('明确的简短人工请求无需启动 Runner，同时去除引用内容',async()=>{
  const reply={subject:'Re: Catalog',content:'Thanks, please send the updated list.\n\n> old quoted email'}
  assert.equal(replyExcerpt(reply.content),'Thanks, please send the updated list.')
  const result=await judgeReply(reply,()=>assert.fail('explicit human request does not require model'))
  assert.deepEqual(replyOutcome(result),{status:'replied',pause:true,claim:true,suppress:false})
})

test('引用里的自动回复和退订文字不会覆盖当前人工回复',async()=>{
  const reply={subject:'Re: Automatic reply',classification:'auto_unknown',requestId:'imap:legacy',
    content:'收到，谢谢\r\n\r\n-----Original Message-----\r\nThis is an automatic reply. Please unsubscribe.'}
  assert.equal(replyExcerpt(reply.content),'收到，谢谢')
  assert.equal(await judgeReply(reply,()=>assert.fail('old automatic subject was inherited')),'human')
})

test('无邮件头的明确系统收件确认可直接识别，普通礼貌句交给 Skill',async()=>{
  const system={subject:'Re: Order',content:'Your request has been received. Ticket #2849. Please do not reply.'}
  assert.equal(await judgeReply(system,()=>assert.fail('explicit machine receipt')),'automatic')
  const ambiguous={subject:'Re: Order',content:'Thank you for your email.\n\nFrom: old@example.test\nSent: yesterday\nOld text'}
  const result=await judgeReply(ambiguous,prompt=>{
    assert.match(prompt,/Thank you for your email/)
    assert.doesNotMatch(prompt,/old@example\.test/)
    return {text:'{"verdict":"needs_review"}'}
  })
  assert.equal(result,'needs_review')
})

test('Runner 暂时离线可重试，新正文可以触发重新识别',async()=>{
  const reply={subject:'Re: Order',content:'Thank you for your email'}
  await assert.rejects(judgeReply(reply,()=>{throw Error('runner offline')},{throwOnUnavailable:true}),/runner offline/)
  assert.notEqual(replyEvidenceKey(reply),replyEvidenceKey({...reply,content:'Please send a quote.'}))
})

test('证据不足或模型失败时暂停，客户留原池',async()=>{
  assert.equal(await judgeReply({content:'> only quotation'},()=>assert.fail()),'needs_review')
  assert.equal(await judgeReply({content:'Thanks'},()=>{throw Error('model offline')}),'needs_review')
  assert.equal(await judgeReply({content:'Thanks'},()=>({text:'{"verdict":"invalid"}'})),'needs_review')
  assert.deepEqual(replyOutcome('needs_review'),{status:'reply_pending',pause:true,claim:false,suppress:false})
})
