// What a submitted signature is, once the chain has had its say.
//
// /relay used to confirm against a blockhash fetched after the send. That
// window starts at send time, not at build time, so it outlives the
// transaction it is waiting for: a dropped send was still waited on for a
// full window, and the HTTP request stayed open for all of it. The response
// now leaves with the submission, and this module settles the receipt anchor
// in the background against a wall clock the relayer owns.
//
// Pure policy, so the deadline is testable without an RPC.

/** Wall-clock ceiling for one settle, polling included. */
export const SETTLE_BUDGET_MS = 30_000
/** Delay between status reads. */
export const SETTLE_POLL_MS = 1_000

/**
 * Anchor fields for a signature status.
 *
 * `submitted` is neither a confirmation nor a failure: the chain has not said
 * anything about this signature yet, and the row must not pretend it has.
 *
 * @param {{ err?: unknown, confirmationStatus?: string } | undefined} status
 * @returns {{ status: 'confirmed' | 'failed' | 'submitted', error: string | null }}
 */
export function anchorForStatus(status) {
  if (!status) return { status: 'submitted', error: null }
  if (status.err) return { status: 'failed', error: JSON.stringify(status.err) }
  if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') {
    return { status: 'confirmed', error: null }
  }
  return { status: 'submitted', error: null }
}

/**
 * Read a signature status until it settles or the budget runs out.
 *
 * @param {object} options
 * @param {() => Promise<{ err?: unknown, confirmationStatus?: string } | undefined>} options.readStatus
 *   Latest status for the signature. A throw ends the settle; the caller logs it.
 * @param {number} [options.budgetMs] Hard ceiling on the wait.
 * @param {number} [options.pollMs] Delay between reads.
 * @returns {Promise<{ status: 'confirmed' | 'failed' | 'submitted', error: string | null }>}
 */
export async function settleSignature({ readStatus, budgetMs = SETTLE_BUDGET_MS, pollMs = SETTLE_POLL_MS }) {
  const deadline = Date.now() + budgetMs
  for (;;) {
    const anchor = anchorForStatus(await readStatus())
    if (anchor.status !== 'submitted') return anchor
    if (Date.now() >= deadline) return anchor
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
