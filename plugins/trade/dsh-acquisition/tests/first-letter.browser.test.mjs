import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const login = process.env.DSH_FIRST_LETTER_TEST_WEB
const require = createRequire(new URL('../../../../apps/web/package.json',import.meta.url))

test('first-contact settings expose the automatic switch and both writing skill sources',{skip:!login},async t=>{
  const {chromium}=require('playwright')
  const browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_CHROME})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:'zh-CN'})
  await page.goto(login)
  await page.route('**/local-acquisition/first-letter-settings',route=>route.fulfill({json:{
    automatic:false,mode:'default',name:'',text:'',revision:0,
  }}))
  await page.goto(new URL('/local-acquisition/panel.html',login).href)
  await page.evaluate(async()=>{
    const panel=document.createElement('section')
    panel.style.cssText='height:100dvh;display:flex'
    document.body.replaceChildren(panel)
    await (await import('/local-acquisition/mount.js')).mount(panel,'customers')
  })
  await page.locator('#letterConfig').click()
  const settings=page.locator('#letterSettings')
  await settings.waitFor()
  const state=await settings.ariaSnapshot()
  assert.equal(state.trim(),(await readFile(new URL('expected/first-letter-settings.txt',import.meta.url),'utf8')).trim())
  await page.locator('#letterSkillMode').selectOption('imported')
  await page.locator('#letterSkillFile').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('# Write in Spanish')})
  await page.getByText('SKILL.md',{exact:true}).waitFor()
  assert.equal(await page.locator('#letterSkillText').inputValue(),'# Write in Spanish')
})

test('sending policy shows the weekday defaults and uploads separate instructions inside the plugin panel',{skip:!login},async t=>{
  const {chromium}=require('playwright')
  const browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_CHROME})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:710}})
  const {defaultPolicy}=await import('../sending-policy.mjs')
  let saved=defaultPolicy()
  await page.goto(login)
  await page.route('**/local-acquisition/sending-policy',async route=>{
    if(route.request().method()==='POST')saved=route.request().postDataJSON()
    await route.fulfill({json:saved})
  })
  await page.goto(new URL('/local-acquisition/panel.html',login).href)
  await page.evaluate(async()=>{
    const panel=document.createElement('section')
    panel.style.cssText='height:100dvh;display:flex'
    document.body.replaceChildren(panel)
    await (await import('/local-acquisition/mount.js')).mount(panel,'customers')
  })
  await page.locator('#sendingPolicy').click()
  const dialog=page.locator('#policyDialog')
  await dialog.waitFor()
  assert.equal((await dialog.ariaSnapshot()).trim(),(await readFile(new URL('expected/sending-policy.txt',import.meta.url),'utf8')).trim())
  for(const kind of ['reply','silent']){
    await page.locator('#'+kind+'Mode').selectOption('imported')
    await page.locator('#'+kind+'File').setInputFiles({name:kind+'.md',mimeType:'text/markdown',buffer:Buffer.from('Style for '+kind)})
    await page.getByText(kind+'.md',{exact:true}).waitFor()
  }
  await page.locator('#policySave').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(saved.replySkill.text,'Style for reply')
  assert.equal(saved.silentSkill.text,'Style for silent')
})

test('reviewing customer background preserves the draft and follows the selected letter',{skip:!login},async t=>{
  const {chromium}=require('playwright')
  const browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_CHROME})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1100,height:760}})
  const makeRow=(id,company)=>({id,company,candidate:true,candidateOwner:'owner',stage:'collected',people:[],emails:[id+'@example.test'],
    letter:{id:'letter-'+id,candidate_id:id,status:'draft',revision:1,subject:'Hello '+company,body:'Original body',recipient:id+'@example.test'}})
  const alpha={...makeRow('a','Alpha'),business:'礼品经销',description:'提供品牌定制服务',country:'英国',website:'https://alpha.example.test',people:[{kind:'person',name:'Robin',title:'采购'}]}
  const beta=makeRow('b','Beta')
  let permit,received,reads=0,saved
  const release=new Promise(resolve=>{permit=resolve}),started=new Promise(resolve=>{received=resolve})
  await page.goto(login)
  await page.route('**/local-acquisition/customers',r=>r.fulfill({json:{owner:'owner',rows:[alpha,beta],jobIssue:''}}))
  await page.route('**/acquisition-contact-names',r=>r.fulfill({json:{names:{}}}))
  await page.route('**/prospect-list/a/background-research',async r=>{
    reads++;received()
    if(reads===1)await release
    await r.fulfill({json:{completedAt:'2026-12-01',research:{summary:'采购定制套装',opportunities:['可提供样品'],sources:[{title:'公司产品页',url:'https://alpha.example.test/products'},{title:'无效来源',url:'javascript:alert(1)'}]}}})
  })
  await page.route('**/prospect-list/b/background-research',r=>r.fulfill({status:503,json:{message:'读取失败'}}))
  await page.route('**/local-acquisition/first-letters',async r=>{saved=r.request().postDataJSON();await r.fulfill({json:{ok:true}})})
  await page.goto(new URL('/local-acquisition/panel.html',login).href)
  await page.evaluate(async()=>{
    const panel=document.createElement('section');panel.style.cssText='height:100dvh;display:flex'
    document.body.replaceChildren(panel);await (await import('/local-acquisition/mount.js')).mount(panel,'customers')
  })
  await page.locator('[data-scope="letters"]').click()
  const open=company=>page.locator('#letterRows tr').filter({hasText:company}).getByRole('button',{name:'编辑'}).click()
  await open('Alpha');await started
  await page.getByText('正在读取背调…').waitFor()
  assert.equal((await page.locator('#letterProfile').ariaSnapshot()).trim(),(await readFile(new URL('expected/letter-profile.txt',import.meta.url),'utf8')).trim())
  await page.getByLabel('正文',{exact:true}).fill('Draft edited while loading')
  permit();await page.getByText('采购定制套装').waitFor()
  await page.getByText('资料来源',{exact:true}).click()
  assert.equal(await page.getByRole('link',{name:'公司产品页'}).getAttribute('href'),'https://alpha.example.test/products')
  assert.equal(await page.getByText('无效来源').count(),0)
  assert.equal(await page.getByLabel('正文',{exact:true}).inputValue(),'Draft edited while loading')
  await page.getByRole('button',{name:'保存草稿'}).click()
  await page.locator('#letterEditor').waitFor({state:'hidden'})
  assert.equal(saved.items[0].body,'Draft edited while loading')
  await page.setViewportSize({width:390,height:700});await page.emulateMedia({colorScheme:'dark'})
  await open('Beta')
  assert.equal(await page.locator('#letterBackground').evaluate(el=>el.open),false)
  await page.locator('#letterBackground > summary').click()
  await page.getByRole('button',{name:'重新读取'}).waitFor()
  assert.equal(await page.getByText('采购定制套装').count(),0)
  await page.route('**/prospect-list/b/background-research',r=>r.fulfill({json:{research:null}}))
  await page.getByRole('button',{name:'重新读取'}).click();await page.getByText('暂无背调记录').waitFor()
  assert.equal(await page.locator('#letterEditor').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
})

