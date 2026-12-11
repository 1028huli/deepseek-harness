import {
  createProviderHttpClient,
  extractEvidence,
  getDomain,
  getProvider,
  loadHtml,
  probableOfficialWebsite,
  robotsParser,
} from './runtime.mjs'

const userAgent = 'GoodJobCRM-WebsiteProbe/1.0'

/** Collects verifiable company facts from search results or a supplied official site. */
export async function collectCompanies(mode, target) {
  const sites = mode === 'keyword' ? await discover(target) : [{ website: target, evidence: [] }]
  const checked = await Promise.allSettled(sites.map(readSite))
  const profiles = checked.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  )
  const failures = checked.length - profiles.length
  if (!profiles.length && failures)
    throw Object.assign(
      new Error(
        mode === 'website'
          ? '无法读取该官网的公开页面，请检查网址或换一个官网重试'
          : '搜索结果中的官网暂时无法核实，请换关键词或直接输入官网',
      ),
      { status: 422 },
    )
  return { profiles, failures }
}

async function discover(goal) {
  const provider = getProvider('anysearch')
  const query = {
    goal,
    limit: 6,
    productKeywords: [],
    countries: [],
    industries: [],
    customerTypes: [],
    excludeKeywords: [],
  }
  let found
  try {
    found = await provider.search(
      { query, cursor: '' },
      { apiKey: process.env.TRADE_ANYSEARCH_API_KEY || '' },
      { http: createProviderHttpClient({ ...provider.networkPolicy, timeoutMs: 12_000 }) },
    )
  } catch (cause) {
    throw Object.assign(new Error('关键词搜索暂不可用，请稍后重试或改为采集公开官网', { cause }), {
      status: 502,
    })
  }
  const sites = new Map()
  for (const record of found.records) {
    const website = record.officialWebsite || probableOfficialWebsite(record.sourceUrl)
    if (!website) continue
    const url = new URL(website)
    if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
    const domain = getDomain(url.hostname)
    if (domain && !sites.has(domain))
      sites.set(domain, {
        website: url.href,
        evidence: [{ url: record.sourceUrl, text: record.evidenceSummary }],
      })
  }
  return [...sites.values()].slice(0, 5)
}

async function readSite({ website, evidence }) {
  const url = new URL(website)
  const domain = getDomain(url.hostname, { allowPrivateDomains: false })
  if (!domain || !probableOfficialWebsite(url.href)) throw new Error('请输入公开公司官网')
  const alternate =
    url.hostname === domain ? 'www.' + domain : url.hostname === 'www.' + domain ? domain : null
  const policy = {
    allowedHosts: [url.hostname],
    redirectHosts: alternate ? [alternate] : [],
    allowedPathPrefixes: ['/'],
    allowedMethods: ['GET'],
    maxResponseBytes: 384 * 1024,
    truncateResponse: true,
    timeoutMs: 8_000,
  }
  const http = createProviderHttpClient(policy)
  const headers = { 'user-agent': userAgent }
  const robots = await http.fetch(new URL('/robots.txt', url).href, { headers })
  if (robots.status !== 404 && !robots.ok) throw new Error('网站未开放自动采集')
  if (
    robots.ok &&
    robotsParser(robots.url, await robots.text()).isAllowed(url.href, userAgent) === false
  )
    throw new Error('网站未开放自动采集')
  const response = await http.fetch(url.href, { headers })
  if (!response.ok || !/html/i.test(response.headers.get('content-type') || ''))
    throw new Error('官网暂不可访问')
  const html = await response.text()
  const observed = new Date().toISOString()
  const facts = extractEvidence(html, response.url, domain, observed)
  const page = loadHtml(html)
  const name =
    facts.organizationName ||
    facts.legalName ||
    page('meta[property="og:site_name"]').attr('content') ||
    facts.pageTitle
  if (
    !name?.trim() ||
    /just a moment|access denied|captcha|forbidden|attention required/i.test(name)
  )
    throw new Error('官网缺少可核实的公司名称')
  const business =
    facts.businessCategory || page('meta[name="description"]').attr('content')?.trim() || ''
  return {
    domain,
    observed,
    company: name.trim().slice(0, 200),
    country: facts.addressCountry || '',
    website: new URL(response.url).origin,
    business: business.slice(0, 500),
    source: evidence.length ? '关键词搜客 · 官网核实' : '公开官网采集',
    emails: facts.publicContactEmail ? [facts.publicContactEmail] : [],
    phones: facts.publicContactPhones || [],
    people: (facts.publicContactNames || []).map(({ name, title }) => ({
      name,
      title,
      linkedin: '',
      emails: [],
      phones: [],
    })),
    evidence: [...evidence, { url: response.url, text: business || name.trim() }],
  }
}
