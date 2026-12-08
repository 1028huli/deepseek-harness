import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { completePublicModel } from './models.mjs'
import { setProviderHttpTestTransport } from './runtime.mjs'

test('model chat sends the chosen model and authentication to the configured gateway', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  let attempts = 0
  setProviderHttpTestTransport(async (url, init) => {
    attempts++
    assert.equal(url, 'https://model.example.com/v1/chat/completions')
    assert.equal(init.headers.get('authorization'), 'Bearer sample-key')
    const payload = JSON.parse(init.body)
    assert.equal(payload.model, 'sample-model')
    assert.deepEqual(payload.messages, [{ role: 'user', content: 'Hello' }])
    return Response.json({ choices: [{ message: { content: 'Connected' } }] })
  })
  try {
    const config = {
      baseUrl: 'https://model.example.com/v1',
      model: 'sample-model',
      apiKey: 'sample-key',
      messages: [{ role: 'user', content: 'Hello' }],
    }
    assert.deepEqual(await completePublicModel(config), { text: 'Connected' })
    await assert.rejects(completePublicModel({ ...config, baseUrl: 'https://127.0.0.1/v1' }), {
      status: 400,
    })
    assert.equal(attempts, 1)
  } finally {
    setProviderHttpTestTransport(null)
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  }
})
