/**
 * Vanta Privacy Relayer
 *
 * Holds a funded devnet wallet. Clients sign their owner slot with kit,
 * then send the raw message + empty-slot addresses here. The relayer
 * signs ONLY its own fee-payer slot (slot 0) with node:crypto and
 * submits the raw v1 wire bytes: [message][sig slot0][sig slot1]...
 *
 * POST /relay   — { message: base64, slots: [{addr, sig}] } (empty slots, fee payer first)
 * GET  /status  — health + balance        (public, read-only)
 * GET  /address — relayer pubkey          (public, read-only)
 * GET  /healthz — liveness for the platform probe (public, no RPC call)
 *
 * ── SECURITY MODEL ────────────────────────────────────────────────────
 * Two different kinds of check, deliberately:
 *
 *  1. /relay is a capped fee sponsor. There is no shared secret: the token that
 *     used to gate it shipped in the APK, so it protected nothing and made the
 *     bundle look secret-bearing. The per-IP window and the balance floor are
 *     the bound now. /fund is gone; the devnet faucet is a separate service.
 *
 *  2. PER-IDENTITY DATA (/tx/report, /tx/:address) → an Ed25519 signature by the
 *     address the row belongs to, with no shared secret involved. This is the
 *     fix for AUDIT-2026-09-27 C1: the history endpoints used to be token-gated,
 *     but the token ships inside the APK, so anyone who unzipped it could read
 *     the recipient and amount of every private send. Because the read/write
 *     proof uses the identity's OWN key — which never leaves the device — an
 *     extracted bundle grants nothing.
 *     · POST /tx/report  { signature, flow, actor, proof }
 *       proof signs  "vanta-report:<signature>:<actor>"
 *     · GET  /tx/:address?ts=<ms>&sig=<b58>
 *       sig signs    "vanta-history:<address>:<ts>"  (ts must be < 5 min old)
 *
 *  3. Nothing here stores an amount or a recipient any more. The relayer keeps
 *     a receipt ANCHOR — signature, flow, actor, time, verified_on_chain — which
 *     is all the receipt UI needs and all ActivityDrawer promises its users
 *     ("never the amount or the recipient"). See schema.sql.
 *
 * Deliberate limitations, stated so nobody mistakes this for hardened infra:
 *  - Nothing secret ships in the bundle: no token gates a money path, and the
 *    data endpoints are identity-signed. The relay controls hold whether or not
 *    someone reads the JS: a per-message fee cap, a per-day spend budget, a
 *    balance floor, and a pause switch.
 *  - The per-IP and per-wallet windows are per-process and in-memory: they
 *    reset on redeploy and do not coordinate across machines. The per-day
 *    budget lives in Postgres and the balance floor is on chain, so those two
 *    survive a restart and coordinate across instances.
 *  - Program-ID validation reads the program id of every instruction, not the
 *    account-key list: carrying the pool address as an unused account used to
 *    be enough to have a fee paid. V1 messages have no address-table lookups,
 *    and every invoked program must be allowlisted. The fee payer must be this
 *    relayer in the message itself. The relayer address may appear in an
 *    instruction only where it is a payer: the registry (rent) and the ring
 *    program (fee payer). Anywhere else, including System, it is refused. The
 *    check fails closed. Disable it entirely with RELAYER_ENFORCE_PROGRAMS=0.
 *  - /relay has no token. Its abuse controls are the per-message fee cap, the
 *    daily budget, the balance floor, the pause switch, and the per-IP and
 *    per-wallet windows.
 */

// NOTE: must come first. ESM evaluates imports in source order, and db.js reads
// DATABASE_URL — loading env after it would leave the database unconfigured.
import './env.js'
import express from 'express'
import cors from 'cors'
import { Keypair, Connection, LAMPORTS_PER_SOL } from '@solana/web3.js'
import crypto from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import * as db from './db.js'
import { checkRelayMessage, scanTransactionMessage } from './wire.js'
import { reportAllowed } from './reportPolicy.js'
import { createWindow, feeWithinCap } from './relayPolicy.js'
import { settleSignature } from './settle.js'
import { assertRelayerKeyUsable } from './keyPolicy.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const KEYPAIR_PATH = join(__dirname, 'relayer-keypair.json')

const PORT = Number(process.env.RELAYER_PORT || 3001)
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com'

// ── Config ────────────────────────────────────────────────────────
const isProd = process.env.NODE_ENV === 'production'
const ENFORCE_PROGRAMS = process.env.RELAYER_ENFORCE_PROGRAMS !== '0'

// The two programs that identify a Vanta transaction. Also used to infer the
// flow of a relayed tx: registration touches the registry, a shield does not.
const POOL_PROGRAM = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW'
const REGISTRY_PROGRAM = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ'
// Optional: the custom ring this relayer sponsors (v2). Unset keeps the v1
// allowlist exactly as it was, so a default deployment cannot relay for a ring
// it was never configured to pay for.
const RING_PROGRAM = (process.env.RELAYER_RING_PROGRAM || '').trim()

// Signed-data proof prefixes. MUST match src/lib/identityProof.js — these strings
// are the whole wire contract between the app and this verification.
const REPORT_PREFIX = 'vanta-report:'
const HISTORY_PREFIX = 'vanta-history:'
const PROOF_MAX_AGE_MS = 5 * 60 * 1000

