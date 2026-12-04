// Global spend window for the faucet. Entries are timestamps and amounts only:
// persisting addresses would rebuild the linkage the history tables dropped.
import { readFileSync, writeFileSync, renameSync } from 'node:fs'

export function createLedger({ path, budgetLamports, windowMs }) {
  let entries = []
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    if (Array.isArray(raw?.entries)) entries = raw.entries.filter(isEntry)
  } catch {
    // Missing or corrupt: start empty. The wallet balance is still the backstop.
  }

  function prune(at) {
    entries = entries.filter((entry) => at - entry.at < windowMs)
  }

  function spendInWindow(at) {
    prune(at)
    return entries.reduce((sum, entry) => sum + entry.lamports, 0)
  }

  function persist() {
    const tmp = `${path}.tmp`
    writeFileSync(tmp, JSON.stringify({ entries }))
    renameSync(tmp, path)
  }

  return {
    spendInWindow,
    take(lamports, at = Date.now()) {
      if (spendInWindow(at) + lamports > budgetLamports) return null
      const entry = { at, lamports }
      entries.push(entry)
      persist()
      return entry
    },
    refund(entry, at = Date.now()) {
      if (!entry) return
      prune(at)
      const index = entries.indexOf(entry)
      if (index !== -1) entries.splice(index, 1)
      persist()
    },
  }
}

function isEntry(entry) {
  return Number.isFinite(entry?.at) && Number.isFinite(entry?.lamports) && entry.lamports > 0
}
