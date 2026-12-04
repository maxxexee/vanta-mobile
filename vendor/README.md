# vendor/

Third-party artifacts committed so the repository is self-contained. Nothing here
is ours; each entry names its upstream, its license, and how to regenerate it.

## `heliuslabs-zolana-0.4.0-alpha.tgz`

The **`@heliuslabs/zolana`** SDK, dev-only. `scripts/ring-check.mjs` and the
older forensic scripts use its ring helpers, which `@heliuslabs/spr` does not
ship. The app itself runs on `@heliuslabs/spr`.

| | |
|---|---|
| Upstream | <https://github.com/helius-labs/zolana> |
| Version | `0.4.0-alpha` (tag `v0.4.0-alpha`) |
| License | Apache-2.0 (see `LICENSE.zolana.txt`) |
| sha256 | `6d091b2c15240139ca05343608637f068ac7e5e2cc939d8dcdd11bcc294c4c49` |
| Size | 416 KB |

`package.json` declares it as `file:vendor/heliuslabs-zolana-0.4.0-alpha.tgz`,
so `pnpm install` links it and the scripts resolve. It asks for Node 24, which
is why CI runs 24.

Regenerate with:

```bash
COPYFILE_DISABLE=1 npm pack @heliuslabs/zolana@0.4.0-alpha --pack-destination ./vendor
```

## `ring/custom-ring-program-v0.4.0-alpha.so`

The **custom ring program** deployed at `8aMW8MPHBn4oGsss2NuB4QNvFx6iBSB8RHHkMAHrZduU`
on devnet. It is upstream's release artifact, not a local build: the ring circuits,
prover and CLI are Helius's, and rebuilding the program would only make the
binary differ from the audited one.

| | |
|---|---|
| Upstream | <https://github.com/helius-labs/zolana> |
| Release | `v0.4.0-alpha` |
| Asset | `custom-ring-program-v0.4.0-alpha.so` |
| Size | 429,304 bytes |
| sha256 | `46a890a2b001a92baf269f161a7819e02e6de89d5dd0df873799615ffaa78c6e` |
| License | Apache-2.0 (same upstream, see `LICENSE.zolana.txt`) |

Why it is committed: `scripts/ring-check.mjs` verifies the **deployed** program
against these exact bytes (`verifyRingProgram` checks the loader's deployed hash),
so the check needs the artifact beside the code that trusts it. The operator
config for the deployed ring is in `rings/vanta-v2/ring.toml`; its keypairs are
not in git.

### Regenerating

The release publishes no `SHA256SUMS` for this asset, so the digest above is the
one this repository measured from the downloaded release asset. If upstream
republishes the tag, re-download and compare before replacing:

```bash
curl -L -o vendor/ring/custom-ring-program-v0.4.0-alpha.so \
  https://github.com/helius-labs/zolana/releases/download/v0.4.0-alpha/custom-ring-program-v0.4.0-alpha.so
shasum -a 256 vendor/ring/custom-ring-program-v0.4.0-alpha.so
```

A changed digest is not automatically a bad build, but it is a different program:
publish a new ring program id and re-run `scripts/ring-check.mjs` rather than
upgrading an existing ring in place without saying so.
