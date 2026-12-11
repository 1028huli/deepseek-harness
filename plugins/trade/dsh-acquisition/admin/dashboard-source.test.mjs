import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardAccess, dashboardMessage, dashboardReplyIds, sendDashboardReply } from './dashboard-source.mjs'

const binding = {tenantId:'tenant',memberIds:['operator'],sourceOwner:'legacy',sourceTeam:'legacy-team',mailboxId:'box'}
const actor = {id:'operator',teamId:'tenant'}
const snapshot = {permissions:{'customer.read':['tenant'],'communication.read':['tenant'],'communication.send':['tenant']}}

test('source binding requires the named tenant and member as well as communication scope',()=>{
  assert.equal(dashboardAccess(binding,actor,snapshot).canSend,true)
  assert.equal(dashboardAccess(binding,{...actor,teamId:'another'},snapshot),null)
  assert.equal(dashboardAccess(binding,{...actor,id:'employee'},snapshot),null)
  assert.equal(dashboardAccess(binding,actor,{permissions:{...snapshot.permissions,'communication.read':['self']}}),null)
  assert.equal(dashboardAccess(binding,actor,{permissions:{...snapshot.permissions,'communication.send':['self']}}).canSend,false)
})

test('reads and replies to the listed original once, and only counts a confirmed send',async()=>{
  const access = dashboardAccess(binding,actor,snapshot)
  const req = {params:{id:'original'},body:{content:'Thanks'}}
  const daily = {inbox:{pending:[{id:'original'}],answered:[]}}
  let reserved = false, sent = false
  const pool = {async execute(sql,args) {
    assert.deepEqual(args.slice(0,2),['tenant','box'])
    if (sql.startsWith('INSERT')) {
      if (reserved) throw Object.assign(Error(),{code:'ER_DUP_ENTRY'})
      reserved = true
    }
    if (sql.startsWith('UPDATE')) sent = true
    if (sql.startsWith('SELECT')) return [sent ? [{id:'original'}] : []]
  }}
  let deliveries = 0
  const mail = {
    readMessage(...args) {
      assert.deepEqual(args,['legacy','legacy-team','box','original'])
      return {sender:'buyer@example.com',subject:'Quote',messageId:'<original@example.com>',canReply:1}
    },
    async sendReply(owner,team,payload) {
      deliveries++
      assert.deepEqual([owner,team],['legacy','legacy-team'])
      assert.deepEqual(payload,{mailboxId:'box',to:'buyer@example.com',subject:'Re: Quote',content:'Thanks',
        inReplyTo:'<original@example.com>',references:'<original@example.com>'})
    },
  }
  await assert.rejects(dashboardMessage({params:{id:'private'}},access,daily,mail),{status:404})
  const message = await dashboardMessage(req,access,daily,mail)
  assert.equal(message.canReply,true)
  assert.equal((await dashboardReplyIds(pool,access)).size,0)
  await assert.rejects(sendDashboardReply({...req,body:{content:'Thanks',to:'other@example.com'}},pool,actor,access,message,mail),{name:'ZodError'})
  await sendDashboardReply(req,pool,actor,access,message,mail)
  assert.deepEqual(await dashboardReplyIds(pool,access),new Set(['original']))
  await assert.rejects(sendDashboardReply(req,pool,actor,access,message,mail),{status:409})
  assert.equal(deliveries,1)
})
