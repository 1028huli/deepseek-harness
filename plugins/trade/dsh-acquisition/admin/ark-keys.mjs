import { express, loadIamCapabilitySnapshot, z } from './runtime.mjs'
import { seal, open } from './secret.mjs'

const skills = ['seedream', 'seedance']
const skillName = z.enum(skills)
const keyInput = z.object({ apiKey: z.string().trim().max(3000).regex(/^ark-[A-Za-z0-9._-]+$/) }).strict()
const bad = (status, message) => Object.assign(new Error(message), { status })
const route = (fn) => (req, res, next) => fn(req, res, next).catch(next)

/** Creates the two independently rotatable credential slots for each company or platform account. */
export async function ensureArkSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS trade_ark_keys (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
    skill ENUM('seedream','seedance') NOT NULL, encrypted_key TEXT NOT NULL,
    PRIMARY KEY (team_id,owner_id,skill)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await db.query(`CREATE TABLE IF NOT EXISTS trade_ark_video_tasks (
    team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL, task_id VARCHAR(160) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (team_id,owner_id,task_id), INDEX (team_id,owner_id,created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
}

/** Derives the execution owner from an authenticated account. */
export function arkScope(actor) {
  return actor.role === 'super_admin' ? { teamId: '', ownerId: actor.id } : { teamId: actor.teamId, ownerId: '' }
}

async function managementScope(db, actor, teamId) {
  if (teamId === undefined) {
    if (actor.role !== 'super_admin') throw bad(403, '仅平台管理员可管理平台密钥')
    return arkScope(actor)
  }
  if (actor.role === 'super_admin') {
    const iam = await loadIamCapabilitySnapshot(db, actor)
    if (!iam.permissions['platform.tenant.plan.manage']?.length) throw bad(403, '无权配置公司密钥')
  } else if (actor.role !== 'admin' || actor.teamId !== teamId) {
    throw bad(403, '仅可由本公司管理员或平台管理员配置')
  }
  const [[company]] = await db.execute('SELECT id FROM tenants WHERE id=?', [teamId])
  if (!company) throw bad(404, '公司不存在')
  return { teamId: company.id, ownerId: '' }
}

/** Reads the selected skill credential for a single authorized generation request. */
export async function readArkKey(db, key, actor, skill) {
  const scope = arkScope(actor)
  const [[row]] = await db.execute(
    'SELECT encrypted_key AS encryptedKey FROM trade_ark_keys WHERE team_id=? AND owner_id=? AND skill=?',
    [scope.teamId, scope.ownerId, skill],
  )
  if (!row) throw bad(422, (skill === 'seedream' ? 'Seedream 生图' : 'Seedance 生视频') +
    '密钥尚未配置，请联系管理员在「火山技能密钥」中设置')
  return open(key, { ...scope, id: 'ark/' + skill, encryptedKey: row.encryptedKey })
}

/** Authenticated administration routes return configuration status only. */
export function arkKeyRoutes(db, key) {
  const router = express.Router({ mergeParams: true })
  router.use(route(async (req, res, next) => {
    const actor = res.locals.actor
    if (req.method !== 'GET' && req.get('x-trade-key-owner') !== actor.id)
      throw bad(409, '登录账号已切换，请重新打开密钥设置')
    res.locals.arkScope = await managementScope(db, actor, req.params.company)
    next()
  }))
  router.get('/', route(async (_req, res) => {
    const { teamId, ownerId } = res.locals.arkScope
    const [rows] = await db.execute('SELECT skill FROM trade_ark_keys WHERE team_id=? AND owner_id=?', [teamId, ownerId])
    res.json(Object.fromEntries(skills.map((skill) => [skill, rows.some(row => row.skill === skill)])))
  }))
  router.put('/:skill', route(async (req, res) => {
    const skill = skillName.parse(req.params.skill)
    const input = keyInput.safeParse(req.body)
    if (!input.success) throw bad(400, '请输入以 ark- 开头的火山方舟 Agent Plan 密钥')
    const scope = res.locals.arkScope
    const sealed = seal(key, { ...scope, id: 'ark/' + skill }, input.data.apiKey)
    await db.execute(`INSERT INTO trade_ark_keys (team_id,owner_id,skill,encrypted_key) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE encrypted_key=?`, [scope.teamId, scope.ownerId, skill, sealed, sealed])
    res.json({ ok: true })
  }))
  router.delete('/:skill', route(async (req, res) => {
    const skill = skillName.parse(req.params.skill)
    const { teamId, ownerId } = res.locals.arkScope
    await db.execute('DELETE FROM trade_ark_keys WHERE team_id=? AND owner_id=? AND skill=?', [teamId, ownerId, skill])
    res.json({ ok: true })
  }))
  return router
}
