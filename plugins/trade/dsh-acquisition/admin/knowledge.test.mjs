import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createPool, express } from './runtime.mjs'
import { extractKnowledgeDocument } from './knowledge-extract.mjs'
import { ensureKnowledgeSchema, workspaceKnowledge } from './knowledge.mjs'
import { respondTradeAssistant } from '../assistant-chat.mjs'
import { dashboardQuestion } from '../dashboard-assistant.mjs'

const require = createRequire(new URL('../runtime/backend/package.json',import.meta.url))

test('extracts Word and PDF text and rejects unsearchable or mislabeled files',async()=>{
  const {zipSync,strToU8} = require('fflate')
  const word = Buffer.from(zipSync({'word/document.xml':strToU8('<w:p><w:t>报价 &amp; 交期</w:t></w:p>')}))
  assert.match(await extractKnowledgeDocument('报价.docx',word),/报价 & 交期/)
  const {PDFDocument} = require('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText('Lead time 18 days')
  assert.match(await extractKnowledgeDocument('lead-time.pdf',Buffer.from(await pdf.save())),/Lead time 18 days/)
  await assert.rejects(extractKnowledgeDocument('test.pdf',Buffer.from('fake')),{status:422})
  await assert.rejects(extractKnowledgeDocument('test.exe',Buffer.from('test')),{status:415})
})

const uri = process.env.TRADE_KNOWLEDGE_TEST_DB
test('upload, query, cite, download and archive share one authorization policy',{skip:!uri},async()=>{
  const db = createPool({uri,timezone:'Z'})
  let server
  const actors = {
    owner:{id:'owner',teamId:'alpha',role:'admin'},
    sales:{id:'sales',teamId:'alpha',role:'sales'},
    teammate:{id:'teammate',teamId:'alpha',role:'sales'},
    guest:{id:'guest',teamId:'beta',role:'admin'},
  }
  const permissions = actor=>({permissions:actor.role==='admin' ? {'training.read':['tenant'],'training.manage':['tenant']} : {'training.read':['self']}})
  try {
    await db.query(`CREATE TABLE organization_units (id VARCHAR(90) PRIMARY KEY,tenant_id VARCHAR(64),path VARCHAR(900),status VARCHAR(20)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`)
    await db.query(`CREATE TABLE tenant_memberships (user_id VARCHAR(64), tenant_id VARCHAR(64), primary_org_unit_id VARCHAR(90), status VARCHAR(20)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`)
    await db.query("INSERT INTO organization_units VALUES ('sales','alpha','/sales/','active'),('office','alpha','/office/','active')")
    await db.query("INSERT INTO tenant_memberships VALUES ('owner','alpha','office','active'),('sales','alpha','sales','active'),('teammate','alpha','office','active'),('guest','beta',NULL,'active')")
    await ensureKnowledgeSchema(db)
    const library=workspaceKnowledge(db,{snapshotFor:(_db,actor)=>permissions(actor)})
    const app=express()
    app.use(express.json(),(req,res,next)=>{res.locals.actor=actors[req.get('fixture-actor')];next()},library.router)
    app.use((error,_req,res,_next)=>res.status(error.status || 500).json({message:error.message}))
    server=app.listen(0,'127.0.0.1')
    await once(server,'listening')
    const base='http://127.0.0.1:'+server.address().port
    async function call(person,path,method='GET',body) {
      return fetch(base+path,{method,headers:{'fixture-actor':person,'content-type':'application/json'},body:body && JSON.stringify(body)})
    }
    async function upload(person,title,visibility,text) {
      const response=await call(person,'/','POST',{title,filename:title+'.md',visibility,base64:Buffer.from(text).toString('base64')})
      const result=await response.json()
      assert.equal(response.status,201,result.message)
      return result.id
    }
    const visible = await upload('owner','报价审批','company','报价审批前，核对交期 18 天。')
    await upload('owner','个人秘密','private','报价审批的私有秘密与折扣。')
    await upload('owner','部门资料','department','报价审批时还需获取部门经理签字。')
    const employee=(await (await call('sales','/')).json()).rows
    assert.deepEqual(employee.map(row=>row.title),['报价审批'])
    assert.equal((await call('guest','/'+visible+'/download')).status,404)
    assert.equal((await call('sales','/'+visible+'/download')).status,200)
    assert((await (await call('teammate','/')).json()).rows.some(row=>row.title==='部门资料'))
    const scope=person=>({kind:'enterprise',actor:actors[person],permissions:permissions(actors[person])})
    const docs = await library.search(scope('sales'),'从知识库查找报价审批')
    assert.deepEqual(docs.map(row=>row.id),[visible])
    assert.equal((await library.search(scope('guest'),'报价审批')).length,0)
    const answer=await respondTradeAssistant(dashboardQuestion({question:'从知识库查找报价审批'}),{
      searchKnowledge:query=>library.search(scope('sales'),query),
      complete:async messages=>{assert.match(messages[1].content,/18 天/);assert.doesNotMatch(messages[1].content,/秘密|经理签字/);return '核对交期 18 天 [1]。'},
    })
    assert.deepEqual(answer.sources,[{number:1,id:visible,title:'报价审批',filename:'报价审批.md'}])
    assert.equal((await call('sales','/draft','POST',{title:'草稿',text:'询价草稿'})).status,201)
    assert.equal((await call('sales','/'+visible,'PATCH',{version:1,state:'archived'})).status,409)
    assert.equal((await call('owner','/'+visible,'PATCH',{version:1,state:'archived'})).status,200)
    assert.equal((await library.search(scope('sales'),'报价审批')).length,0)
    assert.equal((await call('sales','/'+visible+'/download')).status,404)
    assert.equal((await call('owner','/'+visible,'PATCH',{version:1,state:'active'})).status,409)
    assert.equal((await call('owner','/'+visible,'PATCH',{version:2,state:'active'})).status,200)
    assert.equal((await library.search(scope('sales'),'报价审批')).length,1)
  } finally {
    if (server) await new Promise(resolve=>server.close(resolve))
    await db.end()
  }
})
