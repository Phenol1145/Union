import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFlowTickets } from './flow-tickets.mjs'

test('one-use references bind a route and expire without invoking a second task', async()=>{
  let now = 1000
  const calls = []
  const tickets = createFlowTickets({now:()=>now,ttlMs:500,run:async id=>{
    calls.push(id)
    return {status:'committed',receiptId:'not-public'}
  }})
  const body = tickets.issue('produce','approved')
  assert.deepEqual(Object.keys(body),['ticket'])
  for (const [url,payload] of [['/v1/forms/ingest',body],['/v1/forms/produce',{...body,method:'other'}]]) {
    await assert.rejects(tickets.redeem(url,payload))
  }
  assert.deepEqual(await tickets.redeem('/v1/forms/produce',body),{status:'committed'})
  await assert.rejects(tickets.redeem('/v1/forms/produce',body))
  const expired = tickets.issue('issue','expired')
  now += 501
  await assert.rejects(tickets.redeem('/v1/issues/create',expired))
  assert.deepEqual(calls,['approved'])
})
