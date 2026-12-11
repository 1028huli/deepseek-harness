import { lookup } from 'node:dns/promises'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { parse } from 'parse5'

const denied = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) denied.addSubnet(ip, bits, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) denied.addSubnet(ip, bits, 'ipv6')
const fakeIp = new BlockList()
fakeIp.addSubnet('198.18.0.0', 15)

function siteHost(url) {
  return url.hostname.replace(/^www\./, '')
}

function isPublicAddress({ address, family }) {
  if (typeof address !== 'string' || isIP(address) !== family) return false
  return family === 4 ? !denied.check(address) :
    family === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6')
}

async function publicAddresses(host, signal) {
  let addresses = await lookup(host, { all: true })
  signal.throwIfAborted()
  if (addresses.length && addresses.every(({ address, family }) => family === 4 && fakeIp.check(address))) {
    // Proxy fake-IP mode has no routable DNS answer for the audit to pin.
    // Query a fixed resolver over authenticated TLS and validate its answers below.
    const answers = await Promise.allSettled([['A', 1, 4], ['AAAA', 28, 6]].map(async ([type, rrType, family]) => {
      const query = new URL('https://cloudflare-dns.com/dns-query')
      query.search = new URLSearchParams({ name: host, type })
      const response = await requestPage(query, { address: '1.1.1.1', family: 4 },
        AbortSignal.any([signal, AbortSignal.timeout(5_000)]), 'application/dns-json')
      if (response.status !== 200) throw new Error('公开 DNS 查询失败')
      return (JSON.parse(response.body).Answer || []).filter((item) => item.type === rrType)
        .map((item) => ({ address: item.data, family }))
    }))
    signal.throwIfAborted()
    addresses = answers.flatMap((answer) => answer.status === 'fulfilled' ? answer.value : [])
    if (!addresses.length) throw new Error('本机 DNS 返回代理虚拟地址，未能取得公开地址')
  }
  if (!addresses.length || addresses.some((entry) => !isPublicAddress(entry))) {
    throw new Error('站点解析到非公开网络地址')
  }
  return addresses
}

export function websiteUrl(input) {
  const url = new URL(input)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !/^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+$/i.test(url.hostname)) {
    throw new Error('请输入标准端口的公开 HTTP 或 HTTPS 网站地址')
  }
  url.hash = ''
  return url
}

function requestPage(url, { address, family }, signal, accept = '*/*') {
  return new Promise((resolve, reject) => {
      const send = url.protocol === 'https:' ? https : http
      const req = send(url, {
        signal, agent: false, family,
        headers: { 'User-Agent': 'DSH-SEO-Audit/0.1', 'Accept-Encoding': 'identity', Accept: accept },
        lookup: (_host, options, callback) => options.all
          ? callback(null, [{ address, family }])
          : callback(null, address, family),
      }, (res) => {
        const chunks = []
        let size = 0
        res.on('error', reject)
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > 2 * 1024 * 1024) req.destroy(new Error('响应超过 2 MiB'))
          else chunks.push(chunk)
        })
        res.on('end', () => resolve({
          status: res.statusCode, headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'), url: url.href,
        }))
      })
      req.on('error', reject)
      req.end()
  })
}

async function getPage(input, site, signal, addressesByHost, admit) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  let target = input
  for (let redirects = 0; redirects <= 5; redirects++) {
    const url = websiteUrl(target)
    if (siteHost(site) !== siteHost(url)) throw new Error('跳转目标超出站点范围')
    if (admit) await admit(url)
    let addresses = addressesByHost.get(url.hostname)
    if (!addresses) {
      addresses = await publicAddresses(url.hostname, signal)
      addressesByHost.set(url.hostname, addresses)
    }
    const selected = addresses.find((item) => item.family === 4) || addresses[0]
    const page = await requestPage(url, selected, signal)
    if (![301, 302, 303, 307, 308].includes(page.status) || !page.headers.location) return { ...page, redirects }
    target = new URL(page.headers.location, url).href
  }
  throw new Error('跳转次数超过 5 次')
}

