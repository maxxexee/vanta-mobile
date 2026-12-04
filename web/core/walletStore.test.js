import assert from 'node:assert/strict'
import test from 'node:test'

function memoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  }
}

test('a displaced wallet is offered back and can be reactivated', async () => {
  globalThis.localStorage = memoryStorage()
  const store = await import('./walletStore.js')
  const session = { publicKey: 'SessionWallet111111111111111111111111111111', secretKey: Array.from(new Uint8Array(64).fill(1)) }
  const device = { publicKey: 'DeviceWallet1111111111111111111111111111111', mwa: true }

  store.saveSessionWallet(session)
  assert.equal(store.readSlots().wallet.publicKey, session.publicKey)

  // Binding a device wallet must not delete the session key.
  store.saveDeviceWallet(device)
  assert.equal(store.readSlots().wallet.publicKey, device.publicKey)
  assert.equal(store.readInactive().publicKey, session.publicKey)

  // Switching back is a pointer move, and the device wallet is left intact.
  assert.equal(store.activateSlot('session').publicKey, session.publicKey)
  assert.equal(store.readSlots().wallet.publicKey, session.publicKey)
  assert.equal(store.readInactive().publicKey, device.publicKey)
})
