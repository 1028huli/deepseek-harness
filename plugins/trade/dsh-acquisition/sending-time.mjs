import cities from 'city-timezones'
import countries from 'countries-and-timezones'

const clean = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu,'').trim().toLowerCase()
const countryNames=new Map(), cityIndex=new Map(), provinceIndex=new Map()
const labelEn=new Intl.DisplayNames('en',{type:'region'}), labelZh=new Intl.DisplayNames('zh',{type:'region'})
for(const {id,name} of Object.values(countries.getAllCountries())) {
  for(const label of [id,name,labelEn.of(id),labelZh.of(id)]) countryNames.set(clean(label),id)
}
for(const [name,code] of Object.entries({uk:'GB',england:'GB',britain:'GB',usa:'US','u.s.a.':'US',uae:'AE','u.a.e.':'AE'})) countryNames.set(name,code)
function index(map,name,record) {
  const key=clean(name)
  if(!key)return
  if(!map.has(key))map.set(key,[])
  map.get(key).push(record)
}
for(const record of cities.cityMapping) {
  if(!record.timezone)continue
  for(const name of new Set([record.city,record.city_ascii]))index(cityIndex,name,record)
  for(const name of new Set([record.province,record.state_ansi]))index(provinceIndex,name,record)
}
const regionalNames={悉尼:'Sydney',洛杉矶:'Los Angeles',纽约:'New York',旧金山:'San Francisco',东京:'Tokyo',伦敦:'London',巴黎:'Paris',柏林:'Berlin',迪拜:'Dubai',墨尔本:'Melbourne',多伦多:'Toronto'}
const defaultZones={DE:'Europe/Berlin',NL:'Europe/Amsterdam',GB:'Europe/London',JP:'Asia/Tokyo',AE:'Asia/Dubai',FR:'Europe/Paris'}
const validZones=new Set(Intl.supportedValuesOf('timeZone').concat('UTC'))
export function validZone(zone) {
  if(validZones.has(zone))return true
  if(typeof zone!=='string' || !/^[A-Za-z_]+\/[A-Za-z_/-]+$/.test(zone))return false
  try {new Intl.DateTimeFormat('en',{timeZone:zone});return true} catch {return false}
}
function uniqueZone(records) {
  const zones=new Set(records.map(r=>r.timezone))
  return zones.size===1 ? [...zones][0] : ''
}

/** Resolve a published company address. Ambiguous cities and multi-zone countries need an override. */
export function resolveLocation({region='',address='',country='',probeCountry='',directoryCountry='',override=''}) {
  if(override && validZone(override))return {zone:override,basis:'人工设置'}
  const location=[region,address].filter(Boolean).map(v=>String(v).split(/;|；|\bserv(?:es|ing)\b|服务市场|业务覆盖/i)[0]).join(', ')
  const chunks=location.split(/[,，/\n|]+/).map(v=>clean(v)).filter(Boolean)
  const declared=[country,directoryCountry,probeCountry].map(v=>countryNames.get(clean(v))).filter(Boolean)
  const addressCountries=chunks.filter(v=>v.length>2 || !provinceIndex.has(v)).map(v=>countryNames.get(v)).filter(Boolean)
  const candidates=new Set([...declared,...addressCountries])
  if(candidates.size>1)return {zone:'',basis:'地址中的国家信息不一致'}
  const iso=[...candidates][0]
  const locations=chunks.filter(v=>!countryNames.has(v)||provinceIndex.has(v))
  const byCountry=items=>items.filter(r=>!iso || r.iso2===iso)
  const provinces=locations.flatMap(v=>byCountry(provinceIndex.get(v)||[]))
  const provinceKeys=new Set(provinces.map(p=>p.iso2+':'+p.province))
  const matches=locations.flatMap(v=>{
    const name=clean(regionalNames[v]||v)
    const words=name.split(/\s+/)
    // A postal address can contain a city followed by a postal code.
    const plain=words.filter(part=>!/^\d[\w-]*$/.test(part)).join(' ')
    const metro=plain.replace(/^(?:greater|northwest|northeast|southwest|southeast|metro)\s+/,'')
    return byCountry(cityIndex.get(name)||cityIndex.get(plain)||cityIndex.get(metro)||[])
  }).filter(r=>!provinceKeys.size||provinceKeys.has(r.iso2+':'+r.province))
  const zone=uniqueZone(matches)||(!matches.length && iso ? uniqueZone(provinces) : '')
  if(zone && validZone(zone))return {zone,basis:location}
  const zones=iso ? countries.getCountry(iso)?.timezones || [] : []
  const single=defaultZones[iso] || (zones.length===1 && zones[0])
  return single && validZone(single) ? {zone:single,basis:labelZh.of(iso)} : {zone:'',basis:location||country||directoryCountry||'缺少公司所在地'}
}

const clocks=new Map()
function localParts(time,zone) {
  if(!clocks.has(zone))clocks.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}))
  const parts=Object.fromEntries(clocks.get(zone).formatToParts(time).map(p=>[p.type,Number(p.value)]))
  return new Date(Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second))
}
const weekday=d=> d.getUTCDay()!==0 && d.getUTCDay()!==6
/** Return the last instant of this local delivery window, or a reason to keep the message queued. */
export function deliveryWindow(enabled,zone,now=new Date()) {
  if(!enabled)return {}
  if(!zone)return {detail:'待确认客户时区，请在客户跟进中设置'}
  const local=localParts(now,zone),hour=local.getUTCHours()
  const end=hour>=8 && hour<10 ? 10 : hour>=13 && hour<15 ? 15 : 0
  if(!weekday(local)||!end)return {detail:'等待客户当地工作日发送时段 · '+zone}
  const close=new Date(local);close.setUTCHours(end,0,0,0)
  return {windowEnds:Math.floor(now.getTime()/1000)*1000+close.getTime()-local.getTime()}
}
/** Count weekdays from actual delivery, preserving the recipient's local wall-clock time across DST. */
export function intervalElapsed(sentAt,days,zone,now=new Date()) {
  const local=localParts(new Date(sentAt),zone || 'Asia/Shanghai')
  for(let left=days;left;) {local.setUTCDate(local.getUTCDate()+1);if(weekday(local))left--}
  return localParts(now,zone || 'Asia/Shanghai')>=local
}
