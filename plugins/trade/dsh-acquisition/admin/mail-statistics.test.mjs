import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash,randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createPool,express } from './http-dependencies.mjs'
import { desktopSyncRoutes, ensureDesktopSyncSchema, recordDesktopMailEvent } from './desktop-sync.mjs'
import { geeksendMessageId } from '../geeksend-sending.mjs'
import { syncedDashboardSends } from './dashboard-source.mjs'
import { buildDailyDashboard,dashboardWindow } from '../daily-dashboard.mjs'
import { mailFacts,runStats } from './mail-statistics.mjs'

const socketPath=process.env.TRADE_STATS_TEST_SOCKET
const hash=value=>createHash('sha256').update(value).digest('hex')
const recipient='recipient@example.test'
const sender='sender@example.test'
const facts={sender,entityType:'customer',opened:0,clicked:0,campaign:'plan:one'}
const progress={total:4,sent:1,failed:1,skipped:1,stopped:0,inProgress:1,converted:0,
  sentSteps:2,pendingSteps:1,failedSteps:1,targetCap:5,frozen:0}

test('statistics schemas do not accept content or sender credentials',()=>{
  for (const field of ['body','bodyText','attachments','draft','prompt','password','apiKey','thread']) {
    assert.equal(mailFacts.safeParse({...facts,[field]:'private'}).success,false)
  }
  const run={kind:'plan',id:'one',name:'test',status:'running',updatedAt:new Date().toISOString(),progress}
  assert.equal(runStats.safeParse(run).success,true)
  assert.equal(runStats.safeParse({...run,progress:{...progress,steps:['draft']}}).success,false)
})

