import test from 'node:test'
import assert from 'node:assert/strict'
import { assertRelayerKeyUsable } from './keyPolicy.js'

const RETIRED = 'FhV7cyfVAC8gyQqSRYiw5oKdC95GVw83ukvxhhu7uRk7'
const FRESH = 'So11111111111111111111111111111111111111112'

test('the key that was in git history is refused', () => {
  assert.throws(() => assertRelayerKeyUsable(RETIRED), /retired/)
})

test('any other relayer address is allowed through', () => {
  assert.doesNotThrow(() => assertRelayerKeyUsable(FRESH))
})
