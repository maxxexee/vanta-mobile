/**
 * Devnet E2E for pots and gift links, driven through the real engine module.
 *
 *   node scripts/share-e2e.mjs
 *
 * Loads web/app/engine.js through Vite's SSR module loader with a memory
 * localStorage, so the calls below are the exact ones the UI makes: engine.init,
 * shield, send, createShare, shareBalances, transferFromShare and
 * withdrawFromShare. Nothing here reimplements the engine; a failure is a real
 * failure of the shipped code path.
 *
 * Needs: devnet funds in relayer/relayer-keypair.json (fees + deposit payer),
 * a relayer on :3001, and .env.local with the Helius key the app uses.
 */
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js'

const RELAYER = 'http://localhost:3001'
const HELIUS_KEY = process.env.VITE_HELIUS_API_KEY ?? process.env.HELIUS_API_KEY ?? ''
const RPC_URL = HELIUS_KEY
  ? `https://devnet.helius-rpc.com/?api-key=${HELIUS_KEY}`
  : 'https://api.devnet.solana.com'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const results = []
async function step(name, fn) {
  process.stdout.write(`\n▶ ${name}\n`)
  try {
    const value = await fn()
    results.push(['PASS', name])
    return value
  } catch (err) {
    results.push(['FAIL', `${name} — ${err?.message || err}`])
    throw err
  }
}
function check(condition, message) {
  if (!condition) throw new Error(message)
}

// The engine is a browser module. Give it the two globals it reads.
const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
}

const relayerKp = Keypair.fromSecretKey(new Uint8Array(JSON.parse(readFileSync('./relayer/relayer-keypair.json', 'utf-8'))))
const conn = new Connection(RPC_URL, 'confirmed')

async function fund(address, sol) {
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: relayerKp.publicKey, toPubkey: new PublicKey(address), lamports: Math.round(sol * 1e9) }),
  )
  return sendAndConfirmTransaction(conn, tx, [relayerKp], { commitment: 'confirmed' })
}

const balanceOf = async (address) => (await conn.getBalance(new PublicKey(address))) / 1e9

// DEBUG_HTTP=1 prints every non-2xx response the engine gets, with its body.
if (process.env.DEBUG_HTTP) {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const res = await realFetch(input, init)
    if (!res.ok) {
      const url = typeof input === 'string' ? input : input?.url
      const body = await res.clone().text().catch(() => '')
      console.log(`  ! ${res.status} ${url} → ${body.slice(0, 200)}`)
    }
    return res
  }
}

const server = await createServer({ configFile: 'vite.config.js', server: { middlewareMode: true }, appType: 'custom' })
const engineModule = await server.ssrLoadModule('/app/engine.js')
const identityModule = await server.ssrLoadModule('/core/identity.js')
const engine = engineModule.engine

const wallet = identityModule.createWallet()
// A plain public address to receive a withdrawal, standing in for a claimer.
const plainRecipient = Keypair.generate().publicKey.toBase58()

let pot
let potOwner
let gift
let xAddress

