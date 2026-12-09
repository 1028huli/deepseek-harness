export const taskStatuses = {running:'运行中',paused:'已暂停',done:'已完成',cancelled:'已取消'}

export const taskProgressLabels = {
  preparing:'待生成', review:'待审阅', queued:'待发送', following:'待跟进',
  done:'已处理', attention:'待处理', stopped:'已停止'
}

const awaiting = new Set(['pending','waiting','auto_reply','no_current_demand','retrying'])
const stopped = new Set(['manual_takeover','unsubscribed','bounced_hard','complained','unsuitable'])

export function enrollmentProgress(enrollment) {
  const {status,lastError,draft,touchCount} = enrollment
  if (status==='sending') return 'queued'
  if (lastError==='已跳过此封') return 'stopped'
  if (draft?.requiresAddressReview && (draft.round || 1)===(touchCount || 0)+1 && awaiting.has(status)){
    if (draft.status==='draft' || draft.status==='rewrite') return 'review'
    if (draft.status==='queued' && !lastError) return 'queued'
  }
  if (status==='reply_pending' || status==='send_failed' || status==='send_uncertain' || /邮箱验证：|Geeksend 发件账号待配置|营业时间待确认|客户时区待确认|客户归属待处理|归属待人工确认/.test(lastError || '')) return 'attention'
  if (stopped.has(status)) return 'stopped'
  if (status==='completed' || status==='replied') return 'done'
  if (!awaiting.has(status)) return 'stopped'
  if (touchCount>0) return 'following'
  if (draft?.status==='draft') return 'review'
  if (draft?.status==='queued') return 'queued'
  return 'preparing'
}

export function summarizeTask(rules, status, enrollments) {
  const byTarget = new Map(enrollments.map(entry=>[entry.entityId,entry]))
  const missing = rules?.mode==='manual' ? [...new Set(rules.candidateIds || [])].filter(id=>!byTarget.has(id)).length : 0
  const counts = Object.fromEntries(Object.keys(taskProgressLabels).map(key=>[key,0]))
  let sent=0, replied=0, messages=0
  for (const entry of byTarget.values()) {
    counts[enrollmentProgress(entry)]++
    if (entry.touchCount>0) sent++
    if (entry.status==='replied') replied++
    messages+=entry.touchCount || 0
  }
  counts[status==='done' || status==='cancelled'?'stopped':'preparing']+=missing
  return {total:byTarget.size+missing,sent,replied,messages,counts}
}

export function taskRuleTags(rules={}) {
  const writing={first:'首次写信',silent:'未回复后发件',reply:'回复后发件'}[rules.firstSkillKind] || '首次写信'
  const timing=rules.sendTime==='verified_business' || (!rules.sendTime && rules.businessHours) ? '上班时间发送' : '立即发送'
  const workflow=rules.reviewFirst?'草稿审阅':rules.autoDraft?'自动投递':'直接投递'
  return [
    {label:writing,title:rules.firstSkill?.name ? '写信 Skill：'+rules.firstSkill.name : '系统默认写信 Skill',type:'skill'},
    {label:timing,title:!rules.sendTime && rules.businessHours?'旧任务使用原发送窗口':'',type:'timing'},
    {label:rules.followUp?'未回复继续跟进':'仅发送首封',type:'scope'},
    {label:workflow,type:'workflow'}
  ]
}
