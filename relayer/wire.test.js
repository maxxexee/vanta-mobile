import assert from 'node:assert/strict'
import test from 'node:test'
import { invokedPrograms, scanV1Message } from './wire.js'

const POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW'
const SYSTEM = '11111111111111111111111111111111'

const key = (byte) => new Uint8Array(32).fill(byte)
const c16 = (n) => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7])

function message({ keys, programs, lookups = [] }) {
  const bytes = [0x81, 1, 0, 1]
  bytes.push(...c16(keys.length))
  for (const k of keys) bytes.push(...k)
  bytes.push(...new Uint8Array(32))
  bytes.push(...c16(programs.length))
  for (const program of programs) {
    bytes.push(program, ...c16(1), 0, ...c16(0))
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
