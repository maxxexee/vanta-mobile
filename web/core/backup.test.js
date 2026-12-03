import assert from 'node:assert/strict'
import test from 'node:test'

const WALLET = 'FakeAddr111111111111111111111111111111111111'
const PASSPHRASE = 'correct horse battery'
const DEVICE = {
  'vanta-ephemeral': JSON.stringify({ secretKey: Array.from(new Uint8Array(64).fill(3)) }),
  'vanta-wallet-session': JSON.stringify({
    publicKey: WALLET,
    secretKey: Array.from(new Uint8Array(64).fill(9)),
  }),
  'vanta-zwallet': 'cached-notes',
  'vanta-history-v1': 'history-blob',
  'vanta-onboarded': 'vaultprime.vanta',
}

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  }
}

test('a backup opens on another device and restores its wallet', async () => {
  const backup = await import('./backup.js')
  globalThis.localStorage = memoryStorage(DEVICE)

  const made = await backup.createBackup(PASSPHRASE)
  assert.equal(made.ok, true, made.error)

  const wrong = await backup.openBackup(made.text, 'wrong passphrase')
  assert.equal(wrong.ok, false)

  const opened = await backup.openBackup(made.text, PASSPHRASE)
  assert.equal(opened.ok, true, opened.error)
  const details = backup.describeBackup(opened.payload)
  assert.equal(details.wallet, WALLET)
  assert.equal(details.hasNotes, true)

  globalThis.localStorage = memoryStorage()
  assert.equal(backup.applyBackup(opened.payload).ok, true)
  assert.equal(JSON.parse(localStorage.getItem('vanta-wallet-session')).publicKey, WALLET)
  assert.equal(localStorage.getItem('vanta-onboarded'), 'vaultprime.vanta')
})

test('a hostile envelope cannot choose its own scrypt cost or size', async () => {
  const backup = await import('./backup.js')
  globalThis.localStorage = memoryStorage(DEVICE)
  const made = await backup.createBackup(PASSPHRASE)
  const envelope = JSON.parse(atob(made.text))

  const huge = await backup.openBackup(btoa(JSON.stringify({ ...envelope, N: 2 ** 30 })), PASSPHRASE)
  assert.equal(huge.ok, false)
  assert.match(huge.error, /key stretching/)

  const wide = await backup.openBackup(btoa(JSON.stringify({ ...envelope, r: 4096 })), PASSPHRASE)
  assert.equal(wide.ok, false)
  assert.match(wide.error, /key stretching/)

  const oversized = await backup.openBackup('A'.repeat(8 * 1024 * 1024 + 1), PASSPHRASE)
  assert.equal(oversized.ok, false)
  assert.match(oversized.error, /too large/)
})
