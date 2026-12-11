import { websiteUrl } from './audit.mjs'
import { createHash } from 'node:crypto'

const fail = (status, message) => Object.assign(new Error(message), { status })
const currencies = new Set(Intl.supportedValuesOf('currency'))
export const homeSections = ['hero', 'highlights', 'products', 'about', 'inquiry']

/** Validate a bounded text field without accepting markup or changing snapshots. */
export function field(value, length, label, required = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length > length || (required && !text)) throw fail(400, label + '无效')
  return text
}

/** Validate the public HTTPS address of an image supplied by the owner. */
export function imageUrl(value) {
  const text = field(value, 2048, '图片地址')
  if (!text) return ''
  try {
    const url = websiteUrl(text)
    if (url.protocol === 'https:') return url.href
  } catch { /* Website addresses have the same HTTPS restrictions throughout the editor. */ }
  throw fail(400, '请使用公开的 HTTPS 图片地址')
}

function pathSegment(value, fallback, label) {
  const text = field(value, 80, label).toLowerCase()
  if (text) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)) throw fail(400, label + '仅支持英文字母、数字和连字符')
    return text
  }
  const canonical = fallback.toLowerCase()
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(canonical) && canonical.length <= 80) return canonical
  const simplified = fallback.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64).replace(/^-+|-+$/g, '')
  return (simplified || 'item') + '-' + createHash('sha256').update(fallback).digest('hex').slice(0, 12)
}

function list(value, label) {
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw fail(400, label + '格式无效')
  }
  return value
}

function seo(value) {
  return { seoTitle: field(value.seoTitle, 180, 'SEO 标题'), seoDescription: field(value.seoDescription, 500, 'SEO 描述') }
}

function price(value, digits) {
  const amount = field(value, 16, '商品价格')
  if (amount && (!/^\d{1,9}(?:\.\d+)?$/.test(amount) || (amount.split('.')[1]?.length ?? 0) > digits)) {
    throw fail(400, '商品价格格式与结算币种不符')
  }
  return amount
}

function unique(set, key, label) {
  if (set.has(key)) throw fail(409, label + '重复：' + key)
  set.add(key)
}

/**
 * Normalize the products, navigation and SEO data shared by the draft and publication snapshot.
 * @param {object} fields - Builder draft values.
 * @returns Validated public website configuration.
 */
export function siteConfiguration(fields, siteType) {
  const identifiers = new Set()
  const productSlugs = new Set()
  const pageSlugs = new Set()
  const currency = field(fields.currency, 3, '结算币种').toUpperCase() || 'USD'
  if (!currencies.has(currency)) throw fail(400, '结算币种无效')
  const digits = new Intl.NumberFormat('en', { style:'currency', currency }).resolvedOptions().maximumFractionDigits
  const products = list(fields.products, '产品目录').map((row) => {
    const sku = field(row.sku, 120, '产品编号', true)
    unique(identifiers, sku.toLowerCase(), '产品编号')
    const slug = pathSegment(row.slug, sku, '商品网址别名')
    unique(productSlugs, slug, '商品网址别名')
    const sales = ['purchase', 'both'].includes(row.sales) ? row.sales : 'inquiry'
    const amount = price(row.price, digits)
    if (!siteType && row.listed !== false && sales !== 'inquiry' && (!amount || Number(amount) <= 0)) {
      throw fail(400, '已展示的在线购买商品需要大于 0 的价格')
    }
    return {
      sku, slug, listed: row.listed !== false, sales, price: amount,
      title: field(row.title, 200, '产品名称', true), category: field(row.category, 100, '产品分类'),
      description: field(row.description, 2400, '产品简介'), image: imageUrl(row.image),
      ...seo(row),
    }
  })
  const pages = list(fields.pages ?? [], '独立页面').map((row) => {
    const title = field(row.title, 120, '页面名称', true)
    const slug = pathSegment(row.slug, title, '页面网址别名')
    unique(pageSlugs, slug, '页面网址别名')
    const blocks = list(row.blocks ?? [], '页面内容块').map((block) => ({
      heading: field(block.heading, 180, '区块标题'),
      body: field(block.body, 4000, '区块正文'),
      image: imageUrl(block.image),
    }))
    return { title, slug, blocks, inMenu: row.inMenu !== false, ...seo(row) }
  })
  const highlights = list(fields.highlights ?? [], '首页要点').map((row) => ({
    title: field(row.title, 120, '要点标题'),
    description: field(row.description, 800, '要点说明'),
  }))
  const layout = Array.isArray(fields.layout) ? [...new Set(fields.layout.filter((item) => homeSections.includes(item)))] : homeSections
  if (!layout.includes('hero')) throw fail(400, '首页须包含主视觉')
  return { ...seo(fields), currency, products, pages, highlights, layout }
}


/** Whether a listed product can be purchased in this site type. */
export function canPurchase(content, product) {
  return product.listed && (content.siteType === 'b2c' || (!content.siteType && product.sales !== 'inquiry'))
}

/** Whether a listed product accepts an inquiry in this site type. */
export function canInquire(content, product) {
  return product.listed && (content.siteType === 'b2b' || (!content.siteType && product.sales !== 'purchase'))
}
