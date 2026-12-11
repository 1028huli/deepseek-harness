import { createPrivateKey, sign } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'
const MCP_URL = 'https://mcp.dataforseo.com/v3/mcp'
const GSC_API = 'https://www.googleapis.com/webmasters/v3'
const PREFIX = '/v3/dataforseo_labs/google/'
const endpoints = {
  keywords: PREFIX + 'keyword_overview/live',
  serp: '/v3/serp/google/organic/live/advanced',
  traffic: PREFIX + 'bulk_traffic_estimation/live',
  rankings: PREFIX + 'ranked_keywords/live',
  chat_gpt: '/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced',
  gemini: '/v3/ai_optimization/gemini/llm_scraper/live/advanced',
}
const refs = { dataforseo: 'DSH_SEO_DATAFORSEO', gsc: 'DSH_SEO_GSC_SERVICE_ACCOUNT' }
const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const text = (value, max = 200) => String(typeof value === 'string' ? value : '').trim().slice(0, max)
const array = (value) => Array.isArray(value) ? value : []
const number = (value) => Number.isFinite(value) ? value : null
function webUrl(value) {
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch {}
  return null
}
function domain(value) {
  const raw = text(value, 253).toLowerCase()
  const url = webUrl(raw.includes('://') ? raw : 'https://' + raw)
  const host = url && new URL(url).hostname.replace(/^www\./, '').replace(/\.$/, '')
  return host && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : null
}
const owns = (host, base) => Boolean(host && base && (host === base || host.endsWith('.' + base)))
const terms = (value, limit) => [...new Set(text(value, 4000).split(/\r?\n/).map((term) => term.trim()).filter(Boolean))].slice(0, limit)
const keyword = (value) => value.replaceAll('%', '%25').replaceAll('+', '%2B')

export function validConnection(provider, raw) {
  if (provider === 'dataforseo') {
    const login = text(raw.login, 320)
    const password = text(raw.password, 600)
    if (!login || login.includes(':') || !password) throw fail('请输入 DataForSEO 的 API 登录名和 API 密码')
    return { login, password }
  }
  if (provider !== 'gsc') throw fail('未知数据源')
  let key
  try { key = JSON.parse(raw.serviceAccount) } catch { throw fail('Google 服务账号 JSON 格式无效') }
  if (key?.type !== 'service_account' || typeof key.client_email !== 'string' || !key.client_email.endsWith('.gserviceaccount.com')) {
    throw fail('请使用 Google Cloud 签发的服务账号 JSON')
  }
  try {
    if (createPrivateKey(key.private_key).asymmetricKeyType !== 'rsa') throw Error()
  } catch { throw fail('服务账号文件中的 RSA 私钥无效') }
  return { client_email: key.client_email, private_key: key.private_key, private_key_id: text(key.private_key_id) }
}

export function connections(credentials) {
  return {
    async load(provider) {
      if (!Object.hasOwn(refs, provider)) throw fail('未知数据源')
      const entry = await credentials.resolve(refs[provider])
      if (entry) {
        try { return JSON.parse(entry.value) }
        catch { throw fail('保存的凭据格式无效，请重新连接', 409) }
      }
      if (provider === 'dataforseo' && process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD) {
        return validConnection(provider, { login: process.env.DATAFORSEO_LOGIN, password: process.env.DATAFORSEO_PASSWORD })
      }
      return null
    },
    async save(provider, body) {
      const value = validConnection(provider, body)
      await credentials.set(refs[provider], JSON.stringify(value))
    },
    async clear(provider) {
      if (!Object.hasOwn(refs, provider)) throw fail('未知数据源')
      await credentials.unset(refs[provider])
    },
  }
}

