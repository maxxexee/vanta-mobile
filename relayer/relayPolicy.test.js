import test from 'node:test'
import assert from 'node:assert/strict'
import { createWindow } from './relayPolicy.js'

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