test('the rewrite confirmation names the saved skill and shows the selected or all-page draft count',{skip:!login},async t=>{
  const {chromium}=require('playwright')
  const browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_CHROME})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1193,height:862}})
  const rows=Array.from({length:23},(_,i)=>{
    const id=String(i+1).padStart(36,'0')
    return {id,company:'Example '+i,candidate:true,candidateOwner:'owner',stage:'collected',emails:['buyer@example.test'],
      letter:{id,candidate_id:id,recipient:'buyer@example.test',subject:'Original '+i,body:'Original',status:i===22?'sent':'draft',revision:3}}
  })
  const submitted=[]
  await page.goto(login)
  await page.route('**/local-acquisition/customers',r=>r.fulfill({json:{owner:'owner',rows,jobIssue:''}}))
  await page.route('**/acquisition-contact-names',r=>r.fulfill({json:{names:{}}}))
  await page.route('**/first-letter-settings',r=>r.fulfill({json:{automatic:true,mode:'imported',name:'礼品行业.md',revision:7}}))
  await page.route('**/first-letter-rewrites',r=>{
    const input=r.request().postDataJSON();submitted.push(input)
    for(const row of rows)if(input.items.some(d=>d.id===row.id))row.letter.status='rewriting'
    return r.fulfill({json:{ok:true}})
  })
  await page.goto(new URL('/local-acquisition/panel.html',login).href)
  await page.evaluate(async()=>{
    const panel=document.createElement('section');panel.style.cssText='height:100dvh;display:flex'
    document.body.replaceChildren(panel);await (await import('/local-acquisition/mount.js')).mount(panel,'customers')
  })
  await page.locator('[data-scope="letters"]').click()
  const button=page.getByRole('button',{name:'一键重写',exact:true}),dialog=page.locator('#rewriteDialog')
  assert.equal(await page.locator('#queueLetters').evaluate(el=>el.nextElementSibling.id),'rewriteLetters')
  await button.click();await dialog.waitFor()
  assert.equal((await dialog.ariaSnapshot()).trim(),(await readFile(new URL('expected/letter-rewrite.txt',import.meta.url),'utf8')).trim())
  await page.getByRole('button',{name:'取消',exact:true}).click()
  assert.equal(submitted.length,0)
  await page.locator('#letterRows input[type=checkbox]').first().check()
  await button.click();await dialog.getByText('已勾选 · 1 封').waitFor()
  await dialog.getByRole('button',{name:'开始重写'}).click();await dialog.waitFor({state:'hidden'})
  await page.getByText('重写剩余 1 封').waitFor()
  assert.deepEqual(submitted[0],{items:[{id:rows[0].id,revision:3}],skillRevision:7})
  await page.setViewportSize({width:390,height:700});await page.emulateMedia({colorScheme:'dark'})
  await button.click();await dialog.getByText('全部待发首封草稿（含其他分页） · 21 封').waitFor()
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await dialog.getByRole('button',{name:'开始重写'}).click();await dialog.waitFor({state:'hidden'})
  assert.equal(submitted[1].items.length,21)
  assert.equal(submitted[1].items.at(-1).id,rows[21].id)
  await page.getByText('重写剩余 22 封').waitFor()
  assert.equal(await button.isDisabled(),true)
  await page.locator('#letterFilter').selectOption('sent');assert.equal(await button.isDisabled(),true)
})
