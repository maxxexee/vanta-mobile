/**
 * Vanta Devnet Faucet — standalone service.
 *
 * Gives a judge whose wallet is empty enough SOL to try the shielded deposit, a
 * private send and a public withdrawal. It runs as its own process with its own
 * wallet, deliberately SEPARATE from the relayer:
 *
 *  - The relayer pays NETWORK FEES from its fee float. It never grants funds.
 *  - This service pays GRANTS only, from faucet-keypair.json. Draining it is
 *    structurally incapable of touching the relayer's fee float — different
 *    process, different key, different wallet.
 *
 * Endpoints:
 *   POST /faucet  — { address } → transfer FAUCET_SOL (public, capped)
 *   GET  /status  — address, balance, caps (public, read-only)
 *   GET  /address — faucet pubkey (public, read-only)
 *   GET  /healthz — liveness (public, no RPC call)
 *
 * Caps (env-tunable, see .env.example):
 *   FAUCET_SOL                 — per-claim grant           (default 0.2)
 *   FAUCET_MAX_PER_ADDRESS_SOL — lifetime cap per address  (default 0.2)
 *   FAUCET_BUDGET_SOL          — rolling budget            (default 2)
 *   FAUCET_BUDGET_WINDOW_MS    — budget window             (default 24h)
 *   FAUCET_MAX_PER_IP          — claims per IP per hour    (default 3)
 *
 * The budget is persisted (timestamps and amounts only, no addresses). The
 * per-address and per-IP windows are in-memory and reset on restart. The
 * faucet wallet balance is the hard backstop.
 */

