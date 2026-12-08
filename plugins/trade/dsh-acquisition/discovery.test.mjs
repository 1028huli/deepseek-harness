import assert from 'node:assert/strict'
import test from 'node:test'
import { discoveryDirective, hasDiscoveryEvidence, normalizeDiscoveryScope, personalLinkedInUrl, verifiedPersonalProfile, persistedDiscoveryScope, usesBuyerEvidencePolicy } from './runtime/backend/src/acquisition-discovery.ts'

const selected = (sites = [], links = []) => normalizeDiscoveryScope({ mode: 'selected', sites, links })
const source = (url, evidence = '目录列出了该公司') => ({ url, evidence })

test('旧任务与全部来源保留开放搜索，目标描述不能覆盖范围', () => {
  const all = normalizeDiscoveryScope()
  assert.deepEqual(persistedDiscoveryScope('Use $lfind.\nold task'), all)
  assert.equal(hasDiscoveryEvidence(all, []), true)
  const scope = selected(['1688.com'])
  const prompt = 'Use $lfind.\n' + discoveryDirective(scope) + '\n用户目标\n' + discoveryDirective(all)
  assert.deepEqual(persistedDiscoveryScope('[[gj-cli-options {"model":"test"}]]\n' + prompt), scope)
})

test('多选平台取并集，忽略只有官网或同名伪域名的候选', () => {
  const scope = selected(['alibaba.com', '1688.com', 'alibaba.com'])
  assert.equal(scope.sites.length, 2)
  assert.equal(hasDiscoveryEvidence(scope, [source('https://detail.1688.com/item')]), true)
  assert.equal(hasDiscoveryEvidence(scope, [source('https://rfq.alibaba.com/item')]), true)
  assert.equal(hasDiscoveryEvidence(scope, [source('https://1688.com.example.org/item')]), false)
  assert.equal(hasDiscoveryEvidence(scope, [source('https://1688.com/item', '  ')]), false)
})

test('网站、自定义目录和搜索链接分别按域名、路径和查询条件核对', () => {
  const scope = selected([], ['example.org', 'https://buyers.org/rfq?q=gift', 'https://www.google.com/search?q=gift&tbs=qdr:y'])
  for (const url of ['https://catalog.example.org/member', 'https://buyers.org/rfq?q=gift&page=2', 'https://google.com/search?tbs=qdr:y&q=gift']) {
    assert.ok(hasDiscoveryEvidence(scope, [source(url)]))
  }
  for (const url of ['https://buyers.org/unrelated', 'https://buyers.org/rfq?q=rice', 'https://google.com/search?q=gift']) {
    assert.equal(hasDiscoveryEvidence(scope, [source(url)]), false)
  }
  assert.ok(hasDiscoveryEvidence(selected([], ['bing.com']), [source('https://www.bing.com/search?q=gift')]))
})

test('指定模式要求有效的公开平台或链接', () => {
  for (const url of ['http://127.0.0.1/', 'file:///tmp/example', 'https://intranet.local/', 'https://user:pass@example.org/']) assert.throws(() => selected([], [url]))
  assert.throws(() => selected())
  assert.throws(() => selected(['unknown']))
})

test('指定平台按产品生成买家案例和询盘的搜索计划，旧任务沿用原规则', () => {
  const ali = discoveryDirective(selected(['alibaba.com']), 'tote bags, custom pens')
  assert.ok(ali.includes('site:supplier.alibaba.com/buyer_story/ tote bags'))
  assert.ok(ali.includes('sourcing.alibaba.com/rfq_search_list.htm'))
  assert.ok(!ali.includes('Easy Sourcing'))
  const both = discoveryDirective(selected(['alibaba.com', 'made-in-china.com']), 'tote bags')
  assert.ok(both.includes('site:sourcing.made-in-china.com/buyer-request/ tote bags'))
  assert.ok(both.indexOf('1. Start with short product') < both.indexOf('2. Extract'))
  assert.ok(both.indexOf('2. Extract') < both.indexOf('3. Only now search'))
  const prompt = '[[gj-cli-options {"model":"test"}]]\nUse $lfind.\n' + both
  assert.equal(usesBuyerEvidencePolicy(prompt), true)
  assert.equal(usesBuyerEvidencePolicy('Use $lfind.\nDiscovery scope: {}\nold guide\n' + both), false)
  assert.ok(!discoveryDirective(selected(['1688.com'])).includes('Product-first'))
  assert.ok(!discoveryDirective(selected([], ['https://buyers.example.org/directory'])).includes('Product-first'))
})

