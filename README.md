# Vanta

Vanta is a devnet privacy wallet for Solana, built for phones. It is a
hand-written web app inside an Android web shell (`web/`), and the same build is
served as a PWA.

**It is beta software on devnet. It is not audited and should not hold real
funds.** The reports in [`audits/`](audits/) are a self-audit and a reply to an
external automated review — neither is a third-party audit.

## What it does

- **Shield** — deposit public SOL or tokens into a private balance.
- **Shadow** — send privately; the amount and the recipient are not derivable
  from chain data.
- **Ghost** — a public payout whose link to the sender is severed.
- **Public send** — an ordinary transfer, the fallback when the recipient has no
  published private address.
- **`.vanta` handles** — resolved through the relayer's registry. The relayer
  stores no amount and no counterparty: only a receipt anchor (signature, flow,
  actor, time, `verified_on_chain`).
- **Receipts** — every leg states what was hidden and what it exposed.
- **Backup / restore** — encrypted with scrypt + XChaCha20-Poly1305.

The relayer never holds user keys. History reads and writes are signed by the
identity that owns the row, not by a shared token.

## Known limitations

- **The shielded spend key lives in the web shell's `localStorage`.** It stays
  there because the in-app prover reads it; Seed Vault custody is the planned
  fix. A device compromise is a wallet compromise — the at-rest encryption on
  history and cached balances defends against a stray read or a partial dump, not
  against that.
- The relayer's shared token ships inside the client bundle. It is
  abuse-deterrence, not authentication; per-identity data is signature-gated
  instead.
- Devnet only: no real assets, and balances are test funds.

## Layout

| Path | What it is |
| --- | --- |
| `web/index.html` | the wallet shell — markup only; styles and scripts are separate assets |
| `web/app/wallet.css` | the wallet's theme tokens and component styles |
| `web/app/boot.js` | module boot: identity, sealed store, backup, engine, handles, history |
| `web/public/app/main.js` | the classic UI script whose globals the markup's inline handlers call |
| `web/onboarding.html` | first-run onboarding, import and backup restore |
| `web/core/` | framework-free modules: identity, wallet store, history, backup, names, sealed store |
| `web/app/engine.js` | the privacy engine (shield / send / sync) |
| `relayer/` | Express relayer: `/relay`, `/fund`, `/names/*`, `/tx/*` |
| `faucet/` | a separate devnet faucet with its own wallet |
| `android/` | the Android web shell (WebView, intent handling, MediaStore) |
| `landing/` | the landing page |
| `audits/` | the self-audit and the reply to the external review |
| `docs/` | architecture, economics and roadmap notes |

## Run it

```sh
pnpm install
cp .env.example .env.local   # fill in what you need; the file explains each key
pnpm dev                     # http://localhost:3100
```

The relayer and the faucet are separate processes:

```sh
pnpm relayer                 # http://localhost:3001
pnpm faucet                  # http://localhost:3003
```

The relayer's history endpoints need `DATABASE_URL` (Postgres, server-side only).
A production relayer refuses to start without `RELAYER_TOKEN`; the security model
behind that split is documented at the top of `relayer/server.js`.

## Checks

```sh
pnpm lint
pnpm test                    # node --test over the framework-free modules
pnpm build                   # the web app into dist/
pnpm build:android           # the web build copied into the APK assets
```

CI (`.github/workflows/ci.yml`) runs lint, the tests, the retired-UI guard and
the site build on every pull request and on `main`.

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
