import { randomUUID } from 'node:crypto'
import { field, imageUrl, canPurchase, siteConfiguration } from './website-catalog.mjs'
import { renderWebsitePreview, usesV8Visual, previewRoutes } from './website-template.mjs'
import { pickPreset, siteModes } from './website-presets.js'
import { loadV8Visual } from './v8/visual.mjs'

const fail = (status, message) => Object.assign(new Error(message), { status })

function normalize(input) {
  const fields = input || {}
  const language = fields.language === 'zh' ? 'zh' : 'en'
  const siteType = siteModes.some(({ id }) => fields.siteType === id) ? fields.siteType : null
  const preset = pickPreset(siteType, fields.template)
  const company = field(fields.company, 120, '公司名称', true)
  const mail = field(fields.email, 254, '业务邮箱')
  if (mail && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(mail)) throw fail(400, '业务邮箱格式无效')
  return {
    company, language, email: mail, siteType, template: preset?.id || 'classic',
    logo: imageUrl(fields.logo), heroImage: imageUrl(fields.heroImage),
    heroStyle: ['standard', 'v8'].includes(fields.heroStyle) ? fields.heroStyle : 'auto',
    market: field(fields.market, 100, '目标市场'),
    heading: field(fields.heading, 180, '首页主标题'),
    intro: field(fields.intro, 800, '首页介绍'),
    about: field(fields.about, 4000, '公司介绍'),
    formTitle: field(fields.formTitle, 120, '询单表单标题'),
    formNote: field(fields.formNote, 1200, '询单表单说明'),
    checkoutNote: field(fields.checkoutNote, 1200, '结算说明'),
    ...siteConfiguration({ ...fields, layout: fields.layout ?? preset?.layout }, siteType),
  }
}

function checkForPreview(content) {
  const purchasable = content.products.filter((row) => canPurchase(content, row))
  const unpriced = purchasable.find((row) => !row.price || Number(row.price) <= 0)
  if (unpriced) throw fail(422, '请为商城展示商品填写有效售价：' + unpriced.title)
  if (content.language !== 'en') return
  const han = /\p{Script=Han}/u
  const mixedFields = []
  function check(fields, prefix = '') {
    for (const [label, value] of Object.entries(fields)) {
      if (han.test(value)) mixedFields.push(prefix + label)
    }
  }
  check({ 公司名称:content.company, 业务邮箱:content.email, 目标市场:content.market, 首页主标题:content.heading,
    首页简介:content.intro, 公司介绍:content.about, '首页 SEO 标题':content.seoTitle, '首页 SEO 描述':content.seoDescription })
  if (content.siteType !== 'b2c') check({ 询盘标题:content.formTitle, 询盘说明:content.formNote })
  if (content.siteType !== 'b2b') check({ 结算说明:content.checkoutNote })
  for (const [index, item] of content.products.entries()) {
    if (!item.listed) continue
    check({ 编号:item.sku, 名称:item.title, 分类:item.category, 描述:item.description,
      'SEO 标题':item.seoTitle, 'SEO 描述':item.seoDescription }, '商品 ' + (index + 1) + ' · ')
  }
  for (const [index, item] of content.pages.entries()) {
    const name = '页面 ' + (index + 1) + ' · '
    check({ 名称:item.title, 'SEO 标题':item.seoTitle, 'SEO 描述':item.seoDescription }, name)
    for (const [position, block] of item.blocks.entries()) {
      check({ 标题:block.heading, 正文:block.body }, name + '区块 ' + (position + 1) + ' · ')
    }
  }
  for (const [index, item] of content.highlights.entries()) {
    check({ 标题:item.title, 说明:item.description }, '首页要点 ' + (index + 1) + ' · ')
  }
  if (mixedFields.length) {
    const shown = mixedFields.slice(0, 6).join('、')
    throw fail(422, '英文站内容包含中文，请修改 ' + shown + (mixedFields.length > 6 ? ' 等 ' + mixedFields.length + ' 项' : ''))
  }
}

function revisionOf(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw fail(400, '版本编号无效')
  return value
}

function record(row) {
  const content = normalize(JSON.parse(row.content))
  return { id: row.id, revision: row.revision, updatedAt: row.updated_at, content }
}