function descendants(root) {
  const output = []
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (node.tagName) output.push(node)
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) pending.push(node.childNodes[i])
  }
  return output
}
const attr = (node, name) => node.attrs?.find((item) => item.name === name)?.value || ''
const content = (node) => node.nodeName === '#text' ? node.value : (node.childNodes || []).map(content).join('')
const rel = (node, value) => node.tagName === 'link' && attr(node, 'rel').toLowerCase().split(/\s+/).includes(value)

function analyze(page) {
  const rules = []
  const add = (code, state, evidence) => rules.push({ code, state, evidence: String(evidence).slice(0, 500) })
  add('http', page.status === 200 ? 'pass' : 'issue', 'HTTP ' + page.status + ' · ' + page.url)
  add('redirect', page.redirects > 1 ? 'issue' : 'pass', page.redirects + ' 次跳转 · ' + page.url)
  if (page.status !== 200 || !/html/i.test(page.headers['content-type'] || '')) return rules
  const nodes = descendants(parse(page.body))
  const title = nodes.filter((node) => node.tagName === 'title').map(content).join(' ').trim()
  const meta = (name) => nodes.filter((node) => node.tagName === 'meta' && attr(node, 'name').toLowerCase() === name)
  const description = meta('description').map((node) => attr(node, 'content')).join(' ').trim()
  const h1 = nodes.filter((node) => node.tagName === 'h1' && content(node).trim())
  const robots = [page.headers['x-robots-tag'], ...meta('robots').map((node) => attr(node, 'content'))].filter(Boolean).join(', ')
  const canonical = nodes.filter((node) => rel(node, 'canonical'))
  let canonicalUrl
  try { canonicalUrl = new URL(attr(canonical[0], 'href'), page.url) } catch {}
  const locales = nodes.filter((node) => rel(node, 'alternate') && attr(node, 'hreflang'))
  const markup = nodes.filter((node) => node.tagName === 'script' && attr(node, 'type').toLowerCase() === 'application/ld+json')
  add('title', title ? 'pass' : 'issue', title || '缺少非空 title')
  add('description', description ? 'pass' : 'issue', description || '缺少 meta description')
  add('h1', h1.length === 1 ? 'pass' : 'issue', '非空 H1 数量 ' + h1.length)
  add('index', /(?:^|[\s,;:])(?:noindex|none)(?:$|[\s,;])/i.test(robots) ? 'issue' : 'pass', robots || '未发现通用 noindex 指令')
  add('canonical', canonical.length !== 1 || !attr(canonical[0], 'href') || !['https:', 'http:'].includes(canonicalUrl?.protocol) ? 'issue' : 'pass',
    canonical.map((node) => attr(node, 'href')).join(' · ') || '未声明 canonical')
  const seen = new Set()
  const invalid = locales.filter((node) => {
    const lang = attr(node, 'hreflang').toLowerCase()
    const duplicate = seen.has(lang)
    seen.add(lang)
    try { websiteUrl(attr(node, 'href')) } catch { return true }
    return duplicate || !/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/.test(lang)
  })
  add('hreflang', invalid.length ? 'issue' : locales.length ? 'pass' : 'unknown',
    locales.length ? locales.length + ' 条声明，' + invalid.length + ' 条格式异常或重复' : '未声明 hreflang')
  const badMarkup = markup.filter((node) => {
    try { const value = JSON.parse(content(node)); return !value || typeof value !== 'object' }
    catch { return true }
  })
  add('schema', badMarkup.length ? 'issue' : markup.length ? 'pass' : 'unknown',
    markup.length ? markup.length + ' 段 JSON-LD，' + badMarkup.length + ' 段解析失败，仅检查语法' : '未检测到 JSON-LD')
  return rules
}

