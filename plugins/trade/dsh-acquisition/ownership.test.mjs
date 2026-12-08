import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const database = process.env.DSH_TRADE_TEST_MYSQL_URL

test('采集归任务发起人，无邮箱也领取；重试和公海匹配保留归属', {skip: !database}, async () => {
  const require = createRequire(new URL('./runtime/package.json', import.meta.url))
  const { tsImport } = require('tsx/esm/api')
  const { fileCollectedCustomers, mergeCollectedPersonalProfiles } = await tsImport('./runtime/backend/src/collected-customers.ts', import.meta.url)
  const db = await require('mysql2/promise').createConnection(database)
  try {
    for (const table of ['customers', 'leads', 'website_opportunities', 'customer_ownership_events']) {
      const [[schema]] = await db.query('SHOW CREATE TABLE ' + table)
      await db.query(schema['Create Table'].replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE '))
    }
    const store = {customers: [], customerOwnershipEvents: []}
    const candidate = {id: 'search-1', ownerId: 'seller-1', teamId: 'team', company: 'Fixture',
      contact: '', country: 'CN', website: 'https://fixture.invalid', contactInfo: ''}
    await db.beginTransaction()
    await fileCollectedCustomers(db, new Map(), [candidate])
    await db.rollback()
    assert.equal(candidate.customerId, undefined)
    const [[count]] = await db.query('SELECT COUNT(*) AS n FROM customers')
    assert.equal(count.n, 0)

    const fresh = await fileCollectedCustomers(db, new Map(), [candidate])
    fresh.committed(store)
    const [customer] = store.customers
    assert.equal(customer.ownerId, candidate.ownerId)
    assert.equal(customer.poolStatus, 'owned')
    assert.equal(customer.email, '')
    assert.equal(candidate.customerId, customer.id)
    assert.equal(store.customerOwnershipEvents[0].operatorId, candidate.ownerId)

    const person = (name, slug) => ({kind:'person',name,title:'Purchasing',emails:[],phones:[],whatsapp:[],
      linkedinUrl:'https://www.linkedin.com/in/'+slug,source:'lfind',evidenceUrl:'https://fixture.invalid/team'})
    const withPeople = {...candidate,extractedContacts:[person('Jamie Buyer','jamie-one'),person('Jamie Buyer','jamie-two')]}
    await db.beginTransaction()
    const saved = await mergeCollectedPersonalProfiles(db,customer.id,withPeople)
    await db.commit()
    assert.equal(saved.length,2)
    assert.equal(await mergeCollectedPersonalProfiles(db,customer.id,withPeople),undefined)
    assert.equal(await mergeCollectedPersonalProfiles(db,customer.id,{...withPeople, ownerId:'unrelated'}),undefined)
    const [[people]] = await db.execute('SELECT acquisition_contacts_json FROM customers WHERE id=?',[customer.id])
    assert.deepEqual(people.acquisition_contacts_json.map(p=>p.linkedinUrl),withPeople.extractedContacts.map(p=>p.linkedinUrl))
    await db.execute("UPDATE customers SET pool_status='public',owner_id='' WHERE id=?", [customer.id])
    assert.equal(await mergeCollectedPersonalProfiles(db,customer.id,{...candidate,extractedContacts:[person('Other','other')]}),undefined)
    const retry = {...candidate, customerId: undefined}
    const sameCompany = {...retry, id: 'flow-2', ownerId: 'seller-2'}
    const anotherCompany = {...sameCompany, id: 'flow-3', company: 'Another', website: '', contactInfo: 'one@example.invalid'}
    const next = await fileCollectedCustomers(db, new Map([[candidate.id, customer.id]]), [retry, sameCompany, anotherCompany])
    next.committed(store)
    assert.equal(retry.customerId, customer.id)
    assert.equal(sameCompany.customerId, customer.id)
    const [[publicRow]] = await db.execute('SELECT pool_status,owner_id FROM customers WHERE id=?', [customer.id])
    assert.deepEqual({...publicRow}, {pool_status: 'public', owner_id: ''})
    assert.equal(store.customers.length, 2)
    assert.equal(store.customers[0].ownerId, 'seller-2')
    assert.equal(store.customers[0].email, 'one@example.invalid')
  } finally {
    await db.end()
  }
})
