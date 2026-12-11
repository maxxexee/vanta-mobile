# Vanta relayer

Fee/rent sponsor for Zolana transactions.

> **Why the app needs this at all:** the SDK requires `feePayer == shielded owner`
> on the default ring, so the relayer cannot pay for a private send or a public
> withdrawal there. What it *does* pay is registration rent and the shielded
> deposit's fee. Full scope table in `internal/HANDOFF.md` §2.4.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/healthz` | public | Liveness. Does **not** call the RPC. |
| GET | `/status` | public | Address, balance, database health, relay limits. |
| GET | `/address` | public | Relayer pubkey. |
| POST | `/relay` | fee payer + allowlist | Fill the relayer's signer slot and submit a v1 tx. |
| GET | `/tx/:address` | identity proof | Transaction history for one address. |
| POST | `/tx/report` | identity proof | Report a tx the relayer never saw (a send or a withdrawal). |
| GET | `/names/:name` | public | Resolve `ai.vanta` → owner address. |
| GET | `/names/available/:name` | public | Availability + validation reason. |
| GET | `/names/owned/:address` | public | Handles owned by an address. |
| POST | `/names/claim` | Ed25519 proof | Register a handle. |

## Postgres (Neon)

`DATABASE_URL` turns on two features; without it the relayer still runs and just
skips them.

1. **Transaction history.** The relayer is the authoritative observer of every
tx it sponsors, so it writes the row itself rather than trusting the client.
   **Coverage caveat:** private sends and public withdrawals never touch the
   relayer (the SDK requires `feePayer == shielded owner`, so X pays its own
   fees). Those arrive via `POST /tx/report` and are stored as client-reported
   until the on-chain lookup confirms them — that's what `verified_on_chain`
   records.
2. **The `.vanta` name registry.** A handle resolves to a Vanta shielded
   identity. It is an app-level registry, not on-chain: SNS owns `.sol` and there
   is no `.vanta` TLD. It is a lookup convenience and must never be marketed as a
   privacy feature.

Schema is in `schema.sql`, applied idempotently on boot.

### ⚠ `maxSupportedTransactionVersion` must be 1

Zolana compiles every builder to a **v1** transaction. The conventional
`maxSupportedTransactionVersion: 0` makes the RPC refuse to decode them:

```
failed to get transaction: Transaction version (1) is not supported by the requesting client
```

That error is indistinguishable from "signature not found", so with `0` every
Zolana transaction silently reads as unverified forever. Verified live on devnet:
with `1`, a real Shield returns 5 static account keys and the correct fee payer.
This is the RPC-client twin of the v1 wallet-signing trap in `HANDOFF.md` §4.1.

### Testing

Root tests cover the backup crypto and the v1 message parser:

```bash
pnpm test
```

```bash
RELAYER_PORT=3999 node relayer/server.js &
node relayer/test-db.mjs
```

Covers schema bootstrap, name validation (including 2-char handles like `ai`),
the Ed25519 claim proof (forged vs valid), reserved names, one-name-per-identity,
on-chain verification of a real devnet signature. It prints the
SQL to clean up after itself.

## Security posture

`/relay` has no auth. It is a capped fee sponsor: a per-message fee cap, a
per-day spend budget in Postgres, a balance floor it will not spend past, a
pause switch, and per-IP/per-wallet windows. The floor is on chain and the
budget is in Postgres, so both survive restarts and coordinate across instances.

Layered on top:

- **Fee cap** (`/relay`) — the RPC's `getFeeForMessage` price must be at or
  below `RELAYER_MAX_FEE_LAMPORTS` (default 0.001 SOL). A fee the RPC cannot
  price is refused.
- **Daily budget** — each sponsored fee is reserved against
  `RELAYER_DAY_BUDGET_LAMPORTS` (default 0.05 SOL) in one atomic row per UTC
  day. When `DATABASE_URL` is unset or the database is down, the reservation is
  skipped and the balance floor remains.
- **Pause** — `RELAYER_PAUSED=1` or a file at `RELAYER_PAUSE_FILE` refuses
  `/relay` with 503. `touch` the file to pause and remove it to resume, without
  a redeploy.
- **Program allowlist** (`/relay`) — the program id of every instruction is
  decoded and the tx is refused unless a Vanta program is actually invoked. V1
  messages have no address-table lookups. An unreadable message is refused.
- **Fee-payer check** — the relayer must be slot 0; it will not co-sign a tx it
  isn't paying for.
- **Body cap** — 256 kB JSON, and a 1400-byte message ceiling (4096 bytes when
  `RELAYER_RING_PROGRAM` is set).

**Stated limitations**:

1. The in-memory windows reset on restart, and a fresh IP or wallet starts a
   fresh one. They slow an actor; the daily budget and balance floor are what
   bound total spend.
2. The balance floor bounds total spend at whatever the wallet holds above the
   floor. Keep only the float it needs.
3. The daily budget is best-effort while the database is unavailable; the
   balance floor still holds.
4. Set `RELAYER_ENFORCE_PROGRAMS=0` to disable the allowlist if it misbehaves.

## Local run

The relayer shares the root install, so run it from the repository root:

```bash
pnpm install
pnpm relayer
```

`node relayer/server.js` is equivalent. Running `npm install` inside `relayer/` is no longer needed and can hide a dependency that is missing from the root manifest.

## Deploy (Northflank)

The live service is Northflank, at `https://p01--vanta-mobile--9ymc8tqmdxvj.code.run`.
The old `relayer/fly.toml` is gone: it was a superseded target, and reading it
was enough to get the proxy setup wrong.

Fill `.env.local` with `DATABASE_URL` and `VITE_HELIUS_API_KEY`, then build the
service environment:

```bash
node scripts/nf-build-env.mjs
```

That writes `/tmp/nf-patch.json` (mode 600) with the `runtimeEnvironment` the
service runs with: keypair, token, database URL, RPC URL, and
`RELAYER_TRUST_PROXY=1`. Use it as the environment for the Northflank service,
then deploy the image with `relayer/` as the build context on port 3001.

`RELAYER_TRUST_PROXY=1` is not optional there. Northflank terminates the request
at its own proxy, so with zero trusted hops every caller looks like that proxy
and they all share one rate-limit bucket.

The script also writes `VITE_RELAYER_URL` and `VITE_FAUCET_URL` into
`.env.local` for the APK build:

```bash
npm run build:android && cd android && ./gradlew :app:assembleRelease
```

**The old keypair is retired.** `relayer/relayer-keypair.json` was tracked before
the history cleanup and must be treated as public. Copies from before the scrub
still hold the secret. The server refuses to start on it
(`FhV7cyfVAC8gyQqSRYiw5oKdC95GVw83ukvxhhu7uRk7`), so the live service has to be
rotated before its next deploy. Generate a fresh keypair, fund it, set it as a
secret, redeploy, then sweep the old balance:

```bash
node -e "const{Keypair}=require('@solana/web3.js');const k=Keypair.generate();console.log(JSON.stringify(Array.from(k.secretKey)))"
```

`RELAYER_KEYPAIR` accepts either a JSON array or a base58 string.

## Verify a deployment

```bash
curl -s https://p01--vanta-mobile--9ymc8tqmdxvj.code.run/healthz          # {"ok":true}
curl -s https://p01--vanta-mobile--9ymc8tqmdxvj.code.run/status           # address + balance
```
