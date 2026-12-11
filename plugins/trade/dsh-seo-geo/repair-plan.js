const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

function publicUrl(value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    url.hash = ''
    return url
  } catch { return null }
}

const stablePlans = {
  http: {
    steps: [
      '在 CMS 的页面列表核对地址和发布状态，再查服务器访问日志。如果页面应继续存在，恢复原 URL 的发布。',
      '页面已永久搬迁时，从旧地址配置 301 到最相关的新页面。修复站内链接和站点地图中的旧引用。',
      '页面确实已删除且没有替代页时，保留 404 或 410，并移除指向它的站内链接。',
    ],
    verify: '公开页面返回 HTTP 200。旧地址需要跳转时，用浏览器网络记录确认 301 的目标，并检查目标返回 200。',
  },
  redirect: {
    steps: [
      '在浏览器网络面板启用「保留日志」，从报告中的地址打开页面，记下每次 3xx 的 Location。',
      '在 CDN、服务器或 CMS 的重定向规则中将旧地址直接指向最终地址，同时把站内链接改成最终地址。',
    ],
    verify: '从报告中的旧地址访问时最多经历一次跳转，最终页面返回 HTTP 200。',
  },
  h1: {
    steps: [
      '打开受影响的页面模板，在正文顶部让页面主题使用一个可见的 H1。',
      '若主题默认已生成 H1，把正文里的其他同层标题按内容层级改为 H2 或 H3。标题层级与字体大小可分别设置。',
    ],
    verify: '打开发布后的页面，主标题清楚表明主题。体检应识别到一个非空的 H1。',
  },
  index: {
    steps: [
      '先确认此 URL 应当出现在搜索结果中。登录页、私有页或明确排除的页面可保留 noindex。',
      '在页面 SEO 设置取消「阻止搜索引擎索引」。如果模板中有 robots meta 的 noindex 或 none，按需要移除该指令。',
      '在浏览器网络面板检查 X-Robots-Tag。若服务器或 CDN 响应头仍返回 noindex，也修正该 URL 对应的响应头规则。',
    ],
    verify: '公开页面可抓取，HTML 和响应头都没有阻止索引的指令。可在 GSC 的网址检查执行实时检查。',
  },
  hreflang: {
    steps: [
      '列出同一内容每种语言或地区的实际 URL，每个语言标签只保留一个规范地址。',
      '在每个版本的 <head> 或站点地图中配置有效语言代码和绝对 URL，使各版本互相引用，也包含自身。',
    ],
    verify: '体检不再发现无效标签或重复声明。另抽查各语言页面都返回 200 且彼此回链。',
  },
  schema: {
    steps: [
      '在模板或 SEO 插件中定位这个 URL 输出的 application/ld+json。核对缺少的引号、括号或尾逗号。',
      '对照页面上可见的事实检查企业名、产品信息等值。只保留有证据的属性，避免插件和模板重复输出冲突的标记。',
    ],
    verify: '体检能解析页面 JSON-LD。若期望 Google 富结果，再用适用的结构化数据验证器核对类型和必填字段。',
    reference: ['Google 结构化数据政策', 'https://developers.google.com/search/docs/appearance/structured-data/sd-policies'],
  },
  'robots:Googlebot': {
    steps: [
      '确认此 URL 是否应公开抓取。在同协议同主机的 /robots.txt 中定位报告所列的 Disallow。',
      '如果限制误伤了公开页面，缩小该规则的路径，或为公开路径补充更具体的 Allow。保留其它路径和爬虫的现有策略。',
    ],
    verify: '重新打开已发布的 robots.txt 并复查此 URL。实际是否被 CDN 拦截，需要另看已验证的 Googlebot 访问日志。',
  },
}

export function repairPlan(url, finding, pageFindings = []) {
  const { code } = finding
  const observed = pageFindings.find(({ code }) => code === 'http')?.evidence?.match(/^HTTP 200 · (.+)$/)?.[1]
  const page = publicUrl(observed) || publicUrl(url)
  const title = pageFindings.find(({ code, state }) => code === 'title' && state === 'pass')?.evidence
  if (code === 'canonical') {
    const candidate = page?.href
    return {
      steps: [
        '先确认这个 URL 是否是该内容的首选版本。核对 HTTPS、www、尾斜杠，以及有无内容相同的重复页。',
        '确认后，在这个页面的 SEO 设置中填写首选地址，或把下面的标签放进页面模板的 <head>。已有冲突标签时，替换旧标签并保留一条。',
        '如果本站还有相同内容的旧地址，让站内链接和站点地图都指向同一个首选地址。不同内容的页面各自指定自己的首选地址。',
      ],
      ...(candidate ? {
        snippet: '<link rel="canonical" href="' + escapeHtml(candidate) + '">',
        snippetLabel: 'HTML 示例 · 以当前页面作为首选',
      } : {}),
      verify: '发布后复查此页。源代码的 <head> 应只有一条 canonical，其地址与所选首选网址一致，且首选网址直接返回 HTTP 200。',
      reference: ['Google canonical 指南', 'https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls'],
    }
  }
  if (code === 'description') return {
    steps: [
      '在这个页面的 SEO 设置里找到「页面描述 / Meta description」。若直接维护 HTML，在该页面的 <head> 中添加下面的标签。',
      (title ? '该页当前标题为「' + title + '」。' : '') + '用一两句写清页面提供的具体内容和适用对象，优先采用页面已有的产品、服务或用途。将示例中的文字换成该页摘要。',
      '保存并发布；如果主题或 SEO 插件已输出空的 description，请修正原字段，避免输出两个描述标签。',
    ],
    snippet: '<meta name="description" content="请换成此页面独有、与可见内容相符的摘要">',
    snippetLabel: 'HTML 模板 · 发布前替换摘要文字',
    verify: '复查时页面应输出一个非空、准确的 description。Google 最终显示的摘要可能随查询变化。',
    reference: ['Google 页面摘要指南', 'https://developers.google.com/search/docs/appearance/snippet'],
  }
  if (code === 'title') return {
    steps: [
      '到该页面的 SEO 标题设置，填写能概括本页实际内容的标题；直接编辑 HTML 时放到 <head>。',
      '建议先写本页主题，再按需补品牌。发布后查看源代码，确认模板和插件只输出一条 title。',
    ],
    snippet: '<title>此页面的主题 | 品牌名称</title>',
    snippetLabel: 'HTML 模板 · 替换示例文字',
    verify: '复查报告中能看到发布后的标题；标题能与首页和其他页面区分。',
  }
  return Object.hasOwn(stablePlans, code) ? stablePlans[code] : {
    steps: ['根据报告证据定位这个 URL 的页面设置或服务器配置，确认实际输出后再修改。'],
    verify: '发布后复查此 URL，并与原始证据比对。',
  }
}
