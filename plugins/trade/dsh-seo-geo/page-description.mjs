import { parse } from 'parse5'
import { readAuditPage } from './audit.mjs'

const ignored = new Set(['aside', 'button', 'footer', 'form', 'nav', 'noscript', 'script', 'style', 'svg', 'template'])
const block = new Set(['article', 'br', 'div', 'h1', 'h2', 'h3', 'li', 'main', 'p', 'section'])
const heading = /^h[1-3]$/
const cjk = /\p{Script=Han}/u
const clean = (value) => value.replace(/\s+/gu, ' ').replace(/\s+([。！？，；：])/gu, '$1').trim()
const cleanEnd = (value) => value.replace(/[。！？.!?、，,;；:\s]+$/u, '')

function attr(node, name) {
  return node.attrs?.find((entry) => entry.name === name)?.value || ''
}

function hidden(node) {
  return ignored.has(node.tagName) || node.attrs?.some(({ name, value }) =>
    name === 'hidden' || (name === 'aria-hidden' && value === 'true') ||
    (name === 'style' && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(value)))
}

function walk(root, skip = () => false) {
  const output = []
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (skip(node)) continue
    output.push(node)
    for (let index = (node.childNodes?.length || 0) - 1; index >= 0; index--) pending.push(node.childNodes[index])
  }
  return output
}

function visibleText(node) {
  return clean(walk(node, hidden).map((part) => {
    if (part.nodeName === '#text') return part.value
    return block.has(part.tagName) ? ' ' : ''
  }).join(''))
}

function extract(html) {
  const document = parse(html)
  const all = walk(document)
  const body = all.find((node) => node.tagName === 'body')
  const title = visibleText(all.find((node) => node.tagName === 'title') || { childNodes: [] })
  const visible = body ? walk(body, hidden) : []
  const root = visible.find((node) => node.tagName === 'main' || attr(node, 'role') === 'main')
  const parts = (root ? walk(root, hidden) : visible)
    .filter((node) => heading.test(node.tagName || '') || node.tagName === 'p')
    .map((node) => ({ tag: node.tagName, value: visibleText(node) }))
    .filter(({ value }) => value && !/^(?:copyright\b|all rights reserved\b|cookie\b|版权所有|免责声明|隐私政策$|联系我们$)/i.test(value))
  return { title, parts }
}

function sentences(text, isChinese) {
  return [...new Intl.Segmenter(isChinese ? 'zh' : 'en', { granularity: 'sentence' }).segment(text)]
    .map(({ segment }) => clean(segment)).filter(Boolean)
}

function brief(text, isChinese, max) {
  const options = sentences(text, isChinese)
  let result = ''
  for (const sentence of options) {
    const next = result ? result + (isChinese ? '' : ' ') + sentence : sentence
    if (next.length > max && result) break
    if (next.length > max) {
      const beginning = next.slice(0, max - 1)
      const end = Math.max(beginning.lastIndexOf('，'), beginning.lastIndexOf('；'), beginning.lastIndexOf(','))
      if (end >= max / 2) result = beginning.slice(0, end)
      else if (!isChinese && beginning.lastIndexOf(' ') >= max / 2) result = beginning.slice(0, beginning.lastIndexOf(' '))
      else return ''
      break
    }
    result = next
  }
  return result ? cleanEnd(result) + (isChinese ? '。' : '.') : ''
}

function pageKind(path, h1) {
  if (path === '/') return 'home'
  if (/\/(?:products?|catalog(?:ue)?|shop|collections?)(?:\.html)?\/?$/i.test(path) ||
      /^(?:我们的产品|产品(?:中心|列表|目录)?|Our Products|Products|Product Catalog)$/i.test(h1)) return 'products'
  if (/\/(?:products?|catalog(?:ue)?|shop|collections?)\//i.test(path)) return 'product'
  return 'page'
}

export async function suggestDescription(siteUrl, targetUrl, signal) {
  const page = await readAuditPage(siteUrl, targetUrl, signal)
  if (page.error) throw new Error('无法读取页面正文：' + page.error)
  if (page.status !== 200 || !/\b(?:html|xhtml\+xml)\b/i.test(page.headers['content-type'] || '')) {
    throw new Error('页面没有返回可读取的 HTML（HTTP ' + page.status + '）')
  }

  const { title, parts } = extract(page.body)
  const h1Index = parts.findIndex(({ tag }) => tag === 'h1')
  const h1 = parts[h1Index]?.value || ''
  const main = h1Index >= 0 ? parts.slice(h1Index + 1) : parts
  const paragraph = main.filter(({ tag, value }) => tag === 'p' && value.length >= (cjk.test(value) ? 12 : 30))
  if (!paragraph.length) throw new Error('页面没有足够的正文可生成描述。若内容由前端脚本加载，请在编辑器中填写已确认的摘要。')
  const kind = pageKind(new URL(page.url).pathname, h1)
  const isChinese = cjk.test(h1 + paragraph[0].value)
  const lead = paragraph[0].value
  const length = isChinese ? 100 : 170
  const punctuation = isChinese ? '。' : '.'
  let description

  if (kind === 'products') {
    const names = [...new Set(main.filter(({ tag, value }, index) => /h[23]/.test(tag) &&
      value.length <= 48 && main[index + 1]?.tag === 'p' &&
      !/^(?:关于我们|更多产品|产品介绍|了解更多|about us|learn more|features)$/i.test(value)).map(({ value }) => value))].slice(0, 6)
    const intro = brief(lead, isChinese, names.length ? (isChinese ? 40 : 85) : length)
    const prefix = isChinese ? '浏览' : 'Explore '
    const listed = []
    for (const name of names) {
      if ((intro + prefix + [...listed, name].join(isChinese ? '、' : ', ')).length + 2 > length) break
      listed.push(name)
    }
    description = [intro, listed.length ? prefix + listed.join(isChinese ? '、' : ', ') + punctuation : '']
      .filter(Boolean).join(isChinese ? '' : ' ')
  } else {
    const name = cleanEnd(kind === 'home' ? title : h1)
    const prefix = name && name.length <= 55 && !lead.toLowerCase().includes(name.toLowerCase())
      ? name + (isChinese ? '：' : ' — ') : ''
    const summary = brief(lead, isChinese, length - prefix.length)
    description = summary ? prefix + summary : ''
  }

  if (!description) throw new Error('页面正文未能提取出完整的短描述，请在编辑器中填写已确认的摘要。')
  return { description, url: page.url, kind }
}
