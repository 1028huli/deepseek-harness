const byId=id=>document.getElementById(id)
const showTime=value=>value ? new Date(value).toLocaleString() : ''
const sentStatus={ sent:'已发送',failed:'发送失败',pending:'待发送',uncertain:'结果待核对',sending:'发送中' }
const progressStatus={ pending:'等待跟进',waiting:'等待发送',sending:'正在发送',replied:'已回复',
  manual_takeover:'人工接管',completed:'已完成',send_failed:'发送失败',send_uncertain:'结果待核对',
  retrying:'等待重试',unsubscribed:'已退订',complained:'已投诉',auto_reply:'自动回复',
  no_current_demand:'暂无需求',bounced_hard:'退信',unsuitable:'不合适' }
function list(id, items, format, empty) {
  byId(id).replaceChildren(...(items.length ? items.map(format) : [empty]).map(label=>{
    const row=document.createElement('li')
    row.textContent=label
    return row
  }))
}
async function load() {
  try {
    const response=await fetch('/trade-admin/api/desktop-status')
    if (response.status===401) return location.replace('/trade-admin/login')
    if (!response.ok) throw Error('暂时无法读取同步状态')
    const {actor,sync,sends,progress}=await response.json()
    byId('status').textContent=actor.name+' · '+(sync.error || (sync.lastSyncAt?'上次同步 '+showTime(sync.lastSyncAt):'等待首次同步'))
    byId('callback').hidden=!actor.webhookUrl
    if (actor.webhookUrl) byId('callback-url').value=actor.webhookUrl
    list('sends',sends,row=>[row.recipient,row.bouncedAt?'退信':row.openedAt?'已读':sentStatus[row.status] || '等待确认',
      progressStatus[row.stopReason],showTime(row.sentAt)].filter(Boolean).join(' · '),'暂无发信记录')
    list('progress',progress,row=>[row.recipient,progressStatus[row.status] || '跟进中',
      showTime(row.updatedAt)].join(' · '),'暂无营销跟进')
  } catch (error) { byId('status').textContent=error.message }
}
byId('logout').addEventListener('click',async ()=>{
  byId('logout').disabled=true
  try {
    const response=await fetch('/trade-admin/api/logout',{method:'POST',
      headers:{'content-type':'application/json','x-trade-request':'1'},body:'{}'})
    if (!response.ok) throw Error('退出失败，请重试')
    location.replace('/trade-admin/login')
  } catch (error) {
    byId('status').textContent=error.message
    byId('logout').disabled=false
  }
})
void load()
const timer=setInterval(load,15000)
window.addEventListener('pagehide',()=>clearInterval(timer),{once:true})