async function googleJson(url, options, signal) {
  let response
  try {
    response = await fetch(url, {
      ...options, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
  } catch {
    signal.throwIfAborted()
    throw fail('连接 Google 失败，请检查本机代理或网络', 502)
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    const reason = result?.error?.status || (typeof result?.error === 'string' ? result.error : '')
    throw fail('Google 请求失败（HTTP ' + response.status + (reason ? ' · ' + text(reason, 60) : '') + '）', 502)
  }
  return result
}

function googleSearchConsole() {
  let cached
  async function token(account, signal) {
    if (cached?.account.client_email === account.client_email && cached.account.private_key === account.private_key &&
        cached.expiresAt > Date.now() + 60_000) return cached.value
    const iat = Math.floor(Date.now() / 1000)
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const payload = encode({ alg: 'RS256', typ: 'JWT', ...(account.private_key_id ? { kid: account.private_key_id } : {}) }) + '.' +
      encode({ iss: account.client_email, aud: GOOGLE_TOKEN, scope: GSC_SCOPE, iat, exp: iat + 3600 })
    const assertion = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), account.private_key).toString('base64url')
    const result = await googleJson(GOOGLE_TOKEN, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    }, signal)
    if (!result.access_token) throw fail('Google 未返回访问令牌', 502)
    cached = { account, value: result.access_token, expiresAt: Date.now() + (result.expires_in || 3600) * 1000 }
    return cached.value
  }
  async function request(account, path, signal, body) {
    const bearer = await token(account, signal)
    return googleJson(GSC_API + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + bearer, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, signal)
  }
  return {
    async properties(account, signal) {
      const result = await request(account, '/sites', signal)
      return array(result.siteEntry).filter(({ permissionLevel }) => permissionLevel !== 'siteUnverifiedUser')
        .map(({ siteUrl, permissionLevel }) => ({ property: siteUrl, permission: permissionLevel }))
    },
    async performance(account, input, signal) {
      const filters = [
        ...(input.country ? [{ dimension: 'country', expression: input.country, operator: 'equals' }] : []),
        ...(input.device ? [{ dimension: 'device', expression: input.device, operator: 'equals' }] : []),
      ]
      const body = {
        startDate: input.start, endDate: input.end, dimensions: ['query', 'page'], type: 'web', dataState: 'final',
        rowLimit: 2500, ...(filters.length ? { dimensionFilterGroups: [{ filters }] } : {}),
      }
      const response = await request(account, '/sites/' + encodeURIComponent(input.property) + '/searchAnalytics/query', signal, body)
      if (response.rows != null && !Array.isArray(response.rows)) throw fail('无法识别 GSC 查询结果', 502)
      const rows = array(response.rows).flatMap((row) => {
        const page = webUrl(row.keys?.[1])
        const query = text(row.keys?.[0], 500)
        if (!page || !query || !owns(domain(page), input.siteDomain)) return []
        const { clicks, impressions, ctr, position } = row
        if (![clicks, impressions, ctr, position].every(Number.isFinite) || impressions <= 0) return []
        return [{ query, page, clicks, impressions, ctr, position }]
      })
      return { rows, returned: array(response.rows).length, limit: body.rowLimit }
    },
  }
}

function mcpJson(response) {
  const blocks = array(response.content).filter((block) => block.type === 'text').map((block) => block.text)
  let body = response.structuredContent
  if (!body) {
    try { body = JSON.parse(blocks.join('\n')) }
    catch { throw fail(response.isError ? 'DataForSEO MCP 请求失败，请核对 API 凭据、余额和接口权限' : 'DataForSEO MCP 返回了无法识别的数据', 502) }
  }
  if (body?.status_code !== 20000) {
    throw fail('DataForSEO 返回错误 ' + (body?.status_code ?? '（未知）') + '，请核对凭据、参数、余额或接口权限', 502)
  }
  if (response.isError) throw fail('DataForSEO MCP 拒绝了请求', 502)
  return body
}

async function dataForSeo(account, path, data, signal) {
  const client = new Client({ name: 'dsh-seo-geo', version: '0.2.0' })
  // Only the built-in provider URL and allowlisted endpoint paths can be reached.
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: {
      headers: { Authorization: 'Basic ' + Buffer.from(account.login + ':' + account.password).toString('base64') },
      redirect: 'error',
    },
  })
  try {
    await client.connect(transport, { signal, timeout: 20_000 })
    const response = await client.callTool({
      name: 'api_request', arguments: { method: data ? 'POST' : 'GET', path, data, noAiMode: true },
    }, undefined, { signal, timeout: 140_000 })
    const body = mcpJson(response)
    const task = body.tasks?.[0]
    if (data && !task) throw fail('DataForSEO 未返回任务结果', 502)
    if (task && task.status_code !== 20000) throw fail('DataForSEO 任务失败（' + task.status_code + '）', 502)
    return { results: array(task?.result), cost: number(body.cost), providerId: task?.id || null }
  } catch (error) {
    signal.throwIfAborted()
    if (error.status) throw error
    throw fail('DataForSEO MCP 连接失败，请检查本机网络和 API 凭据', 502)
  } finally { await client.close().catch(() => {}) }
}

