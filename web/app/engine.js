// ── The privacy engine ───────────────────────────────────────────────────────
//
// Framework-free controller over @heliuslabs/zolana. The pages (index.html,
// onboarding.html) own pixels; this file owns the chain.
//
// Relationship to the pages: they never touch the SDK. They call
// `engine.init()` once and then `engine.shield(amount)`, `engine.sync()`, and
// subscribe with `engine.on('state', fn)`. Every value the UI shows comes out of
// `engine.get()`.
//
// Sends have one entry point, `engine.send()`, which pays privately when the
// recipient has published a shielded address and withdraws publicly when it has
// not. The choice is made inside the engine; the page never picks a mode.
//
// Keys: the wallet seed and the shielded seed both come from core/identity.js,
// which derives the second from the first. Nothing here generates a keypair.

import * as zk from '@heliuslabs/spr'
import { savePersistedWallet } from '@heliuslabs/spr/wallet'
import { SignedTeePolicy } from '@heliuslabs/spr/client'
import * as kit from '@solana/kit'
import { ed25519 } from '@noble/curves/ed25519.js'
import { base58Encode, currentWallet, ensureShieldedIdentity } from '../core/identity.js'
import { claimTextFromSeed, seedFromClaimText, shareSeed } from '../core/shareKeys.js'
import { relayerFetch, faucetFetch } from '../core/config.js'
import { USDC_MINTS, USDT_MINT, fetchHoldings } from '../core/portfolio.js'
import {
  POOL_PROGRAM,
  clearPendingShield,
  findLandedDeposit,
  loadPendingShield,
  readSlot,
  savePendingShield,
} from '../core/pendingShield.js'
import { seedInboundBaseline, takeFreshInbound } from '../core/inboundNotes.js'
import { readSealed, writeSealed } from '../core/sealedStore.js'

const HELIUS_API_KEY = import.meta.env.VITE_HELIUS_API_KEY ?? ''

/** Same endpoints the legacy engine used. Overridable per build. */
const RPC_URL =
  import.meta.env.VITE_RPC_URL ||
  (HELIUS_API_KEY
    ? `https://devnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}`
    : 'https://api.devnet.solana.com')
const RPC_WSS = import.meta.env.VITE_RPC_WSS || RPC_URL.replace(/^http/, 'ws')

// Privacy Rings 1.0 serves the indexer and the prover under the Helius RPC host
// at /v1/spr, keyed by the same api-key as the RPC. Left unset, the SDK derives
// both from solanaRpcUrl and keeps its query, so switching this build to
// mainnet is a VITE_RPC_URL change. An explicit URL must carry its own key.
const INDEXER_URL = import.meta.env.VITE_INDEXER_URL || undefined
const PROVER_URL = import.meta.env.VITE_PROVER_URL || undefined
/** Picks the signed TEE policy that matches the RPC the build points at. */
const ZOLANA_NETWORK =
  import.meta.env.VITE_ZOLANA_NETWORK || (/mainnet/.test(RPC_URL) ? 'mainnet' : 'devnet')

/** The RPC every balance read uses. Exported so the portfolio reads the same chain. */
export const rpcUrl = RPC_URL

const SNAPSHOT_KEY = 'vanta-zwallet'
const SHIELDED_STORE = 'vanta-ephemeral'

/** Below this, X cannot pay for its own spends, so the relayer tops it up. */
const FLOAT_FLOOR_LAMPORTS = 2_000_000
const FLOAT_AMOUNT_SOL = 0.01
/** Wall-clock ceiling for one private sync, retries included. */
const SYNC_BUDGET_MS = 20000
/** Consecutive hard failures that end a sync early. A dead indexer stays dead. */
const SYNC_MAX_FAILURES = 3

/** Last successful private read, keyed by wallet, so launch can paint it. */
const PRIVATE_CACHE_KEY = 'vanta-private-balances'

const listeners = new Set()
let initializedPromise = null
/** Notes received since the last sync, waiting for the page to announce them. */
let pendingInbound = []

const state = {
  ready: false,
  status: '',
  error: '',
  /** Set when a deposit landed but the private side could not be read. */
  syncError: '',
  /** Public wallet, the address people send to. */
  address: '',
  /** 99-byte shielded address. Not a Solana address. */
  shielded: '',
  registered: false,
  /** [{ mint, symbol, amount }] from the last successful sync. */
  privateBalances: [],
  /** False until a private sync has succeeded on this launch. An unreadable
   *  private balance is not an empty one, and the UI must be able to say so. */
  privateSynced: false,
  /** True when the rows above come from notes saved on this device rather
   *  than a fresh indexer read. They are real notes, just not re-confirmed. */
  privateStale: false,
  /** True when the rows above are the last successful read, restored from
   *  localStorage while the first sync of this launch is still running. */
  privateCached: false,
  /** A deposit recovered from a lost wallet reply, once. */
  recoveredDeposit: null,
  /** SOL in the public wallet, read from the RPC. */
  publicBalance: 0,
  initialized: false,
}

