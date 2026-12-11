import test from 'node:test'
import assert from 'node:assert/strict'
import { createWindow, feeWithinCap } from './relayPolicy.js'

test('caps one key', () => {
  const take = createWindow({ max: 2, windowMs: 1000 })
  assert.equal(take('a', 0), true)
  assert.equal(take('a', 10), true)
  assert.equal(take('a', 20), false)
})

test('keys do not share a window', () => {
  const take = createWindow({ max: 1, windowMs: 1000 })
  assert.equal(take('a', 0), true)
  assert.equal(take('b', 0), true)
  assert.equal(take('a', 1), false)
})

test('the window slides', () => {
  const take = createWindow({ max: 1, windowMs: 1000 })
  assert.equal(take('a', 0), true)
  assert.equal(take('a', 999), false)
  assert.equal(take('a', 1000), true)
})

test('a missing or malformed fee is refused', () => {
  assert.equal(feeWithinCap(null, 100), false)
  assert.equal(feeWithinCap(NaN, 100), false)
  assert.equal(feeWithinCap(-1, 100), false)
  assert.equal(feeWithinCap(1.5, 100), false)
})

test('the fee cap includes its boundary and refuses above it', () => {
  assert.equal(feeWithinCap(0, 100), true)
  assert.equal(feeWithinCap(100, 100), true)
  assert.equal(feeWithinCap(101, 100), false)
})
