import test from 'node:test'
import assert from 'node:assert/strict'
import { anchorForStatus, settleSignature } from './settle.js'

test('an unknown signature stays submitted', () => {
  assert.deepEqual(anchorForStatus(undefined), { status: 'submitted', error: null })
})

test('a processed but unconfirmed signature stays submitted', () => {
  assert.deepEqual(anchorForStatus({ confirmationStatus: 'processed', err: null }), {
    status: 'submitted',
    error: null,
  })
})

test('confirmed and finalized settle', () => {
  assert.equal(anchorForStatus({ confirmationStatus: 'confirmed' }).status, 'confirmed')
  assert.equal(anchorForStatus({ confirmationStatus: 'finalized' }).status, 'confirmed')
})

test('a landed error is a failure with the reason stored', () => {
  const anchor = anchorForStatus({ confirmationStatus: 'confirmed', err: { InstructionError: [0, 'Custom'] } })
  assert.equal(anchor.status, 'failed')
  assert.match(anchor.error, /InstructionError/)
})

test('settle returns as soon as the chain confirms', async () => {
  let reads = 0
  const anchor = await settleSignature({
    readStatus: async () => {
      reads += 1
      return reads === 2 ? { confirmationStatus: 'confirmed' } : { confirmationStatus: 'processed' }
    },
    budgetMs: 5000,
    pollMs: 1,
  })
  assert.equal(anchor.status, 'confirmed')
  assert.equal(reads, 2)
})

test('settle gives up when the budget runs out', async () => {
  let reads = 0
  const anchor = await settleSignature({
    readStatus: async () => {
      reads += 1
      return undefined
    },
    budgetMs: 20,
    pollMs: 5,
  })
  assert.equal(anchor.status, 'submitted')
  assert.equal(anchor.error, null)
  assert.ok(reads >= 2, 'kept polling until the deadline')
})

test('settle does not wait past its budget', async () => {
  const started = Date.now()
  await settleSignature({ readStatus: async () => undefined, budgetMs: 20, pollMs: 5 })
  assert.ok(Date.now() - started < 1000)
})