// Programs the relayer is willing to co-sign for. Anything else is refused.
const ALLOWED_PROGRAMS = (
  process.env.RELAYER_ALLOWED_PROGRAMS ||
  [
    POOL_PROGRAM, // shieldz shielded-pool
    REGISTRY_PROGRAM, // user registry
    ...(RING_PROGRAM ? [RING_PROGRAM] : []), // custom ring (v2), when configured
    '11111111111111111111111111111111', // system program (rent / transfers)
    'ComputeBudget111111111111111111111111111111',
    'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // spl-token
    'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', // associated token account
  ].join(',')
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const allowedProgramSet = new Set(ALLOWED_PROGRAMS)
// Programs whose invocation is what makes a transaction Vanta's, as opposed to
// merely naming one of them somewhere in its account list.
const VANTA_PROGRAMS = new Set([
  POOL_PROGRAM,
  REGISTRY_PROGRAM,
  ...(RING_PROGRAM ? [RING_PROGRAM] : []),
])
// Programs that may name the relayer as an instruction account. The registry
// creates the owner's record from the fee payer. The ring program's transfer
// and withdrawal instructions carry the fee payer as a writable signer, so a
// real ring send names the relayer too. Both are trusted not to debit it
// beyond fees and rent.
const RELAYER_PAYER_PROGRAMS = new Set([
  REGISTRY_PROGRAM,
  ...(RING_PROGRAM ? [RING_PROGRAM] : []),
])

// ── Ed25519 via node:crypto — bypasses web3's serialize() entirely ──
function ed25519KeyObject(seed32) {
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
  return crypto.createPrivateKey({
    key: Buffer.concat([prefix, Buffer.from(seed32)]),
    format: 'der',
    type: 'pkcs8',
  })
}

// ── Load the relayer keypair ──────────────────────────────────────
// RELAYER_KEYPAIR (a JSON secret-key array or a base58 string) takes priority so
// hosts can inject it as a secret; the on-disk file is the local-dev fallback.
function loadKeypair() {
  const fromEnv = (process.env.RELAYER_KEYPAIR || '').trim()
  if (fromEnv) {
    try {
      if (fromEnv.startsWith('[')) {
        return Keypair.fromSecretKey(new Uint8Array(JSON.parse(fromEnv)))
      }
      return Keypair.fromSecretKey(new Uint8Array(bs58Decode(fromEnv)))
    } catch (err) {
      throw new Error(`RELAYER_KEYPAIR is set but could not be parsed: ${err.message}`)
    }
  }
  if (isProd) {
    // Never auto-generate in production: a silent fresh keypair is a funded-
    // looking relayer with zero balance, and the failure would look like an
    // RPC problem rather than a config one.
    throw new Error(
      'RELAYER_KEYPAIR must be set in production (JSON secret-key array or base58). ' +
        'Set it as a platform secret — do not bake it into the image.',
    )
  }
  if (existsSync(KEYPAIR_PATH)) {
    const secret = JSON.parse(readFileSync(KEYPAIR_PATH, 'utf-8'))
    return Keypair.fromSecretKey(new Uint8Array(secret))
  }
  console.warn('⚠  No RELAYER_KEYPAIR and no relayer-keypair.json — generating a dev-only key.')
  const generated = Keypair.generate()
  writeFileSync(KEYPAIR_PATH, JSON.stringify(Array.from(generated.secretKey)))
  return generated
}

const relayerKeypair = loadKeypair()
assertRelayerKeyUsable(relayerKeypair.publicKey.toBase58())
const connection = new Connection(RPC_URL, 'confirmed')
const RELAYER_ADDR = relayerKeypair.publicKey.toBase58()
const relayerKeyObj = ed25519KeyObject(relayerKeypair.secretKey.slice(0, 32))

// ── Minimal base58 (only needed to accept a base58 keypair from env) ──
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function bs58Decode(str) {
  const bytes = [0]
  for (const ch of str) {
    const value = B58_ALPHABET.indexOf(ch)
    if (value === -1) throw new Error(`invalid base58 character '${ch}'`)
    let carry = value
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58
      bytes[i] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      bytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  for (let i = 0; i < str.length && str[i] === '1'; i++) bytes.push(0)
  return bytes.reverse()
}

// ── Per-identity proofs ───────────────────────────────────────────
/**
 * True when `signature` (base58, 64 bytes) is a valid Ed25519 signature of
 * `message` by `address` (base58, 32 bytes). Never throws.
 */
function verifyProof(address, message, signature) {
  if (!address || !signature) return false
  try {
    const publicKey = Buffer.from(bs58Decode(String(address)))
    const sigBytes = Buffer.from(bs58Decode(String(signature)))
    if (publicKey.length !== 32 || sigBytes.length !== 64) return false
    return db.verifyEd25519(publicKey, message, sigBytes)
  } catch {
    return false
  }
}

/** A proof timestamp must be recent, so a captured one expires. */
function isFreshTs(ts) {
  const value = Number(ts)
  return Number.isFinite(value) && Math.abs(Date.now() - value) <= PROOF_MAX_AGE_MS
}

// ── Relay windows ────────────────────────────────────────────────────
// In-memory, so they reset on restart and a fresh IP or key starts a fresh
// one. They slow an actor. The durable cap is the balance floor below.
const takeRelaySlot = createWindow({
  max: Number(process.env.RELAYER_RELAY_MAX_PER_WINDOW ?? 30),
  windowMs: 60 * 1000,
})
const takeActorSlot = createWindow({
  max: Number(process.env.RELAYER_RELAY_MAX_PER_ACTOR ?? 10),
  windowMs: 60 * 1000,
})

// The chain is the ledger: the relayer cannot spend past this balance, and the
// floor survives restarts without touching Postgres. The daily budget below is
// the softer cap above it.
const MIN_RELAY_BALANCE_LAMPORTS = Number(process.env.RELAYER_MIN_BALANCE_LAMPORTS ?? 20_000_000)
const MAX_RELAY_FEE_LAMPORTS = Number(process.env.RELAYER_MAX_FEE_LAMPORTS ?? 1_000_000)
const DAY_BUDGET_LAMPORTS = Number(process.env.RELAYER_DAY_BUDGET_LAMPORTS ?? 50_000_000)
const RELAY_PAUSED = process.env.RELAYER_PAUSED === '1' || process.env.RELAYER_PAUSED === 'true'
const RELAY_PAUSE_FILE = (process.env.RELAYER_PAUSE_FILE || '').trim()

if (!Number.isSafeInteger(MAX_RELAY_FEE_LAMPORTS) || MAX_RELAY_FEE_LAMPORTS <= 0) {
  throw new Error('RELAYER_MAX_FEE_LAMPORTS must be a positive integer')
}
if (!Number.isSafeInteger(DAY_BUDGET_LAMPORTS) || DAY_BUDGET_LAMPORTS <= 0) {
  throw new Error('RELAYER_DAY_BUDGET_LAMPORTS must be a positive integer')
}

function relayPaused() {
  return RELAY_PAUSED || (RELAY_PAUSE_FILE !== '' && existsSync(RELAY_PAUSE_FILE))
}

const BALANCE_CACHE_MS = 15 * 1000
let balanceCache = { at: 0, lamports: null }

async function relayerBalanceLamports() {
  const now = Date.now()
  if (balanceCache.lamports !== null && now - balanceCache.at < BALANCE_CACHE_MS) {
    return balanceCache.lamports
  }
  const lamports = await connection.getBalance(relayerKeypair.publicKey)
  balanceCache = { at: now, lamports }
  return lamports
}

/**
 * The fee the cluster will charge for this message, in lamports.
 *
 * The RPC is authoritative: a v1 message can carry a priority fee in its
 * config, and a ComputeBudget instruction can carry one the config does not,
 * so pricing the message locally would miss either. A null value means the RPC
 * could not price it; the caller refuses rather than treating that as free.
 */
async function relayFeeLamports(msgBytes) {
  const response = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'relay-fee',
      method: 'getFeeForMessage',
      params: [Buffer.from(msgBytes).toString('base64'), { commitment: 'confirmed' }],
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`fee RPC HTTP ${response.status}`)
  const json = await response.json()
  if (json.error) throw new Error(json.error.message)
  return json.result?.value ?? null
}

// ── In-memory per-IP and per-actor window for /tx/report ─────────────
// The proof shows the caller owns `actor`, and a fresh keypair is free. Without
// a cap, every request buys an RPC lookup and a row in the table.
const reportWindows = new Map()
const REPORT_WINDOW_MS = 60 * 1000
const MAX_REPORTS_PER_IP = Number(process.env.RELAYER_REPORT_MAX_PER_IP ?? 30)
const MAX_REPORTS_PER_ACTOR = Number(process.env.RELAYER_REPORT_MAX_PER_ACTOR ?? 10)
const MAX_WINDOWS = 5000

function takeReportWindow(key, max) {
  const now = Date.now()
  // Keys are attacker-chosen. Prune expired windows before the map grows
  // without a ceiling.
  if (reportWindows.size > MAX_WINDOWS) {
    for (const [entry, hits] of reportWindows) {
      if (!hits.some((t) => now - t < REPORT_WINDOW_MS)) reportWindows.delete(entry)
    }
  }
  const hits = (reportWindows.get(key) || []).filter((t) => now - t < REPORT_WINDOW_MS)
  if (hits.length >= max) return false
  hits.push(now)
  reportWindows.set(key, hits)
  return true
}

/** Base58 is the only encoding the rest of the wire uses for a signature. */
function isBase58Signature(text) {
  try {
    return bs58Decode(String(text)).length === 64
  } catch {
    return false
  }
}

// ── Express ───────────────────────────────────────────────────────
const app = express()
// On Fly the forwarded header is set by its proxy, one hop in front. Anywhere
// the port is reachable directly the caller sets that header, and every value
// they invent starts a fresh per-IP rate-limit bucket. Deployments behind a
// proxy set RELAYER_TRUST_PROXY to the real hop count; the default trusts none.
const trustProxyHops = Number(process.env.RELAYER_TRUST_PROXY ?? 0)
app.set(
  'trust proxy',
  Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 0,
)

const origins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
app.use(
  cors(
    origins.length
      ? { origin: origins, methods: ['GET', 'POST'] }
      : // No allowlist configured: appassets.androidplatform.net is the bundled
        // APK origin, and localhost covers dev. Native WebViews send no Origin
        // header at all, so requests without one must be allowed through.
        { origin: ['https://appassets.androidplatform.net', /^http:\/\/localhost(:\d+)?$/], methods: ['GET', 'POST'] },
  ),
)
app.use(express.json({ limit: '256kb' }))

app.get('/healthz', (req, res) => res.json({ ok: true }))

/**
 * A 500 the caller can read.
 *
 * The detail goes to the server log, never into the response: Postgres and RPC
 * errors name hosts, users and internals, and these routes answer anyone.
 * `/status` needs no proof at all.
 */
function serverError(res, context, err) {
  console.error(`${context} error:`, err?.message ?? err)
  return res.status(500).json({ ok: false, error: 'Internal error' })
}

app.get('/status', async (req, res) => {
  try {
    const balance = await connection.getBalance(relayerKeypair.publicKey)
    let database = { configured: false }
    try {
      database = await db.health()
    } catch (err) {
      console.error('status database error:', err.message)
      database = { configured: true, ok: false }
    }
    let spendTodayLamports = null
    try {
      spendTodayLamports = await db.relaySpendToday()
    } catch (err) {
      console.error('status spend error:', err.message)
    }
    res.json({
      ok: true,
      address: RELAYER_ADDR,
      balance: balance / LAMPORTS_PER_SOL,
      network: 'devnet',
      database,
      paused: relayPaused(),
      relay: {
        maxFeeLamports: MAX_RELAY_FEE_LAMPORTS,
        minBalanceLamports: MIN_RELAY_BALANCE_LAMPORTS,
        dayBudgetLamports: DAY_BUDGET_LAMPORTS,
        spendTodayLamports,
      },
    })
  } catch (err) {
    return serverError(res, 'status', err)
  }
})

app.get('/address', (req, res) => {
  res.json({ address: RELAYER_ADDR })
})

// ── Relay endpoint: fill relayer-owned slots & submit ─────────────
// Body: { message: base64, slots: [{ addr, sig: base64|null }, ...] }
// slots = the tx's required-signer list IN WIRE ORDER (fee payer first).
// sig=null → this relayer signs it IF addr matches; otherwise the tx is refused.
// v1 wire layout (kit v8): [messageBytes][sig slot0][sig slot1]...
app.post('/relay', async (req, res) => {
  if (relayPaused()) {
    return res.status(503).json({ ok: false, error: 'Relay is paused' })
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown'
  if (!takeRelaySlot(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many relay requests from here. Try again shortly.' })
  }
  try {
    const { message, slots } = req.body
    if (!message || !Array.isArray(slots) || slots.length === 0) {
      return res.status(400).json({ ok: false, error: 'Expected { message: base64, slots: [{addr, sig}] }' })
    }
    if (slots.length > 8) {
      return res.status(400).json({ ok: false, error: 'Too many signer slots' })
    }

    const msgBytes = new Uint8Array(Buffer.from(message, 'base64'))
    // A default-ring message is ~300 bytes; a custom-ring transfer carries two
    // proofs and lands around 2.7 KB. The ceiling is the size the devnet RPC
    // accepted for a landed ring transfer, not the legacy 1232-byte packet bound,
    // and it only rises when this relayer actually sponsors a ring.
    const maxMessageBytes = RING_PROGRAM ? 4096 : 1400
    if (msgBytes.length === 0 || msgBytes.length > maxMessageBytes) {
      return res.status(400).json({ ok: false, error: 'Message size out of range' })
    }

    // The relayer must be the fee payer, or it has no reason to co-sign.
    if (slots[0].addr !== RELAYER_ADDR) {
      return res.status(400).json({ ok: false, error: 'Relayer must be the fee payer (slot 0)' })
    }

    // A fresh wallet gets a fresh window, so this is a speed bump, not a budget.
    const actor = slots.find(
      (slot, index) =>
        index > 0 && typeof slot?.addr === 'string' && slot.addr !== RELAYER_ADDR,
    )?.addr
    if (actor && !takeActorSlot(actor)) {
      return res.status(429).json({
        ok: false,
        error: 'Too many relay requests for this wallet. Try again shortly.',
      })
    }

    // Only relay for programs the transaction actually invokes. Carrying a
    // Vanta program's address as an unused account used to be enough to have
    // the fee paid (AUDIT H2), so the account-key list is not the question.
    let touchedPrograms = []
    if (ENFORCE_PROGRAMS) {
      try {
        const scan = scanTransactionMessage(msgBytes)
        const check = checkRelayMessage({
          scan,
          staticAddresses: scan.staticAddresses,
          loadedAddresses: [],
          relayerAddress: RELAYER_ADDR,
          allowedPrograms: allowedProgramSet,
          vantaPrograms: VANTA_PROGRAMS,
          payerPrograms: RELAYER_PAYER_PROGRAMS,
        })
        if (!check.ok) {
          console.warn(`  ✗ refused: ${check.error}`)
          return res.status(400).json({ ok: false, error: check.error })
        }
        touchedPrograms = check.programs
      } catch (err) {
        // Fail closed. A message this server cannot read is a message it cannot
        // vouch for, and its signature authorises every instruction in it.
        console.warn(`  ✗ refused: unreadable transaction (${err.message})`)
        return res.status(400).json({ ok: false, error: 'Could not verify this transaction' })
      }
    }

    let feeLamports
    try {
      feeLamports = await relayFeeLamports(msgBytes)
    } catch (err) {
      console.error(`  ✗ fee read failed: ${err.message}`)
      return res.status(503).json({ ok: false, error: 'Relayer cannot check its fee limit right now' })
    }
    if (feeLamports === null) {
      return res.status(400).json({ ok: false, error: 'Could not read the transaction fee' })
    }
    if (!feeWithinCap(feeLamports, MAX_RELAY_FEE_LAMPORTS)) {
      console.warn(`  ✗ refused: fee ${feeLamports} above cap ${MAX_RELAY_FEE_LAMPORTS}`)
      return res.status(400).json({ ok: false, error: 'Transaction fee is above the relay limit' })
    }

    let balance
    try {
      balance = await relayerBalanceLamports()
    } catch (err) {
      console.error(`  ✗ balance read failed: ${err.message}`)
      return res.status(503).json({ ok: false, error: 'Relayer cannot check its fee budget right now' })
    }
    if (balance < MIN_RELAY_BALANCE_LAMPORTS) {
      console.warn(`  ✗ refused: balance ${balance} below floor ${MIN_RELAY_BALANCE_LAMPORTS}`)
      return res.status(503).json({ ok: false, error: 'Relayer fee budget is exhausted' })
    }

    console.log(`\n── Relay request: ${slots.length} slot(s) ──`)

    // Sign the message once; reuse for every relayer-owned slot
    const relayerSig = new Uint8Array(crypto.sign(null, msgBytes, relayerKeyObj))

    // Resolve every slot
    const wireSigs = slots.map(({ addr, sig }) => {
      if (sig) {
        const s = new Uint8Array(Buffer.from(sig, 'base64'))
        if (s.length !== 64) throw new Error(`Bad sig length for ${addr}`)
        return s
      }
      if (addr === RELAYER_ADDR) return relayerSig
      throw new Error(`Unfilled slot for ${addr} — not the relayer, refusing`)
    })
    if (!slots.some(({ addr, sig }) => addr === RELAYER_ADDR && !sig)) {
      return res.status(400).json({ ok: false, error: `Relayer ${RELAYER_ADDR} has no empty slot in this tx` })
    }

    let reservation
    try {
      reservation = await db.reserveRelaySpend(feeLamports, DAY_BUDGET_LAMPORTS)
    } catch (err) {
      console.error(`  ! daily budget check skipped: ${err.message}`)
      reservation = null
    }
    if (reservation?.configured && !reservation.ok) {
      console.warn(`  ✗ refused: daily budget ${DAY_BUDGET_LAMPORTS} lamports exhausted`)
      return res.status(503).json({ ok: false, error: 'Relayer daily budget is exhausted' })
    }

    // Assemble trailing-sig wire
    const wire = new Uint8Array(msgBytes.length + 64 * wireSigs.length)
    wire.set(msgBytes, 0)
    wireSigs.forEach((s, i) => wire.set(s, msgBytes.length + 64 * i))

    const txid = await connection.sendRawTransaction(Buffer.from(wire), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    })
    console.log(`  Submitted: ${txid}`)

    const signerAddrs = slots.map((s) => s.addr)
    const actors = signerAddrs.filter((a) => a !== RELAYER_ADDR)
    // Best guess from the programs touched; the client can refine it.
    const flow = touchedPrograms.includes(REGISTRY_PROGRAM) ? 'register' : 'shield'

    // Answer on submission, not on confirmation. A confirm here used a
    // blockhash fetched AFTER the send, so its window started at send time
    // rather than at build time: it outlived the transaction, held this
    // request open for the whole window, and threw from a reply that could
    // still land. Waiters belong to the client, which polls the signature and
    // has a cancellation path; the anchor is settled below instead.
    res.json({ ok: true, signature: txid, actors, flow })

    recordSettled({ signature: txid, actors, flow, programs: touchedPrograms })
  } catch (err) {
    return serverError(res, 'relay', err)
  }
})

// /fund is gone: it was the only endpoint that moved the relayer's own money,
// and the shared token that gated it shipped in the APK. The devnet faucet is a
// separate service with its own wallet and caps; the app funds fees from there.

// ── Transaction history ───────────────────────────────────────────────

/** Fire-and-forget DB write. A Neon blip must never break the money path. */
function recordSafe(row) {
  if (!db.isEnabled()) return
  db.recordTransaction(row).catch((err) => console.error('[db] record failed:', err.message))
}

/** Latest confirmation status for a signature, or undefined when unknown. */
async function signatureStatus(signature) {
  const { value } = await connection.getSignatureStatuses([signature])
  return value?.[0] ?? undefined
}

/**
 * Write the anchor for a sponsored signature once the chain settles it.
 *
 * Runs after the response has gone out, so a slow RPC or a database blip can
 * cost this row and nothing else. The row is what the receipt reads, so it is
 * written even when the settle gives up: an unsettled signature is
 * `submitted`, which is what it is.
 */
function recordSettled({ signature, actors, flow, programs }) {
  if (!db.isEnabled()) return
  settleSignature({ readStatus: () => signatureStatus(signature) })
    .then((anchor) =>
      recordSafe({
        signature,
        ...anchor,
        flow,
        flowSource: 'relayer',
        relayerFeePayer: RELAYER_ADDR,
        actors,
        primaryActor: actors[0] ?? null,
        programs,
      }),
    )
    .catch((err) => console.error(`[db] settle failed for ${signature.slice(0, 12)}:`, err.message))
}

/**
 * Confirm a signature exists on-chain. Returns null when it can't be checked
 * (unknown signature, or an RPC that won't decode a v1 transaction) — callers
 * must treat null as "unverified", never as "valid".
 *
 * Verified live on devnet: for a real Shield tx this returns 5 static account
 * keys with the device wallet as fee payer, matching HANDOFF.md §4.3.
 */
async function lookupSignature(signature) {
  try {
    // ⚠ maxSupportedTransactionVersion MUST be 1, not the usual 0.
    //
    // Zolana compiles every builder to a v1 transaction (version byte 0x81), and
    // the standard `0` value makes the RPC refuse to decode them:
    //   "Transaction version (1) is not supported by the requesting client."
    // That failure is indistinguishable from "signature not found", so with 0
    // every Zolana tx would silently read as unverified forever. This is the
    // RPC-client twin of the v1 wallet-signing trap in HANDOFF.md §4.1.
    const tx = await connection.getTransaction(signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 1,
    })
    if (!tx) return null
    const msg = tx.transaction?.message ?? {}
    const keys = msg.staticAccountKeys ?? msg.accountKeys ?? []
    return {
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      accounts: keys.map((k) => (typeof k === 'string' ? k : k.toBase58?.() ?? String(k))),
    }
  } catch (err) {
    console.warn(`[tx] on-chain lookup failed for ${signature.slice(0, 12)}…: ${err.message}`)
    return null
  }
}

/**
 * History for one address.
 *
 * Identity-gated, not token-gated: the caller must sign with the very key whose
 * history it is. A token would be useless here because the token ships in the
 * APK — that is exactly how the amounts and recipients of private sends used to
 * be readable by anyone who unzipped the bundle (AUDIT-2026-09-27 C1).
 *
 * Auth is checked BEFORE the configured check so an unsigned request gets an
 * honest 401 whether or not a database is attached.
 */
app.get('/tx/:address', async (req, res) => {
  const address = req.params.address
  const { ts, sig } = req.query
  if (!sig || !isFreshTs(ts)) {
    return res.status(401).json({
      ok: false,
      error: 'This endpoint requires a recent signature by the key it reads (ts, sig)',
    })
  }
  if (!verifyProof(address, `${HISTORY_PREFIX}${address}:${ts}`, sig)) {
    return res.status(401).json({ ok: false, error: 'Proof signature does not match the requested address' })
  }
  if (!db.isEnabled()) return res.json({ ok: true, configured: false, transactions: [] })
  try {
    const transactions = await db.listTransactions(address, { limit: req.query.limit })
    res.json({ ok: true, configured: true, count: transactions.length, transactions })
  } catch (err) {
    return serverError(res, 'tx history', err)
  }
})

/**
 * Client-reported transaction. Private sends, public withdrawals and plain SOL
 * transfers never touch the relayer (X pays its own fees), so this is how they
 * reach the history — and it is why they are stored as client-reported until
 * the chain lookup confirms them. `verified_on_chain` is the honest flag for the
 * receipt UI.
 *
 * Identity-signed, and it carries no amount and no recipient (AUDIT C1/C2). The
 * body is deliberately tiny: a signature, which flow it was, the address it
 * belongs to, and a proof that the reporter holds that address's key.
 */
app.post('/tx/report', async (req, res) => {
  const { signature, flow, actor, proof, intent } = req.body ?? {}
  const ip = req.ip || req.socket?.remoteAddress || 'unknown'
  if (!takeReportWindow(`ip:${ip}`, MAX_REPORTS_PER_IP)) {
    return res.status(429).json({ ok: false, error: 'Too many reports from here. Try again shortly.' })
  }
  if (!signature || typeof signature !== 'string' || !isBase58Signature(signature)) {
    return res.status(400).json({ ok: false, error: 'Missing or malformed signature' })
  }
  if (flow && !db.FLOWS.includes(flow)) {
    return res.status(400).json({ ok: false, error: `Unknown flow '${flow}'` })
  }
  if (!actor || !proof) {
    return res.status(401).json({ ok: false, error: 'A report must be signed by the address it is filed under' })
  }
  if (!verifyProof(actor, `${REPORT_PREFIX}${signature}:${actor}`, proof)) {
    return res.status(401).json({ ok: false, error: 'Proof signature does not match actor' })
  }
  if (!takeReportWindow(`actor:${actor}`, MAX_REPORTS_PER_ACTOR)) {
    return res.status(429).json({ ok: false, error: 'Too many reports for this address. Try again shortly.' })
  }
  if (!db.isEnabled()) return res.json({ ok: true, configured: false, stored: false })

  try {
    const onChain = await lookupSignature(signature)

    // The proof says who is reporting; the chain says whether the claim is real.
    // A transaction that does not include the signer is REFUSED rather than
    // attributed to whoever its first signer happens to be — otherwise anyone
    // could file a stranger's signature and plant a row in their history.
    //
    // Shield is the one exception, and it has to be. A deposit is funded by the
    // user's PUBLIC wallet and lands a note for X, but X is never a static
    // account of the deposit (verified on chain 2026-09-28: signature
    // 3tH33fUPHi…, 5 static keys, device wallet + pool present, X absent). So a
    // shield report could NEVER pass this guard from the client — which is why
    // every Shield row in the table is `flow_source='relayer'` (only the relayer
    // ever observed one itself) and a device-wallet Shield receipt was stuck at
    // "Not checked" no matter how many times it was re-opened.
    //
    // The abuse this guard exists for does not apply here: the reporter has
    // already proved it holds X's key, the transaction provably touches the pool
    // program, and the row stores no amount and no recipient. A false claim
    // could only pollute the claimant's own book.
    // A ring deposit has the same shape as a v1 deposit: the public wallet funds
    // it, and X (the shielded owner) is not a static account. Recognise the ring
    // program too, or every v2 Shield receipt is refused as someone else's tx.
    const verdict = reportAllowed({
      flow,
      onChain,
      actor,
      poolProgram: POOL_PROGRAM,
      ringProgram: RING_PROGRAM,
    })
    if (!verdict.ok) {
      return res.status(403).json({ ok: false, error: verdict.error })
    }
    const verified = Boolean(onChain)
    const primaryActor = actor

    const storedId = await db.recordTransaction({
      signature,
      status: onChain ? 'confirmed' : 'submitted',
      flow: flow ?? null,
      flowSource: 'client',
      actors: [primaryActor],
      primaryActor,
      clientReport: intent ?? null,
      slot: onChain?.slot ?? null,
    })
    // The upsert refuses to rewrite a row attributed to another address, so a
    // null id means this signature already belongs to someone else.
    if (storedId === null) {
      return res.status(403).json({ ok: false, error: 'That transaction is already filed under another address' })
    }
    if (onChain && verified) {
      await db.markConfirmed(signature, { slot: onChain.slot, blockTime: onChain.blockTime, actor })
    }
    await db.setVerifiedOnChain(signature, verified, actor)

    res.json({ ok: true, stored: true, verified_on_chain: verified })
  } catch (err) {
    return serverError(res, 'tx report', err)
  }
})

// ── .vanta name registry ──────────────────────────────────────────────
// A name resolves a handle to a Vanta *shielded identity* owner address so a
// sender can pay `ai.vanta` instead of pasting a key. App-level registry, not
// on-chain: SNS owns `.sol` and there is no `.vanta` TLD. Never market it as a
// privacy feature.

app.get('/names/:name', async (req, res) => {
  if (!db.isEnabled()) return res.json({ ok: true, configured: false, found: false })
  try {
    const name = db.normalizeName(req.params.name)
    if (!name) return res.status(400).json({ ok: false, error: db.describeNameProblem(req.params.name) })
    const record = await db.resolveName(name)
    if (!record) return res.json({ ok: true, found: false, name: `${name}.vanta` })
    res.json({ ok: true, found: true, name: `${record.name}.vanta`, address: record.owner_address })
  } catch (err) {
    return serverError(res, 'name resolve', err)
  }
})

app.get('/names/available/:name', async (req, res) => {
  if (!db.isEnabled()) return res.json({ ok: true, configured: false })
  try {
    const name = db.normalizeName(req.params.name)
    const problem = db.describeNameProblem(req.params.name)
    if (problem) return res.json({ ok: true, available: false, reason: problem })
    const status = await db.nameAvailability(name)
    res.json({ ok: true, ...status, handle: `${name}.vanta` })
  } catch (err) {
    return serverError(res, 'name availability', err)
  }
})

app.get('/names/owned/:address', async (req, res) => {
  if (!db.isEnabled()) return res.json({ ok: true, configured: false, names: [] })
  try {
    const names = await db.namesByOwner(req.params.address)
    res.json({ ok: true, names: names.map((n) => ({ ...n, handle: `${n.name}.vanta` })) })
  } catch (err) {
    return serverError(res, 'names by owner', err)
  }
})

/**
 * Claim a name.
 *
 * Requires an Ed25519 proof: the client signs the exact message
 * `vanta-name-claim:<name>` with the identity it is claiming for, so nobody can
 * register a handle against someone else's address. Signature and public key
 * arrive as base58 strings.
 */
app.post('/names/claim', async (req, res) => {
  if (!db.isEnabled()) return res.status(503).json({ ok: false, error: 'Name registry is not configured' })
  try {
    // claim_signature and skr_paid exist for a paid-handle tier that was never
    // built. Until something verifies a payment, the request body is not a
    // source of provenance, so neither field is read.
    const { name: rawName, ownerAddress, signature } = req.body ?? {}
    if (!ownerAddress) return res.status(400).json({ ok: false, error: 'Missing ownerAddress' })

    const problem = db.describeNameProblem(rawName)
    if (problem) return res.status(400).json({ ok: false, error: problem })
    const name = db.normalizeName(rawName)

    if (!signature) return res.status(400).json({ ok: false, error: 'Missing proof signature' })
    const message = `vanta-name-claim:${name}`

    // bs58Decode returns a plain array; node:crypto wants Buffers, so coerce and
    // validate lengths before handing anything to the verifier.
    let publicKey
    let sigBytes
    try {
      publicKey = Buffer.from(bs58Decode(ownerAddress))
      sigBytes = Buffer.from(bs58Decode(signature))
    } catch (err) {
      console.warn('name claim proof parse failed:', err.message)
      return res.status(400).json({ ok: false, error: 'Malformed proof input' })
    }
    if (publicKey.length !== 32) {
      return res.status(400).json({ ok: false, error: 'ownerAddress is not a 32-byte key' })
    }
    if (sigBytes.length !== 64) {
      return res.status(400).json({ ok: false, error: 'Malformed proof signature' })
    }
    if (!db.verifyEd25519(publicKey, message, sigBytes)) {
      return res.status(401).json({ ok: false, error: 'Proof signature does not match ownerAddress' })
    }

    const result = await db.claimName({ name, ownerAddress })
    if (!result.ok) return res.status(409).json({ ok: false, error: result.error, code: result.code })

    console.log(`  ⟡ claimed @${name}.vanta for ${ownerAddress.slice(0, 8)}…`)
    res.json({ ok: true, handle: `${name}.vanta`, ...result.record })
  } catch (err) {
    return serverError(res, 'name claim', err)
  }
})

// ── Waitlist ──────────────────────────────────────────────────────────
// Signups from the landing page (vanta-mobile.xyz). The site is static, so it
// cannot write to Postgres itself — this is the endpoint its card posts to.
// No token: a public marketing form has no secret to carry, and requiring one
// would put the token in the bundle, which is the mistake C1 already fixed.
// Abuse is bounded by the per-IP window below.
//
// The row is the whole feature today. There is no send path yet: an email reply
// is a later job, and doing it here would mean holding a mail credential for a
// form that is still just collecting addresses.

const waitlistWindows = new Map()
const WAITLIST_WINDOW_MS = 60 * 60 * 1000
const MAX_WAITLIST_PER_WINDOW = 5

// Deliberately loose: the address is stored, not used to route mail yet, so the
// job here is to reject garbage rather than to decide deliverability.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function takeWaitlistSlot(ip) {
  const now = Date.now()
  const hits = (waitlistWindows.get(ip) || []).filter((t) => now - t < WAITLIST_WINDOW_MS)
  if (hits.length >= MAX_WAITLIST_PER_WINDOW) return false
  hits.push(now)
  waitlistWindows.set(ip, hits)
  return true
}

