import { geeksendMessageId, geeksendReceipt } from '../dsh-acquisition/geeksend-sending.mjs'
import { emailAddresses } from '../dsh-acquisition/email-verification.mjs'

export function registerGeeksendMailRoutes(app,{requireAuth,asyncRoute,store,mailboxes,gateway,recordOutboundEmailLog}) {
  const base='/api/mail-center/geeksend'
  app.get(base+'/accounts',requireAuth,asyncRoute(async(req,res)=>{
    const owner=req.user
    const [available,bindings]=await Promise.all([
      mailboxes().list(owner.id,owner.teamId),
      gateway.listAccounts(owner)
    ])
    const local=available.filter(account=>account.enabled!==false).map(({id,email,label})=>({id,email,label}))
    res.json({configured:gateway.configured,mailboxes:local,
      accounts:bindings.filter(account=>local.some(mailbox=>mailbox.id===account.mailboxId && mailbox.email.toLowerCase()===account.email))})
  }))
  app.post(base+'/accounts',requireAuth,asyncRoute(async(req,res)=>{
    const owner=req.user
    const {mailboxId}=req.body || {}
    const mailbox=typeof mailboxId==='string' && await mailboxes().get(owner.id,owner.teamId,mailboxId)
    if(!mailbox)return res.status(404).json({message:'邮箱不存在或无权访问'})
    res.json({account:await gateway.bind(owner,mailbox)})
  }))
  app.get(base+'/results',requireAuth,asyncRoute(async(req,res)=>{
    res.json({sends:await gateway.recent(req.user,'mail-center')})
  }))
  app.get(base+'/results/:id',requireAuth,asyncRoute(async(req,res)=>{
    const send=await gateway.result(req.user,req.params.id,'mail-center')
    if(!send)return res.status(404).json({message:'没有找到该发件记录'})
    res.json({send:geeksendReceipt(send)})
  }))
  app.post(base+'/results/:id/refresh',requireAuth,asyncRoute(async(req,res)=>{
    const send=await gateway.refresh(req.user,req.params.id,'mail-center')
    if(!send)return res.status(404).json({message:'没有找到该发件记录'})
    res.json({send:geeksendReceipt(send)})
  }))
  app.post(base+'/send',requireAuth,asyncRoute(async(req,res)=>{
    const owner=req.user
    const input=req.body || {}
    if(typeof input.mailboxId!=='string' || typeof input.requestId!=='string' || !/^mc-geeksend-[0-9a-f-]{36}$/.test(input.requestId)){
      return res.status(400).json({message:'请重新打开写信窗口并选择发件邮箱'})
    }
    if(input.cc || input.bcc || input.inReplyTo || input.references || input.attachments?.length || /<img\b/i.test(input.html || '')){
      return res.status(400).json({message:'Geeksend API 写信支持普通新邮件。带图片、附件、抄送或会话回复的邮件请选择 SMTP'})
    }
    if(typeof input.to!=='string' || input.to.length>2600 || typeof input.subject!=='string' || input.subject.length>300 ||
        typeof input.content!=='string' || !input.content.trim() || input.content.length>80_000){
      return res.status(400).json({message:'邮件内容或收件地址格式无效'})
    }
    const recipients=[...new Set(input.to.split(/[,;\n]/).map(email=>email.trim().toLowerCase()).filter(Boolean))]
    if(!recipients.length || recipients.length>10 || recipients.some(email=>email.length>254 || !/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email))){
      return res.status(400).json({message:'请输入 1 至 10 个有效格式的收件地址'})
    }
    const mailbox=await mailboxes().get(owner.id,owner.teamId,input.mailboxId)
    const binding=(await gateway.listAccounts(owner)).find(account=>account.mailboxId===mailbox?.id &&
      account.email===mailbox.email.toLowerCase() && account.status==='ready')
    if(!binding || mailbox.enabled===false){
      return res.status(409).json({message:'请先为该发件邮箱完成 Geeksend 绑定'})
    }
    const send=await gateway.submit(owner,{
      requestId:input.requestId,source:'mail-center',sender:binding,recipients,subject:input.subject.trim() || '（无主题）',
      body:input.content,replyEmail:binding.email
    })
    res.status(202).json({status:send.status,taskId:send.task_id,note:send.note})
  }))

  async function reconcile(teamId) {
    await gateway.poll(teamId,'mail-center')
    for(const send of await gateway.unfinished(teamId,'mail-center')){
      const data=store()
      const owner=data.users.find(user=>user.id===send.owner_id && user.teamId===send.team_id)
      if(owner){
        for(const recipient of send.recipients.filter(email=>send.results?.[email]==='success')){
          const customer=data.customers.find(item=>item.teamId===send.team_id && item.ownerId===owner.id && emailAddresses(item.email)[0]===recipient)
          const lead=!customer && data.leads.find(item=>item.teamId===send.team_id && item.ownerId===owner.id && emailAddresses(item.email)[0]===recipient)
          recordOutboundEmailLog(data,{
            messageId:geeksendMessageId(send.request_id,recipient),teamId:send.team_id,ownerId:owner.id,
            entityType:customer?'customer':lead?'lead':'unknown',entityId:customer?.id || lead?.id || '',
            to:recipient,subject:send.subject,source:'mail-center',requestId:send.request_id,dispatchStatus:'sent',
            senderEmail:send.sender,sentAt:send.checked_at?.toISOString() || new Date().toISOString()
          })
        }
        await data.persist()
      }
      await gateway.applied(send)
    }
  }
  let running=false
  return function start(teamId) {
    const timer=setInterval(async()=>{
      if(running)return
      running=true
      try{await reconcile(teamId)}
      catch(error){console.warn('[mail-center] Geeksend result sync:',error.code || error.name)}
      finally{running=false}
    },10_000)
    timer.unref()
    return ()=>clearInterval(timer)
  }
}
