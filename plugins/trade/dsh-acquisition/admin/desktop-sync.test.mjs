import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { geeksendMessageId } from '../geeksend-sending.mjs'
import { geeksendTaskOpenId } from '../geeksend-opens.mjs'
import { recordDesktopMailEvent } from './desktop-sync.mjs'

const base=process.env.TRADE_ADMIN_TEST_URL

test('退订和投诉始终按公司地址停发，仅给有可靠编号的邮件记录事件',async ()=>{
  const writes=[]
  const db={execute:async(sql,args)=>writes.push([sql.match(/INSERT INTO (\w+)/)[1],...args])}
  const recipient='one@example.test'
  const event=(event_action,fields)=>recordDesktopMailEvent(db,'tenant',{
    event_object:'campaign_email',event_action,data:{email:'One@Example.test',...fields},
  })
  for(const task_id of [undefined,Number.MAX_SAFE_INTEGER+1,'invalid',['42']]){
    await event('unsubscribed',{task_id})
    assert.deepEqual(writes.splice(0),[['trade_desktop_suppressions','tenant',recipient,'unsubscribed']])
  }
  await event('complained',{task_id:'42'})
  await event('unsubscribed',{flag:'flag-two'})
  assert.deepEqual(writes,[
    ['trade_desktop_suppressions','tenant',recipient,'complained'],
    ['trade_mail_stop_signals','tenant',geeksendTaskOpenId('42',recipient),'complained'],
    ['trade_desktop_suppressions','tenant',recipient,'unsubscribed'],
    ['trade_mail_stop_signals','tenant',geeksendMessageId('flag-two',recipient),'unsubscribed'],
  ])
})

test('公司会话限定邮件和跟进同步，回调可以先于发信登记到达',{skip:!base},async ()=>{
  const [email,password]=(await readFile(process.env.TRADE_ADMIN_TEST_LOGIN_FILE,'utf8')).trim().split('\n')
  async function call(path,{cookie='',body,status=200}={}) {
    const response=await fetch(new URL(path,base),{
      method:body===undefined?'GET':'POST',
      headers:{cookie,...(body===undefined ? {} : {'content-type':'application/json','x-trade-request':'1'})},
      body:body===undefined?undefined:JSON.stringify(body),
    })
    const text=await response.text()
    assert.equal(response.status,status,path.startsWith('/trade-admin/desktop-hooks')?'provider callback':text.slice(0,200))
    return {cookie:response.headers.getSetCookie()[0]?.split(';')[0],json:text.startsWith('{')?JSON.parse(text):null}
  }
  const api=(path,options)=>call('/trade-admin/api/'+path,options)
  const login=async credentials=>(await api('login',{body:credentials})).cookie
  const platform=await login({email,password})
  const suffix=randomBytes(5).toString('hex')
  async function company(name) {
    const {json:{tenant}}=await api('companies',{cookie:platform,status:201,body:{code:'ds-'+suffix+'-'+name,name,seatLimit:2}})
    const credentials={email:name+'-'+suffix+'@example.test',password:randomBytes(18).toString('base64url'),name}
    await api('companies/'+tenant.id+'/admin',{cookie:platform,body:credentials,status:201})
    const cookie=await login(credentials)
    const {json:session}=await api('desktop-sync/session',{cookie})
    assert.equal(session.teamId,tenant.id)
    return {cookie,session,credentials}
  }
  const a=await company('alpha')
  const b=await company('beta')
  const {json:overview}=await api('overview',{cookie:a.cookie})
  const salesRole=overview.roles.find(role=>role.code==='sales_rep')
  const employee={email:'sales-'+suffix+'@example.test',password:randomBytes(18).toString('base64url'),name:'Sales fixture'}
  await api('companies/'+a.session.teamId+'/members',{cookie:a.cookie,body:{...employee,roleId:salesRole.id},status:201})
  const sales=await login(employee)
  const {json:salesSession}=await api('desktop-sync/session',{cookie:sales})
  assert.equal(salesSession.teamId,a.session.teamId)
  assert.equal(salesSession.webhookPath,undefined)
  await api('desktop-sync/state',{status:401})
  await api('desktop-sync/session',{cookie:platform,status:403})
  const recipient='fixture-'+suffix+'@example.test'
  const requestId='send-'+suffix
  const taskId='839105'+BigInt('0x'+suffix).toString()
  const event={event_object:'campaign_email',event_action:'opened',data:{task_id:taskId,email:recipient}}
  const hook=a.session.webhookPath
  assert.ok(hook)
  await call(hook.replace(/[a-f0-9]$/,'z'),{body:event,status:404})
  await call(hook,{body:event,status:204})
  await call(hook,{body:event,status:204})
  await call(hook,{body:{...event,event_action:'unsubscribed',data:{email:recipient}},status:204})
  const now=new Date().toISOString()
  const body={sends:[{
    id:'one',origin:'mail',messageId:geeksendMessageId(requestId,recipient),requestId,taskId,recipient,status:'sent',sentAt:now,
  }],progress:[{
    id:'enrollment',campaignId:'campaign',customerId:'customer',recipient,status:'waiting',touchCount:1,updatedAt:now,
  }],watch:[{id:'one',origin:'mail'}]}
  const sync=(cookie,data=body)=>api('desktop-sync/records',{cookie,body:data})
  const opened=(await sync(a.cookie)).json.opens
  assert.equal(opened.length,1)
  assert.equal(opened[0].messageId,body.sends[0].messageId)
  assert.deepEqual((await sync(a.cookie)).json.opens,opened)
  assert.deepEqual((await sync(b.cookie)).json.opens,[])
  const aState=(await api('desktop-sync/state',{cookie:a.cookie})).json
  assert.equal(aState.sends.length,1)
  assert.equal(aState.sends[0].openedAt,opened[0].openedAt)
  assert.equal(aState.progress[0].touchCount,1)
  const invalid={sends:[{...body.sends[0],body:'Never upload this'}]}
  await api('desktop-sync/records',{cookie:a.cookie,body:invalid,status:400})
  const stops=async cookie=>(await api('desktop-sync/suppressions',{cookie,body:{addresses:[recipient]}})).json.items
  assert.equal((await stops(a.cookie))[0].reason,'unsubscribed')
  assert.equal((await stops(sales))[0].reason,'unsubscribed')
  assert.equal((await api('desktop-sync/state',{cookie:sales})).json.sends.length,0)
  assert.deepEqual((await sync(sales)).json.opens,opened)
  assert.deepEqual(await stops(b.cookie),[])
  await api('logout',{cookie:a.cookie,body:{}})
  await api('desktop-sync/state',{cookie:a.cookie,status:401})
})