const bots = ['Googlebot', 'OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'GPTBot', 'ClaudeBot']

function robotsRules(body) {
  const groups = []
  let group
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.split('#', 1)[0])
    if (!match) continue
    const [, key, value] = match
    if (key.toLowerCase() === 'user-agent') {
      if (!group || group.rules.length) groups.push(group = { agents: [], rules: [] })
      group.agents.push(value.toLowerCase())
    } else if (group && /^(allow|disallow)$/i.test(key) && value) {
      group.rules.push({ allow: key.toLowerCase() === 'allow', value })
    }
  }
  return groups
}

function robotDecision(groups, bot, path) {
  const name = bot.toLowerCase()
  const exact = groups.filter((group) => group.agents.includes(name))
  const applicable = exact.length ? exact : groups.filter((group) => group.agents.includes('*'))
  const matches = applicable.flatMap((group) => group.rules)
    .filter(({ value }) => matchRobotsPath(value, path))
    .sort((a, b) => b.value.replace(/[*$]/g, '').length - a.value.replace(/[*$]/g, '').length || Number(b.allow) - Number(a.allow))
  return matches[0]
}

function matchRobotsPath(rule, path) {
  const anchored = rule.endsWith('$')
  const [prefix, ...parts] = (anchored ? rule.slice(0, -1) : rule).split('*')
  if (!path.startsWith(prefix)) return false
  if (!parts.length) return !anchored || path.length === prefix.length
  const suffix = anchored ? parts.pop() : ''
  if (suffix && !path.endsWith(suffix)) return false
  const limit = path.length - suffix.length
  let offset = prefix.length
  for (const part of parts) {
    if (!part) continue
    const index = path.indexOf(part, offset)
    if (index < 0) return false
    offset = index + part.length
    if (offset > limit) return false
  }
  return offset <= limit
}

const MAX_PAGES = 10
const MAX_SITEMAPS = 5

function scopeUrl(input, base, site) {
  if (!input || input.startsWith('#')) return
  try {
    const candidate = websiteUrl(new URL(input, base).href)
    if (siteHost(candidate) === siteHost(site)) return candidate
  } catch {}
}

function internalLinks(page, site) {
  if (page.status !== 200 || !/html/i.test(page.headers['content-type'] || '')) return []
  return descendants(parse(page.body)).filter((node) => node.tagName === 'a').flatMap((node) => {
    const link = scopeUrl(attr(node, 'href'), page.url, site)
    if (!link || link.search || /\.(?:png|pdf|gif|jpe?g|webp|zip|xml|css|js|mp4|svg)$/i.test(link.pathname)
        || /(?:^|\/)(?:admin|cart|checkout|log(?:in|out)|sign(?:in|out)|account)(?:\/|$)/i.test(link.pathname)) return []
    return [link.href]
  })
}

function auditReader(site, signal) {
  const start = websiteUrl(site)
  const addresses = new Map()
  const safeFetch = async (url, admit) => {
    try { return await getPage(url, start, signal, addresses, admit) }
    catch (error) { signal.throwIfAborted(); return { error: error.message } }
  }

  const robotsByOrigin = new Map()
  async function robotsFor(origin) {
    if (robotsByOrigin.has(origin)) return robotsByOrigin.get(origin)
    const page = await safeFetch(origin + '/robots.txt')
    const published = page.status === 200 && !/^\s*</.test(page.body)
    const missing = [404, 410].includes(page.status)
    const rules = {
      published, missing, groups: published ? robotsRules(page.body) : [],
      evidence: page.error || ('robots.txt · HTTP ' + page.status),
      sitemaps: published ? [...page.body.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].slice(0, MAX_SITEMAPS).map((match) => match[1]) : [],
    }
    robotsByOrigin.set(origin, rules)
    return rules
  }

  async function admit(url) {
    const robots = await robotsFor(url.origin)
    if (!robots.published && !robots.missing) throw new Error('抓取规则读取失败 · ' + robots.evidence)
    const ownRule = robotDecision(robots.groups, 'DSH-SEO-Audit', url.pathname + url.search)
    if (ownRule && !ownRule.allow) throw new Error('本插件被 robots.txt 限制 · Disallow: ' + ownRule.value)
  }
  return { start, safeFetch, robotsFor, admit }
}

