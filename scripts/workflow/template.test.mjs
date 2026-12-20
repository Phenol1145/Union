import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('the sample is a credential-free webhook with one fixed, read-only HTTP call', async () => {
  const flow = JSON.parse(await readFile(new URL('../../deploy/activepieces/flow.json', import.meta.url)))
  const webhook = flow.trigger
  const read = webhook.nextAction
  const reply = read.nextAction
  assert.equal(webhook.settings.triggerName, 'catch_webhook')
  assert.deepEqual(webhook.settings.input, { authType: 'none', authFields: {} })
  assert.equal(read.settings.actionName, 'send_request')
  assert.deepEqual(read.settings.input, {
    method: 'POST', url: 'http://adapter:8787/v1/issues/read',
    headers: { 'Content-Type': 'application/json' }, queryParams: {}, authType: 'NONE',
    body_type: 'json', body: { data: '{{trigger.body}}' },
    failureMode: 'continue_none', timeout: 10, followRedirects: false,
    use_proxy: false, response_is_binary: false,
  })
  assert.equal(read.settings.errorHandlingOptions.retryOnFailure.value, false)
  assert.equal(read.settings.errorHandlingOptions.continueOnFailure.value, false)
  assert.equal(reply.settings.actionName, 'return_response')
  assert.deepEqual(reply.settings.input, {
    responseType: 'json', respond: 'stop', fields: { status: 200, headers: {}, body: '{{step_1.body}}' },
  })
  assert.equal(reply.nextAction, undefined)
  for (const step of [webhook, read, reply]) {
    assert.deepEqual(step.settings.sampleData, {})
    assert.equal(step.settings.pieceVersion, step === read ? '0.13.8' : '0.3.1')
    assert.equal(step.settings.pieceName, '@activepieces/piece-' + (step === read ? 'http' : 'webhook'))
  }
})
