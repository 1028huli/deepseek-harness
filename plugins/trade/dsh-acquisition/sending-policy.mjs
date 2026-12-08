import {parseSettings} from './first-letters.mjs'
import {validZone,resolveLocation} from './sending-time.mjs'

const emptySkill=()=>({mode:'default',name:'',text:''})
export const defaultPolicy=()=>({timed:false,reply:false,silent:false,rounds:2,days:2,replySkill:emptySkill(),silentSkill:emptySkill(),revision:0})
const bad=(status,message)=>Object.assign(Error(message),{status})
export function parsePolicy(input) {
  if(!input || ['timed','reply','silent'].some(k=>typeof input[k]!=='boolean') || !Number.isSafeInteger(input.revision) || input.revision<0)throw bad(400,'发信策略配置无效')
  if(!Number.isSafeInteger(input.rounds)||input.rounds<1||input.rounds>30 || !Number.isSafeInteger(input.days)||input.days<1||input.days>365)throw bad(400,'请填写 1–30 轮和 1–365 个工作日')
  function skill(value) {
    const {mode,name,text}=parseSettings({...value,automatic:false,revision:0})
    return {mode,name,text}
  }
  return {timed:input.timed,reply:input.reply,silent:input.silent,rounds:input.rounds,days:input.days,
    replySkill:skill(input.replySkill),silentSkill:skill(input.silentSkill)}
}
export function sendingPolicies(pool,owner,team) {
  const scope=[team,owner]
  async function ensure(){
    await pool.execute("INSERT INTO dsh_sending_policies(team_id,owner_id,policy,zones) VALUES (?,?,JSON_OBJECT(),JSON_OBJECT()) ON DUPLICATE KEY UPDATE team_id=team_id",scope)
  }
  async function get(){
    const [[row]]=await pool.execute('SELECT policy,zones,revision FROM dsh_sending_policies WHERE team_id=? AND owner_id=?',scope)
    return {...defaultPolicy(),...row?.policy,zones:row?.zones || {},revision:row?.revision||0}
  }
  async function save(value) {
    const policy=parsePolicy(value)
    await ensure()
    const [result]=await pool.execute('UPDATE dsh_sending_policies SET policy=?,revision=revision+1 WHERE team_id=? AND owner_id=? AND revision=?',[JSON.stringify(policy),...scope,value.revision])
    if(!result.affectedRows)throw bad(409,'发信策略已修改，请重新打开配置')
  }
  async function setZone(id,zone) {
    if(typeof id!=='string'||typeof zone!=='string'||(zone && !validZone(zone)))throw bad(400,'请选择有效的 IANA 时区')
    await ensure()
    const path='$.'+JSON.stringify(id)
    await pool.execute('UPDATE dsh_sending_policies SET zones=IF(?=\'\',JSON_REMOVE(zones,?),JSON_SET(zones,?,?)) WHERE team_id=? AND owner_id=?',[zone,path,path,zone,...scope])
  }
  return {get,save,setZone}
}

/** Join collection profiles by verified website or a unique company name within the same account. */
export async function companyLocations(pool,owner,team,rows,zones) {
  const [[table]]=await pool.execute("SELECT COUNT(*) AS present FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='acquisition_company_directory'")
  const [profiles]=table.present ? await pool.execute("SELECT domain_key,profile->>'$.company' AS company,profile->>'$.country' AS country,profile->>'$.region' AS region FROM acquisition_company_directory WHERE team_id=? AND owner_id=?",[team,owner]) : [[]]
  const byDomain=new Map(), byName=new Map()
  for(const p of profiles) {
    if(p.domain_key)byDomain.set(p.domain_key.toLowerCase(),p)
    const key=p.company?.trim().toLowerCase()
    byName.set(key,byName.has(key)?null:p)
  }
  for(const row of rows) {
    let domain=''
    try{domain=new URL(/^https?:\/\//i.test(row.website)?row.website:'https://'+row.website).hostname.toLowerCase().replace(/^www\./,'')}catch (invalidWebsite) { /* Some collected profiles have no public website. */ }
    const named=byName.get(row.company?.trim().toLowerCase())
    const profile=byDomain.get(domain) || ((!domain||!named?.domain_key)?named:null)
    const evidence=row.locationEvidence || []
    const address=evidence.findLast(p=>p?.postalAddress)?.postalAddress || row.billingAddress
    row.zoneKey=row.customerId?'customer:'+row.customerId:row.id
    row.zoneOverride=Object.hasOwn(zones,row.zoneKey)?zones[row.zoneKey]:''
    const detected=resolveLocation({region:profile?.region,address,country:row.country,directoryCountry:profile?.country,
      probeCountry:evidence.findLast(p=>p?.addressCountry)?.addressCountry})
    row.detectedZone=detected.zone
    row.location=row.zoneOverride?{zone:row.zoneOverride,basis:'人工设置'}:detected
    delete row.locationEvidence
  }
  return rows
}