/** Read one previously discovered public page using the same rules as an audit. */
export async function readAuditPage(site, target, signal) {
  const { safeFetch, admit } = auditReader(site, signal)
  return safeFetch(target, admit)
}

export async function runAudit({ site, target, signal, save, already }) {
  const { start, safeFetch, robotsFor, admit } = auditReader(site, signal)
  const first = target || start.href
  const home = await safeFetch(first, admit)
  const homepage = new URL(home.url || first)
  const queue = [first]
  const reports = []
  const seen = new Set([first, homepage.href])
  function enqueue(candidate) {
    if (candidate && !seen.has(candidate) && queue.length < MAX_PAGES) {
      seen.add(candidate)
      queue.push(candidate)
    }
  }

  if (!target) {
    const robots = await robotsFor(homepage.origin)
    const defaultSitemap = homepage.origin + '/sitemap.xml'
    const maps = [...new Set([defaultSitemap, ...robots.sitemaps]
      .map((url) => scopeUrl(url, homepage, start)?.href).filter(Boolean))]
    const scanned = new Set()
    while (maps.length && scanned.size < MAX_SITEMAPS && queue.length < MAX_PAGES) {
      const map = maps.shift()
      if (scanned.has(map)) continue
      scanned.add(map)
      const sitemap = await safeFetch(map, admit)
      const xml = sitemap.body || ''
      const index = /<(?:[\w-]+:)?sitemapindex\b/i.test(xml)
      const urlset = /<(?:[\w-]+:)?urlset\b/i.test(xml)
      reports.push({
        code: 'sitemap',
        state: sitemap.status === 200 && (urlset || index) ? 'pass' : 'unknown',
        evidence: map + ' · ' + (sitemap.error || ('HTTP ' + sitemap.status + (index ? ' · 站点地图索引' : ''))),
      })
      if (sitemap.status !== 200 || (!index && !urlset)) continue
      for (const match of xml.matchAll(/<(?:[\w-]+:)?loc\b[^>]*>([^<]+)<\/(?:[\w-]+:)?loc>/gi)) {
        const url = scopeUrl(match[1].trim().replaceAll('&amp;', '&'), sitemap.url, start)
        if (index && url && maps.length < MAX_SITEMAPS && !scanned.has(url.href)) maps.push(url.href)
        if (urlset && url) enqueue(url.href)
        if (queue.length >= MAX_PAGES) break
      }
    }
    if (!already.has(defaultSitemap)) save(defaultSitemap, reports)
    if (queue.length < MAX_PAGES && !home.error) internalLinks(home, start).forEach(enqueue)
  }

  for (const url of queue) {
    signal.throwIfAborted()
    if (already.has(url)) continue
    const page = url === first ? home : await safeFetch(url, admit)
    const parsed = new URL(page.url || url)
    const robots = await robotsFor(parsed.origin)
    const results = [{
      code: 'robots',
      state: robots.published ? 'pass' : robots.missing ? 'info' : 'unknown',
      evidence: robots.missing ? robots.evidence + ' · 站点未发布 robots.txt' : robots.evidence,
    }]
    for (const bot of bots) {
      const rule = robotDecision(robots.groups, bot, parsed.pathname + parsed.search)
      results.push({
        code: 'robots:' + bot,
        state: !(robots.published || robots.missing) ? 'unknown' :
          !rule || rule.allow ? 'pass' : bot === 'Googlebot' ? 'issue' : 'info',
        evidence: robots.missing ? '未发布 robots.txt，未发现文本限制' : !robots.published ? robots.evidence :
          rule ? (rule.allow ? 'Allow: ' : 'Disallow: ') + rule.value : '未匹配到禁止规则',
      })
    }
    results.push(...(page.error ? [{ code: 'crawl', state: 'unknown', evidence: page.error }] : analyze(page)))
    save(url, results)
  }
}
