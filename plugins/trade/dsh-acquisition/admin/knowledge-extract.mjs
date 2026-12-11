import { createRequire } from 'node:module'
import { dirname, resolve, sep } from 'node:path'

const require = createRequire(new URL('../runtime/backend/package.json',import.meta.url))
const {unzipSync,strFromU8} = require('fflate')
const pdfModule = require.resolve('pdfjs-dist/legacy/build/pdf.mjs')
export const maxKnowledgeBytes = 5 * 1024 * 1024
const maxText = 280000
const bad = (status,message)=>Object.assign(Error(message),{status})

/** Extracts searchable text locally within the upload size and document limits. */
export async function extractKnowledgeDocument(filename,buffer) {
  if (!buffer.length) throw bad(400,'文件为空')
  if (buffer.length>maxKnowledgeBytes) throw bad(413,'单份资料最多 5 MB')
  const extension = filename.toLowerCase().split('.').at(-1)
  let body
  try {
    if (extension==='pdf') {
      if (buffer.subarray(0,5).toString()!=='%PDF-') throw bad(422,'无法识别这份 PDF')
      const {getDocument} = await import(pdfModule)
      const library=resolve(dirname(pdfModule),'../..')
      const task = getDocument({data:new Uint8Array(buffer),isEvalSupported:false,disableFontFace:true,useSystemFonts:false,
        standardFontDataUrl:resolve(library,'standard_fonts')+sep,cMapUrl:resolve(library,'cmaps')+sep,cMapPacked:true})
      try {
        const pdf = await task.promise
        if (pdf.numPages>120) throw bad(422,'PDF 最多 120 页，请拆分后上传')
        const pages = []
        let length = 0
        for (let i=1;i<=pdf.numPages;i++) {
          const page = await pdf.getPage(i)
          const text = await page.getTextContent()
          const content = text.items.map(item=>item.str ? item.str+(item.hasEOL ? '\n' : ' ') : '').join('')
          length += content.length
          if(length>maxText) throw bad(422,'资料正文过长，请拆分后上传')
          pages.push(content)
          page.cleanup()
        }
        body = pages.join('\n\n').replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu,'')
      } finally { await task.destroy() }
    } else if (extension==='docx') {
      const entries = unzipSync(buffer,{filter:file=>{
        if (file.name!=='word/document.xml') return false
        if (file.originalSize>3*1024*1024) throw bad(422,'Word 正文过长，请拆分后上传')
        return true
      }})
      const xml = entries['word/document.xml']
      if (!xml) throw bad(422,'找不到 Word 文档的正文')
      body = strFromU8(xml).replace(/<\/w:p>/g,'\n').replace(/<\/w:tc>/g,'\t').replace(/<[^>]+>/g,'')
        .replace(/&(lt|gt|amp|quot|apos);/g,(_whole,entity)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"})[entity])
    } else if (['txt','md','csv'].includes(extension)) {
      body = new TextDecoder('utf-8',{fatal:true}).decode(buffer)
      if (body.includes('\0')) throw bad(422,'文本需要使用 UTF-8 编码')
    } else throw bad(415,'支持 PDF、DOCX、TXT、MD 和 CSV')
  } catch (error) {
    if (error.status) throw error
    throw bad(422,error.name==='PasswordException' ? '请上传已解除打开密码的 PDF' : '无法读取资料，请检查文件类型或重新导出')
  }
  body = body.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/\r\n?/g,'\n').trim()
  if (!body) throw bad(422,'找不到可检索的文字。请将扫描件识别为文字后上传。')
  if (body.length>maxText) throw bad(422,'资料正文过长，请拆分后上传')
  return body
}
