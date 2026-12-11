import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { parse } from 'parse5'
import { websiteBuilder } from './website-builder.mjs'

const draft = {
  company: '公司 & 产品',
  language: 'zh',
  siteType: 'b2b',
  heading: '<script>headline</script>',
  email: 'sales@example.test',
  market: '东南亚',
  intro: '业务介绍',
  about: '企业资料',
  formTitle: '询价',
  formNote: '告诉我们需要的数量。',
  products: [{ sku: 'A-10', title: '零配件', description: '选型信息' }],
}
function setup(t) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE sites (id TEXT PRIMARY KEY)')
  t.after(() => db.close())
  return { db, builder: websiteBuilder(db) }
}

test('website drafts save before a domain exists, and stale revisions cannot overwrite them', (t) => {
  const { db, builder } = setup(t)
  const first = builder.save({ content: draft })
  assert.equal(first.revision, 1)
  assert.equal(builder.get(first.id).content.company, draft.company)
  assert.equal(builder.summary()[0].id, first.id)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 0)
  const next = builder.save({ id: first.id, revision: first.revision, content: { ...draft, heading: '新标题' } })
  assert.equal(next.revision, 2)
  assert.throws(() => builder.save({ id: first.id, revision: 1, content: draft }), { status: 409 })
  assert.equal(builder.get(first.id).content.heading, '新标题')
  assert.throws(() => builder.save({ content: { ...draft, products: [draft.products[0], { ...draft.products[0], sku: 'a-10' }] } }),
    { status: 409 })
})

test('the private preview escapes supplied content and disables inquiry submissions', async (t) => {
  const { db, builder } = setup(t)
  const { html, visual } = await builder.preview({ content: draft, page: 'home' })
  assert.equal(visual, 'standard')
  assert.match(html, /<html lang="zh">/)
  assert.match(html, /&lt;script&gt;headline&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /form-action 'none'/)
  assert.match(html, /<fieldset disabled>/)
  assert.match(html, /<option value="A-10">零配件<\/option>/)
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/)
  assert.doesNotThrow(() => parse(html))
  const { html: catalog } = await builder.preview({ content: draft, page: 'catalog' })
  assert.match(catalog, /零配件/)
  assert.doesNotMatch(catalog, /<form>/)
  await assert.rejects(builder.preview({ content: { ...draft, products: [{ ...draft.products[0], image: 'javascript:alert(1)' }] } }), { status: 400 })
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM website_build_drafts').get().count, 0)
})

test('a V8 lead product selects an isolated 3D hero, with a still image and manual override', async (t) => {
  const { builder } = setup(t)
  const content = { ...draft, products: [{ ...draft.products[0], title: 'V8发动机' }] }
  const { html, interactive } = await builder.preview({ content, page: 'home' })
  assert.equal(interactive, true)
  assert.match(html, /data-v8-mode="explode"/)
  assert.match(html, /data-v8-mode="section"/)
  assert.match(html, /data:image\/jpeg;base64,/)
  assert.match(html, /form-action 'none'/)
  const nonce = html.match(/<script nonce="([^"]+)">/)?.[1]
  assert.ok(nonce)
  assert.ok(html.includes("script-src 'nonce-" + nonce + "'"))
  assert.ok(Buffer.byteLength(html) < 1_000_000)
  assert.equal((await builder.preview({ content, page: 'catalog' })).visual, 'standard')
  assert.equal((await builder.preview({ content: { ...content, heroStyle: 'standard' }, page: 'home' })).visual, 'standard')
})

test('existing two-mode releases remain readable without rewriting their snapshot', async (t) => {
  const {db,builder} = setup(t)
  const content = { ...draft, siteType:null, currency:'EUR', layout:['hero','about'],
    pages:[{title:'技术资料',slug:'resources',seoTitle:'服务与技术资料',blocks:[{body:'装配手册。'}]}],
    products:[{sku:'A-1',title:'整装发动机',sales:'both',price:'550.00'},{sku:'A-2',title:'仅询单商品'}],
  }
  const release = {id:'legacy',revision:1}
  const value = JSON.stringify(content)
  db.prepare('INSERT INTO website_build_drafts VALUES (?,?,?,?,?)').run(release.id,content.company,1,value,'2026-12-11')
  db.prepare('INSERT INTO website_build_releases VALUES (?,?,?,?)').run(release.id,1,'2026-12-11',value)
  const detail = await builder.preview({release,page:'product/a-1'})
  assert.match(detail.html,/加入购物车/)
  assert.match(detail.html,/data-site-route="inquiry"/)
  const about = await builder.preview({release,page:'page/resources'})
  assert.match(about.html,/<title>服务与技术资料<\/title>/)
  const invoice = await builder.preview({release,page:'cart',cart:[{sku:'A-1',quantity:2},{sku:'A-2',quantity:1}]})
  assert.match(invoice.html,/1,100\.00/)
  assert.equal(db.prepare('SELECT content FROM website_build_releases').get().content,value)
})

