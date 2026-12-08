import {createHash,randomUUID} from 'node:crypto'
import {deliveryWindow,intervalElapsed} from './sending-time.mjs'
import {letterContent} from './first-letters.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
export function nextFollowup(policy,thread,history,zone,now=new Date()) {
  if(!thread || thread.blocked || thread.manuallySent)return null
  if(thread.replied){
    if(!policy.reply || !thread.reply)return null
    return {kind:'reply',key:hash(thread.reply.id),round:0,reference:thread.reply.id}
  }
  const sent=history.filter(d=>d.kind==='silent' && d.status==='sent')
  const round=sent.length+1
  if(!policy.silent || round>policy.rounds || !intervalElapsed(thread.lastSentAt,policy.days,zone,now))return null
  return {kind:'silent',key:hash('round:'+round),round,reference:thread.lastMessageId}
}

export function followupQueue(pool,{team,owner},{policies,readThreads,check,write,send}) {
  async function list() {
    const [rows]=await pool.execute(`SELECT f.*,p.candidate_id,p.customer_id,p.recipient FROM dsh_mail_followups f
      JOIN dsh_first_letters p ON p.id=f.parent_id WHERE p.team_id=? AND p.owner_id=? ORDER BY f.attempted_at,f.id`,[team,owner])
    return rows
  }
  async function finish(doc,status,detail='',sentAt=null) {
    await pool.execute('UPDATE dsh_mail_followups SET status=?,detail=?,sent_at=?,attempted_at=UTC_TIMESTAMP(3),revision=revision+1 WHERE id=?',
      [status,detail.slice(0,500),sentAt?new Date(sentAt):null,doc.id])
  }
  async function retry(item){
    const [r]=await pool.execute(`UPDATE dsh_mail_followups f JOIN dsh_first_letters p ON p.id=f.parent_id
      SET f.status=IF(f.status='write_failed','writing','queued'),f.detail='',f.revision=f.revision+1
      WHERE p.team_id=? AND p.owner_id=? AND f.id=? AND f.revision=? AND f.status IN ('write_failed','send_failed')`,[team,owner,item?.id??null,item?.revision??null])
    if(!r.affectedRows)throw Object.assign(Error('跟进状态已变化，请刷新'),{status:409})
  }
  async function tick(rows,parents,policy) {
    const sent=parents.filter(p=>p.status==='sent')
    if(!sent.length)return
    const docs=await list()
    // A lost acknowledgment must be reconciled even when the policy was switched off.
    for(const doc of docs.filter(d=>d.status==='sending')){
      const result=await send({...doc,followup:true},true)
      if(result.status==='absent')await finish(doc,'queued')
      else if(['sent','uncertain'].includes(result.status))await finish(doc,result.status,result.detail,result.sentAt)
      else throw Error('邮件中心未确认跟进投递结果')
      return
    }
    if(!policy.reply && !policy.silent) {
      if(docs.some(d=>['queued','writing'].includes(d.status)))await pool.execute(`UPDATE dsh_mail_followups f JOIN dsh_first_letters p ON p.id=f.parent_id
        SET f.detail='跟进策略已关闭，已暂停' WHERE p.team_id=? AND p.owner_id=? AND f.status IN ('queued','writing')`,[team,owner])
      return
    }
    const threads=await readThreads(sent.map(d=>d.id))
    const work=[]
    for(const parent of sent){
      const row=rows.find(r=>r.id===parent.candidate_id)
      const owned=row&&row.candidateOwner===owner&&(!row.assignee||row.assignee===owner)&&row.poolStatus!=='public'&&row.stage!=='unsuitable'&&row.emails.includes(parent.recipient)
      const history=docs.filter(d=>d.parent_id===parent.id),thread=threads[parent.id]
      const alreadyContacted=Boolean(row?.replied || row?.registered && new Date(row.registered)>new Date(parent.sent_at))
      const target=owned && (!alreadyContacted || thread?.replied) && nextFollowup(policy,thread,history,row.location?.zone)
      for(const pending of history.filter(d=>['queued','writing'].includes(d.status))){
        if(!policy[pending.kind]){if(pending.detail!=='跟进策略已关闭，已暂停')await finish(pending,pending.status,'跟进策略已关闭，已暂停');continue}
        if(!owned || thread?.blocked || thread?.manuallySent || (pending.kind==='silent' && (thread?.replied || alreadyContacted)) || (pending.kind==='reply' && thread && target?.key!==pending.trigger_key)){
          await finish(pending,'cancelled','客户状态或邮件会话已变化，已停止此封跟进')
        }else if(!target && pending.detail!=='等待跟进间隔或轮次配置')await finish(pending,pending.status,'等待跟进间隔或轮次配置')
      }
      if(!target)continue
      const doc=history.find(d=>d.kind===target.kind&&d.trigger_key===target.key)
      if(doc && !['queued','writing'].includes(doc.status))continue
      work.push({parent,row,thread,target,doc})
    }
    // Recheck queued work ahead of new compositions, rotating time- or quota-deferred items.
    work.sort((a,b)=>Number(Boolean(b.doc?.status==='queued'&&!b.doc.detail))-Number(Boolean(a.doc?.status==='queued'&&!a.doc.detail))||
      Number(a.doc?.attempted_at||0)-Number(b.doc?.attempted_at||0))
    const item=work[0]
    if(!item)return
    const {parent,row,thread,target}=item
    let doc=item.doc
    if(!doc){
      const id=randomUUID()
      await pool.execute("INSERT INTO dsh_mail_followups(id,parent_id,trigger_key,kind,round_no,status,body) VALUES (?,?,?,?,?,'writing','')",[id,parent.id,target.key,target.kind,target.round])
      doc={id,status:'writing'}
    }
    if(doc.status==='writing'){
      const skill=target.kind==='reply'?policy.replySkill:policy.silentSkill
      try{
        const {subject,body}=letterContent(await write(row,parent.recipient,skill,{kind:target.kind,round:target.round,first:{subject:parent.subject,body:parent.body},previous:docs.filter(d=>d.parent_id===parent.id&&d.status==='sent').map(d=>({subject:d.subject,body:d.body})).slice(-3),reply:thread.reply,history:thread.history}))
        await pool.execute("UPDATE dsh_mail_followups SET status='queued',subject=?,body=?,skill_name=?,detail='',revision=revision+1 WHERE id=?",[subject,body,skill.mode==='imported'?skill.name:'系统默认',doc.id])
      }catch(err){await finish(doc,'write_failed',err.message)}
      return
    }
    const guard=await check(row,parent.recipient,target.kind)
    if(guard.detail){await finish(doc,'send_failed',guard.detail);return}
    const current=await policies.get()
    const currentTarget=nextFollowup(current,thread,docs.filter(d=>d.parent_id===parent.id),row.location?.zone)
    if(currentTarget?.key!==target.key){await finish(doc,'queued','跟进策略已变化，等待重新核对');return}
    const window=deliveryWindow(current.timed,current.zones[row.zoneKey]||row.detectedZone)
    if(window.detail){await finish(doc,'queued',window.detail);return}
    await finish(doc,'sending')
    const result=await send({...doc,...window,candidate_id:parent.candidate_id,recipient:parent.recipient,parent_id:parent.id,followup:true,kind:target.kind,reference:target.reference},false)
    if(!['queued','sent','send_failed','uncertain','cancelled'].includes(result?.status))throw Error('邮件中心未确认跟进投递结果')
    await finish(doc,result.status,result.detail,result.sentAt)
  }
  return {tick,list,retry}
}
