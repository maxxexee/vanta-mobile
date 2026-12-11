// In-memory sliding windows for /relay. They reset on restart and a fresh IP
// or key starts a fresh one, so they slow an actor. The durable caps are the
// per-day budget in db.js and the on-chain balance floor in server.js.
export function createWindow({ max, windowMs }) {
  const hits = new Map()
  return function take(key, now = Date.now()) {
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs)
    if (recent.length >= max) return false
    recent.push(now)
    hits.set(key, recent)
    return true
  }
}

/**
 * True when the RPC-reported fee is a non-negative safe integer within the cap.
 *
 * A missing value, NaN and a negative number all fail: the caller refuses
 * rather than treating "could not price it" as free.
 */
export function feeWithinCap(feeLamports, capLamports) {
  return Number.isSafeInteger(feeLamports) && feeLamports >= 0 && feeLamports <= capLamports
}
