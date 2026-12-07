// ── Share identities: pots and gift links ────────────────────────────────────
//
// A pot is not a row in localStorage. It is its own shielded identity: a
// keypair derived from the seed that owns the notes, registered on chain under
// an owner address. Guests pay that owner with an ordinary private transfer,
// and the host, who holds the derivation, can read the balance and move it on.
//
//   x seed ──HMAC("vanta-share/v1" | kind | code)──▶ share seed
//                                                     ├── owner, pays the fees
//                                                     └── shielded, receives
//
// Deriving instead of storing is what makes a pot survive a reload and a
// restore: the same wallet seed always produces the same pot keys, so nothing
// has to be backed up a second time.
//
// A pot's code never leaves the host. A gift link carries the share seed,
// because whoever opens the link has to be able to spend what the gift holds.

import { ed25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { base58Decode, base58Encode } from './identity.js'

const LABEL = new TextEncoder().encode('vanta-share/v1')
const CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
const CODE_LENGTH = 8
const SEED_BYTES = 32

export const SHARE_KINDS = Object.freeze(['pot', 'gift'])

/** Eight characters from an unambiguous alphabet, random by default. */
export function makeShareCode(random = crypto.getRandomValues(new Uint8Array(CODE_LENGTH))) {
  let out = ''
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[random[i % random.length] % CODE_ALPHABET.length]
  }
  return out
}

/**
 * The share's Ed25519 seed. `xSeed` is the seed that owns the private notes,
 * not the public wallet seed: the notes are what a share has to be able to
 * receive, so the share hangs off the same key tree.
 */
export function shareSeed(xSeed, kind, code) {
  if (!SHARE_KINDS.includes(kind)) throw new Error(`Unknown share kind: ${kind}`)
  if (!code) throw new Error('A share needs a code')
  const material = new TextEncoder().encode(`${kind}/${code}`)
  const message = new Uint8Array(LABEL.length + material.length)
  message.set(LABEL, 0)
  message.set(material, LABEL.length)
  return hmac(sha512, Uint8Array.from(xSeed).slice(0, SEED_BYTES), message).slice(0, SEED_BYTES)
}

/** The seed and keypair a share identity is built from. */
export function shareKeypair(xSeed, kind, code) {
  const seed = shareSeed(xSeed, kind, code)
  const publicKey = ed25519.getPublicKey(seed)
  const secretKey = new Uint8Array(64)
  secretKey.set(seed, 0)
  secretKey.set(publicKey, SEED_BYTES)
  return { seed, publicKey: base58Encode(publicKey), secretKey: Array.from(secretKey) }
}

/** A gift link's claim material. The link is the money, so it is the seed. */
export const claimTextFromSeed = (seed) => base58Encode(Uint8Array.from(seed))

/** A gift link's claim material, back to the 32 bytes the identity needs. */
export function seedFromClaimText(text) {
  const seed = base58Decode(text)
  if (seed.length !== SEED_BYTES) throw new Error('That gift key is not valid')
  return seed
}

/**
 * `?pot=<owner>&t=<title>&g=<target>&k=<token>` or
 * `?gift=<seed>&a=<amount>&k=<token>&n=<note>`.
 *
 * Everything a guest needs is in the link, because there is no server that
 * could hand it back, and the amount on a pot is host-only: a guest cannot
 * decrypt the pot's notes, so the target travels instead of the total.
 */
export function buildShareLink(base, share) {
  const url = new URL(base)
  if (share.kind === 'pot') {
    if (!share.owner) throw new Error('A pot link needs its owner address')
    url.searchParams.set('pot', share.owner)
    if (share.title) url.searchParams.set('t', share.title)
    if (share.target) url.searchParams.set('g', String(share.target))
    if (share.token) url.searchParams.set('k', share.token)
  } else if (share.kind === 'gift') {
    if (!share.seed) throw new Error('A gift link needs its claim key')
    url.searchParams.set('gift', share.seed)
    if (share.amount) url.searchParams.set('a', String(share.amount))
    if (share.token) url.searchParams.set('k', share.token)
    if (share.note) url.searchParams.set('n', share.note)
  } else {
    throw new Error(`Unknown share kind: ${share.kind}`)
  }
  return url.toString()
}

/** The share a landing page was opened for, or null for an ordinary load. */
export function readShareLink(search) {
  const params = new URLSearchParams(search || '')
  const pot = params.get('pot')
  if (pot) {
    return {
      kind: 'pot',
      owner: pot,
      title: params.get('t') || 'A pot',
      target: Number(params.get('g')) || null,
      token: params.get('k') || 'SOL',
    }
  }
  const gift = params.get('gift')
  if (gift) {
    return {
      kind: 'gift',
      seed: gift,
      amount: Number(params.get('a')) || null,
      token: params.get('k') || 'SOL',
      note: params.get('n') || '',
    }
  }
  return null
}