app.post('/waitlist', async (req, res) => {
  if (!db.isEnabled()) {
    return res.status(503).json({ ok: false, error: 'Waitlist is not configured' })
  }
  const ip = req.ip || 'unknown'
  if (!takeWaitlistSlot(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many signups from here. Try again later.' })
  }
  try {
    const { email, device, wants, note } = req.body ?? {}
    if (!email || !EMAIL_RE.test(String(email).trim())) {
      return res.status(400).json({ ok: false, error: 'That email address does not look right' })
    }
    const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null)
    const result = await db.recordWaitlistSignup({
      email: String(email).trim(),
      device: clip(device, 40),
      wants: clip(wants, 40),
      note: clip(note, 200),
    })
    if (!result.ok) return res.status(500).json({ ok: false, error: result.error })
    res.json({ ok: true, already: Boolean(result.duplicate) })
  } catch (err) {
    console.error('waitlist error:', err.message)
    res.status(500).json({ ok: false, error: 'Could not save that. Try again.' })
  }
})

// Unknown paths answer JSON, not Express's HTML `Cannot GET /x` page
// (AUDIT-2026-09-27 L4). Two reasons it matters: every other surface of this
// service is JSON, so a client that parses the body should never have to special
// case one response shape; and an HTML error page leaks the framework and the
// fact that path normalisation — not auth — is what rejected the request.
//
// MUST stay registered after every route. Express matches in registration
// order, so a catch-all placed any earlier swallows the routes declared below
// it — which is exactly what made POST /waitlist unreachable while /healthz,
// /status and the rest (declared above) kept working.
app.use((req, res) => {
  res.status(404).json({ ok: false, error: `Not found: ${req.method} ${req.path}` })
})