function market(raw) {
  const location = Number(raw.location)
  const language = text(raw.language, 12).toLowerCase()
  if (!Number.isInteger(location) || location <= 0 || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(language)) {
    throw fail('请输入有效的 DataForSEO 地区代码与语言代码')
  }
  return { location_code: location, language_code: language }
}
function date(value) {
  const string = text(value, 20)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(string)) return null
  const date = new Date(string)
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === string ? string : null
}
export function queryInput(raw, site) {
  const kind = raw.kind
  const siteDomain = domain(site.url)
  if (kind === 'gsc') {
    const property = text(raw.property, 500)
    const host = domain(property.replace(/^sc-domain:/, ''))
    if (!(property.startsWith('sc-domain:') ? owns(siteDomain, host) : owns(host, siteDomain) && webUrl(property))) {
      throw fail('请选择与当前站点匹配的 GSC 属性')
    }
    const start = date(raw.start)
    const end = date(raw.end)
    if (!start || !end || start > end || (Date.parse(end) - Date.parse(start)) / 86_400_000 > 92) throw fail('请选择有效的日期范围，最长 93 天')
    const country = text(raw.country, 3).toLowerCase()
    const device = text(raw.device, 10).toUpperCase()
    if ((country && !/^[a-z]{3}$/.test(country)) || (device && !['DESKTOP', 'MOBILE', 'TABLET'].includes(device))) {
      throw fail('国家使用三字母代码，设备请选择桌面、移动或平板')
    }
    return { kind, property, start, end, country, device, siteDomain }
  }
  const locale = market(raw)
  if (kind === 'keywords') {
    const keywords = terms(raw.keywords, 20)
    if (!keywords.length || keywords.some((term) => term.length > 160)) throw fail('请填写关键词，每行一条，每条最多 160 字')
    return { kind, ...locale, keywords }
  }
  if (kind === 'serp') {
    const query = text(raw.query, 160)
    if (!query) throw fail('请填写搜索词')
    return { kind, ...locale, query, device: raw.device === 'mobile' ? 'mobile' : 'desktop' }
  }
  if (kind === 'traffic') {
    const competitors = terms(raw.competitors, 8).map(domain)
    if (!competitors.length || competitors.some((item) => !item)) throw fail('请输入至少一个有效的竞品域名')
    return { kind, ...locale, targets: [...new Set([siteDomain, ...competitors])] }
  }
  if (kind === 'rankings') {
    const target = domain(raw.target)
    if (!target) throw fail('请填写有效的域名')
    return { kind, ...locale, target }
  }
  if (kind === 'geo') {
    const prompt = text(raw.prompt, 1000)
    if (!prompt || !['chat_gpt', 'gemini'].includes(raw.platform)) throw fail('请填入采样问题并选择平台')
    const brand = text(raw.brand, 100)
    const competitors = terms(raw.competitors, 8).map(domain)
    if (competitors.some((item) => !item)) throw fail('竞品域名格式无效')
    return { kind, ...locale, prompt, platform: raw.platform, siteDomain, brand, competitors: [...new Set(competitors)] }
  }
  throw fail('未知研究类型')
}

export function researchProviders() {
  const gsc = googleSearchConsole()
  return {
    properties: gsc.properties,
    async verifyDataForSeo(account, signal) {
      await dataForSeo(account, '/v3/appendix/user_data', null, signal)
    },
    async run(input, account, signal) {
      if (input.kind === 'gsc') return gsc.performance(account, input, signal)
      const { kind, location_code, language_code } = input
      const locale = { location_code, language_code }
      const parameters = {
        keywords: () => ({ ...locale, keywords: input.keywords.map(keyword) }),
        serp: () => ({ ...locale, keyword: keyword(input.query), depth: 20, device: input.device }),
        traffic: () => ({ ...locale, targets: input.targets, item_types: ['organic'] }),
        rankings: () => ({ ...locale, target: input.target, limit: 30, item_types: ['organic'] }),
        geo: () => ({ ...locale, keyword: keyword(input.prompt), ...(input.platform === 'chat_gpt' ? { force_web_search: true } : {}) }),
      }
      const response = await dataForSeo(account, endpoints[kind === 'geo' ? input.platform : kind], [parameters[kind]()], signal)
      return { ...normalize(kind, response.results, input), cost: response.cost, providerId: response.providerId }
    },
  }
}

