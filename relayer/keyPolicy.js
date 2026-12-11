// Relayer keys that must never sign again.
//
// `relayer/relayer-keypair.json` was tracked before the history cleanup. A
// removed file still exists in every clone made before the scrub, so its key is
// public. The deployed service was started on it, and `GET /status` still names
// the address below. Fail closed here so a deploy that skipped rotation stops at
// startup instead of signing with a known secret.

const RETIRED_RELAYER_KEYS = new Set(['FhV7cyfVAC8gyQqSRYiw5oKdC95GVw83ukvxhhu7uRk7'])

/**
 * @param {string} publicKey base58 relayer address
 * @throws when the key is retired, with the rotation steps in the message
 */
export function assertRelayerKeyUsable(publicKey) {
  const address = String(publicKey)
  if (!RETIRED_RELAYER_KEYS.has(address)) return
  throw new Error(
    `The relayer key ${address} was exposed in git history and is retired. ` +
      'Generate a new keypair, fund it, set RELAYER_KEYPAIR, then sweep the old balance.',
  )
}
