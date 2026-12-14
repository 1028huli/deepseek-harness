export const MARKETING_OPT_OUT = 'If you prefer not to receive further emails, reply with "unsubscribe".'

const htmlEntities = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}
const escape = text => text.replace(/[&<>"']/g,character=>htmlEntities[character])
const emphasis = /\*\*([^*\n]+)\*\*/
const inlineMarkup = /(\*\*[^*\n]+\*\*|https?:\/\/[^\s<>"']+)/gi
const signoff = /^(?:best(?: regards| wishes)?|kind regards|warm regards|regards|thanks(?: again)?|many thanks|thank you|sincerely|all the best|cheers|谢谢|此致|顺颂商祺)[,.!，。！]?$/i

function renderLinks(text){
  return text.split(/(https?:\/\/[^\s<>"']+)/gi).map((part,index)=>{
    if(index%2===0)return escape(part).replace(/\n/g,'<br>')
    const address=part.replace(/[.,!?;:，。！？；]+$/u,'')
    return '<a href="'+escape(address)+'" style="color:#24516b;text-decoration:underline;">'+escape(address)+'</a>'+escape(part.slice(address.length))
  }).join('')
}

function bold(content){
  return '<strong style="color:#183949;font-weight:bold;">'+content+'</strong>'
}

function renderText(text){
  return text.split(inlineMarkup).map((part,index)=>{
    if(index%2===1 && part.startsWith('**'))return bold(renderLinks(part.slice(2,-2)))
    return renderLinks(part)
  }).join('')
}

function splitSignature(text){
  const lines=text.split('\n')
  for(let index=lines.length-1;index>0;index--){
    if(!signoff.test(lines[index].trim()))continue
    const signature=lines.slice(index).map(line=>line.trim()).filter(Boolean)
    const body=lines.slice(0,index).join('\n').trim()
    if(body && signature.length<=7)return {body,signature:signature.join('\n')}
  }
  return {body:text,signature:''}
}

/** Add the configured signature only to newly generated copy.
 * @param text Model output before review.
 * @param profile Sender details from the current account.
 * @returns Plain text with one closing and the sender's name and company.
 */
export function signGeneratedEmail(text,profile){
  if(!profile.englishName)return text
  const {body}=splitSignature(text.trim())
  const signature=[profile.englishName,profile.companyName].filter(Boolean).join('\n')
  const content=body.endsWith('\n'+signature) ? body.slice(0,-signature.length).trimEnd() : body
  return content+'\n\nBest regards,\n'+signature
}

/** Render marketing drafts while keeping the body, sign-off, and opt-out visually separate. */
export function formatMarketingEmail(body){
  const paragraphs = body.replace(/\r\n?/g,'\n').trim().split(/\n(?:[\t ]*\n)+/).map(part=>part.trim()).filter(Boolean)
  const hasOptOut=paragraphs.includes(MARKETING_OPT_OUT)
  const {body:lead,signature}=splitSignature(paragraphs.filter(part=>part!==MARKETING_OPT_OUT).join('\n\n'))
  const sections=lead ? lead.split(/\n\n+/) : []
  const priority=emphasis.test(lead) ? -1 : sections.findLastIndex(section=>section.length<=220 && /[?？]$/.test(section))
  const content=sections.map((section,index)=>{
    const rendered=renderText(section)
    return '<p style="margin:0 0 14px;font-size:15px;line-height:23px;">'+(index===priority ? bold(rendered) : rendered)+'</p>'
  }).join('')
  const closing=signature ? '<tr><td style="padding:3px 0 16px;font-size:14px;line-height:21px;color:#384b56;">'+renderText(signature)+'</td></tr>' : ''
  const optOut=hasOptOut ? '<tr><td style="padding:10px 0 0;border-top:1px solid #dce4e8;font-size:12px;line-height:18px;color:#53616d;">'+escape(MARKETING_OPT_OUT)+'</td></tr>' : ''
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;font-family:Arial,Helvetica,sans-serif;color:#1f2d36;text-align:left;"><tbody><tr><td>'+content+'</td></tr>'+closing+optOut+'</tbody></table>'
}
