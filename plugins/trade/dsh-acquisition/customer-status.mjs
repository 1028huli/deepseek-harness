export const mailLabels={collected:'待发信',sent:'已发信',replied:'已回复',reply_pending:'回复待确认',auto_reply:'自动回复'}
export const deliveryLabels={sent:'已发信',failed:'发送失败',bounced:'退信',read:'已读'}

/** @satisfies {Record<'zh'|'en', {saved:string, stageSaved:string, unconfirmed:string}>} */
export const followupMessages={
  zh:{
    saved:'跟进记录已保存',
    stageSaved:'跟进状态已保存，请核对跟进内容。',
    unconfirmed:'无法确认保存结果，请刷新后核对跟进记录',
  },
  en:{
    saved:'Follow-up saved',
    stageSaved:'Stage saved. Check the follow-up note. ',
    unconfirmed:'Could not confirm the save. Refresh to check the follow-up history.',
  },
}

/** Report a confirmed delivery or engagement state for one message. */
export function mailDeliveryStatus(dispatchStatus,{bounced=false,opened=false}={}){
  if(bounced)return 'bounced'
  if(dispatchStatus==='failed')return 'failed'
  if(dispatchStatus==='sent')return opened?'read':'sent'
  return null
}

/** Display the latest outcome while keeping reply and sales states independent. */
export function customerDeliveryStatus(row){
  if(row.mailDelivery)return row.mailDelivery.status==='bounced'?'failed':row.mailDelivery.status
  if(failed(row) || row.marketingStatus==='bounced_hard')return 'failed'
  return row.mailStatus==='sent'?'sent':null
}

export const progressLabels={
  sending:'Geeksend 发送中',
  pending:'待发送',waiting:'等待下次跟进',retrying:'等待重试',completed:'任务已结束',cancelled:'已取消发送',
  manual_takeover:'人工接管',replied:'已收到回复',auto_reply:'自动回复',no_current_demand:'暂时没需求',
  send_failed:'发送失败',send_uncertain:'发送结果待核对',bounced_hard:'硬退信',unsubscribed:'已退订',unsuitable:'已停止',complained:'已投诉'
}

/** Use the same recipient for list eligibility and task creation.
 * @param row A customer directory record.
 * @returns The selected address, or the first address still on the record.
 */
export function recipientAddress(row){
  return row.recipientEmail && row.emails?.includes(row.recipientEmail)?row.recipientEmail:row.emails?.[0]
}

/** Explain why the current address should not start a new outreach task.
 * @param row A visible customer or collected lead.
 * @returns A short reason, or an empty string when no exclusion is known.
 */
export function taskBlockReason(row){
  if(row.mailStatus==='reply_pending')return '回复待确认'
  if(row.mailDelivery?.status==='bounced')return '已退信，请核对收件地址'
  if(row.salesStage==='unsuitable'||row.stage==='unsuitable')return '不合适'
  if(['unsubscribed','complained','bounced_hard','unsuitable','manual_takeover'].includes(row.marketingStatus) ||
    ['rejected','unsubscribed','bounced'].includes(row.replyClassification))return '已停止发信'
  if(row.marketingStatus==='send_uncertain')return '投递待核对'
  if(row.replied || ['replied','auto_reply'].includes(row.mailStatus) ||
    ['replied','reply_pending','no_current_demand','auto_reply'].includes(row.marketingStatus))return '已有回复，请单独跟进'
  if(['regular','negotiating'].includes(row.salesStage))return '请单独跟进'
  if(row.marketingConfigId && !['pending','retrying','sending','waiting','completed','cancelled'].includes(row.marketingStatus))return '已有发信任务'
  const email=recipientAddress(row)
  if(row.emails && !email)return '缺少收件邮箱'
  if(email && row.emailVerification?.[email]?.status==='invalid')return '邮箱无效'
  return ''
}

export const scopeStatuses={
  collected:[['all','全部'],['unsent','待发信'],['queued','已加入任务'],
    ['send_failed','发送失败'],['send_uncertain','发送结果待核对'],['address_error','地址错误'],['unsuitable','不合适']],
  public:[['all','全部'],['unsent','待发信'],['queued','已加入任务'],['awaiting','已发信待回复'],['read','已读'],['replied','已回复'],
    ['waiting','等待下次跟进'],['completed','任务已结束'],['reply_pending','回复待确认'],['auto_reply','自动回复'],['no_current_demand','暂时没需求'],
    ['send_failed','发送失败'],['send_uncertain','发送结果待核对'],['unsuitable','不合适']],
  mine:[['all','全部销售阶段'],['talking','沟通中'],['negotiating','成交中'],['regular','熟客'],['unsuitable','不合适']]
}

const addressError=row=>row.marketingStatus==='send_failed' && /^地址无效(?:[，,]|$)/u.test(row.marketingError || '')
const failed=row=>row.marketingStatus==='send_failed' && !addressError(row)
const uncertain=row=>row.marketingStatus==='send_uncertain'
const waitingTime=row=>row.marketingError?.startsWith('发送时间：')

export function progressLabel(row){
  if(row.marketingError?.startsWith('邮箱验证：'))return row.marketingError.slice('邮箱验证：'.length)
  if(waitingTime(row))return row.marketingError.slice('发送时间：'.length)
  if(addressError(row))return '地址错误'
  return progressLabels[row.marketingStatus] || (row.queued?'已加入任务':'')
}

export function matchesStatus(row,status){
  switch(status){
    case '': case 'all': return true
    case 'unsent': return row.mailStatus==='collected' && !row.queued && !row.sent && !row.marketingConfigId && !taskBlockReason(row) && !customerDeliveryStatus(row) && !uncertain(row) && !addressError(row)
    case 'queued': return Boolean(row.queued)
    case 'sent': case 'read': return customerDeliveryStatus(row)===status
    case 'awaiting': return row.mailStatus==='sent' && ['sent','read'].includes(customerDeliveryStatus(row))
    case 'replied': return row.mailStatus==='replied'
    case 'reply_pending': case 'auto_reply': return row.mailStatus===status
    case 'manual': return Boolean(row.manualSent || row.registered)
    case 'taskSent': return Boolean(row.taskSent)
    case 'address_error': return addressError(row) || row.emailVerification?.[recipientAddress(row)]?.status==='invalid'
    case 'send_failed': return customerDeliveryStatus(row)==='failed'
    case 'send_uncertain': return uncertain(row)
    case 'waiting': return row.marketingStatus==='waiting' && !waitingTime(row)
    case 'talking': case 'negotiating': case 'regular': case 'unsuitable': return row.salesStage===status
    default: return row.marketingStatus===status
  }
}

export function matchesCustomerFilters(row,scope,status,grade){
  if(!matchesStatus(row,status))return false
  if(scope!=='mine')return true
  if(!grade)return true
  return grade==='unrated' ? row.salesStage==='regular' && !row.grade : row.grade===grade
}

export function scopeStatistics(scope,rows){
  const definitions={
    collected:[['待发信',['unsent']],['已加入任务',['queued']],['已发信',['sent','read']],['失败/待核对',['address_error','send_failed','send_uncertain']]],
    public:[['已发信待回复',['awaiting']],['自动回复',['auto_reply']],['回复待确认',['reply_pending']],['任务已结束',['completed']]],
    mine:[['沟通中',['talking']],['成交中',['negotiating']],['熟客',['regular']]]
  }
  return definitions[scope].map(([label,statuses])=>[label,rows.filter(row=>statuses.some(status=>matchesStatus(row,status))).length])
}
