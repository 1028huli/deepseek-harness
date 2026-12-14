import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { companyMailboxApi } from './company-inbox.mjs'
import { writeDesktopFile } from '../dsh-acquisition/desktop-settings.mjs'

const to='buyer@example.test'
const record={id:'1',customerId:'A',emails:[to],company:'Example Buyer',contact:'Chris',history:[{content:'private history'}]}
async function setup(t){
  const home=await mkdtemp(join(tmpdir(),'personalize-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  await mkdir(join(home,'trade-admin'))
  const session=token=>writeDesktopFile(home,'desktop-session.json',{
    actor:{id:'user',role:'member'},token:token.repeat(64),expiresAt:Date.now()+60000})
  session('a')
  const settings={home,server:'https://company.example.test'}
  const route=companyMailboxApi(settings,null,{},null)
  const mock={rows:[record],output:'Subject: Hello\n\nHello Chris',prompts:[],session}
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.headers.cookie,'trade_admin_session='+'a'.repeat(64))
    if(url.endsWith('/business/workbench/pipeline')){
      assert.equal(options.method,'GET')
      return Response.json({rows:mock.rows})
    }
    assert.equal(options.headers['x-trade-model-owner'],'user')
    if(url.endsWith('/models')){
      if(mock.switchAccount)session('b')
      return Response.json({owner:'user',rows:[{id:'model',scope:'company',enabled:true}]})
    }
    assert.equal(url,settings.server+'/trade-admin/api/model-chat')
    const {modelId,request}=JSON.parse(options.body)
    assert.equal(modelId,'model')
    mock.prompts.push(request.messages[0].content)
    return Response.json({choices:[{message:{content:mock.output}}]})
  })
  mock.call=async input=>{
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(input))]),{method:'POST'})
    let data
    const res={setHeader(){},writeHead(){return this},end(text){data=JSON.parse(text)}}
    const path='/api/mail-center/personalize'
    assert.equal(await route(req,res,new URL(path,settings.server),path),true)
    return data
  }
  return mock
}

test('千人千面用收件邮箱匹配公司客户，空白邮件生成主题和正文，不传往来记录',async t=>{
  const mock=await setup(t)
  mock.rows.push({...record,id:'2',customerId:'B',company:'Other',emails:['other@example.test']})
  const result=await mock.call({to:to.toUpperCase(),subject:'',content:'',lang:''})
  assert.equal(result.research.matched,true)
  assert.equal(result.text,mock.output)
  assert.match(mock.prompts[0],/Example Buyer/)
  assert.doesNotMatch(mock.prompts[0],/Other|private history|buyer@example/i)
})

test('未匹配时仅在确认后改写正文，拒绝附件及多收件人',async t=>{
  const mock=await setup(t)
  const input={to:'unknown@example.test',subject:'Intro',content:'Please reply'}
  await assert.rejects(mock.call(input),{status:409})
  await assert.rejects(mock.call({to:to+','+input.to}),{status:400})
  await assert.rejects(mock.call({to,attachments:['file']}),{status:400})
  assert.equal(mock.prompts.length,0)
  assert.equal((await mock.call({...input,rewrite:true})).research.matched,false)
  assert.match(mock.prompts[0],/Please reply/)
  assert.doesNotMatch(mock.prompts[0],/Example Buyer/)
})

test('多个客户共用邮箱或登录变化时停止生成，不调用本机服务',async t=>{
  const mock=await setup(t)
  mock.rows.push({...record,customerId:'B'})
  await assert.rejects(mock.call({to}),{status:409})
  mock.rows.pop()
  mock.switchAccount=true
  await assert.rejects(mock.call({to}),{status:401})
  assert.equal(mock.prompts.length,0)
})

test('模型响应缺少主题或正文时保留原稿',async t=>{
  const mock=await setup(t)
  for(const text of ['','Subject: Missing body','Missing subject']){
    mock.output=text
    await assert.rejects(mock.call({to}),{status:502})
  }
})
