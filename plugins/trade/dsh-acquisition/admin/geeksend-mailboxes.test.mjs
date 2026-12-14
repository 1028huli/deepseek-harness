import assert from 'node:assert/strict'
import { createHash,randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { once } from 'node:events'
import { createPool,express } from './http-dependencies.mjs'
import { desktopSyncRoutes,ensureDesktopSyncSchema } from './desktop-sync.mjs'
import { geeksendClient } from '../email-verification.mjs'
import { saveGeeksendMailbox } from './geeksend-mailboxes.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const socketPath=process.env.TRADE_STATS_TEST_SOCKET
const password='not-a-real-credential'

test('自有邮箱四个操作使用表单与受信的服务端编号',async()=>{
  const paths=[]
  const client=geeksendClient({clientId:'test',clientSecret:'test'},async(url,options)=>{
    const path=new URL(url).pathname
    if(path==='/oauth/access_token')return Response.json({data:{access_token:'test',expires_in:60}})
    paths.push(path)
    assert.equal(options.method,'POST')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Authorization,'Bearer test')
    if(path==='/mailbox/query')assert.equal(options.body.get('page'),'2')
    if(path==='/mailbox/modify'||path==='/mailbox/check')assert.equal(options.body.get('id'),'51')
    return Response.json({success:true})
  })
  await client.mailboxes('one@example.test',2)
  await client.bindMailbox({})
  await client.modifyMailbox('51',{id:'other'})
  await client.checkMailbox('51')
  assert.deepEqual(paths,['/mailbox/query','/mailbox/create','/mailbox/modify','/mailbox/check'])
})

test('外部输入不能指定员工、公司、远端邮箱编号或邮件内容',async()=>{
  for(const key of ['ownerId','teamId','id','draft','providerId','body']){
    await assert.rejects(saveGeeksendMailbox(null,{},null,{key:hash('one'),smtpHost:'smtp.example.test',
      smtpPort:465,smtpSecure:true,imapHost:'',password,[key]:'invalid'}),{status:400})
  }
})

test('公司邮箱一一映射、账号隔离、更新与创建结果不明确时按邮箱核对',{skip:!socketPath},async t=>{
  const db=createPool({socketPath,user:'root',database:'stats_test',timezone:'Z'})
  t.after(()=>db.end())
  await ensureDesktopSyncSchema(db)
  const teamId=randomUUID(),actor={id:'a',teamId,role:'member'}
  let send=true,timeout=false,invalid=false,reject=false
  const pool={getConnection:()=>db.getConnection(),execute:(...args)=>db.execute(...args),query:async sql=>{
    if(sql.includes('FROM tenant_memberships'))return [[{id:'membership',tenant_id:actor.teamId}]]
    if(sql.includes('FROM member_role_assignments'))return [[...(send?['communication.read','communication.send']:['communication.read'])
      .map(permission_code=>({permission_code,scope_mode:'self',role_name:'sales'}))]]
    if(sql.includes('FROM member_permission_grants'))return [[]]
    assert.fail('unexpected IAM request')
  }}
  const remote=new Map(),calls=[]
  const provider={providerKey:hash(teamId),client:{
    async mailboxes(email){
      const found=remote.get(email)
      return {success:true,list:[{id:600,email:'other'+email},...(found?[{email,id:found}]:[])]}
    },
    async bindMailbox(fields){
      assert.equal(fields.smtp_password,password)
      assert.equal(fields.imap_host,'imap.example.test')
      calls.push('create')
      if(reject)return {success:false}
      const id=remote.size+1
      remote.set(fields.smtp_email,id)
      if(timeout)throw Error(password)
      return {success:true,id}
    },
    async modifyMailbox(id,fields){
      if(fields.smtp_password)assert.equal(fields.smtp_password,password)
      calls.push('modify'+id)
      return {id,success:true,change:true}
    },
    async checkMailbox(id){
      calls.push('check'+id)
      return {success:true,smtp_status:1,imap_status:invalid?2:1,imap_text:password}
    },
  }}
  const app=express()
  app.use(express.json())
  app.use((_req,res,next)=>{res.locals.actor={...actor};next()})
  app.use(desktopSyncRoutes(pool,Buffer.alloc(32),{binding:{tenantId:teamId,sourceTeam:'source'},
    source:()=>({mailboxProvider:team=>team==='source' && provider})}))
  app.use((err,_req,res,_next)=>res.status(err.status || 500).json({message:err.message}))
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server[Symbol.asyncDispose]())
  const api=async(path,body,status=200)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/inbox/'+path,
      body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
    const text=await res.text()
    assert.ok(!text.includes(password))
    assert.equal(res.status,status,text)
    return JSON.parse(text)
  }
  const add=async email=>{
    const key=hash(email)
    await api('import',{mailboxes:[{email,key,label:'Sales',fromName:'Sales',syncEnabled:true,syncIntervalMinutes:15}]})
    return {key,smtpHost:'smtp.example.test',smtpPort:465,smtpSecure:true,imapHost:'',password}
  }
  const one=await add('one@example.test'),two=await add('two@example.test')
  assert.equal((await api('geeksend',one)).status,'ready')
  assert.equal((await api('geeksend',two)).status,'ready')
  invalid=true
  assert.equal((await api('geeksend',one)).status,'imap_error')
  assert.deepEqual(calls,['create','check1','create','check2','modify1','check1'])
  assert.deepEqual((await api('bindings')).accounts.map(b=>b.geeksendStatus),['imap_error','ready'])
  invalid=false
  send=false
  await api('geeksend',one,403)
  send=true
  actor.id='b'
  await api('geeksend',one,404)
  await add('one@example.test')
  await api('geeksend',one,409)
  assert.equal((await api('bindings')).accounts[0].geeksendStatus,'unlinked')
  actor.teamId=randomUUID()
  await api('geeksend',one,503)
  actor.teamId=teamId
  actor.id='a'
  timeout=true
  const three=await add('three@example.test')
  await api('geeksend',three,502)
  assert.equal((await api('geeksend',three)).status,'ready')
  assert.equal(calls.filter(c=>c==='create').length,3)
  timeout=false
  reject=true
  const four=await add('four@example.test')
  await api('geeksend',four,422)
  reject=false
  await api('geeksend',four)
  const [stored]=await db.execute('SELECT * FROM trade_geeksend_mailboxes WHERE team_id=?',[teamId])
  assert.equal(stored.length,4)
  assert.ok(!JSON.stringify(stored).includes(password))
})
