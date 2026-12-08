# Vanta

**A Solana wallet with a private balance.**

Vanta keeps two balances side by side: the public one every Solana wallet has,
and a shielded one inside a privacy pool. You decide what moves between them.
Money you spend from the private side does not leave a public receipt.

It is one hand-written web app, shipped as an Android app and as a PWA. Not a
native shell wrapped around a different product.

**Status: devnet beta.** It has not been audited, and it should not hold real
funds. Vanta is built in the open for Colosseum Eternal. There is no token and no
mainnet claim.

<p align="center">
  <img src="docs/screenshots/portfolio.png" width="330" alt="Vanta portfolio showing a private balance and an incoming public deposit waiting to be swept">
</p>

<p align="center"><sub>0.03 SOL in the private balance, 0.15 SOL that arrived publicly and is waiting to be swept. Devnet.</sub></p>

## The problem

A public chain is a perfect receipt and a poor wallet. Pay rent, split a bill,
send a birthday gift, and the amount, the sender, the recipient and the time are
published, permanently, to anyone who knows where to look. Cheap blocks made
everyday payments possible; they also made every one of them readable.

The usual answers are unsatisfying. A custodial app asks you to trust its
database. A mixer promises more than cryptography can deliver. Vanta takes the
narrower position: put the boundary where the cryptography holds, and say plainly
where it does not.

Deposits are public. Withdrawals are public. What happens inside the pool is not.

## What it does today

### The first minute

A wallet is a seed and a name, generated on the phone. No account, no email, no
server approval. One backup restores both the public wallet and the shielded key.

<p align="center">
  <img src="docs/screenshots/onboarding.png" width="300" alt="Vanta onboarding with the eclipse mascot and a Get Started button">
</p>

### A private balance

**Shield** moves SOL or dUSDC from the public balance into the pool. The deposit
names your wallet, the amount and the pool: that part is public on purpose.

Money that arrives at your public address shows up as an **Incoming** pill. Tap
**Sweep** and it moves into the private balance. **Auto-sweep** in Settings does
it on open, without the tap.

### Sending

There are two routes, and the sheet says which one you are on:

- **To a `.vanta` name or a registered shielded address:** a private transfer
  inside the pool. The amount is hidden. This is not anonymity, and
  [`docs/ring-v2.md`](docs/ring-v2.md) is explicit about what still leaks.
- **To a raw Solana address:** the money leaves the pool, and the sheet says
  **Public withdrawal** before you slide.

The relayer pays network fees, so a private send does not require the user to
hold SOL. With the optional custom ring enabled, the relayer also pays for ring
spends; with it unset, the default pool path runs unchanged.

<p align="center">
  <img src="docs/screenshots/send.png" width="265" alt="Send sheet resolving nightjar.vanta with a private balance and a slide to send control">
  <img src="docs/screenshots/sending.png" width="265" alt="Private send confirmation with a violet eclipse and the text Route is private">
</p>

<p align="center"><sub>Left: the recipient resolves to a shielded identity. Right: a real 0.01 SOL private send, mid-flight.</sub></p>

### Pots

A pot is one link that a group adds to. It has its own shielded identity, derived
from your seed and a short code, so contributions pile up without anyone
publishing a wallet address. Guests pay from their private balance. The host
sees the total; guests never do.

The link also opens for people who do not have Vanta yet. They see the pot and
the ask first, then a **Get Vanta** button that returns them to the same pot after
onboarding.

| Host view | Guest view, no wallet |
| --- | --- |
| <img src="docs/screenshots/pot-host.png" width="270" alt="Pot detail showing a total, a goal and a share link"> | <img src="docs/screenshots/pot-guest.png" width="270" alt="Guest pot page with one tap amounts, a Create a wallet to chip in button and a privacy explanation"> |

### Gift links

A gift moves the amount onto a fresh shielded identity first, then the link
carries its claim key. Whoever opens it can claim to their own wallet. The link
is the money: forward it carefully, and do not drop it in a group chat you would
not hand cash to.

<p align="center">
  <img src="docs/screenshots/gift-link.png" width="290" alt="Gift claim page showing 0.02 SOL and a Create a wallet to claim button">
</p>

### Names, history and the small things

A claimed `.vanta` handle replaces the 44-character address in the wallet
selector and resolves on send. History lives on the device with a signature per
row. Backup key and restore, resync, light and dark, sound, haptics, and twelve
ghost avatars that have no business being this charming.