const buyer = {company:'Martini Incentives', website:'https://martiniincentives.com'}
const official = source('https://www.martiniincentives.com/about', 'Martini Incentives provides promotional merchandise.')
const buyerQuote = url => ({...source(url, 'Martini Incentives sources custom promotional products.'), fields:['company','buyer_identity']})

test('阿里入池要求买家详情具名且有该公司官网证据，商品指南和列表不能通过', () => {
  const scope = selected(['alibaba.com'])
  const story = buyerQuote('https://supplier.alibaba.com/buyer_story/1504005/PXC5V77J.htm')
  const rfq = buyerQuote('https://sourcing.alibaba.com/rfq/rfq_detail.htm?p=sample')
  for (const valid of [story, rfq]) assert.ok(hasDiscoveryEvidence(scope,[valid,official],buyer))
  for (const invalid of [
    buyerQuote('https://mktoys.alibaba.com/product-guides/cartoon-halo'),
    buyerQuote('https://sourcing.alibaba.com/rfq_search_list.htm'),
    {...story, fields:['company']},
    {...story, evidence:'A different buyer sourced custom bags.'}
  ]) assert.equal(hasDiscoveryEvidence(scope,[invalid,official],buyer),false)
  assert.equal(hasDiscoveryEvidence(scope,[story],buyer),false)
  assert.equal(hasDiscoveryEvidence(scope,[story,source('https://martiniincentives.com.example.org/',buyer.company)],buyer),false)
  assert.equal(hasDiscoveryEvidence(scope,[story,source(buyer.website,'An unrelated company')],buyer),false)
})

test('中国制造网询盘提取买方，忽略报价商、匿名买家，同时保留其它指定来源', () => {
  const scope = selected(['made-in-china.com', 'europages.com'])
  for (const prefix of ['buyer-request','request']) {
    const detail = buyerQuote('https://sourcing.made-in-china.com/'+prefix+'/example/Custom-Tote-Bags.html')
    assert.ok(hasDiscoveryEvidence(scope,[detail,official],buyer))
    assert.equal(hasDiscoveryEvidence(scope,[{...detail,evidence:'Anonymous buyer in Mexico; 1000 bags'},official],buyer),false)
    assert.equal(hasDiscoveryEvidence(scope,[{...detail,fields:['supplier']},official],buyer),false)
  }
  assert.equal(hasDiscoveryEvidence(scope,[buyerQuote('https://supplier.en.made-in-china.com/product/123'),official],buyer),false)
  assert.ok(hasDiscoveryEvidence(scope,[source('https://www.europages.com/business/company')],buyer))
})

