import { randomUUID } from 'node:crypto'
import { express, z, loadIamCapabilitySnapshot } from './runtime.mjs'
import { extractKnowledgeDocument, maxKnowledgeBytes } from './knowledge-extract.mjs'

const bad = (status,message)=>Object.assign(Error(message),{status})
const route = fn=>(req,res,next)=>fn(req,res).catch(next)
const title = z.string().trim().min(1).max(160)
const visibility = z.enum(['private','department','company'])
const id = z.string().uuid()
const input = z.object({title:title.optional(),filename:z.string().trim().min(1).max(180).regex(/^[^/\\\x00-\x1f\x7f]+$/u),
  visibility:visibility.default('private'),base64:z.string().min(1).max(Math.ceil(maxKnowledgeBytes/3)*4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/u),
}).strict()

/** Prepares isolated storage for original documents and searchable passages. */
export async function ensureKnowledgeSchema(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_web_knowledge_documents (
    id CHAR(36) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    org_id VARCHAR(90) NOT NULL DEFAULT '', title VARCHAR(160) NOT NULL, filename VARCHAR(180) NOT NULL,
    visibility ENUM('private','department','company') NOT NULL, state ENUM('active','archived') NOT NULL DEFAULT 'active',
    size_bytes INT UNSIGNED NOT NULL, original MEDIUMBLOB NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    updated_at DATETIME(3) NOT NULL, INDEX idx_knowledge_tenant (tenant_id,state,updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`)
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_web_knowledge_passages (
    document_id CHAR(36) NOT NULL, ordinal SMALLINT UNSIGNED NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (document_id,ordinal), FOREIGN KEY (document_id) REFERENCES trade_web_knowledge_documents(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`)
}

async function scopeFor(pool,actor,snapshot) {
  if (actor.role==='super_admin') return null
  const read = snapshot.permissions['training.read'] || []
  if (!read.length) return null
  const [rows] = await pool.execute(`SELECT o.id,o.path FROM tenant_memberships m
    LEFT JOIN organization_units o ON o.id=m.primary_org_unit_id AND o.tenant_id=m.tenant_id AND o.status='active'
    WHERE m.user_id=? AND m.tenant_id=? AND m.status='active' LIMIT 1`,[actor.id,actor.teamId])
  if (!rows.length) return null
  return {actor,read,manage:snapshot.permissions['training.manage'] || [],org:rows[0]}
}

function accessSql(scope,kind) {
  const manage = kind==='manage', permissions = manage ? scope.manage : scope.read
  const company = !manage || permissions.includes('tenant')
  const params = [scope.actor.teamId,scope.actor.id]
  const branches = ["(d.visibility='private' AND d.owner_id=?)"]
  if (company) branches.push("d.visibility='company'")
  if (permissions.includes('tenant')) branches.push("d.visibility='department'")
  else if (scope.org.path && permissions.includes('org_subtree')) {
    branches.push("(d.visibility='department' AND LEFT(o.path,CHAR_LENGTH(?))=?)")
    params.push(scope.org.path,scope.org.path)
  } else if (!manage && scope.org.id) {
    branches.push("(d.visibility='department' AND o.id=?)")
    params.push(scope.org.id)
  }
  return {where:`d.tenant_id=? AND (${branches.join(' OR ')})`,params}
}

const orgJoin = "LEFT JOIN organization_units o ON o.id=d.org_id AND o.tenant_id=d.tenant_id AND o.status='active'"
const display = `d.id,d.title,d.filename,d.visibility,d.state,d.version,d.size_bytes AS sizeBytes,d.updated_at AS updatedAt`

function allowedVisibility(scope) {
  const allowed = ['private']
  if (scope.org.id && (scope.manage.includes('tenant') || scope.manage.includes('org_subtree'))) allowed.push('department')
  if (scope.manage.includes('tenant')) allowed.push('company')
  return allowed
}

function split(text) {
  const result = []
  for (let offset=0;offset<text.length;offset+=900) result.push(text.slice(offset,offset+1050))
  return result
}

async function insertDocument(pool,scope,values,bytes,body) {
  if (!allowedVisibility(scope).includes(values.visibility)) throw bad(403,'当前角色无权发布到此范围')
  const documentId = randomUUID()
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    await connection.execute(`INSERT INTO trade_web_knowledge_documents
      (id,tenant_id,owner_id,org_id,title,filename,visibility,size_bytes,original,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[documentId,scope.actor.teamId,scope.actor.id,scope.org.id || '',
      values.title || (values.filename.replace(/\.[^.]+$/u,'') || values.filename).slice(0,160),values.filename,values.visibility,bytes.length,bytes])
    const rows = split(body).map((text,ordinal)=>[documentId,ordinal,text])
    await connection.query('INSERT INTO trade_web_knowledge_passages (document_id,ordinal,body) VALUES ?',[rows])
    await connection.commit()
    return {id:documentId}
  } catch (error) { await connection.rollback(); throw error }
  finally { connection.release() }
}

const segmenter = new Intl.Segmenter('zh',{granularity:'word'})
const filler = new Set(['知识库','公司','请','帮','我','查找','查询','根据','什么','多少','怎样','怎么','我们','资料','有关','的','最新','how','what','the','for','our','about','please'])
function terms(query) {
  return [...new Set([...segmenter.segment(query.toLowerCase().slice(0,400))].filter(item=>item.isWordLike)
    .map(item=>item.segment).filter(term=>term.length>1 && !filler.has(term)))].slice(0,12)
}

/** Creates the shared search and management surface for the signed-in workspace. */
export function workspaceKnowledge(pool,{snapshotFor=loadIamCapabilitySnapshot}={}) {
  const router = express.Router()
  router.use((req,res,next)=>Promise.resolve().then(async()=>{
    const actor = res.locals.actor
    const scope = await scopeFor(pool,actor,await snapshotFor(pool,actor))
    if (!scope) throw bad(403,'当前角色没有知识库权限')
    res.locals.knowledge = scope
    next()
  }).catch(next))
  router.get('/',route(async(req,res)=>{
    const scope = res.locals.knowledge
    const archived = req.query.state==='archived'
    const view = accessSql(scope,archived ? 'manage' : 'read'), edit = accessSql(scope,'manage')
    const keyword = z.string().trim().max(100).catch('').parse(req.query.q)
    const page = z.coerce.number().int().min(1).max(10000).catch(1).parse(req.query.page)
    const [rows] = await pool.query(`SELECT ${display}, (${edit.where}) AS canEdit
      FROM trade_web_knowledge_documents d ${orgJoin} WHERE ${view.where} AND d.state=?
      AND (LOCATE(?,d.title)>0 OR LOCATE(?,d.filename)>0 OR ?='')
      ORDER BY d.updated_at DESC,d.id LIMIT 31 OFFSET ?`,[...edit.params,...view.params,archived?'archived':'active',keyword,keyword,keyword,(page-1)*30])
    res.json({rows:rows.slice(0,30),more:rows.length>30,visibility:allowedVisibility(scope)})
  }))
  router.post('/',route(async(req,res)=>{
    const values = input.parse(req.body)
    const scope = res.locals.knowledge
    if (!allowedVisibility(scope).includes(values.visibility)) throw bad(403,'当前角色无权发布到此范围')
    const bytes = Buffer.from(values.base64,'base64')
    if (bytes.toString('base64')!==values.base64) throw bad(400,'文件传输不完整，请重新上传')
    const body = await extractKnowledgeDocument(values.filename,bytes)
    res.status(201).json(await insertDocument(pool,scope,values,bytes,body))
  }))
  router.post('/draft',route(async(req,res)=>{
    const {title:label,text} = z.object({title,text:z.string().trim().min(1).max(10000)}).strict().parse(req.body)
    const filename = label.replace(/[/\\\x00-\x1f\x7f]/gu,'-')+'.txt'
    res.status(201).json(await insertDocument(pool,res.locals.knowledge,{title:label,filename,visibility:'private'},Buffer.from(text),text))
  }))
  router.patch('/:id',route(async(req,res)=>{
    const documentId = id.parse(req.params.id)
    const change = z.object({version:z.number().int().positive(),title:title.optional(),state:z.enum(['active','archived']).optional()}).strict().parse(req.body)
    if (!change.title && !change.state) throw bad(400,'请选择要更新的资料信息')
    const filter = accessSql(res.locals.knowledge,'manage')
    const [result] = await pool.execute(`UPDATE trade_web_knowledge_documents d ${orgJoin}
      SET d.title=COALESCE(?,d.title), d.state=COALESCE(?,d.state), d.version=d.version+1, d.updated_at=UTC_TIMESTAMP(3)
      WHERE ${filter.where} AND d.id=? AND d.version=?`,[change.title ?? null,change.state ?? null,...filter.params,documentId,change.version])
    if (!result.affectedRows) throw bad(409,'资料权限或版本已变更，请刷新列表')
    res.json({ok:true})
  }))
  router.get('/:id/download',route(async(req,res)=>{
    const scope = res.locals.knowledge, documentId = id.parse(req.params.id)
    const view = accessSql(scope,'read'), edit = accessSql(scope,'manage')
    const [[row]] = await pool.execute(`SELECT d.filename,d.original FROM trade_web_knowledge_documents d ${orgJoin}
      WHERE d.id=? AND ((${view.where} AND d.state='active') OR (${edit.where} AND d.state='archived')) LIMIT 1`,[documentId,...view.params,...edit.params])
    if (!row) throw bad(404,'资料不存在或无权查看')
    res.attachment(row.filename).type('application/octet-stream').send(row.original)
  }))

  return {router,async search(request,query,{limit=4,signal}={}) {
    if (request.kind!=='enterprise' || signal?.aborted) return []
    const scope = await scopeFor(pool,request.actor,request.permissions)
    const words = terms(query)
    if (!scope || !words.length || signal?.aborted) return []
    const filter = accessSql(scope,'read')
    const score = words.map(()=>'(2*(LOCATE(?,LOWER(d.title))>0)+(LOCATE(?,LOWER(p.body))>0))').join('+')
    const [rows] = await pool.execute(`SELECT d.id,d.title,d.filename,p.body AS excerpt, ${score} AS score
      FROM trade_web_knowledge_documents d JOIN trade_web_knowledge_passages p ON p.document_id=d.id ${orgJoin}
      WHERE ${filter.where} AND d.state='active' HAVING score>0 ORDER BY score DESC,d.updated_at DESC,p.ordinal LIMIT 35`,
    [...words.flatMap(word=>[word,word]),...filter.params])
    const best = new Map()
    for (const {id,title,filename,excerpt} of rows) {
      if (!best.has(id)) best.set(id,{id,title,filename,excerpt})
    }
    return signal?.aborted ? [] : [...best.values()].slice(0,Math.min(4,limit))
  }}
}
