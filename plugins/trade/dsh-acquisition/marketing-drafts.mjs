import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const conflict = message => Object.assign(new Error(message), {status:409})
const invalid = message => Object.assign(new Error(message), {status:400})
const categories = ['first', 'silent', 'reply']
const defaultSkill = () => ({name:'', text:'', revision:0})

export function validateDraft(input) {
  const subject = typeof input?.subject === 'string' && input.subject.trim()
  const body = typeof input?.body === 'string' && input.body.trim()
  if (!subject || subject.length > 160 || /[\r\n]/.test(subject) || !body || body.length > 6000) {
    throw invalid('请填写单行主题（最多 160 字）和正文（最多 6000 字）')
  }
  return {subject, body}
}

export function draftMatchesRound(draft,enrollment) {
  return !!draft && draft.recipient===enrollment.email && (draft.round || 1)===(enrollment.touchCount || 0)+1
}

// Only the acquisition worker accesses this store. Each update is persisted before it is published.
export function marketingDrafts(home) {
  const path = join(home, 'marketing-drafts.json')
  let state = {skills:{}, drafts:{}}
  try { state = JSON.parse(readFileSync(path,'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }

  function commit(change) {
    const next = structuredClone(state)
    const result = change(next)
    const temporary = path+'.'+randomUUID()
    writeFileSync(temporary,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true})
    renameSync(temporary,path)
    state = next
    return result
  }

  const skillKey = (team,kind) => JSON.stringify([team,kind])
  const getSkill = (team,kind) => state.skills[skillKey(team,kind)] || defaultSkill()
  const getSenderProfile = key => state.senderProfiles?.[key] || {englishName:'',companyName:'',intro:'',revision:0}
  return {
    getSenderProfile,
    saveSenderProfile(key,input) {
      const {englishName,companyName,intro,revision}=input || {}
      if (typeof englishName!=='string' || englishName.length>80 || /[<>@"\\\p{Cc}\p{Zl}\p{Zp}]/u.test(englishName)) {
        throw invalid('请填写单行英文名，最多 80 字，不含邮箱、引号或反斜杠')
      }
      if (typeof companyName!=='string' || companyName.length>160 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(companyName) ||
          typeof intro!=='string' || intro.length>300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(intro)) {
        throw invalid('公司名称限一行 160 字，一句话简介最多 300 字')
      }
      if (getSenderProfile(key).revision!==revision) throw conflict('发信配置已更新，请重新打开后再编辑')
      const profile={englishName:englishName.trim(),companyName:companyName.trim(),intro:intro.trim().replace(/\s+/gu,' '),revision:revision+1}
      commit(next=>{
        next.senderProfiles ||= {}
        next.senderProfiles[key]=profile
      })
      return profile
    },
    getSkill,
    skills(team) {
      return Object.fromEntries(categories.map(kind => [kind,getSkill(team,kind)]))
    },
    saveSkill(team,input) {
      const {kind,name,text,revision} = input || {}
      if (!categories.includes(kind) || typeof name !== 'string' || typeof text !== 'string' ||
          name.length > 160 || Buffer.byteLength(text,'utf8') > 32768 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(text) ||
          ((name || text) && (!name.toLowerCase().endsWith('.md') || !text.trim()))) {
        throw invalid('请选择非空的 UTF-8 Markdown 技能文件，最大 32 KB')
      }
      if (getSkill(team,kind).revision !== revision) throw conflict('Skill 已更新，请重新打开配置')
      const skill = {name:name.trim(),text:text.trim(),revision:revision+1}
      commit(next => {next.skills[skillKey(team,kind)] = skill})
      return skill
    },
    getReplyDecision(id) {return state.replyDecisions?.[id]},
    getReplyHandledThrough(customerId) {return state.replyHandledThrough?.[customerId]},
    markRepliesHandled(customerId,through) {
      commit(next=>{
        next.replyHandledThrough ||= {}
        if (!next.replyHandledThrough[customerId] || next.replyHandledThrough[customerId]<through) {
          next.replyHandledThrough[customerId]=through
        }
      })
    },
    saveReplyDecision(id,verdict,{manual=false,evidence}={}) {
      if(!['human','automatic','needs_review'].includes(verdict))throw invalid('无效的回复判断')
      const current=state.replyDecisions?.[id]
      if (current?.manual) return current
      if (current && !manual && (current.verdict!=='needs_review' || !evidence || current.evidence===evidence)) return current
      const decision = {verdict,manual,evidence,at:new Date().toISOString()}
      return commit(next=>{
        next.replyDecisions ||= {}
        next.replyDecisions[id]=decision
        return decision
      })
    },
    getHours(id) {return state.hours?.[id]},
    saveHours(id,record) {
      commit(next => {
        next.hours ||= {}
        for (const [key,item] of Object.entries(next.hours)) {
          if (item.expiresAt <= Date.now()) delete next.hours[key]
        }
        next.hours[id]=record
      })
    },
    get(id) {return state.drafts[id]},
    removeQueued(enrollment,revision) {
      const draft=state.drafts[enrollment.id]
      if(draft?.status!=='queued' || draft.revision!==revision || !draftMatchesRound(draft,enrollment))return
      commit(next=>{delete next.drafts[enrollment.id]})
    },
    put(enrollment,skill,content,status='draft',{requiresAddressReview=false,automatic=false}={}) {
      const old = state.drafts[enrollment.id]
      const draft = {id:enrollment.id,recipient:enrollment.email,round:(enrollment.touchCount || 0)+1,
        skillName:skill.name,skillRevision:skill.revision,revision:(old?.revision || 0)+1,
        status,requiresAddressReview,...(automatic && {automatic:true}),...validateDraft(content)}
      commit(next => {next.drafts[draft.id] = draft})
      return draft
    },
    edit(items,action,skill) {
      if (!['save','queue','rewrite','skip'].includes(action) || !Array.isArray(items) || !items.length ||
          items.length>500 || new Set(items.map(item=>item.id)).size!==items.length) {
        throw invalid('请选择 1 至 500 封可操作的草稿')
      }
      commit(next => {
        for (const item of items) {
          const draft = next.drafts[item.id]
          if (!draft || draft.revision !== item.revision || draft.status !== 'draft') throw conflict('草稿已变化，请刷新任务详情')
          if (action === 'save') Object.assign(draft,validateDraft(item))
          if (action === 'queue') draft.status = 'queued'
          if (action === 'rewrite') Object.assign(draft,{status:'rewrite',rewriteSkill:skill})
          if (action === 'skip') {
            if (!draft.requiresAddressReview) throw conflict('这封邮件不在邮箱复核流程中')
            draft.status = 'skipped'
          }
          draft.revision += 1
        }
      })
    },
    restore(id) {
      commit(next => {next.drafts[id].status='draft'; delete next.drafts[id].rewriteSkill; delete next.drafts[id].automatic; next.drafts[id].revision+=1})
    }
  }
}