// Last-resort handler: a thrown route error must still be JSON, never the
// default Express stack page. Also last, for the same ordering reason.
app.use((err, req, res, _next) => {
  console.error('unhandled route error:', err?.message ?? err)
  res.status(500).json({ ok: false, error: 'Internal error' })
})

// Bootstrap the schema before accepting traffic. A failure here is logged but
// not fatal — the relayer must still relay with Neon down.
const schemaReady = db.isEnabled()
  ? db
      .initSchema()
      .then(() => {
        console.log('   Postgres: schema ready (tx history + .vanta names)')
        return true
      })
      .catch((err) => {
        console.error(`   ⚠ Postgres: schema init failed — history disabled: ${err.message}`)
        return false
      })
  : Promise.resolve(false)

// Refuse before the socket opens. This used to live inside the listen
// callback, which runs after the server is already accepting traffic.
app.listen(PORT, async () => {
  console.log(`\n🛡️  Vanta Relayer listening on :${PORT}`)
  console.log(`   Wallet:  ${RELAYER_ADDR}`)
  console.log(`   Network: ${RPC_URL}`)
  console.log(`   Program allowlist check: ${ENFORCE_PROGRAMS ? 'on' : 'OFF'}`)
  const dbUp = await schemaReady
  console.log(
    `   Postgres: ${!db.isEnabled() ? 'not configured (history off)' : dbUp ? 'connected' : 'UNAVAILABLE'}`,
  )
})