test('account statistics include all pages, merge callbacks and separate mailboxes and companies',
  {skip:!socketPath},async t=>{
    const db=createPool({socketPath,user:'root',database:'stats_test',timezone:'Z'})
    t.after(()=>db.end())
    await ensureDesktopSyncSchema(db)
    const teamId=randomUUID()
    const actor={id:'one',teamId,role:'sales'}
    const role=()=>['communication.read','communication.send','customer.read'].map(permission_code=>({
      permission_code,scope_mode:actor.role==='admin'?'tenant':'self',role_name:'stats',
    }))
    const pool={getConnection:()=>db.getConnection(),execute:(...args)=>db.execute(...args),
      query:async sql=>{
        if (sql.includes('FROM tenant_memberships')) return [[{id:'membership',tenant_id:actor.teamId}]]
        if (sql.includes('FROM member_role_assignments')) return [actor.role==='none'?[]:role()]
        if (sql.includes('FROM member_permission_grants')) return [[]]
        throw Error('Unexpected IAM query')
      }}
    const app=express()
    app.use(express.json({limit:'96kb'}))
    app.use((_req,res,next)=>{res.locals.actor=actor; next()})
    const history={binding:{tenantId:teamId,memberIds:['admin'],sourceTeam:'old',sourceOwner:'old'},
      source:()=>({mailHistory:async()=>[{messageId:'legacy',recipient,sentAt:new Date()}]})}
    app.use(desktopSyncRoutes(pool,Buffer.alloc(32),history))
    app.use((error,_req,res,_next)=>{
      if (error.name==='ZodError') return res.status(400).json({})
      res.status(error.status || 500).json({message:error.message})
    })
    const server=app.listen(0,'127.0.0.1')
    t.after(()=>server[Symbol.asyncDispose]())
    await once(server,'listening')
    const api=async(path,body,status=200)=>{
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/'+path,
        body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})
      const text=await response.text()
      assert.equal(response.status,status,path+' '+text.slice(0,240))
      return JSON.parse(text)
    }
    const now=Date.now()
    const sentAt=new Date(now-3600000).toISOString()
    const sends=Array.from({length:205},(_,i)=>({id:'send-'+i,origin:'mail',requestId:'r'+i,
      messageId:geeksendMessageId('r'+i,recipient),recipient,customerId:'client',status:'sent',sentAt,
      facts:{...facts,sender:i===0?'other@example.test':sender}}))
    sends[0].taskId='884422001133556677'
    sends[0].sentAt=new Date(now-120000).toISOString()
    sends[1].sentAt=new Date(now-180000).toISOString()
    for (const action of ['opened','opened','clicked']) {
      await recordDesktopMailEvent(db,teamId,{event_action:action,data:{flag:'r0',email:recipient}})
    }
    await recordDesktopMailEvent(db,teamId,{event_action:'replied',data:{flag:'r0',from_email:recipient}})
    const unsubscribe={event_object:'campaign_email',event_action:'unsubscribed',data:{flag:'r0',email:recipient}}
    const complaint={event_action:'complained',data:{task_id:sends[0].taskId,to_email:recipient}}
    await recordDesktopMailEvent(db,teamId,unsubscribe)
    await recordDesktopMailEvent(db,teamId,complaint)
    await recordDesktopMailEvent(db,randomUUID(),{...unsubscribe,data:{flag:'r1',email:recipient}})
    await recordDesktopMailEvent(db,teamId,{...complaint,data:{flag:'r1',email:'other@example.test'}})
    for (let i=0;i<sends.length;i+=25) await api('records',{sends:sends.slice(i,i+25)})
    await api('records',{sends:[sends[0],{...sends[0],id:'repeat',origin:'acquisition'},
      {...sends[0],id:'failed',status:'failed',messageId:'not-sent'}]})
    await api('records',{sends:[{...sends[0],body:'private'}]},400)
    const runs=[{id:'one',kind:'plan',name:'test',status:'running',updatedAt:new Date(now).toISOString(),progress}]
    await api('records',{runs})
    await api('records',{runs:[{...runs[0],updatedAt:sentAt,status:'paused'}]})
    const window=dashboardWindow(new Date(now))
    const confirmed=await syncedDashboardSends(db,actor,window)
    const daily=buildDailyDashboard({profiles:[{id:'client',emails:[recipient]}],sends:confirmed},window)
    assert.equal(daily.trend.reduce((sum,row)=>sum+row.count,0),205)
    assert.deepEqual(await syncedDashboardSends(db,{...actor,id:'different'},window),[])
    assert.deepEqual(await syncedDashboardSends(db,{...actor,teamId:randomUUID()},window),[])
    assert.deepEqual(await syncedDashboardSends(db,actor,{...window,end:now-7200000}),[])
    const result=await api('statistics/reply-stats?days=30')
    assert.equal(result.totals.sent,205)
    assert.equal(result.totals.opened,1)
    assert.equal(result.totals.clicked,1)
    assert.equal(result.totals.replied,1)
    assert.equal(result.mailboxes.length,2)
    assert.equal(result.mailboxes[0].risk,'watch')
    assert.equal(result.daily.length,30)
    assert.equal(result.monthly.reduce((sum,row)=>sum+row.sent,0),205)
    const list=await api('statistics/logs?limit=5')
    assert.equal(list.logs.length,5)
    assert.equal(list.totals.sent,205)
    assert.equal(list.nextOffset,5)
    const middle=await api('statistics/logs?limit=100&offset='+list.nextOffset)
    assert.equal(middle.nextOffset,105)
    const last=await api('statistics/logs?limit=100&offset='+middle.nextOffset)
    assert.equal('nextOffset' in last,false)
    assert.equal(last.total,205)
    assert.deepEqual(last.totals,list.totals)
    assert.deepEqual([...list.logs,...middle.logs,...last.logs].map(log=>log.messageId),
      [sends[0].messageId,sends[1].messageId,...sends.slice(2).map(send=>send.messageId).sort()])
    const past=await api('statistics/logs?offset=205')
    assert.deepEqual(past.logs,[])
    assert.equal('nextOffset' in past,false)
    for(const value of ['-1','1.5','x','','9007199254740992'])await api('statistics/logs?offset='+value,null,400)
    const [first,second]=list.logs
    assert.equal(first.messageId,sends[0].messageId)
    assert.equal(first.stopReason,'complained')
    assert.equal(second.stopReason,'complained')
    assert.equal(second.unsubscribedAt,'')
    assert.equal(second.complainedAt,'')
    assert.equal(new Date(first.unsubscribedAt).toISOString(),first.unsubscribedAt)
    assert.equal(new Date(first.complainedAt).toISOString(),first.complainedAt)
    await recordDesktopMailEvent(db,teamId,complaint)
    await recordDesktopMailEvent(db,teamId,unsubscribe)
    const state=(await api('state')).sends
    const signal=state.find(row=>row.messageId===first.messageId)
    assert.equal(signal.stopReason,'complained')
    assert.equal(signal.unsubscribedAt,first.unsubscribedAt)
    assert.equal(signal.complainedAt,first.complainedAt)
    assert.equal(signal.openedAt,first.firstOpenedAt)
    assert.equal(signal.clickedAt,first.lastClickedAt)
    assert.equal(signal.repliedAt,first.repliedAt)
    const plan=await api('statistics/plan')
    assert.equal(plan.runs[0].status,'running')
    assert.equal(plan.runs[0].progress.sentSteps,2)
    assert.equal(plan.summary.sent,205)
    const detail=await api('statistics/detail?messageId='+encodeURIComponent(sends[0].messageId))
    assert.equal(detail.log.unsubscribedAt,first.unsubscribedAt)
    assert.equal(detail.log.complainedAt,first.complainedAt)
    assert.deepEqual(detail.touchpoints.map(event=>event.eventType).sort(),
      ['click','complained','open','reply','send','unsubscribed'])
    const other=await api('statistics/detail?messageId='+encodeURIComponent(second.messageId))
    assert.deepEqual(other.touchpoints.map(event=>event.eventType),['send'])
    assert.equal((await api('statistics/overview')).items[0].outboundCount,205)
    assert.equal((await api('statistics/profile?entityId=client&entityType=customer')).stats.outboundCount,205)
    const mailbox=hash(sender)
    const link={entityId:'client',entityType:'customer',messageKey:hash(sends[0].messageId),recipient,threadKey:hash('thread')}
    const header={mailbox,key:hash('sent'),folder:'sent',subject:'one',sentAt,hasAttachments:false,
      readAt:null,fromName:'',fromAddress:sender,link}
    const headers=[header,{...header,key:hash('received'),fromAddress:recipient,folder:'inbox',
      sentAt:new Date(now).toISOString(),link:{...link,recipient:'',messageKey:null}}]
    const payload={mailboxes:[{key:mailbox,email:sender,label:'',fromName:'',syncEnabled:true,syncIntervalMinutes:10}],headers}
    await api('inbox/import',payload)
    await api('inbox/import',payload)
    await api('inbox/import',{headers:[{...header,bodyText:'test'}]},400)
    assert.equal((await api('inbox/messages?folder=sent')).messages[0].recipient,recipient)
    assert.equal((await api('inbox/folders')).folders.find(row=>row.kind==='sent').total,1)
    const journey=await api('statistics/journey?mail='+header.key+'&view=thread')
    assert.equal(journey.stats.outbound,1)
    assert.equal(journey.stats.inbound,1)
    assert.equal((await api('statistics/contacts')).items[0].mailTotal,206)
    await api('statistics/logs?owner_id=other',null,400)
    await api('statistics/overview?scope=team',null,403)
    const profile='statistics/profile?entityType=customer&entityId=client'
    await api(profile+'&scope=team',null,403)
    actor.id='two'
    assert.equal((await api('statistics/logs')).total,0)
    await api('statistics/journey?mail='+header.key,null,404)
    await api(profile,null,404)
    actor.role='admin'
    assert.equal((await api(profile+'&scope=team')).stats.outboundCount,205)
    assert.equal((await api('statistics/overview?scope=team')).items[0].outboundCount,205)
    actor.id='admin'
    assert.equal((await api('statistics/logs')).total,1)
    actor.teamId=randomUUID()
    assert.equal((await api('statistics/logs')).total,0)
    assert.equal((await api('statistics/overview?scope=team')).summary.total,0)
    await api(profile+'&scope=team',null,404)
    actor.role='none'
    await api('statistics/logs',null,403)
    actor.role='super_admin'
    await api('statistics/logs',null,403)
  })
