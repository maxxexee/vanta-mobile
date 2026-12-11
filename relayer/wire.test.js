import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRelayMessage, invokedPrograms, scanTransactionMessage } from './wire.js'
import { RING_V2_TRANSFER_BASE64 } from './wire.fixture.js'

const RING = '8aMW8MPHBn4oGsss2NuB4QNvFx6iBSB8RHHkMAHrZduU'
const POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW'
const SYSTEM = '11111111111111111111111111111111'
const REGISTRY = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ'
const RELAYER = 'FhV7cyfVAC8gyQqSRYiw5oKdC95GVw83ukvxhhu7uRk7'
const ATTACKER = 'attacker'
const OTHER = 'other'

const scanOf = (instructions, staticAddresses) => ({
  instructions,
  programIndexes: instructions.map((instruction) => instruction.programIndex),
  staticAddresses,
  lookups: [],
})

const allowed = new Set([SYSTEM, POOL, REGISTRY, RING])
const vanta = new Set([POOL, REGISTRY, RING])
const check = (scan, staticAddresses, payerPrograms = new Set([REGISTRY, RING])) =>
  checkRelayMessage({
    scan,
    staticAddresses,
    loadedAddresses: [],
    relayerAddress: RELAYER,
    allowedPrograms: allowed,
    vantaPrograms: vanta,
    payerPrograms,
  })

const ringScan = () => scanTransactionMessage(Buffer.from(RING_V2_TRANSFER_BASE64, 'base64'))

test('parses a real Ring v2 transfer', () => {
  const scan = ringScan()
  assert.equal(scan.staticAddresses.length, 10)
  assert.equal(scan.instructions.length, 1)
  assert.equal(scan.instructions[0].accountIndexes.length, 12)
  assert.equal(scan.staticAddresses[0], RELAYER)
  assert.equal(scan.staticAddresses[scan.instructions[0].programIndex], RING)
})

test('allows the real Ring v2 transfer when the ring is configured', () => {
  const scan = ringScan()
  assert.deepEqual(check(scan, scan.staticAddresses), { ok: true, programs: [RING] })
})

test('refuses the real Ring v2 transfer when the ring cannot name the relayer', () => {
  const scan = ringScan()
  const result = check(scan, scan.staticAddresses, new Set([REGISTRY]))
  assert.equal(result.ok, false)
  assert.match(result.error, /sponsored program/)
})

test('refuses a transfer that names the relayer in a System instruction', () => {
  const staticAddresses = [RELAYER, ATTACKER, SYSTEM, POOL]
  const scan = scanOf(
    [
      { programIndex: 2, accountIndexes: [0, 1] },
      { programIndex: 3, accountIndexes: [] },
    ],
    staticAddresses,
  )
  const result = check(scan, staticAddresses)
  assert.equal(result.ok, false)
  assert.match(result.error, /sponsored program/)
})

test('allows the registry to name the relayer as its rent payer', () => {
  const staticAddresses = [RELAYER, REGISTRY, POOL]
  const scan = scanOf(
    [
      { programIndex: 1, accountIndexes: [0] },
      { programIndex: 2, accountIndexes: [] },
    ],
    staticAddresses,
  )
  assert.deepEqual(check(scan, staticAddresses), { ok: true, programs: [REGISTRY, POOL] })
})

test('lookup-loaded keys extend the account list for program indexes', () => {
  const scan = scanOf([{ programIndex: 1, accountIndexes: [] }], [SYSTEM])
  assert.deepEqual(invokedPrograms(scan, [SYSTEM], ['loaded-program']), ['loaded-program'])
})

test('refuses a message whose fee payer is not the relayer', () => {
  const staticAddresses = [ATTACKER, POOL]
  const scan = scanOf([{ programIndex: 1, accountIndexes: [] }], staticAddresses)
  const result = check(scan, staticAddresses)
  assert.equal(result.ok, false)
  assert.match(result.error, /fee payer/)
})

test('refuses a program the relayer does not sponsor', () => {
  const staticAddresses = [RELAYER, OTHER, POOL]
  const scan = scanOf(
    [
      { programIndex: 1, accountIndexes: [] },
      { programIndex: 2, accountIndexes: [] },
    ],
    staticAddresses,
  )
  const result = check(scan, staticAddresses)
  assert.equal(result.ok, false)
  assert.match(result.error, /does not sponsor/)
})

test('refuses an account index outside the key list', () => {
  const staticAddresses = [RELAYER, POOL]
  const scan = scanOf([{ programIndex: 1, accountIndexes: [9] }], staticAddresses)
  const result = check(scan, staticAddresses)
  assert.equal(result.ok, false)
  assert.match(result.error, /outside/)
})

test('allows a sponsored transaction with the relayer as fee payer only', () => {
  const staticAddresses = [RELAYER, POOL]
  const scan = scanOf([{ programIndex: 1, accountIndexes: [] }], staticAddresses)
  assert.deepEqual(check(scan, staticAddresses), { ok: true, programs: [POOL] })
})

test('refuses a message that is not the v1 layout', () => {
  assert.throws(() => scanTransactionMessage(new Uint8Array([0x00])))
})

test('refuses a truncated Ring v2 message', () => {
  const message = Buffer.from(RING_V2_TRANSFER_BASE64, 'base64')
  assert.throws(() => scanTransactionMessage(message.subarray(0, 200)))
})