/**
 * Store owner-only website drafts independently of sites with public URLs.
 * @param {import('node:sqlite').DatabaseSync} db - Website management database.
 * @returns Draft listing, saving and private preview operations.
 */
export function websiteBuilder(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS website_build_drafts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL,
    content TEXT NOT NULL, updated_at TEXT NOT NULL
  )`)
  const stmt = (sql) => db.prepare(sql)
  const find = (id) => {
    const row = stmt('SELECT * FROM website_build_drafts WHERE id=?').get(typeof id === 'string' ? id : '')
    if (!row) throw fail(404, '找不到建站草稿')
    return row
  }
  db.exec(`CREATE TABLE IF NOT EXISTS website_build_releases (
    draft_id TEXT NOT NULL REFERENCES website_build_drafts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, created_at TEXT NOT NULL, content TEXT NOT NULL,
    PRIMARY KEY (draft_id, revision)
  )`)
  function releaseContent(id, rev) {
    const row = stmt('SELECT content FROM website_build_releases WHERE draft_id=? AND revision=?').get(id, rev)
    if (!row) throw fail(404, '找不到发布版本')
    return normalize(JSON.parse(row.content))
  }
  return {
    summary() {
      return stmt('SELECT id,name,revision,updated_at AS updatedAt FROM website_build_drafts ORDER BY updated_at DESC,id').all()
    },
    get(id) { return record(find(id)) },
    save(input) {
      const content = normalize(input.content)
      if (!input.id && !content.siteType) throw fail(422, '请选择 B2B 询盘站或 B2C 商城站')
      const serialized = JSON.stringify(content)
      const now = new Date().toISOString()
      if (!input.id) {
        const id = randomUUID()
        stmt('INSERT INTO website_build_drafts VALUES (?,?,1,?,?)').run(id, content.company, serialized, now)
        return record(find(id))
      }
      const row = find(input.id)
      const changed = stmt('UPDATE website_build_drafts SET name=?,content=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?')
        .run(content.company, serialized, now, row.id, Number.isSafeInteger(input.revision) ? input.revision : -1)
      if (!changed.changes) throw fail(409, '草稿已更新，请重新打开后再保存')
      return record(find(row.id))
    },
    releases(id) {
      find(id)
      return stmt('SELECT revision,created_at AS createdAt FROM website_build_releases WHERE draft_id=? ORDER BY revision DESC').all(id)
    },
    prepare(id, revision) {
      const row = find(id)
      if (row.revision !== revision) throw fail(409, '草稿已更新，请刷新后再生成发布版本')
      const content = normalize(JSON.parse(row.content))
      if (!content.siteType) throw fail(422, '请选择站型并保存草稿后，再生成发布版本')
      checkForPreview(content)
      stmt('INSERT OR IGNORE INTO website_build_releases VALUES (?,?,?,?)')
        .run(id, revision, new Date().toISOString(), JSON.stringify(content))
      return { revision }
    },
    async preview(input) {
      const content = input.release
        ? releaseContent(find(input.release.id).id, revisionOf(input.release.revision))
        : normalize(input.content)
      checkForPreview(content)
      const routes = previewRoutes(content)
      const page = routes.some(({ route }) => route === input.page) ? input.page : 'home'
      const visual = page === 'home' && usesV8Visual(content) ? await loadV8Visual() : undefined
      const buyable = content.products.filter((row) => canPurchase(content, row)).map(({ sku }) => sku)
      const quantities = new Map()
      for (const item of Array.isArray(input.cart) ? input.cart : []) {
        if (buyable.includes(item?.sku) && Number.isSafeInteger(item.quantity) && item.quantity > 0) {
          quantities.set(item.sku, Math.min(item.quantity, 9999))
        }
      }
      const cart = [...quantities].map(([sku, quantity]) => ({ sku, quantity }))
      const leadSku = typeof input.leadSku === 'string' ? input.leadSku : ''
      return { html: renderWebsitePreview(content, page, visual, { cart, leadSku }), interactive: true,
        visual: visual ? 'v8' : 'standard', page, routes, buyable }
    },
  }
}
