import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { parse } from 'parse5'
import { readAuditPage, websiteUrl } from './audit.mjs'

const fail = (status, message) => Object.assign(new Error(message), { status })
const now = () => new Date().toISOString()
const digest = (value) => createHash('sha256').update(value).digest()
const bounded = (value, length, label, required = false) => {
  const text = typeof value === 'string' ? value.trim() : ''
  if ((required && !text) || text.length > length) throw fail(400, label + '无效')
  return text
}

function sameSite(site, value) {
  let url
  try { url = websiteUrl(value) } catch { throw fail(400, '请输入官网完整网址') }
  const host = (address) => address.hostname.replace(/^www\./, '')
  if (url.protocol !== 'https:' || host(url) !== host(new URL(site.url))) {
    throw fail(400, '此网址须为当前官网的 HTTPS 地址')
  }
  return url.href
}

function hasProductMarker(node, sku) {
  return (node.nodeName === 'meta'
    && node.attrs.some(({ name, value }) => name === 'name' && value === 'dsh-product-id')
    && node.attrs.some(({ name, value }) => name === 'content' && value === sku))
    || node.childNodes?.some((child) => hasProductMarker(child, sku))
}

function readVisibility(page, product) {
  const actual = new URL(page.url)
  const expected = new URL(product.url)
  if (actual.protocol !== 'https:' || actual.hostname.replace(/^www\./, '') !== expected.hostname.replace(/^www\./, '')
      || actual.pathname !== expected.pathname || actual.search !== expected.search) return null
  if ([404, 410].includes(page.status)) return 'hidden'
  if (page.status !== 200 || !/^text\/html(?:;|$)/i.test(page.headers['content-type'] || '')) return null
  return hasProductMarker(parse(page.body), product.sku) ? 'visible' : null
}

/**
 * Create the site-scoped product and inquiry workspace on the plugin's existing database.
 * @param {import('node:sqlite').DatabaseSync} db - Plugin database.
 * @param {typeof readAuditPage} readPage - Bounded public storefront reader.
 * @returns Website operations for owner and connector routes.
 */
