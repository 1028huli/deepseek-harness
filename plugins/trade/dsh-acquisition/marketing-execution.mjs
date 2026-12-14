export const executionSteps = [
  ['address','收件地址检查'],
  ['context','整理企业资料'],
  ['skill','加载写信 Skill'],
  ['writing','生成定制邮件'],
  ['gate','审阅与发送条件'],
  ['delivery','投递与跟进']
]

/** Short-lived worker checkpoints. The draft and delivery ledgers remain the durable records. */
export function marketingExecution(limit=10_000) {
  const attempts=new Map()
  return {
    current(id){return attempts.get(id) || null},
    begin(id,round){
      const attempt={round,steps:{}}
      attempts.delete(id)
      attempts.set(id,attempt)
      if(attempts.size>limit)attempts.delete(attempts.keys().next().value)
      return (step,state,detail)=>{
        attempt.steps[step]={state,detail,at:new Date().toISOString()}
      }
    }
  }
}

export function executionView(entry,attempt) {
  if(entry?.status==='cancelled')return []
  const steps={...attempt?.steps}
  const draft=entry?.draft
  if(entry?.status==='sending')steps.delivery={state:'waiting',detail:'等待 Geeksend 确认发送结果'}
  else if(steps.delivery?.state==='waiting' && /Geeksend/.test(steps.delivery.detail) && entry?.touchCount>=attempt?.round){
    steps.delivery={state:'done',detail:'Geeksend 已确认发送成功'}
  }else if(steps.delivery?.state==='waiting' && /Geeksend/.test(steps.delivery.detail) && ['send_failed','send_uncertain'].includes(entry?.status)){
    steps.delivery={state:entry.status==='send_failed'?'failed':'waiting',detail:entry.lastError}
  }
  if(!steps.address && entry?.status==='send_failed' && entry.lastError?.startsWith('地址无效')){
    steps.address={state:'failed',detail:'没有可用收件地址'}
  }
  if(!steps.address && entry?.lastError?.startsWith('邮箱验证：')){
    steps.address={state:'waiting',detail:entry.lastError.slice('邮箱验证：'.length)}
  }
  if(draft?.requiresAddressReview && draft.status==='draft' && (draft.round || 1)===(entry?.touchCount || 0)+1){
    steps.address={state:'waiting',detail:'邮箱无法确认'}
    steps.writing={state:'done',detail:'主题和正文已保存'}
    steps.gate={state:'waiting',detail:'等待审阅并入队'}
  }
  if(!steps.writing && draft && !attempt){
    steps.writing={state:'done',detail:'已有邮件内容'}
  }
  if(!entry?.touchCount && draft?.status==='draft' && (!steps.gate || steps.gate.state==='waiting')){
    steps.gate={state:'waiting',detail:'等待人工审阅并入队'}
  }
  if(!entry?.touchCount && draft?.status==='queued' && steps.gate?.detail==='等待人工审阅并入队'){
    steps.gate={state:'waiting',detail:'已入队，等待执行检查'}
  }
  if(entry?.lastError?.startsWith('发送时间：') && (!steps.gate || steps.gate.state==='waiting')){
    steps.gate={state:'waiting',detail:entry.lastError.slice('发送时间：'.length)}
  }
  if(entry?.touchCount && !attempt){
    steps.delivery={state:'done',detail:`已有 ${entry.touchCount} 封发信记录`}
  }
  return executionSteps.map(([key,label])=>({key,label,...(steps[key] || {state:'pending'})}))
}
