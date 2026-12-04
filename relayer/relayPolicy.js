// In-memory sliding windows for /relay. They reset on restart and a fresh IP
// or key starts a fresh one, so they slow an actor. The durable cap is the
// on-chain balance floor in server.js.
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