export function websiteOperations(db, readPage = readAuditPage) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS website_connections (
      site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
      key_hash BLOB NOT NULL, seen_at TEXT
    );
    CREATE TABLE IF NOT EXISTS website_products (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      sku TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, description TEXT NOT NULL,
      desired TEXT, revision INTEGER NOT NULL DEFAULT 0, applied_revision INTEGER NOT NULL DEFAULT 0,
      observed TEXT, checked_at TEXT,
      check_error TEXT, updated_at TEXT NOT NULL, UNIQUE (site_id, sku), UNIQUE (site_id, url)
    );
    CREATE TABLE IF NOT EXISTS website_inquiries (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      external_id TEXT NOT NULL, contact TEXT NOT NULL, email TEXT NOT NULL, company TEXT NOT NULL,
      country TEXT NOT NULL, product TEXT NOT NULL, source_url TEXT NOT NULL,
      message TEXT NOT NULL, received_at TEXT NOT NULL, customer_id TEXT,
      status TEXT NOT NULL DEFAULT 'new', UNIQUE (site_id, external_id)
    );
    CREATE INDEX IF NOT EXISTS website_inquiries_site_time ON website_inquiries(site_id, received_at DESC);
  `)
  const sql = (statement) => db.prepare(statement)
  const findSite = (siteId) => {
    const site = sql('SELECT * FROM sites WHERE id=?').get(String(siteId || ''))
    if (!site) throw fail(404, '找不到站点')
    return site
  }
  const productFor = (site, id) => {
    const row = sql('SELECT * FROM website_products WHERE site_id=? AND id=?').get(site.id, String(id || ''))
    if (!row) throw fail(404, '找不到产品')
    return row
  }
  const inquiryFor = (site, id) => {
    const row = sql('SELECT * FROM website_inquiries WHERE site_id=? AND id=?').get(site.id, String(id || ''))
    if (!row) throw fail(404, '找不到询单')
    return row
  }
  const pending = new Map()
  const lifetime = new AbortController()
  function verify(site, product) {
    if (pending.has(product.id)) throw fail(409, '正在核验官网，请稍候')
    const job = (async () => {
      let observed
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(14_000)])
        observed = readVisibility(await readPage(site.url, product.url, signal), product)
      } catch {
        if (lifetime.signal.aborted) return {}
      }
      if (lifetime.signal.aborted) return {}
      const error = observed ? null : '官网未返回可核验的商品页面或下架结果'
      sql(`UPDATE website_products SET observed=?, checked_at=?, check_error=?,
        applied_revision=CASE WHEN desired=? THEN revision ELSE applied_revision END
        WHERE site_id=? AND id=? AND revision=?`)
        .run(observed || null, now(), error, observed || null, site.id, product.id, product.revision)
      return productFor(site, product.id)
    })().finally(() => pending.delete(product.id))
    pending.set(product.id, job)
    return job
  }

  return {
    list(siteId, page = 0) {
      const site = findSite(siteId)
      const connection = sql('SELECT seen_at FROM website_connections WHERE site_id=?').get(site.id)
      const counts = sql(`SELECT COUNT(*) AS total, COUNT(CASE WHEN status='new' THEN 1 END) AS pending
        FROM website_inquiries WHERE site_id=?`).get(site.id)
      return {
        connection: connection || null,
        products: sql('SELECT * FROM website_products WHERE site_id=? ORDER BY updated_at DESC, id LIMIT 50 OFFSET ?')
          .all(site.id, page * 50),
        productCount: sql('SELECT COUNT(*) AS total FROM website_products WHERE site_id=?').get(site.id).total,
        inquiries: sql('SELECT * FROM website_inquiries WHERE site_id=? ORDER BY received_at DESC, id LIMIT 50 OFFSET ?')
          .all(site.id, page * 50),
        counts,
      }
    },
    async owner(path, body, customers) {
      const site = findSite(body.siteId)
      switch (path) {
        case '/commerce/connect': {
          if (new URL(site.url).protocol !== 'https:') throw fail(400, '绑定官网需要 HTTPS 地址')
          const key = randomBytes(32).toString('base64url')
          sql(`INSERT INTO website_connections(site_id,key_hash) VALUES(?,?)
            ON CONFLICT(site_id) DO UPDATE SET key_hash=excluded.key_hash,seen_at=NULL`).run(site.id, digest(key))
          return { key, siteId: site.id }
        }
        case '/commerce/products': {
          const sku = bounded(body.sku, 120, '官网产品编号', true)
          const name = bounded(body.name, 200, '产品名称', true)
          const url = sameSite(site, body.url)
          const description = bounded(body.description, 2400, '产品简介')
          if (sql('SELECT 1 FROM website_products WHERE site_id=? AND (sku=? OR url=?)').get(site.id, sku, url)) {
            throw fail(409, '该站点已有相同的产品编号或产品网址')
          }
          const id = randomUUID()
          sql(`INSERT INTO website_products(id,site_id,sku,name,url,description,updated_at)
            VALUES(?,?,?,?,?,?,?)`).run(id, site.id, sku, name, url, description, now())
          return { id }
        }
        case '/commerce/publish': {
          const product = productFor(site, body.id)
          if (!['visible', 'hidden'].includes(body.visibility)) throw fail(400, '无效的上架状态')
          if (!sql('SELECT seen_at FROM website_connections WHERE site_id=?').get(site.id)?.seen_at) {
            throw fail(409, '请先接通官网下载发布指令的接口')
          }
          if (body.revision !== product.revision) throw fail(409, '产品已更新，请刷新后重试')
          sql(`UPDATE website_products SET desired=?,revision=revision+1,checked_at=NULL,check_error=NULL,updated_at=?
            WHERE id=?`).run(body.visibility, now(), product.id)
          return {}
        }
        case '/commerce/verify':
          return verify(site, productFor(site, body.id))
        case '/commerce/link': {
          const inquiry = inquiryFor(site, body.id)
          const id = bounded(body.customerId, 120, '客户编号', true)
          if (!(await customers?.isVisible(id))) throw fail(404, '找不到可关联的客户')
          const result = sql('UPDATE website_inquiries SET customer_id=? WHERE id=? AND (customer_id IS NULL OR customer_id=?)')
            .run(id, inquiry.id, id)
          if (!result.changes) throw fail(409, '这条询单已关联客户，请刷新')
          return {}
        }
        case '/commerce/inquiry-status': {
          const inquiry = inquiryFor(site, body.id)
          if (!['new', 'following', 'handled'].includes(body.status)) throw fail(400, '询单状态无效')
          sql('UPDATE website_inquiries SET status=? WHERE id=?').run(body.status, inquiry.id)
          return {}
        }
        default: throw fail(404, '找不到请求的操作')
      }
    },
    async connector(body, authorization) {
      const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization || '')?.[1]
      const connection = key && sql('SELECT key_hash FROM website_connections WHERE site_id=?').get(String(body.siteId || ''))
      if (!connection || !timingSafeEqual(digest(key), connection.key_hash)) throw fail(401, '官网接入密钥无效')
      const site = findSite(body.siteId)
      switch (body.action) {
        case 'changes': {
          const offset = body.offset ?? 0
          if (!Number.isSafeInteger(offset) || offset < 0) throw fail(400, '发布指令偏移无效')
          sql('UPDATE website_connections SET seen_at=? WHERE site_id=?').run(now(), site.id)
          return { products: sql(`SELECT id,sku,name,url,description,desired,revision FROM website_products
            WHERE site_id=? AND desired IS NOT NULL AND applied_revision < revision
            ORDER BY updated_at,id LIMIT 100 OFFSET ?`).all(site.id, offset) }
        }
        case 'verify': {
          const product = productFor(site, body.id)
          if (product.revision !== body.revision || !product.desired) throw fail(409, '发布指令已变更')
          const checked = await verify(site, product)
          return { verified: checked.checked_at != null && checked.observed === checked.desired && checked.revision === body.revision }
        }
        case 'inquiry': {
          const externalId = bounded(body.externalId, 180, '询单来源编号', true)
          const existing = sql('SELECT id FROM website_inquiries WHERE site_id=? AND external_id=?').get(site.id, externalId)
          if (existing) return { id: existing.id }
          const email = bounded(body.email, 254, '电子邮箱', true).toLowerCase()
          if (!/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(email)) throw fail(400, '电子邮箱无效')
          const id = randomUUID()
          sql(`INSERT INTO website_inquiries(id,site_id,external_id,contact,email,company,country,product,source_url,message,received_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, site.id, externalId, bounded(body.contact, 120, '联系人', true), email,
            bounded(body.company, 200, '公司'), bounded(body.country, 100, '国家或地区'), bounded(body.product, 160, '产品'),
            body.sourceUrl ? sameSite(site, body.sourceUrl) : '', bounded(body.message, 4000, '询单内容', true), now())
          return { id }
        }
        default: throw fail(400, '官网操作无效')
      }
    },
    async checkNext() {
      if (lifetime.signal.aborted || pending.size) return
      const stale = new Date(Date.now() - 5 * 60_000).toISOString()
      const product = sql(`SELECT p.*,s.url AS site_url FROM website_products p
        JOIN sites s ON s.id=p.site_id JOIN website_connections c ON c.site_id=p.site_id
        WHERE c.seen_at IS NOT NULL AND (p.checked_at IS NULL OR p.checked_at<?)
        ORDER BY p.checked_at,p.updated_at,p.id LIMIT 1`).get(stale)
      if (product) await verify({ id: product.site_id, url: product.site_url }, product)
    },
    close() { lifetime.abort() },
  }
}
