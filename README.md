# Vanta

Vanta is a devnet wallet for Solana that keeps a private balance alongside the
public one. It runs as a hand-written web app inside an Android web shell
(`web/`), and the same build is served as a PWA.

**It is beta software on devnet. It has not been audited, and it should not hold
real funds.** [`audits/`](audits/) is where the open dependency advisories are
written down; there is no report for this app.

## What the app does today

- **Portfolio** — per-token balances and their USD value, public and private.
- **Shield** — move SOL or dUSDC from the public balance into the private
  balance. A Shield is public by design: the wallet, the amount and the pool
  address are on chain.
- **Send** — pays from the private balance when the recipient has a published
  private address, and falls back to a public transfer when they do not. The
  amount is hidden on the private path; the recipient is not.
- **Receive** — the address as a QR. A claimed `.vanta` handle is shown instead
  of the raw address in the wallet selector.
- **Incoming sweep** — money that arrives at the public address shows as a
  "Sweep" pill, and the app moves it into the private balance. The
  *Auto-sweep* switch in Settings does it on open without the tap.
- **Pots** — a shared amount with its own derived shielded address. Guests pay
  the pot from their private balance; the host, and only the host, can read the
  total and move it into their own private balance.
- **Gifts** — the amount moves onto a fresh identity first, and the link carries
  its claim key; whoever opens the link withdraws to their own wallet.
- **History** — the on-device transaction list, with a signature per row.
- **Backup Key / restore**, **Resync balance**, and Settings: theme,
  biometric sign-in, sound effects, notifications, auto-sweep.
- **Swap, Stake and Liquidity** are on the nav bar but every page is covered by
  a "Coming soon" overlay. They do not move funds.

No amount, recipient or mode name is invented here: the private/public split is
what `web/app/engine.js` implements, and the sweep, pots and gift copy is the
text rendered in `web/index.html`.

## Known limitations

- **The shielded spend key lives in the web shell's `localStorage`.** It stays
  there because the in-app prover reads it; Seed Vault custody is the planned
  fix. A device compromise is a wallet compromise. The at-rest encryption on
  history and cached balances defends against a stray read or a partial dump,
  not against that.
- **The wallet's own Ed25519 `secretKey` is plaintext in `localStorage`.** It
  sits in `vanta-wallet-session`, which `vanta-wallet` mirrors while that wallet
  is the active one, and nothing encrypts it. The at-rest encryption named
  above covers history and cached balances, not this key. A wallet connected
  through MWA keeps only a public key on the device; the fallback session
  wallet is the one that has to store a key, and deleting it is the long-term
  fix.
- The relayer ships no shared secret: it is a capped fee sponsor and never
  moves its own money; the faucet is a separate service with its own caps.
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
| `web/app/engine.js` | the privacy engine (Shield, send, sync) |
| `relayer/` | Express relayer: fees, names and history anchors |
| `faucet/` | a separate devnet faucet with its own wallet |
| `android/` | the Android web shell (WebView, intent handling, file saving) |
| `audits/` | no audit of this app; the open dependency advisories that still apply |
| `docs/` | ring notes and economics notes |

The marketing site and its deployment live in their own repository. Nothing
here publishes a site: the app ships as the APK and as `dist/` for the web shell.

## Run it

```sh
pnpm install
cp .env.example .env.local   # fill in what you need; the file explains each key
pnpm dev                     # http://localhost:3100
```

Node 24 or newer. CI runs 24.

The relayer and the faucet are separate processes:

```sh
pnpm relayer                 # http://localhost:3001
pnpm faucet                  # http://localhost:3003
```

The relayer's name and history endpoints need `DATABASE_URL` (Postgres,
server-side only), and a production relayer refuses to start without a
keypair. The security model behind each endpoint is documented at the top
of `relayer/server.js`.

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
