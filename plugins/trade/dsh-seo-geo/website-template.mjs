import { randomBytes } from 'node:crypto'
import { canInquire, canPurchase } from './website-catalog.mjs'
import { themeStyle } from './website-theme.mjs'

const copy = {
  en: { about: 'About us', catalog: 'Products', inquiry: 'Send an inquiry', market: 'Markets',
    viewProducts: 'Browse products', contact: 'Name', company: 'Company', email: 'Work email', country: 'Country or region',
    product: 'Product of interest', message: 'Your requirements', submit: 'Submit inquiry', preview: 'Form preview · submissions are disabled',
    noProducts: 'No products have been added to this draft.', general: 'General inquiry',
    v8: 'V8 engine illustration', orbit: 'Rotate using the arrow keys. Zoom using plus and minus.', hold: 'Drag to rotate',
    structure: 'Structure', section: 'Cutaway', explode: 'Explode', pause: 'Pause', resume: 'Play',
    ready: 'Interactive 3D', software: 'Interactive 3D · compatibility mode', unavailable: '3D unavailable · still image', loading: 'Starting interactive 3D…',
    home: 'Home', detail: 'View product', cart: 'Cart', add: 'Add to cart', checkout: 'Checkout preview',
    categories: 'Categories', quote: 'Request a quote', shop: 'Shop', browseShop: 'Shop the collection',
    subtotal: 'Subtotal', emptyCart: 'Your cart is empty.', remove: 'Remove', retail: 'Available to buy',
    checkoutNote: 'Checkout preview · payment is not configured.', address: 'Shipping address', city: 'City', postal: 'Postal code' },
  zh: { about: '关于我们', catalog: '产品目录', inquiry: '提交询单', market: '面向市场',
    viewProducts: '浏览产品', contact: '姓名', company: '公司', email: '业务邮箱', country: '国家或地区',
    product: '意向产品', message: '采购需求', submit: '提交询单', preview: '表单预览 · 提交已停用',
    noProducts: '草稿里还没有产品。', general: '一般询单',
    v8: 'V8 发动机结构示意', orbit: '方向键旋转，加号和减号缩放。', hold: '拖动旋转',
    structure: '结构', section: '剖视', explode: '拆解', pause: '暂停', resume: '播放',
    ready: '交互 3D', software: '交互 3D · 兼容模式', unavailable: '3D 无法启动 · 静态图', loading: '正在启动交互 3D…',
    home: '首页', detail: '查看产品', cart: '购物车', add: '加入购物车', checkout: '结算预览',
    categories: '商品分类', quote: '获取报价', shop: '商城', browseShop: '选购商品',
    subtotal: '商品小计', emptyCart: '购物车还是空的。', remove: '移除', retail: '支持在线购买',
    checkoutNote: '结算预览 · 付款尚未配置。', address: '收货地址', city: '城市', postal: '邮编' },
}
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (value) => value.replace(/[&<>"']/g, (char) => entities[char])
const paragraphs = (value) => value.split(/\n\s*\n/).filter(Boolean).map((part) => '<p>' + escape(part) + '</p>').join('')
const picture = (product, hero = false) => `<img src="${escape(product.image)}" alt="${escape(product.title)}" loading="${hero ? 'eager' : 'lazy'}" referrerpolicy="no-referrer" decoding="async">`

const style = `
:root{color-scheme:light;font:16px/1.6 system-ui,sans-serif;color:#172c25;background:#f8faf7;--ink:#172c25;--accent:#1f654f;--mute:#4d665c;--line:#d9e4da}
*{box-sizing:border-box}body{margin:0;min-height:100vh;overflow-wrap:anywhere}html{scroll-behavior:smooth}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
.wrap{width:min(100% - clamp(32px,8vw,128px),1320px);margin-inline:auto}.site-header{border-bottom:1px solid var(--line);background:#f8faf7}
.site-header .wrap,.site-footer .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-block:18px}
.brand{font-weight:730;font-size:1rem;line-height:1.25;letter-spacing:-.02em;display:inline-flex;align-items:center;gap:10px;color:var(--ink);text-decoration:none}
nav{display:flex;align-items:center;gap:clamp(10px,2.2vw,26px);flex-wrap:wrap;font-size:.87rem}a{color:inherit}
nav a{text-decoration:none;font-weight:550}nav a:hover,.button.subtle:hover{text-decoration:underline;text-underline-offset:4px}
.button{display:inline-flex;align-items:center;min-height:42px;padding:9px 15px;border-radius:7px;font-size:.92rem;font-weight:650;text-decoration:none}
.button.primary{background:var(--accent);border:1px solid var(--accent);color:#fff}
.button.primary:hover{background:#174c3a}.button.subtle{color:var(--accent)}.site-header .button{border:1px solid var(--line);min-height:36px;padding:6px 12px;color:var(--accent)}
main{padding-block:clamp(16px,4vw,44px) clamp(34px,6vw,88px)}main>section+section{margin-top:clamp(44px,8vw,110px)}
h1,h2,h3,p,figure,dl{margin:0}h1,h2{font-weight:720;line-height:1.06;letter-spacing:-.055em;text-wrap:balance}h1{font-size:clamp(2.6rem,5.8vw,6.2rem)}
h2{font-size:clamp(1.85rem,3.3vw,3.4rem)}h3{font-size:1.11rem;line-height:1.27;letter-spacing:-.016em}
p{margin-top:10px;color:var(--mute);white-space:pre-line}.hero{display:grid;overflow:hidden;background:#e8f0e7;border:1px solid var(--line);border-radius:16px}
.hero.has-media{grid-template-columns:minmax(0, .9fr) minmax(0, 1.15fr)}
.hero-copy{padding:clamp(25px,5.8vw,90px);align-self:center}.has-media .hero-copy{padding:clamp(22px,4vw,66px)}
.hero-copy p{font-size:clamp(.98rem,1.35vw,1.15rem);max-width:49ch;margin-top:21px}.hero-copy h1{max-width:18ch}
.hero-actions{display:flex;align-items:center;flex-wrap:wrap;gap:7px 10px;margin-top:24px}.hero-market{display:block;margin-bottom:12px;font-size:.82rem;font-weight:650;color:var(--accent)}
.hero-photo{min-height:100%;background:#d8e8df}.hero-photo img{display:block;width:100%;height:100%;object-fit:cover;max-height:620px}
.engine{position:relative;min-width:0;isolation:isolate;display:flex;flex-direction:column;min-height:420px;background:radial-gradient(ellipse at 53% 42%,#f8fcf8,#dbe8e0 69%,#cddfd3)}
.engine-view{flex:1;position:relative;min-height:330px}
.engine-view canvas,.engine-view img{position:absolute;inset:0;width:100%;height:100%}.engine-view canvas{visibility:hidden;touch-action:pan-y;cursor:grab}
.engine-view img{object-fit:contain;pointer-events:none}.engine[data-v8-state=ready] canvas{visibility:visible}.engine[data-v8-state=ready] img{visibility:hidden}
.engine.dragging canvas{cursor:grabbing}.engine figcaption{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:13px 16px;background:#f7fbf5;border-top:1px solid #d0dfd4}
.engine-label{line-height:1.25;font-weight:650;font-size:.8rem;color:#284638}.engine small{display:block;font-size:.69rem;color:#4b695a;margin-top:4px}.engine small,.engine-tools{display:none}
.engine[data-v8-state=ready] small{display:block}.engine[data-v8-state=ready] .engine-tools{display:flex}
.engine-tools{gap:4px;flex-wrap:wrap}.engine-tools button{min-height:34px;font:600 .74rem/1.25 system-ui,sans-serif;border:1px solid #cadacf;border-radius:6px;color:var(--ink);background:#f7faf7;padding:6px 8px;cursor:pointer}
.engine-tools button[aria-pressed=true]{background:#205b47;color:#fff;border-color:#205b47}
.collection h2{margin-bottom:20px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:clamp(12px,2.1vw,22px)}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.card-media{background:#e8f0e9;aspect-ratio:4 / 3;overflow:hidden}
.card-media img{height:100%;width:100%;object-fit:contain}.card-body{padding:clamp(14px,2.2vw,24px)}
.card small{display:block;margin-top:6px;color:#446557;font-variant-numeric:tabular-nums}.card p{font-size:.9rem}
.about{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);gap:24px;padding-block:24px;border-block:1px solid var(--line)}
.about h2,.about p:first-child{margin-top:0}.about dl{margin-top:14px;display:flex;gap:10px;font-size:.92rem}.about dd{margin:0;color:var(--mute)}
.inquiry{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.55fr);gap:clamp(18px,4vw,60px);border-radius:16px;padding:clamp(16px,4.6vw,58px);background:#e4eee6;border:1px solid var(--line)}
.inquiry .preview-note{font-size:.82rem;margin-top:16px}.inquiry fieldset{padding:0;margin:0;border:0;min-width:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,164px),1fr));gap:12px}
label{display:grid;gap:4px;font-size:.83rem;font-weight:590}label.wide{grid-column:1/-1}
input,textarea,select,.inquiry button{font:inherit;min-width:0;padding:8px 10px;min-height:39px;border:1px solid #aec7b7;border-radius:7px;color:#284439;background:#f4f8f4;max-width:100%}
input:disabled,textarea:disabled,select:disabled{opacity:1}.inquiry button:disabled{background:#d5e4d8;color:#405d4f;justify-self:start}
.site-footer{border-top:1px solid var(--line);font-size:.85rem;color:var(--mute)}.standalone{margin-top:clamp(6px,4vw,40px)}
[data-v8-status]{font-size:.72rem;font-weight:550;color:#4b695a;margin-top:4px}
.catalog-group+.catalog-group{margin-top:22px}.catalog-group>h3{margin-bottom:12px}
.product-detail,.custom-page,.cart-preview{background:#fff;border:1px solid var(--line);border-radius:14px;padding:clamp(16px,4vw,50px)}
.product-detail.has-product-media{display:grid;grid-template-columns:1fr 1fr;gap:26px}.product-media img,.page-block img{max-width:100%;border-radius:12px}
.product-detail h1,.custom-page h1,.cart-preview h1{font-size:clamp(2.15rem,5vw,4.16rem)}
.crumb{margin-bottom:11px;font-size:.86rem;color:var(--mute)}.price{font-size:1.15rem;font-weight:650;color:var(--accent)}
.page-block{max-width:760px;margin-top:22px}.cart-preview ul{list-style:none;padding:0}.cart-preview li{display:flex;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid var(--line);padding:12px 0;flex-wrap:wrap}
.cart-preview button,.product-detail button{cursor:pointer;border:1px solid var(--line)}
.cart-preview .hero-actions{margin:0}.checkout-preview{margin-top:20px;background:#edf4ee;border:1px solid var(--line);border-radius:9px;padding:16px}
.checkout-preview h2{font-size:1.4rem}.checkout-preview fieldset{margin:14px 0 0;padding:0;border:0;min-width:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr));gap:10px}
:focus-visible{outline:2px solid #206b52;outline-offset:3px}
@media(max-width:760px){.product-detail.has-product-media,.hero.has-media,.about,.inquiry{grid-template-columns:1fr}.engine{min-height:340px}.engine-view{min-height:275px}.hero-photo img{max-height:370px}.site-header .wrap{gap:12px}}
@media(max-width:430px){.site-header .wrap{align-items:flex-start}.brand{width:100%}nav{gap:9px 12px}.hero-actions{margin-top:17px}.engine-tools button{padding:6px}.engine-view{min-height:250px}}
`

const productRoute = (row) => 'product/' + row.slug
const pageRoute = (row) => 'page/' + row.slug
const priceLabel = (content, value) => new Intl.NumberFormat(content.language === 'zh' ? 'zh-CN' : 'en', {
  style: 'currency', currency: content.currency,
}).format(Number(value))
const anchor = (route, label, className = '', sku = '') =>
  `<a href="#${escape(route)}" data-site-route="${escape(route)}"${sku ? ' data-site-sku="' + escape(sku) + '"' : ''} class="${className}">${escape(label)}</a>`
function labelsFor(content) {
  const labels = copy[content.language]
  if (content.siteType === 'b2b') return { ...labels, inquiry:labels.quote }
  if (content.siteType === 'b2c') return { ...labels, catalog:labels.shop, viewProducts:labels.browseShop }
  return labels
}
const cartButton = (row, label, action) =>
  `<button type="button" class="button ${action === 'add' ? 'primary' : 'subtle'}" data-cart-action="${action}" data-site-sku="${escape(row.sku)}">${label}</button>`

function catalog(content, labels) {
  const grouped = new Map()
  for (const row of content.products.filter((item) => item.listed)) {
    if (!grouped.has(row.category)) grouped.set(row.category, [])
    grouped.get(row.category).push(row)
  }
  if (!grouped.size) return `<p>${labels.noProducts}</p>`
  const groups = [...grouped]
  const menu = groups.filter(([category]) => category)
  const filters = menu.length > 1 ? `<nav class="category-nav" aria-label="${labels.categories}">${groups.map(([category], index) =>
    category ? `<a href="#category-${index}">${escape(category)}</a>` : '').join('')}</nav>` : ''
  return filters + groups.map(([category, rows], index) => `<div class="catalog-group" id="category-${index}">
    ${category ? `<h3>${escape(category)}</h3>` : ''}
    <div class="grid">${rows.map((item) => `<article class="card">
    ${item.image ? `<div class="card-media">${picture(item)}</div>` : ''}
    <div class="card-body"><h3>${anchor(productRoute(item), item.title,'title')}</h3><small>${escape(item.sku)}</small>
    ${canPurchase(content,item) ? `<p class="price">${escape(priceLabel(content,item.price))}</p>` : ''}
    <div class="store-action-card">
    ${content.siteType === 'b2c' ? cartButton(item, labels.add, 'add') : ''}
    ${anchor(productRoute(item), labels.detail, 'button subtle')}</div></div></article>`).join('')}</div></div>`).join('')
}

function productDetail(content, labels, product) {
  return `<section class="product-detail ${product.image ? 'has-product-media' : ''}">
    ${product.image ? `<div class="product-media">${picture(product, true)}</div>` : ''}
    <div><div class="crumb">${anchor('catalog', labels.catalog)} / ${escape(product.sku)}</div>
    <h1>${escape(product.title)}</h1>
    ${product.category ? `<p>${escape(product.category)}</p>` : ''}
    ${canPurchase(content,product) ? `<p class="price">${escape(priceLabel(content,product.price))}</p>` : ''}
    ${paragraphs(product.description)}
    <div class="hero-actions">
      ${canPurchase(content,product) ? cartButton(product, labels.add, 'add') : ''}
      ${canInquire(content,product) ? anchor('inquiry', labels.inquiry, 'button primary', product.sku) : ''}
    </div></div></section>`
}

function customPage(labels, page) {
  return `<section class="custom-page"><h1>${escape(page.title)}</h1>
    ${page.blocks.map((block) => `<article class="page-block">
      ${block.image ? picture({ image: block.image, title: block.heading || page.title }) : ''}
      ${block.heading ? `<h2>${escape(block.heading)}</h2>` : ''}
      ${paragraphs(block.body)}
    </article>`).join('')}</section>`
}

function cartPage(content, labels, selection) {
  const entries = selection.cart.map(({ sku, quantity }) => ({
    row: content.products.find((product) => product.sku === sku && canPurchase(content,product)), quantity,
  })).filter(({row}) => Boolean(row))
  const amount = entries.reduce((total, {row,quantity}) => total + Number(row.price)*quantity, 0)
  return `<section class="cart-preview"><h1>${labels.cart}</h1>
    ${entries.length ? `<ul>${entries.map(({row,quantity}) => `<li>
      <div><strong>${anchor(productRoute(row),row.title)}</strong><p>${quantity} × ${escape(priceLabel(content,row.price))}</p></div>
      <div class="hero-actions">${cartButton(row, '+', 'add')}${cartButton(row, '−', 'subtract')}${cartButton(row, labels.remove, 'remove')}</div>
    </li>`).join('')}</ul><p class="price">${labels.subtotal} · ${escape(priceLabel(content,amount))}</p>
    <div class="checkout-preview"><h2>${labels.checkout}</h2><p>${labels.checkoutNote}</p>${paragraphs(content.checkoutNote)}
      <form><fieldset disabled>${[[labels.contact,'text'],[labels.email,'email'],[labels.country,'text'],
        [labels.city,'text'],[labels.address,'text'],[labels.postal,'text']].map(([label,type])=>
        `<label>${label}<input type="${type}"></label>`).join('')}</fieldset></form></div>` : `<p>${labels.emptyCart}</p>${anchor('catalog', labels.viewProducts, 'button subtle')}`}
    </section>`
}

function inquiry(content, labels, leadSku) {
  const entries = [['contact', labels.contact, 'text', true], ['email', labels.email, 'email', true],
    ['company', labels.company, 'text', false], ['country', labels.country, 'text', false]]
  return `<section class="inquiry" id="inquiry"><div><h2>${escape(content.formTitle || labels.inquiry)}</h2>
    ${paragraphs(content.formNote)}<p class="preview-note">${labels.preview}</p></div><form><fieldset disabled>
    ${entries.map(([name, label, type, required]) => `<label>${label}<input name="${name}" type="${type}" ${required ? 'required' : ''}></label>`).join('')}
    <label class="wide">${labels.product}<select name="product"><option value="">${labels.general}</option>
    ${content.products.filter((item) => canInquire(content,item)).map((item) => `<option value="${escape(item.sku)}"${item.sku === leadSku ? ' selected' : ''}>${escape(item.title)}</option>`).join('')}
    </select></label><label class="wide">${labels.message}<textarea name="message" rows="3" required></textarea></label>
    <button type="button" disabled>${labels.submit}</button></fieldset></form></section>`
}

function visualEngine(labels, visual) {
  const modes = [['glass', labels.structure], ['section', labels.section], ['explode', labels.explode]]
  return `<figure class="engine" data-v8-stage data-v8-state="loading"
    data-v8-ready="${labels.ready}" data-v8-software="${labels.software}" data-v8-unavailable="${labels.unavailable}">
    <div class="engine-view">
      ${visual.poster ? `<img src="${visual.poster}" alt="${labels.v8}">` : ''}
      <canvas tabindex="0" aria-label="${labels.v8}. ${labels.orbit}"></canvas>
    </div>
    <figcaption><div class="engine-label">${labels.v8}<div data-v8-status role="status">${labels.loading}</div><small>${labels.hold}</small></div>
    <div class="engine-tools">${modes.map(([mode, label]) => `<button type="button" data-v8-mode="${mode}" aria-pressed="false">${label}</button>`).join('')}
    <button type="button" data-v8-play data-pause="${labels.pause}" data-resume="${labels.resume}">${labels.pause}</button></div></figcaption>
    </figure>`
}

/**
 * Choose the first-party V8 visual for explicit selection or a V8 lead product.
 * @param {object} content - Normalized website draft.
 * @returns {boolean} Whether to load the V8 asset.
 */
export function usesV8Visual(content) {
  return content.heroStyle === 'v8' || (content.heroStyle === 'auto'
    && /\bv[ -]?8\b/i.test(content.heading + ' ' + (content.products[0]?.title || '')))
}

/**
 * Enumerate the routes available inside this draft.
 * @param {object} content - Normalized site data.
 * @returns {{route:string,label:string}[]} Preview navigation.
 */
export function previewRoutes(content) {
  const labels = labelsFor(content)
  return [
    { route:'home', label:labels.home },
    { route:'catalog', label:labels.catalog },
    ...content.products.filter((row) => row.listed).map((row) => ({ route:productRoute(row), label:row.title })),
    ...(content.about || content.market ? [{ route:'about', label:labels.about }] : []),
    ...content.pages.map((row) => ({route:pageRoute(row),label:row.title})),
    ...(content.siteType !== 'b2c' ? [{ route:'inquiry', label:labels.inquiry }] : []),
    ...((content.siteType === 'b2c' || content.products.some((row) => canPurchase(content,row))) ? [{ route:'cart', label:labels.cart }] : []),
  ]
}

const navigation = `document.addEventListener('click', (event) => {
  const control = event.target.closest('[data-site-route],[data-cart-action]');
  if (!control) return;
  event.preventDefault();
  window.parent.postMessage({type:'dsh-site-preview', route:control.dataset.siteRoute,
    sku:control.dataset.siteSku, cartAction:control.dataset.cartAction}, '*');
});`

/**
 * Render an isolated HTML page for a private website draft or release.
 * @param {object} content - Company and catalog draft.
 * @param {string} page - An internal preview route.
 * @param {{script?: string, poster?: string}|undefined} [visual] - First-party V8 media when requested.
 * @param {object} [selection] - Cart contents and optional inquiry product.
 * @returns {string} Complete preview HTML for a sandboxed frame.
 */
export function renderWebsitePreview(content, page, visual, selection = {cart:[]}) {
  const labels = labelsFor(content)
  const hasAbout = Boolean(content.about || content.market)
  const hasInquiry = content.siteType !== 'b2c'
  const hasShop = content.siteType === 'b2c' || content.products.some((row) => canPurchase(content,row))
  const home = page === 'home'
  const product = content.products.find((row) => row.listed && productRoute(row) === page)
  const extraPage = content.pages.find((row) => pageRoute(row) === page)
  const mediaPhoto = content.heroImage
    ? { image:content.heroImage, title:content.company }
    : content.products.find((row) => row.listed && row.image)
  const media = visual ? visualEngine(labels, visual) : mediaPhoto
    ? `<div class="hero-photo${content.template === 'industrial' ? ' cover-banner' : ''}">${picture(mediaPhoto, true)}</div>` : ''
  const catalogSection = `<section id="products" class="collection"><h2>${labels.catalog}</h2>${catalog(content, labels)}</section>`
  const about = hasAbout ? `<section id="about" class="about"><h2>${labels.about}</h2>
    <div>${paragraphs(content.about)}${content.market ? `<dl><dt>${labels.market}</dt><dd>${escape(content.market)}</dd></dl>` : ''}</div></section>` : ''
  const form = hasInquiry ? inquiry(content, labels, selection.leadSku) : ''
  const highlights = content.highlights.filter((row) => row.title || row.description)
  const highlightsSection = highlights.length ? `<section class="seller-highlights">${highlights.map((row) => `<article class="highlight">
    ${row.title ? `<h3>${escape(row.title)}</h3>` : ''}${paragraphs(row.description)}</article>`).join('')}</section>` : ''
  const hero = `<section class="hero${media ? ' has-media' : ''}${mediaPhoto && !visual ? ' has-photo' : ''}" id="home"><div class="hero-copy">
      ${content.market ? `<span class="hero-market">${labels.market} · ${escape(content.market)}</span>` : ''}
      <h1>${escape(content.heading || content.company)}</h1>${paragraphs(content.intro)}
      <div class="hero-actions">${hasInquiry ? anchor('inquiry', labels.inquiry, 'button primary') : anchor('catalog',labels.viewProducts,'button primary')}
      ${hasInquiry && content.products.some((row) => row.listed) ? anchor('catalog', labels.viewProducts + ' →', 'button subtle') : ''}</div>
    </div>${media}</section>`
  const parts = {hero, highlights:highlightsSection, products:catalogSection, about, inquiry:form}
  const body = product ? productDetail(content, labels, product) : extraPage ? customPage(labels, extraPage) :
    page === 'cart' ? cartPage(content, labels, selection) :
    ({about, catalog:catalogSection, inquiry:form})[page] ?? content.layout.map((id) => parts[id]).join('')
  const dto = product || extraPage || content
  const label = previewRoutes(content).find((route) => route.route === page)?.label
  const title = dto.seoTitle || (home ? content.company : label + ' · ' + content.company)
  const nonce = randomBytes(18).toString('base64')
  const script = (navigation + '\n' + (visual?.script || '')).replace(/<\/script/gi, '<\\/script')
  const count = selection.cart.reduce((total,item) => total + item.quantity,0)
  return `<!doctype html><html lang="${content.language}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'none'; base-uri 'none'; script-src 'nonce-${nonce}'">
    <title>${escape(title)}</title>${dto.seoDescription ? `<meta name="description" content="${escape(dto.seoDescription)}">` : ''}<style>${style}
${themeStyle}</style></head>
    <body data-site-type="${content.siteType || 'legacy'}" data-theme="${content.template}"><header class="site-header"><div class="wrap">
      <a href="#home" data-site-route="home" class="brand">${content.logo ? `<img class="brand-logo" src="${escape(content.logo)}" alt="" referrerpolicy="no-referrer">` : ''}${escape(content.company)}</a>
      <nav>${anchor('catalog', labels.catalog)}${hasAbout ? anchor('about', labels.about) : ''}
      ${content.pages.filter((row) => row.inMenu).map((row) => anchor(pageRoute(row), row.title)).join('')}
      ${hasShop ? anchor('cart', labels.cart + (count ? ' (' + count + ')' : ''), content.siteType === 'b2c' ? 'button' : '') : ''}
      ${hasInquiry ? anchor('inquiry', labels.inquiry, 'button') : ''}</nav>
      </div></header>
    <main class="wrap${home ? '' : ' standalone'}">${body}</main>
    <footer class="site-footer"><div class="wrap"><strong>${escape(content.company)}</strong>${content.email ? `<span>${escape(content.email)}</span>` : ''}</div></footer>
    <script nonce="${nonce}">${script}</script></body></html>`
}
