import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLedger } from './ledger.js'

const ledgerPath = () => join(mkdtempSync(join(tmpdir(), 'vanta-faucet-')), 'ledger.json')

test('caps the budget inside the window', () => {
  const ledger = createLedger({ path: ledgerPath(), budgetLamports: 100, windowMs: 1000 })
  assert.ok(ledger.take(60, 0))
  assert.equal(ledger.take(60, 10), null)
  assert.equal(ledger.spendInWindow(10), 60)
})

test('rolls the window over', () => {
  const ledger = createLedger({ path: ledgerPath(), budgetLamports: 100, windowMs: 1000 })
  assert.ok(ledger.take(100, 0))
  assert.equal(ledger.take(1, 999), null)
  assert.ok(ledger.take(100, 1000))
})

test('survives a reload', () => {
  const path = ledgerPath()
  const first = createLedger({ path, budgetLamports: 100, windowMs: 1000 })
  assert.ok(first.take(100, 0))
  const second = createLedger({ path, budgetLamports: 100, windowMs: 900 })
  assert.equal(second.take(1, 100), null)
})

test('refund releases the entry', () => {
  const ledger = createLedger({ path: ledgerPath(), budgetLamports: 100, windowMs: 1000 })
  const entry = ledger.take(100, 0)
  ledger.refund(entry, 0)
  assert.equal(ledger.spendInWindow(0), 0)
  assert.ok(ledger.take(100, 0))
})
