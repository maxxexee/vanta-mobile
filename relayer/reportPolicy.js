// Whether a client-reported signature may be attributed to the reporting actor.
//
// Kept out of server.js so the missing-lookup case and the shield exception can
// be tested without an RPC or a database.

/**
 * @param {object} input
 * @param {string|null} input.flow
 * @param {{accounts: string[]}|null} input.onChain null when the RPC has not
 *   seen the signature yet
 * @param {string} input.actor
 * @param {string} input.poolProgram
 * @param {string} input.ringProgram empty when no custom ring is configured
 * @returns {{ok: true, shield: boolean} | {ok: false, error: string}}
 */
export function reportAllowed({ flow, onChain, actor, poolProgram, ringProgram }) {
  // A missing lookup is not a refusal. A private send is reported before the
  // RPC will answer for it, and a shield's owner is never a static account of
  // its own deposit.
  if (!onChain) return { ok: true, shield: false }

  const accounts = onChain.accounts ?? []
  const isShield =
    flow === 'shield' &&
    (accounts.includes(poolProgram) || (ringProgram !== '' && accounts.includes(ringProgram)))
  if (isShield || accounts.includes(actor)) return { ok: true, shield: isShield }

  return { ok: false, error: 'That transaction does not involve the reporting address' }
}