const english = {
  language:'en', company:'Northway Industry', heading:'Commercial components', market:'Europe',
  about:'Production and export support.', intro:'Products engineered for reliability.',
  seoTitle:'Commercial products',seoDescription:'Northway industrial product catalog.',
  formTitle:'Contact the sales team',formNote:'Tell us which items you need.',checkoutNote:'Have your delivery address ready.',
  pages:[{title:'Resources',slug:'resources',seoTitle:'Technical resources',blocks:[{heading:'Manuals',body:'Installation guides.'}]}],
  highlights:[{title:'Sampling',description:'Order samples from our team.'}],
  products:[{sku:'A-1',title:'Housing',price:'55.00',category:'Powertrain',seoDescription:'Machined housing.'}],
}

test('B2B templates render product inquiries and B2C templates render shopping in English', async (t) => {
  const {builder} = setup(t)
  for (const [siteType, template] of [['b2b','industrial'],['b2b','studio'],['b2c','market'],['b2c','collection']]) {
    const content = {...english,siteType,template}
    const home = await builder.preview({content,page:'home'})
    assert.match(home.html,new RegExp('data-theme="'+template+'"'))
    assert.match(home.html,/<html lang="en">/)
    assert.match(home.html,/data-site-route="page\/resources"/)
    const shopping = siteType === 'b2c'
    assert.equal(home.routes.some(({route})=>route==='cart'),shopping)
    assert.equal(home.routes.some(({route})=>route==='inquiry'),!shopping)
    assert.equal(home.buyable.includes('A-1'),shopping)
    for (const {route} of home.routes) {
      const result = await builder.preview({content,page:route,cart:[{sku:'A-1',quantity:2}]})
      assert.doesNotMatch(result.html,/\p{Script=Han}/u)
    }
    const detail = await builder.preview({content,page:'product/a-1'})
    assert.equal(detail.html.includes('data-cart-action="add"'),shopping)
    assert.equal(detail.html.includes('data-site-route="inquiry"'),!shopping)
    if (!shopping) {
      const inquiry = await builder.preview({content,page:'inquiry',leadSku:'A-1'})
      assert.match(inquiry.html,/<option value="A-1" selected>/)
    } else {
      const cart = await builder.preview({content,page:'cart',cart:[{sku:'A-1',quantity:2}]})
      assert.match(cart.html,/\$110\.00/)
      assert.match(cart.html,/Shipping address/)
    }
  }
})

test('English preview and release report the fields with Chinese while saving draft edits', async (t) => {
  const {builder} = setup(t)
  const content = {...english,siteType:'b2b', formNote:'请输入要描述的内容', pages:[
    {title:'Resources',blocks:[{body:'中文内容'}]},
  ]}
  const saved = builder.save({content})
  assert.equal(builder.get(saved.id).content.formNote,'请输入要描述的内容')
  await assert.rejects(builder.preview({content}), (error)=>error.status===422 && error.message.includes('询盘说明') && error.message.includes('区块 1'))
  assert.throws(()=>builder.prepare(saved.id,saved.revision),{status:422})
  await assert.rejects(builder.preview({content:{...english,siteType:'b2c',products:[{sku:'A-1',title:'Housing'}]}}),
    (error)=>error.status===422 && error.message.includes('有效售价'))
  const valid = builder.save({id:saved.id,revision:saved.revision,content:{...english,siteType:'b2b'}})
  assert.deepEqual(builder.prepare(valid.id,valid.revision),{revision:2})
  assert.throws(()=>builder.prepare(valid.id,1),{status:409})
})
