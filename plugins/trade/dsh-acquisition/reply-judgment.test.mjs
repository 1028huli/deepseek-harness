import assert from 'node:assert/strict'
import {test} from 'node:test'
import {judgeReply,replyExcerpt,replyOutcome} from './reply-judgment.mjs'

test('已知 IMAP 自动回复保留公海归属，并保留后续跟进',async()=>{
  const result=await judgeReply({classification:'auto_unknown',requestId:'imap:auto123',content:'Out of office'},()=>{
    assert.fail('recognizable automatic reply does not require model')
  })
  assert.equal(result,'automatic')
  assert.deepEqual(replyOutcome(result),{status:'auto_reply',pause:false,claim:false,suppress:false})
})

test('简短的人类回复由 Skill 判断，去除引用内容',async()=>{
  const reply={subject:'Re: Catalog',content:'Thanks, please send the updated list.\n\n> old quoted email'}
  assert.equal(replyExcerpt(reply.content),'Thanks, please send the updated list.')
  const result=await judgeReply(reply,prompt=>{
    assert.match(prompt,/updated list/)
    assert.doesNotMatch(prompt,/old quoted email/)
    return {text:'{"verdict":"human"}'}
  })
  assert.deepEqual(replyOutcome(result),{status:'replied',pause:true,claim:true,suppress:false})
})

test('证据不足或模型失败时暂停，客户留原池',async()=>{
  assert.equal(await judgeReply({content:'> only quotation'},()=>assert.fail()),'needs_review')
  assert.equal(await judgeReply({content:'Thanks'},()=>{throw Error('model offline')}),'needs_review')
  assert.equal(await judgeReply({content:'Thanks'},()=>({text:'{"verdict":"invalid"}'})),'needs_review')
  assert.deepEqual(replyOutcome('needs_review'),{status:'reply_pending',pause:true,claim:false,suppress:false})
})