export function normalize(kind, results, input) {
  const result = results[0]
  const items = array(result?.items)
  if (kind === 'keywords') return { rows: items.map((item) => ({
    query: text(item.keyword),
    volume: number(item.keyword_info?.search_volume), cpc: number(item.keyword_info?.cpc),
    difficulty: number(item.keyword_properties?.keyword_difficulty),
    intent: text(item.search_intent_info?.main_intent), updated: text(item.keyword_info?.last_updated_time),
  })) }
  if (kind === 'serp') return { observed: text(result?.datetime), rows: items.filter((item) => item.type === 'organic').map((item) => ({
    position: number(item.rank_group), absolute: number(item.rank_absolute), domain: text(item.domain),
    title: text(item.title, 300), url: webUrl(item.url),
  })) }
  if (kind === 'traffic') return { rows: items.map((item) => ({
    domain: text(item.target), traffic: number(item.metrics?.organic?.etv ?? item.etv),
    keywords: number(item.metrics?.organic?.count),
  })) }
  if (kind === 'rankings') return { rows: items.map((item) => ({
    query: text(item.keyword_data?.keyword), volume: number(item.keyword_data?.keyword_info?.search_volume),
    position: number(item.ranked_serp_element?.serp_item?.rank_group),
    url: webUrl(item.ranked_serp_element?.serp_item?.url),
    traffic: number(item.ranked_serp_element?.serp_item?.etv),
  })) }
  const answer = text(result?.markdown, 12_000)
  const sources = [...new Map(array(result?.sources).flatMap((item) => {
    const url = webUrl(item.url)
    if (!url) return []
    const host = domain(url)
    return [[url, { url, domain: host, title: text(item.title, 300),
      own: owns(host, input.siteDomain), competitor: input.competitors.find((base) => owns(host, base)) || null }]]
  })).values()]
  if (!answer && !sources.length) throw fail('采样未取得回答或引用，未计入成功样本', 502)
  const cited = Array.isArray(result?.sources) && (result.sources.length === 0 || sources.length > 0)
    ? sources.some((item) => item.own) : null
  return { answer, sources, cited,
    brandMentioned: input.brand ? answer.toLowerCase().includes(input.brand.toLowerCase()) : null,
    observed: text(result.datetime), model: text(result.model) }
}

export function opportunities(rows) {
  const buckets = new Map()
  const groups = new Map()
  const band = (p) => Math.floor((p - 1) / 5)
  for (const row of rows) {
    const bucket = band(row.position)
    const total = buckets.get(bucket) || { impressions: 0, clicks: 0, rows: 0 }
    total.impressions += row.impressions
    total.clicks += row.clicks
    total.rows++
    buckets.set(bucket, total)
  }
  for (const row of rows) {
    if (row.impressions < 20 || row.position < 1 || row.position > 20) continue
    const peers = buckets.get(band(row.position))
    const baseline = peers.rows >= 4 && peers.impressions - row.impressions >= 100
      ? (peers.clicks - row.clicks) / (peers.impressions - row.impressions) : null
    const gap = baseline === null ? 0 : Math.max(0, baseline - row.ctr)
    const near = row.position >= 8
    if (!near && gap < 0.005) continue
    const item = { ...row, baseline, near, gap, score: Math.round(100 * (gap * row.impressions + (near ? 0.01 * row.impressions : 0))) / 100 }
    const group = groups.get(row.page) || []
    group.push(item)
    groups.set(row.page, group)
  }
  return [...groups.entries()].map(([page, entries]) => {
    const selected = entries.sort((a, b) => b.score - a.score).slice(0, 5)
    return { page, score: selected.reduce((sum, item) => sum + item.score, 0),
      queries: selected, action: '更新现有页面', checks: [
        '核对现有页面能否直接回答本组查询的核心问题',
        '复核标题和摘要与页面内容是否一致，补充有证据的产品或服务信息',
        '修改后用相同市场、设备及相同时长的 GSC 数据复查展示、点击和 CTR',
      ] }
  }).sort((a, b) => b.score - a.score).slice(0, 30)
}
