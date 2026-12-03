import assert from 'node:assert/strict'
import test from 'node:test'

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  }
}

const seedFor = (byte) => JSON.stringify({ secretKey: Array.from(new Uint8Array(64).fill(byte)) })

test('a sealed value is not plaintext and round trips', async () => {
  globalThis.localStorage = memoryStorage({ 'vanta-ephemeral': seedFor(3) })
  const sealed = await import('./sealedStore.js')
  const rows = [{ mint: 'SOL', amount: 1.5 }]

  assert.equal(sealed.writeSealed('vanta-private-balances', rows), true)
  const raw = localStorage.getItem('vanta-private-balances')
  assert.equal(raw.includes('1.5'), false, 'the amount must not sit in plaintext')
  assert.deepEqual(sealed.readSealed('vanta-private-balances'), rows)
})

test('a tampered blob and another identity both fail closed', async () => {
  globalThis.localStorage = memoryStorage({ 'vanta-ephemeral': seedFor(3) })
  const sealed = await import('./sealedStore.js')
  sealed.writeSealed('vanta-shielded-deposits', [{ signature: 'sig', amount: 2 }])
  const raw = localStorage.getItem('vanta-shielded-deposits')

  localStorage.setItem('vanta-shielded-deposits', raw.slice(0, -4) + 'AAAA')
  assert.equal(sealed.readSealed('vanta-shielded-deposits'), null)

  sealed.writeSealed('vanta-shielded-deposits', [{ signature: 'sig', amount: 2 }])
  localStorage.setItem('vanta-ephemeral', seedFor(4))
  assert.equal(sealed.readSealed('vanta-shielded-deposits'), null)
})
