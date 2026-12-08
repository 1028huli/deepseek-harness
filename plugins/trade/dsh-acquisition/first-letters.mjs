import { createHash, randomUUID } from 'node:crypto'

import {deliveryWindow} from './sending-time.mjs'

const bad = (status, message) => Object.assign(new Error(message), { status })
const defaults = { automatic: false, mode: 'default', name: '', text: '', revision: 0 }
const scope = 'team_id=? AND owner_id=?'

/** Validate the instruction document before storing it or passing it to the writer. */
export function parseSettings(input) {
  if (!input || typeof input.automatic !== 'boolean' || !['default','imported'].includes(input.mode)
    || !Number.isSafeInteger(input.revision) || input.revision < 0) throw bad(400,'配置无效，请重新打开配置')
  const { name, text } = input
  if (typeof name !== 'string' || typeof text !== 'string' || name.length > 160
    || Buffer.byteLength(text) > 32768 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(text)
    || ((input.mode === 'imported' || name || text) && (!name.toLowerCase().endsWith('.md') || !text.trim())))
    throw bad(400,'请选择非空的 UTF-8 Markdown 技能文件，最大 32 KB')
  return { ...input, name: name.trim(), text: text.trim() }
}

export function letterContent(input) {
  const subject = typeof input?.subject === 'string' && input.subject.trim()
  const body = typeof input?.body === 'string' && input.body.trim()
  if (!subject || subject.length > 160 || /[\r\n]/.test(subject) || !body || body.length > 6000)
    throw bad(400,'请填写单行主题（最多 160 字）和正文（最多 6000 字）')
  return {subject,body}
}

function eligible(row, owner) {
  return row.candidate && row.candidateOwner === owner && (!row.assignee || row.assignee === owner)
    && row.poolStatus !== 'public' && !row.sent && !row.replied && !row.queued && !['unsuitable','regular','negotiating'].includes(row.stage)
}

