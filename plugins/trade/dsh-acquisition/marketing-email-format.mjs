export const MARKETING_OPT_OUT = 'If you prefer not to receive further emails, reply with "unsubscribe".'

const htmlEntities = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}

/** Render plain-text marketing drafts for email clients while preserving the author's line breaks. */
export function formatMarketingEmail(body){
  const paragraphs = body.replace(/\r\n?/g,'\n').trim().split(/\n(?:[\t ]*\n)+/)
  const footer = paragraphs.at(-1)===MARKETING_OPT_OUT ? paragraphs.pop() : ''
  const escape = text => text.replace(/[&<>"']/g,character=>htmlEntities[character])
  const content = paragraphs.filter(paragraph=>paragraph.trim()).map(paragraph=>
    '<p style="margin:0 0 14px;font-size:15px;line-height:23px;">'+escape(paragraph).replace(/\n/g,'<br>')+'</p>'
  ).join('')
  const optOut = footer ? '<p style="margin:18px 0 0;padding-top:10px;border-top:1px solid #e1e5e8;color:#5f6872;font-size:12px;line-height:18px;">'+escape(footer)+'</p>' : ''
  return '<div style="max-width:620px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:23px;">'+content+optOut+'</div>'
}
