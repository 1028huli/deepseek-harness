import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { signGeneratedEmail } from './marketing-email-format.mjs'
import { draftMatchesRound, marketingDrafts } from './marketing-drafts.mjs'

test('首封默认待审阅，批量操作原子校验并在重启后保留已审内容', t => {
  const home = mkdtempSync(join(tmpdir(),'dsh-marketing-drafts-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const drafts=marketingDrafts(home)
  assert.equal(drafts.getSkill('team','first').revision,0)
  const skill=drafts.saveSkill('team',{kind:'first',name:'opening.md',text:'Write clearly',revision:0})
  assert.throws(() => drafts.saveSkill('team',{kind:'first',name:'old.md',text:'Stale',revision:0}),{status:409})
  assert.equal(drafts.getSkill('team','silent').revision,0)
  assert.equal(drafts.getSkill('another-team','first').revision,0)
  const entry={id:'enrollment',email:'contact@example.test'}
  const first=drafts.put(entry,skill,{subject:'Draft',body:'Hello'})
  assert.equal(first.status,'draft')
  assert.throws(() => drafts.edit([{id:entry.id,revision:1},{id:'missing',revision:1}],'queue'),{status:409})
  assert.equal(drafts.get(entry.id).status,'draft')
  drafts.edit([{id:entry.id,revision:1,subject:'Reviewed',body:'Approved text'}],'save')
  drafts.edit([{id:entry.id,revision:2}],'queue')
  const reopened=marketingDrafts(home).get(entry.id)
  assert.equal(reopened.revision,3)
  assert.equal(reopened.status,'queued')
  assert.equal(reopened.subject,'Reviewed')
  assert.equal(reopened.body,'Approved text')
  assert.equal(reopened.skillRevision,1)
  assert.throws(() => drafts.edit([{id:entry.id,revision:3}],'queue'),{status:409})
})

test('重写失败后旧稿恢复，已保存 Skill 变更不影响重写快照', t => {
  const home = mkdtempSync(join(tmpdir(),'dsh-marketing-rewrite-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const drafts=marketingDrafts(home)
  const skill=drafts.saveSkill('team',{kind:'first',name:'opening.md',text:'Original',revision:0})
  const entry={id:'enrollment',email:'contact@example.test'}
  const draft=drafts.put(entry,skill,{subject:'Old subject',body:'Old body'})
  drafts.edit([{id:entry.id,revision:draft.revision}],'rewrite',skill)
  drafts.saveSkill('team',{kind:'first',name:'new.md',text:'New',revision:1})
  assert.equal(marketingDrafts(home).get(entry.id).rewriteSkill.text,'Original')
  drafts.restore(entry.id)
  assert.equal(drafts.get(entry.id).status,'draft')
  assert.equal(drafts.get(entry.id).body,'Old body')
  assert.equal(drafts.get(entry.id).rewriteSkill,undefined)
})

test('邮箱待审阅草稿仅授权当前地址和轮次，跳过后保留正文', t => {
  const home = mkdtempSync(join(tmpdir(),'dsh-marketing-review-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const drafts = marketingDrafts(home)
  const skill = drafts.getSkill('team','silent')
  const entry = {id:'enrollment',email:'contact@example.test',touchCount:1}
  const content = {subject:'Follow-up',body:'Follow-up draft'}
  const draft = drafts.put(entry,skill,content,'draft',{requiresAddressReview:true})
  assert.equal(draft.round,2)
  assert.equal(draftMatchesRound(draft,entry),true)
  assert.equal(draftMatchesRound(draft,{...entry,email:'new@example.test'}),false)
  assert.equal(draftMatchesRound(draft,{...entry,touchCount:2}),false)
  const version = {id:entry.id,revision:draft.revision}
  drafts.edit([version],'skip')
  const reopened = marketingDrafts(home).get(entry.id)
  assert.equal(reopened.status,'skipped')
  assert.equal(reopened.body,content.body)
  assert.throws(() => drafts.edit([version],'queue'),{status:409})
  const ordinaryDraft = drafts.put(entry,skill,content)
  assert.throws(() => drafts.edit([{id:entry.id,revision:ordinaryDraft.revision}],'skip'),{status:409})
})

test('撤回自动入队的首封后保留原文，人工确认后不再受自动开关影响',t=>{
  const home=mkdtempSync(join(tmpdir(),'outbox-review-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const drafts=marketingDrafts(home)
  const entry={id:'contact',email:'contact@example.test'}
  drafts.put(entry,drafts.getSkill('team','first'),{subject:'Hello',body:'Body'},'queued',{automatic:true})
  assert.equal(drafts.get(entry.id).automatic,true)
  drafts.restore(entry.id)
  assert.equal(drafts.get(entry.id).status,'draft')
  drafts.edit([{id:entry.id,revision:2}],'queue')
  const queued=marketingDrafts(home).get(entry.id)
  assert.equal(queued.automatic,undefined)
  assert.equal(queued.body,'Body')
})

test('发信配置按账号保存，独立于技能和已审草稿，拒绝过期版本和多行发件人', t => {
  const home=mkdtempSync(join(tmpdir(),'dsh-profile-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const drafts=marketingDrafts(home)
  const skill=drafts.saveSkill('team',{kind:'first',name:'first.md',text:'Be concise.',revision:0})
  drafts.put({id:'one',email:'buyer@example.test'},skill,{subject:'Hello',body:'Reviewed'},'queued')
  const input={englishName:' Alice Li ',companyName:'Acme',intro:'We make\npackaging.',revision:0}
  const saved=drafts.saveSenderProfile('alice',input)
  assert.deepEqual(saved,{englishName:'Alice Li',companyName:'Acme',intro:'We make packaging.',revision:1})
  assert.throws(()=>drafts.saveSenderProfile('alice',input),{status:409})
  for(const invalid of [{englishName:'A\r\nB'},{englishName:'"X" <x@example.test>'},{companyName:'X\nY'},{intro:'A'.repeat(301)}]){
    assert.throws(()=>drafts.saveSenderProfile('alice',{...saved,...invalid}),{status:400})
  }
  const reopened=marketingDrafts(home)
  assert.deepEqual(reopened.getSenderProfile('alice'),saved)
  assert.equal(reopened.getSenderProfile('other').englishName,'')
  assert.deepEqual(reopened.getSkill('team','first'),skill)
  assert.equal(reopened.get('one').body,'Reviewed')
  const signed='Hello\n\nBest regards,\nAlice Li\nAcme'
  assert.equal(signGeneratedEmail('Hello',saved),signed)
  assert.equal(signGeneratedEmail('Hello\n\nRegards,\n超级管理员',saved),signed)
  assert.equal(signGeneratedEmail(signed,saved),signed)
  assert.equal(signGeneratedEmail('Hello',reopened.getSenderProfile('other')),'Hello')
})