import express from 'express'
import cors from 'cors'
import { Keypair, Connection, PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL } from '@solana/web3.js'
import { readFileSync, existsSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { createLedger } from './ledger.js'
import { createIpSlots } from './ipSlots.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FAUCET_KEYPAIR_PATH = join(__dirname, 'faucet-keypair.json')

// Local-dev convenience: load relayer/.env + .env.local, the same two files the
// relayer already uses, so there is one place to configure everything. A no-op
// when NODE_ENV=production, where these arrive as platform secrets and must not
// be shadowed by a file on disk.
//
// Inline rather than an imported env.js the way the relayer does it: that
// exists because db.js reads DATABASE_URL at module scope, so an inline loader
// would run too late for it. Nothing the faucet imports reads env at module
// scope and every constant below is computed after this block, so inline is
// correct here — and it keeps faucet/ the whole build context, with no
// dependency on relayer/.
if (process.env.NODE_ENV !== 'production') {
  for (const file of [join(__dirname, '..', 'relayer', '.env'), join(__dirname, '..', '.env.local')]) {
    try {
      process.loadEnvFile(file)
    } catch {
      /* absent — fine */
    }
  }
}

// 3003, not 3002: 3000 is the app server, 3001 the relayer, and vite's dev
// server falls through to 3002 when both are taken — so a default of 3002 put
// this service on the same port as `npm run dev` while .env.example, .env.local
// and the launchd job all pointed the client at 3003.
const PORT = Number(process.env.FAUCET_PORT || 3003)
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com'
const isProd = process.env.NODE_ENV === 'production'

// No token: the caps below are the abuse control.
// ── Caps ────────────────────────────────────────────────────────────
// Tight defaults on purpose: a judge needs ~0.1 SOL to Shield 0.05–0.1 plus
// the network fee, so 0.2 covers a full try. The budget is persisted; the
// per-address and per-IP windows are in-memory.
const FAUCET_SOL = Number(process.env.FAUCET_SOL ?? 0.2)
const FAUCET_MAX_PER_ADDRESS_SOL = Number(process.env.FAUCET_MAX_PER_ADDRESS_SOL ?? 0.2)
const FAUCET_BUDGET_SOL = Number(process.env.FAUCET_BUDGET_SOL ?? 2)
const FAUCET_BUDGET_WINDOW_MS = Number(process.env.FAUCET_BUDGET_WINDOW_MS ?? 24 * 60 * 60 * 1000)
const FAUCET_MAX_PER_IP = Number(process.env.FAUCET_MAX_PER_IP ?? 3)
const FAUCET_IP_WINDOW_MS = 60 * 60 * 1000
const FAUCET_LEDGER_PATH = process.env.FAUCET_LEDGER_PATH || join(__dirname, 'faucet-ledger.json')
const FAUCET_MAX_ADDRESS_LAMPORTS = Math.round(FAUCET_MAX_PER_ADDRESS_SOL * LAMPORTS_PER_SOL)
const FAUCET_BUDGET_LAMPORTS = Math.round(FAUCET_BUDGET_SOL * LAMPORTS_PER_SOL)

// ── Load the faucet keypair ────────────────────────────────────────
// FAUCET_KEYPAIR (a JSON secret-key array) takes priority so hosts can inject
// it as a secret; the on-disk file is the local-dev fallback. This key signs
// nothing except faucet claims — it never touches the relayer.
function loadFaucetKeypair() {
  const fromEnv = (process.env.FAUCET_KEYPAIR || '').trim()
  if (fromEnv) {
    try {
      return Keypair.fromSecretKey(new Uint8Array(JSON.parse(fromEnv)))
    } catch (err) {
      throw new Error(`FAUCET_KEYPAIR is set but could not be parsed (JSON secret-key array): ${err.message}`)
    }
  }
  if (existsSync(FAUCET_KEYPAIR_PATH)) {
    const secret = JSON.parse(readFileSync(FAUCET_KEYPAIR_PATH, 'utf-8'))
    return Keypair.fromSecretKey(new Uint8Array(secret))
  }
  return null
}

const faucetKeypair = loadFaucetKeypair()
const FAUCET_ADDR = faucetKeypair ? faucetKeypair.publicKey.toBase58() : null
const connection = new Connection(RPC_URL, 'confirmed')

// ── Claim ledger ───────────────────────────────────────────────────
// Per-address and per-IP stay in memory. The global budget is persisted as
// timestamps and amounts only, so it survives a restart without rebuilding the
// address-to-amount linkage the history tables deliberately dropped
// (AUDIT-2026-09-27 C2).
const faucetLedger = new Map()
const ipSlots = createIpSlots({ max: FAUCET_MAX_PER_IP, windowMs: FAUCET_IP_WINDOW_MS })

const budgetLedger = createLedger({
  path: FAUCET_LEDGER_PATH,
  budgetLamports: FAUCET_BUDGET_LAMPORTS,
  windowMs: FAUCET_BUDGET_WINDOW_MS,
})


function takeFaucetSlot(address, lamports) {
  const given = faucetLedger.get(address) ?? 0
  if (given + lamports > FAUCET_MAX_ADDRESS_LAMPORTS) {
    return { ok: false, error: `This address has already claimed its ${FAUCET_MAX_PER_ADDRESS_SOL} SOL` }
  }
  const entry = budgetLedger.take(lamports)
  if (!entry) {
    return { ok: false, error: 'Faucet budget exhausted — fund the faucet wallet on devnet' }
  }
  faucetLedger.set(address, given + lamports)
  return { ok: true, spent: given + lamports, entry }
}

/** Give the allowance back when the transfer never made it on chain. */
function refundFaucetSlot(address, lamports, entry) {
  const next = Math.max(0, (faucetLedger.get(address) ?? 0) - lamports)
  if (next === 0) faucetLedger.delete(address)
  else faucetLedger.set(address, next)
  budgetLedger.refund(entry)
}

// ── Express ────────────────────────────────────────────────────────
const app = express()
// Same shape as the relayer: one hop behind the Northflank proxy, none by
// default. With zero hops every caller looks like the proxy.
const trustProxyHops = Number(process.env.FAUCET_TRUST_PROXY ?? 0)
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
app.use(express.json({ limit: '16kb' }))

app.get('/healthz', (req, res) => res.json({ ok: true }))

/**
 * A 500 the caller can read.
 *
 * The detail goes to the server log, never into the response: RPC and keypair
 * errors name hosts and internals, and these routes answer anyone.
 */
function serverError(res, context, err) {
  console.error(`${context} error:`, err?.message ?? err)
  return res.status(500).json({ ok: false, error: 'Internal error' })
}

app.get('/status', async (req, res) => {
  if (!faucetKeypair) return res.json({ ok: true, address: null, configured: false })
  try {
    const balance = await connection.getBalance(faucetKeypair.publicKey)
    res.json({
      ok: true,
      configured: true,
      address: FAUCET_ADDR,
      balance: balance / LAMPORTS_PER_SOL,
      network: 'devnet',
      caps: {
        perClaim: FAUCET_SOL,
        perAddress: FAUCET_MAX_PER_ADDRESS_SOL,
        budget: FAUCET_BUDGET_SOL,
        perIp: FAUCET_MAX_PER_IP,
      },
    })
  } catch (err) {
    return serverError(res, 'status', err)
  }
})

app.get('/address', (req, res) => {
  res.json({ address: FAUCET_ADDR })
})

// ── Faucet: fixed grant to the connected public wallet ─────────────
// `Connection.requestAirdrop` is rate-limited by the public devnet faucet and
// spent most of the demo failing with -32603, so this moves the money out of
// the dedicated faucet wallet instead. The caps below are the abuse control:
// no token ships in the APK. The money comes from FAUCET_KEYPAIR only.
app.post('/faucet', async (req, res) => {
  try {
    if (!faucetKeypair) {
      return res.status(503).json({
        ok: false,
        error: 'Faucet not configured: set FAUCET_KEYPAIR or faucet/faucet-keypair.json',
      })
    }

    const { address } = req.body
    if (!address) return res.status(400).json({ ok: false, error: 'Missing address' })

    let toPubkey
    try {
      toPubkey = new PublicKey(address)
    } catch {
      return res.status(400).json({ ok: false, error: 'Invalid address' })
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown'
    if (!ipSlots.take(ip)) {
      return res.status(429).json({ ok: false, error: 'Too many claims from here. Try again later.' })
    }

    const lamports = Math.round(FAUCET_SOL * LAMPORTS_PER_SOL)

    const balance = await connection.getBalance(faucetKeypair.publicKey)
    if (balance < lamports + 10000) {
      // An empty wallet is this service's problem, not the caller's: do not
      // spend their window on it, or a drained faucet locks out the next demo.
      ipSlots.refund(ip)
      return res.status(503).json({
        ok: false,
        error: `Faucet is empty (${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL). Fund ${FAUCET_ADDR} on devnet.`,
      })
    }

    const slot = takeFaucetSlot(address, lamports)
    if (!slot.ok) return res.status(429).json({ ok: false, error: slot.error })

    try {
      const tx = new Transaction().add(
        SystemProgram.transfer({ fromPubkey: faucetKeypair.publicKey, toPubkey, lamports }),
      )
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
      tx.recentBlockhash = blockhash
      tx.lastValidBlockHeight = lastValidBlockHeight
      tx.feePayer = faucetKeypair.publicKey
      tx.sign(faucetKeypair)

      const sig = await connection.sendRawTransaction(tx.serialize())
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed')
      // Addresses are deliberately not recorded. The persisted budget holds
      // timestamps and amounts only, and this log line is the rest of the
      // record (AUDIT-2026-09-27 C2).
      console.log(
        `Faucet ${address.slice(0, 8)}... +${FAUCET_SOL} SOL (from ${String(FAUCET_ADDR).slice(0, 8)}...)`,
      )

      res.json({
        ok: true,
        signature: sig,
        amount: FAUCET_SOL,
        remaining: Number(((FAUCET_MAX_ADDRESS_LAMPORTS - slot.spent) / LAMPORTS_PER_SOL).toFixed(6)),
      })
    } catch (err) {
      refundFaucetSlot(address, lamports, slot.entry)
      ipSlots.refund(ip)
      throw err
    }
  } catch (err) {
    return serverError(res, 'faucet', err)
  }
})

// ── Boot ────────────────────────────────────────────────────────────
// Refuse broken configs loudly rather than serving a button that404s for
// every judge.
if (isProd && !faucetKeypair) {
  console.error('✗ Refusing to run in production without a faucet keypair (FAUCET_KEYPAIR or faucet/faucet-keypair.json).')
  process.exit(1)
}

app.listen(PORT, () => {
  console.log(`\n🚰  Vanta Faucet listening on :${PORT}`)
  console.log(`   Wallet:  ${FAUCET_ADDR ?? '(none — /faucet returns 503)'}`)
  console.log(`   Network: ${RPC_URL}`)
  console.log(`   Caps:    ${FAUCET_SOL} SOL/claim, ${FAUCET_MAX_PER_ADDRESS_SOL} SOL/address, ${FAUCET_BUDGET_SOL} SOL budget/process`)
  if (faucetKeypair) {
    connection
      .getBalance(faucetKeypair.publicKey)
      .then((b) => console.log(`   Balance: ${(b / LAMPORTS_PER_SOL).toFixed(4)} SOL`))
      .catch((err) => console.log(`   Balance: unavailable (${err.message})`))
  }
})
