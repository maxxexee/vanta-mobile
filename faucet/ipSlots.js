// Per-IP claim windows for the faucet.
//
// In memory, so they reset on restart and a fresh IP starts a fresh window.
// That is the abuse control in front of a service with no token, so the shape
// matters: a slot is taken before any RPC work, given back when the faucet
// itself could not serve the claim, and kept when the caller was refused at a
// cap. Refunding every failure would turn the window into a suggestion.

/**
 * @param {object} options
 * @param {number} options.max Claims allowed per window.
 * @param {number} options.windowMs Length of the window.
 * @returns {{ take: (ip: string, now?: number) => boolean, refund: (ip: string) => void }}
 */
export function createIpSlots({ max, windowMs }) {
  const windows = new Map()

  return {
    take(ip, now = Date.now()) {
      const hits = (windows.get(ip) || []).filter((at) => now - at < windowMs)
      if (hits.length >= max) return false
      hits.push(now)
      windows.set(ip, hits)
      return true
    },

    /**
     * Drop the newest slot for `ip`. Two claims from one IP that overlap in
     * flight can therefore refund each other's slot, which is the same count
     * as refunding their own: leniency by one, never a bypass.
     */
    refund(ip) {
      const hits = windows.get(ip)
      if (!hits?.length) return
      hits.pop()
      if (!hits.length) windows.delete(ip)
    },
  }
}