export function firstLetters(pool, {owner, team}, {readRows, write, check, send, policies, follows}) {
  const ids = [team,owner]
  const lock = 'first-letter:' + createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0,40)
  async function settings(db=pool) {
    const [[row]] = await db.execute('SELECT automatic,skill_mode AS mode,skill_name AS name,skill_text AS text,revision FROM dsh_first_letter_settings WHERE '+scope, ids)
    return row ? {...row, automatic:Boolean(row.automatic)} : {...defaults}
  }
  async function saveSettings(input) {
    const s = parseSettings(input)
    await pool.execute("INSERT INTO dsh_first_letter_settings(team_id,owner_id,skill_text) VALUES (?,?,'') ON DUPLICATE KEY UPDATE team_id=team_id",ids)
    const [result] = await pool.execute('UPDATE dsh_first_letter_settings SET automatic=?,skill_mode=?,skill_name=?,skill_text=?,revision=revision+1 WHERE '+scope+' AND revision=?',
      [s.automatic,s.mode,s.name,s.text,...ids,s.revision])
    if (!result.affectedRows) throw bad(409,'配置已更新，请重新打开')
  }
  async function list() {
    const [items] = await pool.execute(`SELECT l.id,candidate_id,customer_id,recipient,IF(r.letter_id IS NULL,l.status,'rewriting') AS status,
      l.skill_name,subject,body,detail,sent_at,attempted_at,revision FROM dsh_first_letters l
      LEFT JOIN dsh_first_letter_rewrites r ON r.letter_id=l.id WHERE `+scope+' ORDER BY created_at,l.id',ids)
    return items
  }
  /** Capture the confirmed skill and draft revisions together while keeping the original text. */
  async function rewrite(input) {
    if(!Number.isSafeInteger(input?.skillRevision) || !Array.isArray(input.items) || !input.items.length ||
      input.items.some(item=>typeof item?.id!=='string' || item.id.length!==36 || !Number.isSafeInteger(item.revision)))
      throw bad(400,'请选择需要重写的首封草稿')
    const db=await pool.getConnection()
    try {
      await db.beginTransaction()
      const skill=await settings(db)
      if(skill.revision!==input.skillRevision)throw bad(409,'写信配置已变更，请重新打开一键重写')
      const items=[...input.items].sort((a,b)=>a.id.localeCompare(b.id))
      for(let start=0;start<items.length;start+=500){
        const batch=items.slice(start,start+500)
        const [updated]=await db.query("UPDATE dsh_first_letters SET status='writing',detail='',revision=revision+1 WHERE "+scope+
          " AND status='draft' AND (id,revision) IN (?)",[...ids,batch.map(d=>[d.id,d.revision])])
        if(updated.affectedRows!==batch.length)throw bad(409,'草稿已变化，请刷新名单后重新选择')
        await db.query('INSERT INTO dsh_first_letter_rewrites(letter_id,skill_mode,skill_name,skill_text) SELECT id,?,?,? FROM dsh_first_letters WHERE '+scope+' AND id IN (?)',
          [skill.mode,skill.name,skill.mode==='imported'?skill.text:'',...ids,batch.map(d=>d.id)])
      }
      await db.commit()
    } catch(err){await db.rollback();throw err} finally{db.release()}
  }
  async function edit(input) {
    if (!Array.isArray(input?.items) || !input.items.length || input.items.length>500) throw bad(400,'请选择 1 至 500 封开发信')
    const db = await pool.getConnection()
    try {
      await db.beginTransaction()
      for (const item of input.items) {
        if (typeof item?.id !== 'string' || !Number.isSafeInteger(item.revision)) throw bad(400,'开发信参数无效')
        let sql, params = []
        if (input.action==='save') {
          const content = letterContent(item)
          sql = "SET subject=?,body=?"; params = [content.subject,content.body]
        } else if (input.action==='queue') sql = "SET status='queued',detail=''"
        else if (input.action==='retry') sql = "SET status=IF(status='write_failed','writing','queued'),detail=''"
        else throw bad(400,'未知的开发信操作')
        const states = input.action==='retry' ? "('write_failed','send_failed')" : "('draft')"
        const [result] = await db.execute('UPDATE dsh_first_letters '+sql+',revision=revision+1 WHERE '+scope+' AND id=? AND revision=? AND status IN '+states,[...params,...ids,item.id,item.revision])
        if (!result.affectedRows) throw bad(409,'开发信状态已变化，请刷新列表')
      }
      await db.commit()
    } catch (err) { await db.rollback(); throw err } finally { db.release() }
  }
  async function tick() {
    let deliveryError
    const db = await pool.getConnection()
    try {
      const [[claim]] = await db.execute('SELECT GET_LOCK(?,0) AS acquired',[lock])
      if (!claim.acquired) return
      const rows = await readRows()
      const documents = await list()
      const byCustomer = new Map(documents.filter(d=>d.customer_id).map(d=>[d.customer_id,d]))
      const byCandidate = new Map(documents.map(d=>[d.candidate_id,d]))
      const config = await settings()
      for (const row of rows.filter(r=>eligible(r,owner) && r.emails.length)) {
        const existing = byCustomer.get(row.customerId) || byCandidate.get(row.id)
        if (existing) {
          if (row.customerId && !existing.customer_id) {
            await db.execute('UPDATE dsh_first_letters SET customer_id=? WHERE id=?',[row.customerId,existing.id])
            existing.customer_id=row.customerId; byCustomer.set(row.customerId,existing)
          }
          continue
        }
        const doc = {id:randomUUID(),candidate_id:row.id,customer_id:row.customerId || null,recipient:row.emails[0],status:'writing'}
        await db.execute("INSERT INTO dsh_first_letters(id,team_id,owner_id,candidate_id,customer_id,recipient,status,skill_name,body,created_at) VALUES (?,?,?,?,?,?,'writing','','',UTC_TIMESTAMP(3))",
          [doc.id,...ids,doc.candidate_id,doc.customer_id,doc.recipient])
        documents.push(doc); byCandidate.set(row.id,doc)
        if (row.customerId) byCustomer.set(row.customerId,doc)
      }
      function source(doc) {
        const matches=r=>eligible(r,owner) && r.emails.includes(doc.recipient)
          && (!byCustomer.has(r.customerId) || byCustomer.get(r.customerId).id===doc.id)
        return rows.find(r=>r.id===doc.candidate_id && matches(r))
          || rows.find(r=>doc.customer_id && r.customerId===doc.customer_id && matches(r))
      }
      const dispatch = documents.find(d=>d.status==='sending') || documents.filter(d=>d.status==='queued').sort((a,b)=>Number(a.attempted_at)-Number(b.attempted_at))[0]
      async function dispatchOne() {
        if (!dispatch) return
        // Reconcile an interrupted handoff by its durable request id before considering another send.
        const row = source(dispatch)
        let result
        if (dispatch.status==='sending') result = await send(dispatch,true)
        if (!result || result.status==='absent') {
          if (!row) result = {status:'send_failed',detail:'客户归属、邮箱或发信记录已变化，请核对'}
          else {
            const guard = await check(row,dispatch.recipient)
            if (guard.detail) result = {status:'send_failed',detail:guard.detail}
            else {
              const policy=await policies?.get()
              const window=deliveryWindow(policy?.timed,policy?.zones[row.zoneKey]||row.detectedZone)
              if(window.detail)result={status:'queued',detail:window.detail}
              else {
                await db.execute("UPDATE dsh_first_letters SET status='sending',revision=revision+1 WHERE id=? AND status='queued'",[dispatch.id])
                result = await send({...dispatch,...window},false)
              }
            }
          }
        }
        if (!['queued','sent','send_failed','uncertain'].includes(result?.status)) throw Error('邮件中心未确认发送结果')
        await db.execute('UPDATE dsh_first_letters SET status=?,detail=?,sent_at=?,attempted_at=UTC_TIMESTAMP(3),revision=revision+1 WHERE id=?',[result.status,(result.detail || '').slice(0,500),result.sentAt ? new Date(result.sentAt) : null,dispatch.id])
      }
      try { await dispatchOne() } catch (err) { deliveryError=err }
      const draft = documents.find(d=>d.status==='rewriting') || documents.find(d=>d.status==='writing')
      if (draft) {
        const row = source(draft)
        const rewriting=draft.status==='rewriting'
        let skill=config
        if(rewriting){
          const [[saved]]=await db.execute('SELECT skill_mode AS mode,skill_name AS name,skill_text AS text FROM dsh_first_letter_rewrites WHERE letter_id=?',[draft.id])
          skill=saved
        }
        let content,issue
        try {
          if (!row) throw Error('客户归属、邮箱或发信记录已变化，请核对')
          content=letterContent(await write(row,draft.recipient,skill))
        } catch (err) {
          issue=(rewriting?'重写失败，已保留原稿。':'')+String(err.message)
        }
        await db.beginTransaction()
        try {
          if(content){
            const skillName=skill.mode==='imported'?skill.name:'系统默认'
            await db.execute(`UPDATE dsh_first_letters l SET subject=?,body=?,skill_name=?,detail='',
              status=IF(? OR NOT EXISTS(SELECT 1 FROM dsh_first_letter_settings s WHERE s.team_id=l.team_id AND s.owner_id=l.owner_id AND s.automatic),'draft','queued'),
              revision=revision+1 WHERE id=? AND status='writing'`,[content.subject,content.body,skillName,rewriting,draft.id])
          }else{
            await db.execute("UPDATE dsh_first_letters SET status=?,detail=?,revision=revision+1 WHERE id=? AND status='writing'",
              [rewriting?'draft':'write_failed',issue.slice(0,500),draft.id])
          }
          if(rewriting)await db.execute('DELETE FROM dsh_first_letter_rewrites WHERE letter_id=?',[draft.id])
          await db.commit()
        }catch(err){await db.rollback();throw err}
      }
      if(follows)await follows.tick(rows,documents,await policies.get())
      if (deliveryError) throw deliveryError
    } finally {
      try { await db.execute('SELECT RELEASE_LOCK(?)',[lock]) } finally { db.release() }
    }
  }
  return {settings,saveSettings,list,edit,rewrite,tick}
}
