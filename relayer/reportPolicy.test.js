import assert from 'node:assert/strict'
import test from 'node:test'
import { reportAllowed } from './reportPolicy.js'

const POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW'
const RING = '8aMW8MPHBn4oGsss2NuB4QNvFx6iBSB8RHHkMAHrZduU'
const ACTOR = 'actor'

const allowed = (overrides) =>
  reportAllowed({ flow: null, onChain: null, actor: ACTOR, poolProgram: POOL, ringProgram: '', ...overrides })

test('a missing chain lookup is allowed and does not throw', () => {
  assert.deepEqual(allowed({ flow: 'shield' }), { ok: true, shield: false })
})

test('a shield that touches the pool is allowed without the actor as a key', () => {
  assert.deepEqual(allowed({ flow: 'shield', onChain: { accounts: [POOL, 'wallet'] } }), {
    ok: true,
    shield: true,
  })
})

test('a shield on the custom ring is allowed', () => {
  assert.deepEqual(allowed({ flow: 'shield', onChain: { accounts: [RING] }, ringProgram: RING }), {
    ok: true,
    shield: true,
  })
})

test('the actor as a static key is enough', () => {
  assert.deepEqual(allowed({ flow: 'shadow', onChain: { accounts: [ACTOR, 'other'] } }), {
    ok: true,
    shield: false,
  })
})

test('a transaction that does not involve the actor is refused', () => {
  assert.deepEqual(allowed({ flow: 'shadow', onChain: { accounts: ['someone-else'] } }), {
    ok: false,
    error: 'That transaction does not involve the reporting address',
  })
})
