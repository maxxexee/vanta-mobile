# Audits

**No audit of this app exists.** The wallet in `web/` has never been reviewed by
us or by anyone else.

The two reports that used to live here (2026-09-27 and 2026-10-02) described the
retired React UI that lived in `src/`, not this app. They listed Ghost, Shadow
and receipt behaviours this shell does not have, so keeping them here made this
directory lie about the current build. They are removed from the tree and remain
in git history before the commit that removed them.

## Still outstanding from those reviews

These were real against shared dependencies, and they are still true:

- `bigint-buffer` 1.1.5 (GHSA-3gc7-fjrx-p6mg) reaches the client bundle
  through `@solana/web3.js`, and no patched release exists. Disclosed, not fixed.
- `uuid` 8.3.2 (GHSA-w5hq-g745-h8pq) reaches the bundle through
  `@solana/web3.js` → `rpc-websockets` → `jayson`. The bundle contains no v3,
  v5 or v6 code, which is where the advisory applies.
- `stream-json` 1.9.1 (GHSA-528h-pc64-c93x) is in the relayer only.
- `@solana/web3.js` v1 is still what the client uses; moving to
  `@solana/kit` is a migration, not a patch.
- The relayer and faucet Docker base images are pinned to tags, not digests.

## What this app's own limitation is

The one limitation this app has is written down in the root README: the shielded
spend key lives in the web shell's `localStorage`, because the in-app prover
reads it. It is not an audit finding, and no report here claims otherwise.

## Deferred hardening

- **Content-Security-Policy.** A policy worth having needs `script-src 'self'`,
  which means removing the inline handlers and the inline boot scripts first. A
  policy added now would need `'unsafe-inline'` and would not stop the injection
  class it is supposed to stop. Revisit with that refactor.