<p align="center">
  <img src="docs/screenshots/avatar.png" width="290" alt="Profile picture sheet with twelve Vanta Ghost avatars and backdrop colors">
</p>

## How it works

- **A shielded pool, not a new chain.** Deposits and spends go through Helius's
  Zolana / Privacy Rings SDK. Vanta does not run a mixer and never holds user
  funds.
- **One seed, two keys.** The public wallet and the shielded key come from the
  same seed, and one backup restores both.
- **Pots and gifts are identities, not contracts.** Each one is a shielded key
  derived from the seed, a kind and a short code. No token, no new program, no
  per-pot deployment.
- **A relayer with a narrow job.** It sponsors network fees and stores names and
  history anchors. The faucet is a separate process with its own wallet and caps,
  so draining one cannot touch the other.
- **An optional custom ring.** [`docs/ring-v2.md`](docs/ring-v2.md) covers the
  deployed devnet ring, the relayer-paid spend path, and the auditor key that
  comes with it.
- **Names and history anchors.** A small Postgres database behind the relayer,
  server side only, never in the client bundle.

## What this does not claim

- **Not anonymous.** Shield and withdrawal are public. A private send hides the
  amount; it does not make you invisible.
- **Not audited.** [`audits/`](audits/) records the open dependency advisories.
  There is no report for this app.
- **Not mainnet.** Devnet only. The balances are test funds.
- **Not charging yet.** The 0.25% fee on private sends is implemented and
  switched off in this build because no treasury is configured. No screen
  advertises a cut that is not collected.

## Known limitations

- **The shielded spend key lives in the web shell's `localStorage`.** It stays
  there because the in-app prover reads it; Seed Vault custody is the planned
  fix. A device compromise is a wallet compromise. The at-rest encryption on
  history and cached balances defends against a stray read or a partial dump, not
  against that.
- **The wallet's own Ed25519 `secretKey` is plaintext in `localStorage`.** It sits
  in `vanta-wallet-session`, and nothing encrypts it. A wallet connected through
  MWA keeps only a public key on the device; the fallback session wallet is the
  one that has to store a key.
- **The relayer is in the liveness path.** It sponsors fees and carries names and
  history. If it is down, the private sends that depend on it do not land.
- **The custom ring has an auditor.** Every custom ring does. `docs/ring-v2.md`
  states the trade instead of hiding it.
- **The relayer's program allowlist fails open on messages it cannot decode.**
  The size cap, fee payer check and token check still run; the "only these
  programs" check does not. `docs/ring-v2.md` has the detail and why it was left
  for its own change.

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
server-side only), and a production relayer refuses to start without a keypair.
The security model behind each endpoint is documented at the top of
`relayer/server.js`.

## Layout

| Path | What it is |
| --- | --- |
| `web/index.html` | the wallet shell, markup only; styles and scripts are separate assets |
| `web/app/wallet.css` | the wallet's theme tokens and component styles |
| `web/app/boot.js` | module boot: identity, sealed store, backup, engine, handles, history |
| `web/public/app/main.js` | the classic UI script whose globals the markup's inline handlers call |
| `web/onboarding.html` | first-run onboarding, import and backup restore |
| `web/core/` | framework-free modules: identity, wallet store, history, backup, names, sealed store, share keys |
| `web/app/engine.js` | the privacy engine: Shield, send, sync, pots and gifts |
| `relayer/` | Express relayer: fees, names and history anchors |
| `faucet/` | a separate devnet faucet with its own wallet |
| `android/` | the Android web shell (WebView, intent handling, file saving) |
| `audits/` | no audit of this app; the open dependency advisories that still apply |
| `docs/` | the custom ring notes |
| `docs/screenshots/` | the frames in this README |

The marketing site and its deployment live in their own repository. Nothing here
publishes a site: the app ships as the APK and as `dist/` for the web shell.

## Checks

```sh
pnpm lint
pnpm test                    # node --test over the framework-free modules
pnpm build                   # the web app into dist/
pnpm build:android           # the web build copied into the APK assets
```

CI (`.github/workflows/ci.yml`) runs lint, the tests, the retired-UI guard and
the site build on every pull request and on `main`.

## Reading

- [`docs/ring-v2.md`](docs/ring-v2.md): the custom ring, its verified devnet
  transactions, and the trade it ships with.
- [`audits/README.md`](audits/README.md): the dependency advisories, written down
  rather than ignored.
- [`NOTICE`](NOTICE): third-party attribution, including the one LGPL component
  that reaches the APK and why it is there.

## License

Apache-2.0. See [`LICENSE`](LICENSE).
