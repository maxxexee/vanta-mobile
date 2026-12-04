import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRelayMessage, invokedPrograms, scanV1Message } from './wire.js'

const POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW'
const SYSTEM = '11111111111111111111111111111111'
const REGISTRY = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ'
const RELAYER = 'relayer'
const ATTACKER = 'attacker'
const OTHER = 'other'

const key = (byte) => new Uint8Array(32).fill(byte)
const c16 = (n) => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7])

function message({ keys, programs, lookups = [] }) {
  const bytes = [0x81, 1, 0, 1]
  bytes.push(...c16(keys.length))
  for (const k of keys) bytes.push(...k)
  bytes.push(...new Uint8Array(32))
  bytes.push(...c16(programs.length))
  for (const entry of programs) {
    const { program, accounts } = typeof entry === 'number' ? { program: entry, accounts: [0] } : entry
    bytes.push(program, ...c16(accounts.length), ...accounts, ...c16(0))
  }
  bytes.push(...c16(lookups.length))
  for (const lookup of lookups) {
    bytes.push(...lookup.table)
    bytes.push(...c16(lookup.writable.length), ...lookup.writable)
    bytes.push(...c16(lookup.readonly.length), ...lookup.readonly)
  }
  return Uint8Array.from(bytes)
}

test('reads the program index of every instruction', () => {
  const scan = scanV1Message(message({ keys: [key(1), key(2)], programs: [1, 0] }))
  assert.deepEqual(scan.programIndexes, [1, 0])
  assert.deepEqual(scan.lookups, [])
})

test('an address in the account list is not an invoked program', () => {
  const scan = scanV1Message(message({ keys: [key(1), key(2), key(3)], programs: [2] }))
  const invoked = invokedPrograms(scan, [SYSTEM, POOL, 'other-program'], [])
  assert.deepEqual(invoked, ['other-program'])
  assert.equal(invoked.includes(POOL), false)
})

test('lookup-loaded keys extend the account list for program indexes', () => {
  const table = new Uint8Array(32).fill(9)
  const scan = scanV1Message(
    message({ keys: [key(1)], programs: [1], lookups: [{ table, writable: [3], readonly: [] }] }),
  )
  const invoked = invokedPrograms(scan, [SYSTEM], ['loaded-program'])
  assert.deepEqual(invoked, ['loaded-program'])
})

test('a program index outside the account list throws', () => {
  const scan = scanV1Message(message({ keys: [key(1)], programs: [7] }))
  assert.throws(() => invokedPrograms(scan, [SYSTEM], []), /outside/)
})

const allowed = new Set([SYSTEM, POOL, REGISTRY])
const vanta = new Set([POOL, REGISTRY])

const check = (scan, staticAddresses, loadedAddresses = []) =>
  checkRelayMessage({
    scan,
    staticAddresses,
    loadedAddresses,
    relayerAddress: RELAYER,
    allowedPrograms: allowed,
    vantaPrograms: vanta,
    payerPrograms: new Set([REGISTRY]),
  })

test('refuses a transfer that names the relayer as an instruction account', () => {
  const scan = scanV1Message(
    message({
      keys: [key(1), key(2), key(3), key(4)],
      programs: [
        { program: 2, accounts: [0, 1] },
        { program: 3, accounts: [] },
      ],
    }),
  )
  const result = check(scan, [RELAYER, ATTACKER, SYSTEM, POOL])
  assert.equal(result.ok, false)
  assert.match(result.error, /registry rent/)
})

test('allows the registry to name the relayer as its rent payer', () => {
  const scan = scanV1Message(
    message({
      keys: [key(1), key(2), key(3)],
      programs: [
        { program: 1, accounts: [0] },
        { program: 2, accounts: [] },
      ],
    }),
  )
  const result = check(scan, [RELAYER, REGISTRY, POOL])
  assert.deepEqual(result, { ok: true, programs: [REGISTRY, POOL] })
})

test('refuses a message whose fee payer is not the relayer', () => {
  const scan = scanV1Message(message({ keys: [key(1), key(2)], programs: [1] }))
  const result = check(scan, [ATTACKER, POOL])
  assert.equal(result.ok, false)
  assert.match(result.error, /fee payer/)
})

test('refuses a program the relayer does not sponsor', () => {
  const scan = scanV1Message(
    message({ keys: [key(1), key(2), key(3)], programs: [{ program: 1, accounts: [] }, { program: 2, accounts: [] }] }),
  )
  const result = check(scan, [RELAYER, OTHER, POOL])
  assert.equal(result.ok, false)
  assert.match(result.error, /does not sponsor/)
})

test('refuses an account index outside the key list', () => {
  const scan = scanV1Message(message({ keys: [key(1), key(2)], programs: [{ program: 1, accounts: [9] }] }))
  const result = check(scan, [RELAYER, POOL])
  assert.equal(result.ok, false)
  assert.match(result.error, /outside/)
})

test('allows a sponsored transaction with the relayer as fee payer only', () => {
  const scan = scanV1Message(message({ keys: [key(1), key(2)], programs: [{ program: 1, accounts: [] }] }))
  const result = check(scan, [RELAYER, POOL])
  assert.deepEqual(result, { ok: true, programs: [POOL] })
})
