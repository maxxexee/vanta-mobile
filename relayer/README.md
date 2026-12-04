# Vanta relayer

Fee/rent sponsor for Zolana transactions, plus the `/fund` gas float that keeps a
fresh privacy identity X able to pay for its own spends.

> **Why the app needs this at all:** the SDK requires `feePayer == shielded owner`
> for spends, so the relayer cannot pay for a Shadow or Ghost. What it *does* pay
> is registration rent, the Shield deposit's fee, and a small SOL float so X can
> act as its own fee payer. Full scope table in `HANDOFF.md` §2.4.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/healthz` | public | Liveness. Does **not** call the RPC. |
| GET | `/status` | public | Address, balance, database health. |
| GET | `/address` | public | Relayer pubkey. |
| POST | `/relay` | token | Fill the relayer's signer slot and submit a v1 tx. |
| POST | `/fund` | token | Send SOL from the relayer to an address (small identity float). |
| GET | `/tx/:address` | identity proof | Transaction history for one address. |
| POST | `/tx/report` | identity proof | Report a tx the relayer never saw (Shadow/Ghost/send). |
| GET | `/names/:name` | public | Resolve `ai.vanta` → owner address. |
| GET | `/names/available/:name` | public | Availability + validation reason. |
| GET | `/names/owned/:address` | public | Handles owned by an address. |
| POST | `/names/claim` | token | Register a handle. Requires an Ed25519 proof. |

## Postgres (Neon)

`DATABASE_URL` turns on two features; without it the relayer still runs and just
skips them.

1. **Transaction history.** The relayer is the authoritative observer of every
tx it sponsors, so it writes the row itself rather than trusting the client.
   **Coverage caveat:** Shadow and Ghost spends never touch the relayer (the SDK
   requires `feePayer == shielded owner`, so X pays its own fees). Those arrive
   via `POST /tx/report` and are stored as client-reported until the on-chain
   lookup confirms them — that's what `verified_on_chain` records.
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
RELAYER_PORT=3999 RELAYER_TOKEN=testtoken node relayer/server.js &
TEST_TOKEN=testtoken node relayer/test-db.mjs
```

Covers schema bootstrap, name validation (including 2-char handles like `ai`),
the Ed25519 claim proof (forged vs valid), reserved names, one-name-per-identity,
on-chain verification of a real devnet signature, and token gating. It prints the
SQL to clean up after itself.

## Security posture

`/relay` and `/fund` are gated by `RELAYER_TOKEN` and the process **refuses to
start in production without it**. Without the token, `/fund` is an open faucet
that will drain the relayer.

Layered on top:

- **`/fund` caps** — per-request ceiling (`RELAYER_MAX_FUND_SOL`), a per-IP
  sliding window (`RELAYER_FUND_MAX_PER_WINDOW`, `RELAYER_FUND_LAMPORTS_PER_WINDOW`),
  and a global budget.
- **Program allowlist** (`/relay`) — the program id of every instruction is
  decoded and the tx is refused unless a Vanta program is actually invoked.
  Address-table lookups are resolved when the message has them. Verified
  addresses only; see `RELAYER_ALLOWED_PROGRAMS`.
- **`/relay` cap** — a per-IP sliding window
  (`RELAYER_RELAY_MAX_PER_WINDOW`, default 30 per minute), so a leaked token
  cannot spend fees without limit.
- **Fee-payer check** — the relayer must be slot 0; it will not co-sign a tx it
  isn't paying for.
- **Body cap** — 256 kB JSON, and a 1400-byte message ceiling.

**Stated limitations** (don't mistake this for hardened infrastructure):

1. The token ships inside the client bundle. It deters scanners and casual abuse,
   not a determined attacker. Real auth needs a per-user session the client
   can't forge.
2. Rate limits are in-memory and per-process. Run **one** machine.
3. If the v1 message parser throws, `/relay` logs and allows, because a parser
   bug would otherwise brick the demo. A crafted malformed message therefore
   bypasses the allowlist. Disable the check entirely with
   `RELAYER_ENFORCE_PROGRAMS=0` if it ever misbehaves under time pressure.

## Local run

```bash
cd relayer
npm install            # or rely on the root node_modules — resolution walks up
node server.js
```

No `RELAYER_TOKEN` locally: the server prints a loud warning and leaves the
endpoints open so `npm run dev` works with zero setup.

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

The script also writes `VITE_RELAYER_URL`, `VITE_RELAYER_TOKEN` and
`VITE_FAUCET_URL` into `.env.local` for the APK build:

```bash
npm run build:android && cd android && ./gradlew :app:assembleRelease
```

**Rotate the committed keypair before deploying.** `relayer/relayer-keypair.json`
has been in git history; generate a fresh one, fund it, and set it as a secret:

```bash
node -e "const{Keypair}=require('@solana/web3.js');const k=Keypair.generate();console.log(JSON.stringify(Array.from(k.secretKey)))"
```

`RELAYER_KEYPAIR` accepts either a JSON array or a base58 string.

## Verify a deployment

```bash
curl -s https://p01--vanta-mobile--9ymc8tqmdxvj.code.run/healthz          # {"ok":true}
curl -s https://p01--vanta-mobile--9ymc8tqmdxvj.code.run/status           # address + balance

# must be 401. If this returns a signature, /fund is open to the internet
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'Content-Type: application/json' \
  -d '{"address":"11111111111111111111111111111111","amount":0.01}' \
  https://p01--vanta-mobile--9ymc8tqmdxvj.code.run/fund
```
