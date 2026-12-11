import { enrollmentProgress } from './marketing-task-status.mjs'

const bucketNames = ['today', 'overdue', 'reply', 'automation']
const priority = {reply: 0, overdue: 1, automation: 2, today: 3}
const workbenchZone = 'Asia/Shanghai'
const localDay = new Intl.DateTimeFormat('en-CA', {timeZone:workbenchZone,
  year:'numeric', month:'2-digit', day:'2-digit'})
const explicitDate = /^\d{4}-\d{2}-\d{2}$/
const localTime = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/
const zonedTime = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/
const relativeTime = /^(今天|明天|后天)\s+([01]?\d|2[0-3]):([0-5]\d)$/
const dayMs = 86_400_000

function timestamp(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value !== 'string' || !zonedTime.test(value)) return NaN
  return Date.parse(value)
}

function reminder(value, anchor) {
  if (value instanceof Date) return timestamp(value)
  const text = String(value || '').trim()
  if (explicitDate.test(text)) {
    const end = Date.parse(text+'T23:59:59.999+08:00')
    return Number.isFinite(end) && localDay.format(end) === text ? end : NaN
  }
  const wall = localTime.exec(text)
  if (wall) {
    const at = Date.parse(wall[1]+'T'+wall[2]+':'+wall[3]+':'+(wall[4] || '00')+'+08:00')
    return Number.isFinite(at) && localDay.format(at) === wall[1] ? at : NaN
  }
  const relative = relativeTime.exec(text)
  const recorded = timestamp(anchor)
  if (!relative || !Number.isFinite(recorded)) return timestamp(text)
  const midnight = Date.parse(localDay.format(recorded)+'T00:00:00+08:00')
  const days = {今天:0, 明天:1, 后天:2}
  return midnight + days[relative[1]] * dayMs + Number(relative[2])*3_600_000 + Number(relative[3])*60_000
}

function automationReason(entry) {
  const progress = enrollmentProgress(entry)
  if (progress === 'review' && entry.draft?.status === 'draft') {
    return entry.draft.requiresAddressReview ? 'addressReview' : 'draftReview'
  }
  if (progress !== 'attention') return null
  switch (entry.status) {
    case 'reply_pending': return 'replyReview'
    case 'send_failed': return 'sendFailed'
    case 'send_uncertain': return 'sendUncertain'
    default: return 'taskAttention'
  }
}

function customerTarget(row, section) {
  return {type:'customer', id:row.id, customerId:row.customerId || undefined, section}
}

function activityType(event) {
  if (event.kind === 'created') return 'created'
  if (event.kind === 'note' || (event.kind === 'activity' && event.source === '手动')) return 'followup'
  if (event.kind === 'manual') return 'externalSent'
  if (event.kind === 'ownership') return event.content.startsWith('加入') ? 'claimed' : 'released'
  if (event.kind === 'stage') return 'stage'
  return null
}