function set(patch) {
  Object.assign(state, patch)
  for (const fn of listeners) {
    try {
      fn(state)
    } catch (err) {
      console.error('[engine] listener threw:', err)
    }
  }
}

const snapshotStore = {
  load: async () => localStorage.getItem(SNAPSHOT_KEY) || undefined,
  save: async (snapshot) => localStorage.setItem(SNAPSHOT_KEY, snapshot),
}

// ── Relay ────────────────────────────────────────────────────────────────────
// The SDK returns an already-compiled transaction: { messageBytes, signatures }.
// The relayer is the required fee payer and fills only its own slot, so the
// client signs just the slots it owns. The relayer rejects any message whose
// slot 0 is not its address.
async function relayTx(compiledTx, userSigners = []) {
  const messageBytes = new Uint8Array(compiledTx.messageBytes)
  const slots = Object.entries(compiledTx.signatures).map(([addr]) => ({
    addr,
    sig: null,
  }))
  const seedByAddr = new Map(userSigners.map((s) => [s.address, s.seed]))
  for (const slot of slots) {
    const seed = seedByAddr.get(slot.addr)
    if (seed) {
      slot.sig = btoa(String.fromCharCode(...ed25519.sign(messageBytes, seed)))
    }
  }
  const res = await relayerFetch('/relay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: btoa(String.fromCharCode(...messageBytes)),
      slots,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Relay failed (${res.status})`)
  }
  return data.signature
}

/**
 * A balance read that cannot hold the UI hostage. Without a timeout the public
 * RPC can queue a request for tens of seconds and the sweep button sits on
 * "Sweeping" with nothing to show for it.
 */
const RPC_TIMEOUT_MS = 15000

/** Plain JSON-RPC balance, so the engine needs no web3.js. */
async function solBalance(address) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getBalance',
      params: [address, { commitment: 'confirmed' }],
    }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  })
  const body = await res.json().catch(() => ({}))
  const lamports = body?.result?.value
  if (typeof lamports !== 'number') throw new Error('Could not read the wallet balance')
  return lamports / 1e9
}

/**
 * Lamport balance in SOL for any address. Exported because the deposit watcher
 * has to read the funding wallet before the engine is initialised: init loads a
 * wallet snapshot, registers the identity and asks the relayer for float, none
 * of which should happen just to find out whether money arrived.
 */
export async function publicBalance(address) {
  if (!address) return 0
  return solBalance(address)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Plain JSON-RPC for the send path, which is the only caller of these methods. */
async function rpcRequest(method, params, timeout = 30000) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeout),
  })
  return res.json().catch(() => ({}))
}

/**
 * Sign every slot this device owns, refuse a message that needs someone else's
 * key, and return the wire encoding the RPC expects.
 */
function signTransaction(compiledTx, signers) {
  const messageBytes = new Uint8Array(compiledTx.messageBytes)
  const signatures = { ...compiledTx.signatures }
  const seedByAddress = new Map(signers.map((entry) => [entry.address, entry.seed]))
  for (const [addr, sig] of Object.entries(signatures)) {
    const seed = seedByAddress.get(addr)
    if (seed) {
      signatures[addr] = ed25519.sign(messageBytes, seed)
    } else if (!sig || sig.every((byte) => byte === 0)) {
      throw new Error('This transaction needs a signature this device can not produce')
    }
  }
  return kit.getBase64EncodedWireTransaction({ messageBytes, signatures })
}

/**
 * The send transaction is paid for by X, not the relayer, so only X's slot is
 * signed besides the sender's.
 */
function signOwnerTransaction(compiledTx) {
  return signTransaction(compiledTx, [{ address: runtime.xAddress, seed: runtime.xSeed }])
}

async function submitSignedTransaction(wireBase64) {
  const body = await rpcRequest(
    'sendTransaction',
    [wireBase64, { encoding: 'base64', preflightCommitment: 'confirmed' }],
    45000,
  )
  if (!body?.result) {
    throw new Error(body?.error?.message || 'The network refused the transaction')
  }
  return body.result
}

/**
 * A submitted transaction is not a landed one. Wait for a confirmed status so
 * the receipt can say which of the two actually happened.
 */
async function confirmSignature(signature, budgetMs = 30000) {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    const body = await rpcRequest(
      'getSignatureStatuses',
      [[signature], { searchTransactionHistory: true }],
      15000,
    ).catch(() => null)
    const status = body?.result?.value?.[0]
    if (status?.err) throw new Error('The transaction failed on chain')
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
      return true
    }
    await wait(1200)
  }
  return false
}

/**
 * Save the notes this process holds. Called right after a deposit lands, before
 * the indexer sync, because the sync is the part that can fail and the note is
 * the money.
 */
async function persistWalletNote() {
  if (!runtime) return
  try {
    await savePersistedWallet({
      wallet: runtime.wallet,
      store: snapshotStore,
      cipher: zk.walletSnapshotCipher(runtime.keypair),
    })
  } catch (err) {
    console.warn('[engine] could not save the private note locally:', err?.message || err)
  }
}

// ── Runtime ──────────────────────────────────────────────────────────────────
let runtime = null

function readShieldedStore() {
  try {
    return JSON.parse(localStorage.getItem(SHIELDED_STORE) || 'null')
  } catch {
    return null
  }
}

// Decimals and labels for the assets this build recognises. A mint outside the
// map is still reported, but it cannot be given a correct amount without its
// metadata, so it is labelled by its mint and the caller decides what to show.
const ASSET_INFO = {
  [String(zk.SOL_MINT)]: { symbol: 'SOL', decimals: 9 },
  '4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7': { symbol: 'dUSDC', decimals: 6 },
  [USDT_MINT]: { symbol: 'USDT', decimals: 6 },
  [USDC_MINTS.mainnet]: { symbol: 'USDC', decimals: 6 },
  [USDC_MINTS.devnet]: { symbol: 'USDC', decimals: 6 },
}

function readPrivateCache(owner) {
  const cached = readSealed(PRIVATE_CACHE_KEY)
  if (cached?.owner === owner && Array.isArray(cached.rows)) return cached
  // Migration: an older build wrote this as plain JSON. Keep the rows, then
  // rewrite them sealed so the plaintext copy does not survive this launch.
  try {
    const legacy = JSON.parse(localStorage.getItem(PRIVATE_CACHE_KEY) || 'null')
    if (legacy?.owner === owner && Array.isArray(legacy.rows)) {
      writeSealed(PRIVATE_CACHE_KEY, legacy)
      return legacy
    }
  } catch {}
  return null
}

function writePrivateCache(owner, rows) {
  writeSealed(PRIVATE_CACHE_KEY, rows.length ? { owner, at: Date.now(), rows } : null)
}

// The note a private transfer creates is invisible until the indexer read
// returns it, which can be minutes after the sender finished. Reading the full
// wallet each launch is the only reliable discovery path for a message the
// sender never delivered, so the rows are diffed here and handed to the page.
function inboundRows(wallet) {
  return wallet
    .privateTransactions()
    .filter((row) => row.kind === 'privateTransfer' && row.direction === 'inbound')
    .map((row) => {
      const mint = String(row.asset)
      const info = ASSET_INFO[mint]
      return {
        id: `${row.id.signature}:${row.id.slot}:${row.id.index}`,
        signature: String(row.id.signature),
        mint,
        symbol: info?.symbol ?? `${mint.slice(0, 4)}…`,
        amount: Number(row.amount) / 10 ** (info?.decimals ?? 0),
      }
    })
}

function privateTotals() {
  const wallet = runtime?.wallet
  if (!wallet) return []
  const totals = new Map()
  for (const entry of wallet.balances()) {
    const mint = String(entry.mint)
    totals.set(mint, (totals.get(mint) ?? 0n) + BigInt(entry.amount))
  }
  return [...totals].map(([mint, amount]) => {
    const info = ASSET_INFO[mint]
    return {
      mint,
      symbol: info?.symbol ?? `${mint.slice(0, 4)}…`,
      amount: Number(amount) / 10 ** (info?.decimals ?? 0),
      decimals: info?.decimals ?? 0,
    }
  })
}

async function syncPrivate({ expectMint = null, expectRaw = 0n } = {}) {
  if (!runtime) throw new Error('The engine is not ready')
  const { client, wallet, keys, keypair } = runtime
  // A deposit can land on chain before the indexer has it. Without a target,
  // the first answer that includes any note looks complete and the new note
  // shows up only on the next reload; this is the balance the sweep should end
  // on, and the loop below waits for it instead.
  const rawTotal = (mint) => {
    let total = 0n
    for (const entry of wallet.balances()) {
      if (String(entry.mint) === String(mint)) total += BigInt(entry.amount)
    }
    return total
  }
  const expected = expectMint ? rawTotal(expectMint) + BigInt(expectRaw) : 0n
  // Two different waits live in this loop. An indexer that answers but has not
  // caught up with a deposit yet is worth waiting out, so that case gets the
  // full budget. An indexer that fails outright (unreachable host, dead DNS) is
  // not fixed by retrying, and grinding the budget turns a dead endpoint into a
  // twenty second hang on every boot.
  const deadline = Date.now() + SYNC_BUDGET_MS
  let lastError = null
  let failures = 0
  for (let attempt = 1; Date.now() < deadline; attempt++) {
    try {
      await zk.syncWallet({ client, wallet, keys })
      lastError = null
      failures = 0
      // A wallet with notes can stop, unless a specific deposit is still
      // missing: then the indexer has not caught up and the wait is the point.
      // A plain launch read is complete after one successful answer, even
      // when it is empty. Only a deposit that has not been indexed yet is
      // worth retrying, and that case carries an expectation.
      if (!expectMint || rawTotal(expectMint) >= expected) break
    } catch (err) {
      lastError = err
      failures += 1
      if (failures >= SYNC_MAX_FAILURES) break
    }
    await wait(Math.min(attempt * 2000, Math.max(0, deadline - Date.now())))
  }
  if (lastError) {
    // The indexer is unreachable, but notes saved on this device are still
    // real, and the last successful read is what the user saw before this
    // launch. Show those instead of a zero the user will read as lost money.
    const local = privateTotals()
    const rows = local.length ? local : state.privateCached ? state.privateBalances : []
    set({ privateBalances: rows, privateSynced: false, privateStale: rows.length > 0 })
    throw lastError
  }
  await zk.syncPersistedWallet({
    client,
    wallet,
    keys,
    store: snapshotStore,
    cipher: zk.walletSnapshotCipher(keypair),
  })
  const rows = privateTotals()
  set({
    privateBalances: rows,
    privateSynced: true,
    privateStale: false,
    privateCached: false,
    status: '',
  })
  writePrivateCache(runtime.publicAddress, rows)
  const arrived = takeFreshInbound(inboundRows(wallet), runtime.publicAddress)
  if (arrived.length) {
    pendingInbound.push(...arrived)
    // Wake the page even when no visible balance row changed.
    set({})
  }
  if (expectMint && rawTotal(expectMint) < expected) {
    throw new Error('The deposit is not readable yet')
  }
  return state.privateBalances
}

/**
 * A sweep whose reply was lost may still be on chain. Reconcile the record
 * written before the relayer call against the chain, and report the deposit
 * once so the page can give it a receipt.
 */
async function recoverPendingDeposit() {
  const pending = loadPendingShield()
  if (!pending) return null
  try {
    const found = await findLandedDeposit({
      rpcUrl: RPC_URL,
      depositor: pending.depositor,
      sinceSlot: pending.sinceSlot,
      notBeforeMs: (pending.at ?? Date.now()) - 60_000,
      poolProgram: pending.program || POOL_PROGRAM,
      mint: pending.mint || null,
    })
    if (!found) return null
    clearPendingShield()
    const recovered = {
      signature: found.signature,
      amount: pending.amount,
      symbol: pending.symbol || 'SOL',
      mint: pending.mint || null,
    }
    set({ recoveredDeposit: recovered })
    return recovered
  } catch (err) {
    console.warn('[engine] could not reconcile the pending deposit:', err?.message || err)
    return null
  }
}

/**
 * X owns the private notes and also pays their fees. The relayer never moves
 * money, so the devnet faucet (its own wallet, its own caps) is the grant path.
 */
async function ensureFloat() {
  if (!runtime) return
  const balance = await solBalance(runtime.xAddress).catch(() => 0)
  if (balance >= FLOAT_FLOOR_LAMPORTS / 1e9) return
  try {
    const res = await faucetFetch('/faucet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: runtime.xAddress }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.ok) {
      console.warn('[engine] the faucet would not fund fees:', data.error || res.status)
    }
  } catch (err) {
    // Not fatal: registration and the deposit on-ramp are relayer-paid anyway.
    console.warn('[engine] fee float failed:', err?.message || err)
  }
}

// ── Shares (pots and gift links) ─────────────────────────────────────────────
// A share is a shielded identity of its own, derived from the seed that owns
// the notes. It is not a second wallet to back up: the derivation is the backup.
//
// The share's owner address never pays. X is the fee payer for a spend, because
// X already holds the float, and both keys exist on this device.

const SHARE_SNAPSHOT_PREFIX = 'vanta-share'

function buildShare(kind, code, claimText) {
  if (!runtime) throw new Error('The engine is not ready')
  const seed = claimText ? seedFromClaimText(claimText) : shareSeed(runtime.xSeed, kind, code)
  const keypair = zk.ShieldedKeypair.fromKeypair(zk.SigningKey.fromEd25519Bytes(seed))
  return {
    seed,
    keypair,
    keys: zk.LocalKeys.fromKeypair(keypair, runtime.client.proofService),
    owner: base58Encode(ed25519.getPublicKey(seed)),
    shielded: String(keypair.shieldedAddress().solanaAddress()),
  }
}

function shareSnapshotStore(share) {
  const key = `${SHARE_SNAPSHOT_PREFIX}:${share.owner}`
  return {
    load: async () => localStorage.getItem(key) || undefined,
    save: async (snapshot) => localStorage.setItem(key, snapshot),
  }
}

async function openShare(kind, code, claimText) {
  const share = buildShare(kind, code, claimText)
  const store = shareSnapshotStore(share)
  const cipher = zk.walletSnapshotCipher(share.keypair)
  let wallet = null
  try {
    wallet = await zk.loadPersistedWallet({ store, cipher })
  } catch (err) {
    console.warn('[engine] could not restore a share snapshot:', err?.message || err)
  }
  return {
    ...share,
    store,
    cipher,
    wallet: wallet ?? new zk.Wallet({ identity: share.keypair.shieldedAddress() }),
  }
}

async function readShareTotals(share) {
  await zk.syncPersistedWallet({
    client: runtime.client,
    wallet: share.wallet,
    keys: share.keys,
    store: share.store,
    cipher: share.cipher,
  })
  const totals = new Map()
  for (const entry of share.wallet.balances()) {
    const mint = String(entry.mint)
    totals.set(mint, (totals.get(mint) ?? 0n) + BigInt(entry.amount))
  }
  return [...totals].map(([mint, amount]) => {
    const info = ASSET_INFO[mint]
    return {
      mint,
      symbol: info?.symbol ?? `${mint.slice(0, 4)}…`,
      amount: Number(amount) / 10 ** (info?.decimals ?? 0),
      decimals: info?.decimals ?? 0,
    }
  })
}

function shareRow(rows, symbol) {
  const wanted = { SOL: ['SOL'], USDC: ['USDC', 'DUSDC'], USDT: ['USDT'] }[
    String(symbol || '').toUpperCase()
  ]
  const row = wanted && rows.find((entry) => wanted.includes(entry.symbol.toUpperCase()))
  if (!row) throw new Error(`No ${symbol || 'balance'} in this share`)
  return row
}

/**
 * Move a share's balance out. A private transfer keeps it inside the pool; a
 * withdrawal names a public address. `claimText` is how a gift link supplies
 * the identity: without it the share is derived from this wallet's own seed.
 */
async function spendShare({ kind, code, claimText, symbol, amount, recipient, route }) {
  await engine.init()
  const share = await openShare(kind, code, claimText)
  const rows = await readShareTotals(share)
  const row = shareRow(rows, symbol)
  const value = Number(amount)
  if (!(value > 0)) throw new Error('Enter an amount')
  const rawAmount = BigInt(value.toFixed(row.decimals).replace('.', ''))
  if (rawAmount <= 0n) throw new Error('Enter an amount')

  let held = 0n
  for (const entry of share.wallet.balances()) {
    if (String(entry.mint) === String(row.mint)) held += BigInt(entry.amount)
  }
  if (rawAmount > held) throw new Error(`Not enough ${row.symbol}`)

  const destination = String(recipient || '').trim()
  if (!destination) throw new Error('Add a recipient')

  const params = {
    client: runtime.client,
    wallet: share.wallet,
    keys: share.keys,
    feePayer: runtime.xAddress,
    recipient: destination,
    asset: row.mint,
    amount: rawAmount,
  }
  const compiled =
    route === 'public'
      ? await zk.buildWithdrawalTransaction(params)
      : await zk.buildTransferTransaction(params)
  const wire = signTransaction(compiled, [
    { address: runtime.xAddress, seed: runtime.xSeed },
    { address: share.owner, seed: share.seed },
  ])
  const signature = await submitSignedTransaction(wire)
  const confirmed = await confirmSignature(signature)

  // The notes this spend consumed live only in memory until saved.
  await savePersistedWallet({
    wallet: share.wallet,
    store: share.store,
    cipher: share.cipher,
  }).catch((err) => {
    console.warn('[engine] could not save the share note:', err?.message || err)
  })

  return {
    signature,
    confirmed,
    route: route === 'public' ? 'public' : 'private',
    symbol: row.symbol,
    amount: Number(rawAmount) / 10 ** row.decimals,
  }
}

export const engine = {
  get() {
    return { ...state }
  },

  on(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },

  /** Idempotent. Safe to call from every page load. */
  async init() {
    if (initializedPromise) return initializedPromise
    initializedPromise = (async () => {
      const walletData = currentWallet()
      if (!walletData?.publicKey) throw new Error('No wallet on this device')

      set({ status: 'Starting the privacy engine…', error: '', address: walletData.publicKey })

      // The shielded identity is derived from the wallet seed, and written to
      // `vanta-ephemeral` so the backup module and the legacy page find it.
      const shieldedData = ensureShieldedIdentity(walletData) || readShieldedStore()
      if (!shieldedData?.secretKey) throw new Error('The shielded identity is missing')

      const client = await zk.createSprClient({
        solanaRpcUrl: RPC_URL,
        solanaRpcSubscriptionsUrl: RPC_WSS,
        ...(INDEXER_URL ? { indexerUrl: INDEXER_URL } : {}),
        ...(PROVER_URL ? { proverUrl: PROVER_URL } : {}),
        // A hosted prover must attest before it receives a witness.
        proverTee: SignedTeePolicy.forNetwork(ZOLANA_NETWORK),
      })

      const xSeed = new Uint8Array(shieldedData.secretKey.slice(0, 32))
      const signingKey = zk.SigningKey.fromEd25519Bytes(xSeed)
      const keypair = zk.ShieldedKeypair.fromKeypair(signingKey)
      const signer = await kit.createKeyPairSignerFromPrivateKeyBytes(xSeed)

      const keys = zk.LocalKeys.fromKeypair(keypair, client.proofService)
      const shielded = String(keypair.shieldedAddress().solanaAddress())

      let wallet = null
      try {
        const restored = await zk.loadPersistedWallet({
          store: snapshotStore,
          cipher: zk.walletSnapshotCipher(keypair),
        })
        wallet = restored ?? new zk.Wallet({ identity: keypair.shieldedAddress() })
      } catch (err) {
        console.warn('[engine] could not restore private state:', err?.message || err)
        wallet = new zk.Wallet({ identity: keypair.shieldedAddress() })
      }

      runtime = {
        client,
        wallet,
        keys,
        keypair,
        signer,
        // Two addresses, and they are not interchangeable. `publicAddress` is
        // the wallet people send SOL to; `xAddress` is the key that owns the
        // private notes and pays their fees.
        publicAddress: walletData.publicKey,
        publicSeed: new Uint8Array(walletData.secretKey.slice(0, 32)),
        xAddress: signer.address,
        solMint: zk.SOL_MINT,
        xSeed,
      }

      seedInboundBaseline(inboundRows(wallet), walletData.publicKey)

      // Ready means the keys exist and the client is built. Init keeps working
      // after this point (registration, float, the first private sync), and each
      // of those sets its own stage text so nothing claims to be done while it
      // is still running.
      set({ ready: true, shielded, xAddress: signer.address })

      // The last successful read paints before the indexer answers, so the
      // page has real numbers in the first frame instead of a skeleton for
      // the length of a sync.
      const cached = readPrivateCache(walletData.publicKey)
      if (cached?.rows?.length) {
        set({ privateBalances: cached.rows, privateCached: true })
      }

      set({ status: 'Reading your private balance…' })
      const firstSync = syncPrivate().catch((err) => {
        console.warn('[engine] first sync failed:', err?.message || err)
      })

      // Registration only gates being paid by address, and float only pays
      // later spends. Neither is needed to read the balance, so both run
      // beside the first sync instead of in front of it.
      void (async () => {
        try {
          const relayer = await relayerFetch('/address')
            .then((r) => r.json())
            .then((d) => d?.address || '')
            .catch(() => '')
          runtime.relayerAddress = relayer
          if (relayer) {
            const reg = await zk.buildRegistrationTransaction({
              client,
              owner: signer.address,
              address: keypair.shieldedAddress(),
              payer: relayer,
            })
            if (reg !== undefined) {
              set({ status: 'Registering the private identity…' })
              await relayTx(reg, [{ address: signer.address, seed: runtime.xSeed }])
            }
            set({ registered: true })
          }
        } catch (err) {
          // A registered identity is only needed to RECEIVE privately.
          console.warn('[engine] registration failed:', err?.message || err)
        }
        await ensureFloat()
      })().catch((err) => {
        console.warn('[engine] background setup failed:', err?.message || err)
      })

      await firstSync
      set({ initialized: true, status: '' })
      try {
        set({ publicBalance: await solBalance(walletData.publicKey) })
      } catch {
        /* the UI can retry */
      }
      return engine.get()
    })().catch((err) => {
      initializedPromise = null
      set({ ready: false, error: err?.message || String(err), status: 'Privacy engine failed' })
      throw err
    })
    return initializedPromise
  },

  /**
   * Sweep `amount` SOL from the public wallet into the private pool.
   *
   * The relayer is the fee payer and the wallet is the depositor, so the
   * transaction needs two signatures and only the wallet's can be produced here.
   * The deposit itself is public by design: it names the depositor and the
   * amount, and hides only what happens afterwards.
   */
  async shield(amount) {
    await engine.init()
    if (!runtime) throw new Error('The engine is not ready')
    const value = Number(amount)
    if (!(value > 0)) throw new Error('Nothing to sweep')

    const requested = BigInt(Math.round(value * 1e9))
    const balance = await solBalance(runtime.publicAddress)
    set({ publicBalance: balance })
    const available = BigInt(Math.round(balance * 1e9))
    if (available <= 0n) {
      // The amount comes from the UI's last balance read, so it can outlive the
      // money. An empty address has nothing to move and no sweep can succeed.
      throw new Error('Nothing has arrived yet')
    }
    // The chain wins over the cached amount. Sweeping what is actually there is
    // better than refusing a deposit because an estimate drifted upward.
    const rawAmount = requested > available ? available : requested
    const sweptSol = Number(rawAmount) / 1e9

    set({ status: `Sweeping ${sweptSol} SOL into the private pool…`, error: '', syncError: '' })

    const relayer = runtime.relayerAddress || (await relayerFetch('/address').then((r) => r.json()).then((d) => d.address))
    runtime.relayerAddress = relayer

    const deposit = await zk.buildDepositTransaction({
      client: runtime.client,
      feePayer: relayer,
      depositor: runtime.publicAddress,
      recipient: runtime.keypair.shieldedAddress(),
      asset: zk.SOL_MINT,
      amount: rawAmount,
    })

    // Written before the relayer is asked to sign, and only once the transaction
    // exists: a reply can be lost after the deposit is on chain, and this is the
    // only record that it happened. A deposit that was never built cannot have
    // landed, so it must not leave a record behind.
    const sinceSlot = await readSlot(RPC_URL)
    savePendingShield({
      amount: sweptSol,
      symbol: 'SOL',
      depositor: runtime.publicAddress,
      sinceSlot,
      program: POOL_PROGRAM,
    })

    let signature
    try {
      signature = await relayTx(deposit, [
        { address: runtime.publicAddress, seed: runtime.publicSeed },
      ])
      // /relay answers as soon as it submits, so "swept" has to be earned by
      // the chain. Silence here is handled like a lost reply: the pending
      // record can still find money that moved.
      if (!(await confirmSignature(signature))) {
        throw new Error('The sweep was submitted but has not confirmed')
      }
    } catch (err) {
      // The wallet may have broadcast before the answer was lost. Ask the chain
      // before reporting a failure for money that moved.
      const recovered = await recoverPendingDeposit()
      if (!recovered) {
        set({ status: '', error: err?.message || String(err) })
        throw err
      }
      signature = recovered.signature
    }
    clearPendingShield()

    // Persist the note before anything that can fail. The indexer sync below
    // is what normally saves wallet state; when it is down the note would
    // otherwise exist only in memory and vanish on the next reload.
    await persistWalletNote()

    // The deposit is on-chain now, so the sweep is done. Reading the private
    // side is a separate job against a remote indexer: it can take a while and
    // it can fail. Neither is a reason to keep the user on a spinning button,
    // so this returns now and the private balance catches up behind it.
    set({ status: 'Swept. Reading your private balance…', syncError: '' })
    syncPrivate({ expectMint: String(zk.SOL_MINT), expectRaw: rawAmount })
      .then(() => {
        solBalance(runtime.publicAddress)
          .then((balance) => set({ publicBalance: balance }))
          .catch(() => {})
      })
      .catch((err) => {
        console.warn('[engine] sync after sweep failed:', err?.message || err)
        set({
          status: '',
          syncError: 'Money is in. The balance will catch up.',
        })
      })
    return { signature, amount: sweptSol, privateBalances: state.privateBalances }
  },

  /**
   * Sweep an SPL balance from the public address into the private pool.
   *
   * The mint decides everything: the deposit names the asset, the depositor own
   * token account and its token program. The amount is read from that account,
   * never from the UI, and only the largest account for the mint is swept in one
   * call, which is what one deposit transaction can move.
   */
  async shieldToken({ mint }) {
    await engine.init()
    if (!runtime) throw new Error('The engine is not ready')
    const wanted = String(mint || '')
    if (!wanted) throw new Error('No token to sweep')

    const holdings = await fetchHoldings({ owner: runtime.publicAddress, rpcUrl: RPC_URL })
    const token = holdings.tokens.find((row) => row.mint === wanted)
    if (!token || !(token.accountAmount > 0)) throw new Error('Nothing has arrived yet')

    const rawAmount = BigInt(Math.round(token.accountAmount * 10 ** token.decimals))
    const sweptAmount = Number(rawAmount) / 10 ** token.decimals
    const symbol = ASSET_INFO[wanted]?.symbol || `${wanted.slice(0, 4)}…`

    set({ status: `Sweeping ${sweptAmount} ${symbol} into the private pool…`, error: '', syncError: '' })

    const relayer =
      runtime.relayerAddress ||
      (await relayerFetch('/address').then((r) => r.json()).then((d) => d.address))
    runtime.relayerAddress = relayer

    const deposit = await zk.buildDepositTransaction({
      client: runtime.client,
      feePayer: relayer,
      depositor: runtime.publicAddress,
      recipient: runtime.keypair.shieldedAddress(),
      amount: rawAmount,
      asset: wanted,
      splTokenAccount: token.account,
      splTokenProgram: token.program,
    })

    const sinceSlot = await readSlot(RPC_URL)
    savePendingShield({
      amount: sweptAmount,
      symbol,
      mint: wanted,
      depositor: runtime.publicAddress,
      sinceSlot,
      program: POOL_PROGRAM,
    })

    let signature
    try {
      signature = await relayTx(deposit, [
        { address: runtime.publicAddress, seed: runtime.publicSeed },
      ])
      // /relay answers as soon as it submits, so "swept" has to be earned by
      // the chain. Silence here is handled like a lost reply: the pending
      // record can still find money that moved.
      if (!(await confirmSignature(signature))) {
        throw new Error('The sweep was submitted but has not confirmed')
      }
    } catch (err) {
      const recovered = await recoverPendingDeposit()
      if (!recovered) {
        set({ status: '', error: err?.message || String(err) })
        throw err
      }
      signature = recovered.signature
    }
    clearPendingShield()
    await persistWalletNote()

    set({ status: 'Swept. Reading your private balance…', syncError: '' })
    syncPrivate({ expectMint: wanted, expectRaw: rawAmount })
      .then(() => solBalance(runtime.publicAddress).then((b) => set({ publicBalance: b })).catch(() => {}))
      .catch((err) => {
        console.warn('[engine] sync after token sweep failed:', err?.message || err)
        set({ status: '', syncError: 'Money is in. The balance will catch up.' })
      })
    return { signature, amount: sweptAmount, symbol, privateBalances: state.privateBalances }
  },

  /**
   * Send from the private balance in one call.
   *
   * A recipient with a shielded record is paid privately. Any other Solana
   * address has nowhere private to land, so the same call becomes a withdrawal
   * to that address. `symbol` names a token already in the private balance; the
   * mint and its decimals come from that read, never from the caller.
   */
  async send({ recipient, symbol, amount }) {
    await engine.init()
    if (!runtime) throw new Error('The engine is not ready')

    const destination = String(recipient || '').trim()
    if (!destination) throw new Error('Add a recipient')

    const wanted = { SOL: ['SOL'], USDC: ['USDC', 'DUSDC'], USDT: ['USDT'] }[
      String(symbol || '').toUpperCase()
    ]
    const row = wanted && state.privateBalances.find((r) => wanted.includes(r.symbol.toUpperCase()))
    if (!row) throw new Error(`No ${symbol || 'balance'} to send`)

    const decimals = row.decimals
    const value = Number(amount)
    if (!(value > 0)) throw new Error('Enter an amount')
    const rawAmount = BigInt(value.toFixed(decimals).replace('.', ''))
    if (rawAmount <= 0n) throw new Error('Enter an amount')

    let held = 0n
    for (const entry of runtime.wallet.balances()) {
      if (String(entry.mint) === String(row.mint)) held += BigInt(entry.amount)
    }
    if (rawAmount > held) throw new Error(`Not enough ${row.symbol}`)

    const params = {
      client: runtime.client,
      wallet: runtime.wallet,
      keys: runtime.keys,
      // X owns the notes and pays the fee. A relayer-paid send is refused by the
      // ring unless the relayer is slot 0, so this one goes straight to the RPC.
      feePayer: runtime.xAddress,
      recipient: destination,
      asset: row.mint,
      amount: rawAmount,
    }

    set({ error: '', status: '' })
    let compiled
    let route = 'private'
    try {
      compiled = await zk.buildTransferTransaction(params)
    } catch (err) {
      // The SDK reports a builder failure as its own code (`WALLET_BUILD_TRANSFER`)
      // and keeps the real reason in `causeCode`/`causeCodes`. A plain recipient
      // therefore never matches `NOT_REGISTERED` on `code` or `message` alone.
      const causeCodes = Array.isArray(err?.causeCodes) ? err.causeCodes : []
      const reason = [err?.code, err?.message, err?.causeCode, ...causeCodes]
        .filter(Boolean)
        .join(' ')
      if (!/NOT_REGISTERED/.test(reason)) throw err
      // No shielded record at that address, so this is a public exit instead.
      route = 'public'
      compiled = await zk.buildWithdrawalTransaction(params)
    }

    const signature = await submitSignedTransaction(signOwnerTransaction(compiled))
    const confirmed = await confirmSignature(signature)

    // The notes this send consumed exist only in this process until saved.
    await persistWalletNote()
    syncPrivate().catch((err) => {
      console.warn('[engine] sync after send failed:', err?.message || err)
    })

    return {
      signature,
      confirmed,
      route,
      symbol: row.symbol,
      amount: Number(rawAmount) / 10 ** decimals,
    }
  },

  /**
   * Register a share identity under its owner address. The relayer pays, so a
   * pot costs the host a signature and nothing else. `claim` is the gift
   * link's material and must only ever travel in that link.
   */
  async createShare({ kind, code } = {}) {
    await engine.init()
    const share = buildShare(kind, code, null)
    const relayer = await relayerFetch('/address')
      .then((res) => res.json())
      .then((data) => data?.address || '')
    if (!relayer) throw new Error('The relayer has no fee payer')
    const registration = await zk.buildRegistrationTransaction({
      client: runtime.client,
      owner: share.owner,
      address: share.keypair.shieldedAddress(),
      payer: relayer,
    })
    if (registration !== undefined) {
      const signature = await relayTx(registration, [{ address: share.owner, seed: share.seed }])
      // A transfer built against an unconfirmed record falls back to a public
      // withdrawal, which would leave a gift with no notes to claim. Wait for
      // the chain before the caller moves any money onto this identity.
      if (!(await confirmSignature(signature))) {
        throw new Error('The share is registered but the network has not confirmed it')
      }
    }
    return {
      owner: share.owner,
      shielded: share.shielded,
      claim: claimTextFromSeed(share.seed),
    }
  },

  /**
   * Read what a share holds. Only a holder of the derivation can do this, which
   * is why a pot's running total is the host's alone.
   */
  async shareBalances({ kind, code, claim } = {}) {
    await engine.init()
    const share = await openShare(kind, code, claim)
    return readShareTotals(share)
  },

  /** Move a share's balance back into the private pool. */
  async transferFromShare({ kind, code, claim, symbol, amount, recipient } = {}) {
    return spendShare({ kind, code, claimText: claim, symbol, amount, recipient, route: 'private' })
  },

  /** Move a share's balance out to a public address. */
  async withdrawFromShare({ kind, code, claim, symbol, amount, recipient } = {}) {
    return spendShare({ kind, code, claimText: claim, symbol, amount, recipient, route: 'public' })
  },

  sync: syncPrivate,

  /** Drains the private notes received since the previous call. */
  takeInbound() {
    if (!pendingInbound.length) return []
    return pendingInbound.splice(0, pendingInbound.length)
  },

  recoverPendingDeposit,

  async refreshPublicBalance() {
    if (!state.address) return 0
    const balance = await solBalance(state.address)
    set({ publicBalance: balance })
    return balance
  },
}
