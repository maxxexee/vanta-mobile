// Small encrypted-at-rest store for cached data that is not the wallet itself.
//
// Same envelope as localHistory.js: XChaCha20-Poly1305, a random 24-byte nonce,
// and a key derived from the shielded identity's seed under a per-store salt.
//
// Honest scope, the same as the history store: the seed sits in
// `vanta-ephemeral` on the same device, so this stops a stray localStorage
// read or a partial dump from naming a user's private balances. It is not
// secrecy against a device compromise.

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { identitySeed } from './localHistory.js'

const NONCE_BYTES = 24

function toBase64(bytes) {
  let binary = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP))
  }
  return btoa(binary)
}

function fromBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function storeKey(seed, salt) {
  const label = new TextEncoder().encode(salt)
  const material = new Uint8Array(seed.length + label.length)
  material.set(seed, 0)
  material.set(label, seed.length)
  return sha256(material)
}

/** Decrypt one store. Returns null when absent, unreadable or tampered. */
export function readSealed(key) {
  const seed = identitySeed()
  if (!seed) return null
  let raw
  try {
    raw = localStorage.getItem(key)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const packed = fromBase64(raw)
    if (packed.length <= NONCE_BYTES) return null
    const nonce = packed.slice(0, NONCE_BYTES)
    const ciphertext = packed.slice(NONCE_BYTES)
    const plaintext = xchacha20poly1305(storeKey(seed, key), nonce).decrypt(ciphertext)
    return JSON.parse(new TextDecoder().decode(plaintext))
  } catch (err) {
    console.warn(`[sealed] could not open ${key}:`, err?.message ?? err)
    return null
  }
}

/** Encrypt one store. `null` removes it. Returns true when the write landed. */
export function writeSealed(key, value) {
  const seed = identitySeed()
  if (!seed) return false
  try {
    if (value == null) {
      localStorage.removeItem(key)
      return true
    }
    const plaintext = new TextEncoder().encode(JSON.stringify(value))
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
    const ciphertext = xchacha20poly1305(storeKey(seed, key), nonce).encrypt(plaintext)
    const packed = new Uint8Array(nonce.length + ciphertext.length)
    packed.set(nonce, 0)
    packed.set(ciphertext, nonce.length)
    localStorage.setItem(key, toBase64(packed))
    return true
  } catch (err) {
    console.warn(`[sealed] could not write ${key}:`, err?.message ?? err)
    return false
  }
}
