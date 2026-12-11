import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { websiteOperations } from './website-operations.mjs'

function fixture(t, readPage) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE sites (id TEXT PRIMARY KEY, url TEXT NOT NULL);
    INSERT INTO sites VALUES ('a','https://supplier.example.test/'),('b','https://other.example.test/');
  `)
  const workspace = websiteOperations(db, readPage)
  t.after(() => { workspace.close(); db.close() })
  const owner = (path, input = {}, customers) => workspace.owner('/commerce/' + path, { siteId: 'a', ...input }, customers)
  async function connect() {
    const { key } = await owner('connect')
    return (action, input = {}) => workspace.connector({ siteId: 'a', action, ...input }, 'Bearer ' + key)
  }
  return { workspace, owner, connect }
}

test('published status follows the public page and a stale command cannot revert it', async (t) => {
  const url = 'https://supplier.example.test/products/oak'
  let page = { url, status: 503, headers: {} }
  const f = fixture(t, async () => page)
  await assert.rejects(f.owner('products', { sku: 'OAK', name: 'Oak', url: 'https://other.example.test/oak' }), { status: 400 })
  const { id } = await f.owner('products', { sku: 'OAK', name: 'Oak', url })
  const poll = await f.connect()
  await assert.rejects(f.owner('publish', { id, visibility: 'visible', revision: 0 }), { status: 409 })
  assert.deepEqual(await poll('changes'), { products: [] })
  await f.owner('publish', { id, visibility: 'visible', revision: 0 })
  assert.equal(f.workspace.list('a').products[0].observed, null)
  assert.equal((await poll('changes')).products[0].revision, 1)
  assert.deepEqual(await poll('verify', { id, revision: 1 }), { verified: false })
  assert.equal(f.workspace.list('a').products[0].observed, null)
  page = { url, status: 200, headers: { 'content-type': 'text/html' }, body: '<h1>Homepage</h1>' }
  assert.deepEqual(await poll('verify', { id, revision: 1 }), { verified: false })
  page.body = '<meta name="dsh-product-id" content="OAK"><h1>Oak (out of stock)</h1>'
  assert.deepEqual(await poll('verify', { id, revision: 1 }), { verified: true })
  assert.equal(f.workspace.list('a').products[0].observed, 'visible')
  assert.deepEqual(await poll('changes'), { products: [] })
  await f.owner('publish', { id, visibility: 'hidden', revision: 1 })
  await assert.rejects(poll('verify', { id, revision: 1 }), { status: 409 })
  page = { ...page, url: 'https://supplier.example.test/elsewhere', status: 404 }
  assert.deepEqual(await poll('verify', { id, revision: 2 }), { verified: false })
  page = { ...page, url, status: 410 }
  assert.deepEqual(await poll('verify', { id, revision: 2 }), { verified: true })
  assert.equal(f.workspace.list('a').products[0].observed, 'hidden')
  page = { ...page, status: 200 }
  assert.equal((await f.owner('verify', { id })).observed, 'visible', 'changes made on the website are observable')
  assert.deepEqual(await poll('changes'), { products: [] }, 'an old command cannot override a later website change')
})

test('inquiries are deduplicated, scoped to the signed-in website and link only to accessible customers', async (t) => {
  const f = fixture(t)
  const api = await f.connect()
  const inquiry = {
    externalId: 'submission-10', contact: 'Test Buyer', email: 'Buyer@company.example',
    message: 'Please quote the oak door.', sourceUrl: 'https://supplier.example.test/products/oak',
  }
  await assert.rejects(api('inquiry', { ...inquiry, email: 'first@example.test\nBcc:x@example.test' }), { status: 400 })
  await assert.rejects(api('inquiry', { ...inquiry, siteId: 'b' }), { status: 401 })
  const { id } = await api('inquiry', inquiry)
  assert.deepEqual(await api('inquiry', inquiry), { id })
  assert.deepEqual({ ...f.workspace.list('b').counts }, { total: 0, pending: 0 })
  assert.equal(f.workspace.list('a').inquiries[0].email, 'buyer@company.example')
  await assert.rejects(f.owner('link', { id, customerId: 'other-team' }, { isVisible: () => false }), { status: 404 })
  const customers = { isVisible: () => true }
  await f.owner('link', { id, customerId: 'customer-1' }, customers)
  await f.owner('link', { id, customerId: 'customer-1' }, customers)
  await assert.rejects(f.owner('link', { id, customerId: 'customer-2' }, customers), { status: 409 })
  await f.owner('inquiry-status', { id, status: 'following' })
  assert.equal(f.workspace.list('a').inquiries[0].customer_id, 'customer-1')
  assert.deepEqual({ ...f.workspace.list('a').counts }, { total: 1, pending: 0 })
  await f.connect()
  await assert.rejects(api('inquiry', inquiry), { status: 401 })
})
