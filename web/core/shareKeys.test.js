import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildShareLink,
  claimTextFromSeed,
  makeShareCode,
  readShareLink,
  seedFromClaimText,
  shareKeypair,
  shareSeed,
} from './shareKeys.js'

const X_SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1)

test('a share derives the same keys every time', () => {
  const first = shareKeypair(X_SEED, 'pot', 'abc23456')
  const second = shareKeypair(X_SEED, 'pot', 'abc23456')
  assert.deepEqual(first.publicKey, second.publicKey)
  assert.deepEqual(Array.from(first.seed), Array.from(second.seed))
  assert.equal(first.secretKey.length, 64)
})

test('kind and code both change the identity', () => {
  const pot = shareKeypair(X_SEED, 'pot', 'abc23456').publicKey
  const otherCode = shareKeypair(X_SEED, 'pot', 'abc23457').publicKey
  const gift = shareKeypair(X_SEED, 'gift', 'abc23456').publicKey
  assert.notEqual(pot, otherCode)
  assert.notEqual(pot, gift)
})

test('the share seed is not the wallet seed', () => {
  assert.notDeepEqual(Array.from(shareSeed(X_SEED, 'pot', 'abc23456')), Array.from(X_SEED))
})

test('an unknown kind is refused', () => {
  assert.throws(() => shareSeed(X_SEED, 'vault', 'abc23456'), /Unknown share kind/)
  assert.throws(() => buildShareLink('https://vanta.test/', { kind: 'vault' }), /Unknown share kind/)
})

test('a share without a code is refused', () => {
  assert.throws(() => shareSeed(X_SEED, 'pot', ''), /needs a code/)
})

test('codes are eight characters from the unambiguous alphabet', () => {
  const code = makeShareCode()
  assert.match(code, /^[abcdefghijkmnpqrstuvwxyz23456789]{8}$/)
})

test('a pot link round-trips what a guest needs', () => {
  const link = buildShareLink('https://vanta.test/index.html', {
    kind: 'pot',
    owner: 'OwnerAddress111',
    title: "Mum's send-off",
    target: 2,
    token: 'SOL',
  })
  const parsed = readShareLink(new URL(link).search)
  assert.deepEqual(parsed, {
    kind: 'pot',
    owner: 'OwnerAddress111',
    title: "Mum's send-off",
    target: 2,
    token: 'SOL',
  })
})

test('a gift link carries the claim key and no owner', () => {
  const keypair = shareKeypair(X_SEED, 'gift', 'abc23456')
  const link = buildShareLink('https://vanta.test/index.html', {
    kind: 'gift',
    seed: claimTextFromSeed(keypair.seed),
    amount: 1.5,
    token: 'dUSDC',
    note: 'for the trip',
  })
  const parsed = readShareLink(new URL(link).search)
  assert.equal(parsed.kind, 'gift')
  assert.equal(parsed.amount, 1.5)
  assert.equal(parsed.note, 'for the trip')
  assert.deepEqual(Array.from(seedFromClaimText(parsed.seed)), Array.from(keypair.seed))
})

test('an ordinary load has no share', () => {
  assert.equal(readShareLink(''), null)
  assert.equal(readShareLink('?tab=portfolio'), null)
})