/** Use the CRM projection and the existing marketing/reply ledger without changing either workflow. */
export function buildWorkbenchSummary(rows, owner, signals, now = new Date(), {visibleFollowups = false} = {}) {
  const current = now.getTime()
  const today = localDay.format(current)
  const cut = current - 7 * dayMs
  const profiles = new Map()
  const entityKeys = new Map()
  for (const row of rows) {
    const key = row.customerId ? 'customer:'+row.customerId : 'candidate:'+row.id
    if (!profiles.has(key)) profiles.set(key, row)
    entityKeys.set(row.id, key)
    if (row.customerId) entityKeys.set('customer:'+row.customerId, key)
  }
  const groups = new Map()
  const activity = new Map()
  const manualThrough = new Map()
  let undated = 0

  function addReason(key, bucket, code, time, target, details) {
    const row = profiles.get(key)
    if (!groups.has(key)) groups.set(key, {id:key, company:row.company, country:row.country, reasons:[]})
    groups.get(key).reasons.push({bucket, code, at:Number.isFinite(time) ? new Date(time).toISOString() : null, target, ...details})
  }

  function addActivity(key, row, kind, time, target, identity) {
    if (!Number.isFinite(time) || time < cut || time > current) return
    const id = JSON.stringify([key, kind, identity || time])
    if (!activity.has(id)) activity.set(id, {id, kind, company:row.company, at:new Date(time).toISOString(), target})
  }

  for (const [key, row] of profiles) {
    const mine = row.customerId && row.assignee === owner && row.poolStatus !== 'public'
    if ((mine || visibleFollowups) && row.salesStage !== 'unsuitable') {
      const due = reminder(row.nextReminder, row.reminderRecordedAt)
      if (Number.isFinite(due)) {
        const bucket = due <= current ? 'overdue' : localDay.format(due) === today ? 'today' : null
        if (bucket) addReason(key, bucket, bucket, due, customerTarget(row),
          {dateOnly:explicitDate.test(String(row.nextReminder).trim())})
      } else if (row.nextReminder) undated++
    }
    let handled = Math.max(timestamp(row.manualSent) || 0, timestamp(row.registered) || 0)
    for (const event of row.history || []) {
      const at = timestamp(event.at)
      if (event.kind === 'mail') {
        if (event.status === 'sent' || event.status === 'read') {
          addActivity(key, row, 'sent', at, customerTarget(row,'history'), event.messageId)
        } else if (event.status === 'failed') {
          addActivity(key, row, 'sendFailed', at, customerTarget(row,'history'), event.messageId)
        }
        const opened = timestamp(event.openedAt)
        addActivity(key, row, 'opened', opened, customerTarget(row,'history'), event.messageId)
        continue
      }
      const kind = activityType(event)
      if (!kind) continue
      if (kind === 'followup' && Number.isFinite(at)) handled = Math.max(handled, at)
      addActivity(key, row, kind, at, customerTarget(row,'history'))
    }
    manualThrough.set(key,handled)
  }

  const latestHuman = new Map()
  for (const reply of signals.humanReplies) {
    const key = 'customer:'+reply.customerId
    const row = profiles.get(key), at = timestamp(reply.at)
    if (!row || !Number.isFinite(at) || at > current) continue
    addActivity(key, row, 'reply', at, customerTarget(row,'history'), reply.id)
    if (row.assignee === owner && row.poolStatus !== 'public' && row.salesStage !== 'unsuitable' &&
        at > (manualThrough.get(key) || 0)) latestHuman.set(key,Math.max(at,latestHuman.get(key) || 0))
  }
  for (const [key,at] of latestHuman) {
    addReason(key,'reply','reply',at,customerTarget(profiles.get(key),'history'))
  }

  const pendingPublic = new Set()
  for (const review of signals.reviews) {
    const key = 'customer:'+review.customerId
    const row = profiles.get(key)
    if (row?.poolStatus !== 'public') continue
    pendingPublic.add(key)
    addReason(key,'automation','replyReview',timestamp(review.at),customerTarget(row,'reply'))
  }
  for (const enrollment of signals.enrollments) {
    const key = entityKeys.get(enrollment.entityId)
    const reason = automationReason(enrollment)
    if (!key || !reason || (reason === 'replyReview' && pendingPublic.has(key))) continue
    addReason(key,'automation',reason,timestamp(enrollment.updatedAt),
      {type:'task',id:enrollment.configId,enrollmentId:enrollment.id},{task:enrollment.configName})
  }

  function rank(a,b) {
    return priority[a.bucket]-priority[b.bucket] ||
      (a.bucket === 'reply' ? (b.at || '').localeCompare(a.at || '') : (a.at || '').localeCompare(b.at || ''))
  }
  const metrics = Object.fromEntries(bucketNames.map(bucket=>[bucket,0]))
  const items = [...groups.values()]
  for (const item of items) {
    item.reasons.sort(rank)
    for (const bucket of new Set(item.reasons.map(reason=>reason.bucket))) metrics[bucket]++
  }
  items.sort((a,b)=>rank(a.reasons[0],b.reasons[0]) || a.company.localeCompare(b.company,'zh-CN'))
  return {updatedAt:now.toISOString(), timeZone:workbenchZone, metrics, items, undated,
    activity:[...activity.values()].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,20)}
}