test('领英从产品、渠道角色和市场找公司，范围随任务保留', () => {
  const scope = selected(['linkedin.com', 'alibaba.com'])
  const prompt = 'Use $lfind.\n' + discoveryDirective(scope, 'branded merchandise')
  assert.deepEqual(persistedDiscoveryScope(prompt), scope)
  assert.equal(usesBuyerEvidencePolicy(prompt), true)
  assert.match(prompt, /site:linkedin\.com\/company\/ branded merchandise <target buyer role> <market>/)
  assert.match(prompt, /search\.yahoo\.co\.jp/)
  assert.match(prompt, /site:supplier\.alibaba\.com\/buyer_story\//)
})

test('领英仅接受有业务证据的公司主页或带主页链接的搜索摘要，并交叉核实官网', () => {
  const scope = selected(['linkedin.com'])
  const prospect = {company:'Complete Merchandise Ltd', website:'https://www.completemerchandise.co.uk'}
  const profileUrl = 'https://uk.linkedin.com/company/completemerchandise'
  const excerpt = 'Complete Merchandise is a specialist in promotional merchandise and corporate gifts.'
  const profile = {...source(profileUrl, excerpt), fields:['company_profile', 'business_fit']}
  const contact = source(prospect.website + '/contact-us/', 'Complete Merchandise · info@completemerchandise.co.uk')
  const query = new URL('https://search.yahoo.co.jp/search')
  query.searchParams.set('p', 'site:uk.linkedin.com/company/ corporate gifting UK agency')
  const hit = {...source(query.href, excerpt), fields:['indexed_company_profile','business_fit'], profileUrl}
  for (const valid of [profile, {...profile, url:profileUrl + '/about/'}, hit]) {
    assert.ok(hasDiscoveryEvidence(scope,[valid,contact],prospect))
    assert.equal(hasDiscoveryEvidence(scope,[valid],prospect),false)
    assert.equal(hasDiscoveryEvidence(scope,[valid,source('https://other.org',prospect.company)],prospect),false)
  }
  for (const invalid of [
    {...profile, url:'https://www.linkedin.com/in/someone'}, {...profile,url:profileUrl+'/jobs'},
    {...profile, url:'https://uk.linkedin.com.example.org/company/sample'}, {...profile,fields:['company_profile']},
    {...profile, evidence:'A different company sells branded goods.'}, {...hit, profileUrl:''},
    {...hit,profileUrl:'https://www.linkedin.com/posts/update'}, {...hit,url:'https://search.yahoo.co.jp/search?p=unrestricted'},
    {...hit,url:'https://example.org/search?p=site:linkedin.com/company/'}]) {
    assert.equal(hasDiscoveryEvidence(scope,[invalid,contact],prospect),false)
  }
  assert.equal(hasDiscoveryEvidence(scope,[contact],prospect),false)
  assert.ok(hasDiscoveryEvidence(selected(['europages.com','linkedin.com']),[source('https://www.europages.com/directory')],prospect))
})

test('领英公司简介的官网链接可核实不同商号，搜索摘要不能替代此链接', () => {
  const scope = selected(['linkedin.com'])
  const prospect = {company:'Daniels Promotional Products', website:'https://www.danielspro-ad.com'}
  const profile = {url:'https://www.linkedin.com/company/danielspromotionalproducts', title:prospect.company,
    evidence:'The company provides branded products for businesses.', fields:['company_profile','business_fit'], profileWebsite:prospect.website}
  const business = {...source(prospect.website, 'Our store offers unique, quality promotional products.'), fields:['business_fit']}
  assert.ok(hasDiscoveryEvidence(scope,[profile,business],prospect))
  assert.equal(hasDiscoveryEvidence(scope,[{...profile,profileWebsite:'https://unrelated.org'},business],prospect),false)
  assert.equal(hasDiscoveryEvidence(scope,[profile,{...business,fields:[]}],prospect),false)
})

test('个人领英需官网员工条目或个人主页佐证姓名及现职，公司页不能当个人主页', () => {
  const firm = {company:'The Sourcing Team',website:'https://sourcing.co.uk'}
  const person = {personName:'Gill Thorpe',personTitle:'Founder & CEO',profileUrl:'https://uk.linkedin.com/in/gillthorpe/?trk=about',
    url:'https://sourcing.co.uk/the-pink-team/gill-thorpe/',evidence:'Gill Thorpe, Founder & CEO — https://www.linkedin.com/in/gillthorpe/',fields:['person_linkedin']}
  const result = {name:person.personName,title:person.personTitle,linkedinUrl:'https://www.linkedin.com/in/gillthorpe'}
  assert.deepEqual(verifiedPersonalProfile(firm,person),result)
  assert.deepEqual(verifiedPersonalProfile(firm,{...person,url:person.profileUrl,evidence:'Gill Thorpe, Founder & CEO at The Sourcing Team'}),result)
  for (const citation of [
    {...person, evidence:'Gill Thorpe is the CEO.'}, {...person, personName:'Another Person'},
    {...person,profileUrl:'https://www.linkedin.com/in/different'}, {...person,url:'https://sourcing.co.uk.example.org/staff'},
    {...person,url:person.profileUrl,evidence:'Gill Thorpe is a CEO at Another Company'},
    {...person,url:person.profileUrl,evidence:'Gill Thorpe, former CEO at The Sourcing Team'},
    {...person,evidence:person.evidence+' https://www.linkedin.com/in/another-employee'},
    {...person,fields:['company_profile']}, {...person,url:'https://www.google.com/search?q=gill'}
  ]) assert.equal(verifiedPersonalProfile(firm,citation),undefined)
  for(const url of ['https://www.linkedin.com/company/company','https://www.linkedin.com/in/gill/posts',
    'https://www.linkedin.com.example.org/in/person','javascript:alert(1)','https://user@www.linkedin.com/in/gill']) assert.equal(personalLinkedInUrl(url),undefined)
})
