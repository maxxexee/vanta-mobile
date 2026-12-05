import test from 'node:test'
import assert from 'node:assert/strict'
import { createIpSlots } from './ipSlots.js'

test('allows up to the cap inside one window', () => {
  const slots = createIpSlots({ max: 2, windowMs: 1000 })
  assert.equal(slots.take('a', 0), true)
  assert.equal(slots.take('a', 10), true)
  assert.equal(slots.take('a', 20), false)
})

test('a refund gives one claim back', () => {
  const slots = createIpSlots({ max: 1, windowMs: 1000 })
  assert.equal(slots.take('a', 0), true)
  assert.equal(slots.take('a', 1), false)
  slots.refund('a')
  assert.equal(slots.take('a', 2), true)
})

test('refunding an empty window does nothing', () => {
  const slots = createIpSlots({ max: 1, windowMs: 1000 })
  slots.refund('a')
  assert.equal(slots.take('a', 0), true)
})

test('ips do not share a window, and refunds stay local', () => {
  const slots = createIpSlots({ max: 1, windowMs: 1000 })
  assert.equal(slots.take('a', 0), true)
  assert.equal(slots.take('b', 0), true)
  slots.refund('a')
  assert.equal(slots.take('a', 1), true)
  assert.equal(slots.take('b', 1), false)
})

test('the window slides', () => {
  const slots = createIpSlots({ max: 1, windowMs: 1000 })
  assert.equal(slots.take('a', 0), true)
  assert.equal(slots.take('a', 999), false)
  assert.equal(slots.take('a', 1000), true)
})