async function main() {
  console.log(`wallet      ${wallet.publicKey}`)

  await step('relayer health', async () => {
    const st = await fetch(`${RELAYER}/status`).then((r) => r.json())
    check(st.ok, st.error || 'relayer not ok')
    console.log(`  ${st.address} · ${st.balance} SOL`)
    check(st.balance > 0.25, 'relayer is too low on devnet SOL to pay fees')
  })

  await step('fund the wallet and read a public balance', async () => {
    await fund(wallet.publicKey, 0.08)
    const balance = await balanceOf(wallet.publicKey)
    check(balance >= 0.05, `wallet has ${balance} SOL after funding`)
    console.log(`  ${balance} SOL`)
  })

  await step('engine.init', async () => {
    const state = await engine.init()
    xAddress = state.xAddress
    check(state.ready, state.error || 'engine not ready')
    console.log(`  x ${xAddress}`)
    console.log(`  shielded ${state.shielded}`)
  })

  await step('fund X so it can pay the fees on spends', async () => {
    await fund(xAddress, 0.04)
    console.log(`  ${await balanceOf(xAddress)} SOL`)
  })

  await step('shield 0.02 SOL', async () => {
    const res = await engine.shield(0.02)
    console.log(`  ${res.signature}`)
    console.log(`  swept ${res.amount} SOL`)
  })

  await step('sync until the private balance shows the deposit', async () => {
    for (let i = 0; i < 15; i += 1) {
      await engine.sync().catch((err) => console.log(`  retry: ${String(err?.message).slice(0, 90)}`))
      const rows = engine.get().privateBalances
      const sol = rows.find((row) => row.symbol === 'SOL')
      if (sol?.amount > 0) {
        console.log(`  private ${sol.amount} SOL`)
        return
      }
      await sleep(3000)
    }
    throw new Error('the deposit never appeared in the private balance')
  })

  await step('createShare pot (registration paid by the relayer)', async () => {
    pot = await engine.createShare({ kind: 'pot', code: 'e2epot12' })
    potOwner = pot.owner
    console.log(`  owner ${pot.owner}`)
    console.log(`  shielded ${pot.shielded}`)
  })

  await step('guest sends 0.006 SOL into the pot', async () => {
    // Same call the pot page makes: the guest pays the pot's owner address.
    const before = engine.get().privateBalances.find((row) => row.symbol === 'SOL')?.amount ?? 0
    const res = await engine.send({ recipient: potOwner, symbol: 'SOL', amount: 0.006 })
    console.log(`  ${res.signature} route=${res.route} confirmed=${res.confirmed}`)
    check(res.confirmed, 'the contribution did not confirm')
    check(res.route === 'private', `the pot fell back to a public withdrawal (route=${res.route})`)
    // send() resyncs in the background; give it a chance before judging the balance.
    let after = before
    for (let i = 0; i < 10 && !(after < before); i += 1) {
      await sleep(3000)
      await engine.sync().catch(() => {})
      after = engine.get().privateBalances.find((row) => row.symbol === 'SOL')?.amount ?? before
    }
    check(after < before, `the sender's private balance did not drop (${before} → ${after})`)
    console.log(`  sender ${before} → ${after} SOL`)
  })

  await step('host reads the pot total', async () => {
    let rows = []
    for (let i = 0; i < 12; i += 1) {
      rows = await engine.shareBalances({ kind: 'pot', code: 'e2epot12' })
      const sol = rows.find((row) => row.symbol === 'SOL')
      if (sol?.amount > 0) {
        console.log(`  pot holds ${sol.amount} SOL`)
        check(Math.abs(sol.amount - 0.006) < 1e-9, `pot holds ${sol.amount}, expected 0.006`)
        return
      }
      await sleep(3000)
    }
    throw new Error('the pot shows nothing after the contribution')
  })

  await step('move 0.001 SOL from the pot to the private balance', async () => {
    // The pot page's own move: a private transfer to the owner the identity is
    // registered under, which is X.
    const res = await engine.transferFromShare({
      kind: 'pot',
      code: 'e2epot12',
      symbol: 'SOL',
      amount: 0.001,
      recipient: xAddress,
    })
    console.log(`  ${res.signature} route=${res.route} confirmed=${res.confirmed}`)
    check(res.confirmed, 'the pot transfer did not confirm')
    check(res.route === 'private', `the pot transfer left the pool (route=${res.route})`)
    let rows = []
    for (let i = 0; i < 10; i += 1) {
      rows = await engine.shareBalances({ kind: 'pot', code: 'e2epot12' })
      const sol = rows.find((row) => row.symbol === 'SOL')?.amount ?? 0
      if (Math.abs(sol - 0.005) < 1e-9) {
        console.log(`  pot now holds ${sol} SOL`)
        return
      }
      await sleep(3000)
    }
    throw new Error(`the pot total did not drop to 0.005 (${JSON.stringify(rows)})`)
  })

  await step('withdraw 0.004 SOL from the pot to a public address', async () => {
    const before = await balanceOf(plainRecipient)
    const res = await engine.withdrawFromShare({
      kind: 'pot',
      code: 'e2epot12',
      symbol: 'SOL',
      amount: 0.004,
      recipient: plainRecipient,
    })
    console.log(`  ${res.signature} route=${res.route} confirmed=${res.confirmed}`)
    check(res.confirmed, 'the withdrawal did not confirm')
    await sleep(2000)
    const after = await balanceOf(plainRecipient)
    check(after > before, `the recipient balance did not increase (${before} → ${after})`)
    console.log(`  recipient ${before} → ${after} SOL`)
  })

  await step('createShare gift and fund it from the private balance', async () => {
    gift = await engine.createShare({ kind: 'gift', code: 'e2egift1' })
    const res = await engine.send({ recipient: gift.owner, symbol: 'SOL', amount: 0.004 })
    check(res.confirmed, 'the gift funding did not confirm')
    check(res.route === 'private', `the gift fell back to a public withdrawal (route=${res.route})`)
    console.log(`  ${res.signature}`)
  })

  await step('claim the gift with the link key', async () => {
    let rows = []
    for (let i = 0; i < 12; i += 1) {
      rows = await engine.shareBalances({ kind: 'gift', claim: gift.claim })
      if (rows.find((row) => row.symbol === 'SOL')?.amount > 0) break
      await sleep(3000)
    }
    check(rows.find((row) => row.symbol === 'SOL')?.amount > 0, 'the gift never received its funds')
    const before = await balanceOf(plainRecipient)
    const res = await engine.withdrawFromShare({
      kind: 'gift',
      claim: gift.claim,
      symbol: 'SOL',
      amount: 0.003,
      recipient: plainRecipient,
    })
    console.log(`  ${res.signature} confirmed=${res.confirmed}`)
    check(res.confirmed, 'the claim did not confirm')
    await sleep(2000)
    const after = await balanceOf(plainRecipient)
    check(after > before, `the claimer balance did not increase (${before} → ${after})`)
    console.log(`  claimer ${before} → ${after} SOL`)
  })

}

main()
  .catch((err) => {
    console.error(`\n💥 died: ${err?.message || err}`)
    process.exitCode = 1
  })
  .finally(async () => {
    console.log('\n════════ E2E SUMMARY ════════')
    for (const [status, name] of results) console.log(`${status === 'PASS' ? '✅' : '❌'} ${name}`)
    await server.close()
  })
