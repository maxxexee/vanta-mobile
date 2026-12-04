// V1 transaction message wire parsing.
//
// Pure bytes in, indexes out. Kept out of server.js so the fee decision can be
// tested without starting a server, and reviewed as logic rather than Express.
//
// Layout: [0x81][header:3][compact-u16 keyCount][keyCount x 32][blockhash:32]
//         [compact-u16 ixCount]
//         per ix: [programIndex:1][compact-u16 accountCount][accounts]
//                 [compact-u16 dataLen][data]
//         [compact-u16 lookupCount]
//         per lookup: [table:32][compact-u16 writableCount][writable]
//                     [compact-u16 readonlyCount][readonly]

const V1_VERSION = 0x81
const MAX_KEYS = 64
const PUBLIC_KEY_BYTES = 32
const BLOCKHASH_BYTES = 32

export function readCompactU16(buf, offset) {
  let value = 0
  let shift = 0
  let i = offset
  for (;;) {
    const byte = buf[i++]
    if (byte === undefined) throw new Error('truncated compact-u16')
    value |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return { value, offset: i }
    shift += 7
    if (shift > 21) throw new Error('compact-u16 too long')
  }
}

/**
 * Program index and account indexes of every instruction, plus the
 * address-table lookups. Throws on anything short or unexpected.
 */
export function scanV1Message(msg) {
  if (msg?.[0] !== V1_VERSION) {
    throw new Error(`not a v1 message (first byte 0x${msg?.[0]?.toString(16)})`)
  }
  let off = 1 + 3
  const keys = readCompactU16(msg, off)
  off = keys.offset
  if (keys.value === 0 || keys.value > MAX_KEYS) throw new Error(`implausible key count ${keys.value}`)
  off += keys.value * PUBLIC_KEY_BYTES
  off += BLOCKHASH_BYTES
  if (off > msg.length) throw new Error('message too short for keys and blockhash')

  const ixs = readCompactU16(msg, off)
  off = ixs.offset
  const instructions = []
  for (let i = 0; i < ixs.value; i++) {
    const programIndex = msg[off]
    off += 1
    const accounts = readCompactU16(msg, off)
    const accountIndexes = Array.from(msg.slice(accounts.offset, accounts.offset + accounts.value))
    off = accounts.offset + accounts.value
    const data = readCompactU16(msg, off)
    off = data.offset + data.value
    if (off > msg.length) throw new Error('message too short for its instructions')
    instructions.push({ programIndex, accountIndexes })
  }

  const count = readCompactU16(msg, off)
  off = count.offset
  const lookups = []
  for (let i = 0; i < count.value; i++) {
    if (off + PUBLIC_KEY_BYTES > msg.length) throw new Error('message too short for a lookup table')
    const table = msg.slice(off, off + PUBLIC_KEY_BYTES)
    off += PUBLIC_KEY_BYTES
    const writable = readCompactU16(msg, off)
    off = writable.offset
    const writableIndexes = Array.from(msg.slice(off, off + writable.value))
    off += writable.value
    const readonly = readCompactU16(msg, off)
    off = readonly.offset
    const readonlyIndexes = Array.from(msg.slice(off, off + readonly.value))
    off += readonly.value
    if (off > msg.length) throw new Error('message too short for lookup indexes')
    lookups.push({ table, indexes: [...writableIndexes, ...readonlyIndexes] })
  }
  return { instructions, programIndexes: instructions.map((ix) => ix.programIndex), lookups }
}

/**
 * Map instruction program indexes to addresses.
 *
 * Account keys are the static keys first, then the addresses each lookup table
 * loads, writable before readonly, tables in message order. This is the
 * difference between "the pool address is somewhere in the transaction" and
 * "the pool program is actually invoked".
 */
export function invokedPrograms(scan, staticAddresses, loadedAddresses) {
  const addresses = [...staticAddresses, ...loadedAddresses]
  return scan.programIndexes.map((index) => {
    if (index >= addresses.length) {
      throw new Error(`program index ${index} is outside ${addresses.length} keys`)
    }
    return addresses[index]
  })
}

/**
 * Decide whether the relayer may co-sign a v1 message.
 *
 * The relayer pays the fee, so its signature authorises every instruction in
 * the message. It may appear as an instruction account only in the programs
 * that name it as a rent payer (the registry, for a new record). Anywhere
 * else, a System transfer that names the relayer as its source would move the
 * relayer's own balance, and the program allowlist alone does not catch that
 * because the System program is on it.
 *
 * @param {object} input
 * @param {{instructions: Array<{programIndex: number, accountIndexes: number[]}>}} input.scan
 * @param {string[]} input.staticAddresses base58 keys, fee payer first
 * @param {string[]} input.loadedAddresses keys resolved from address tables
 * @param {string} input.relayerAddress
 * @param {Set<string>} input.allowedPrograms
 * @param {Set<string>} input.vantaPrograms
 * @param {Set<string>} input.payerPrograms programs allowed to name the relayer as a payer
 * @returns {{ok: true, programs: string[]} | {ok: false, error: string}}
 */
export function checkRelayMessage({
  scan,
  staticAddresses,
  loadedAddresses,
  relayerAddress,
  allowedPrograms,
  vantaPrograms,
  payerPrograms,
}) {
  const addresses = [...staticAddresses, ...loadedAddresses]
  if (addresses[0] !== relayerAddress) {
    return { ok: false, error: 'Relayer must be the fee payer' }
  }

  let programs
  try {
    programs = invokedPrograms(scan, staticAddresses, loadedAddresses)
  } catch (err) {
    return { ok: false, error: err.message }
  }
  if (!programs.some((program) => vantaPrograms.has(program))) {
    return { ok: false, error: 'Transaction does not invoke a Vanta program' }
  }
  const unsupported = programs.find((program) => !allowedPrograms.has(program))
  if (unsupported) {
    return { ok: false, error: `Transaction invokes a program this relayer does not sponsor: ${unsupported}` }
  }

  for (const instruction of scan.instructions) {
    const program = addresses[instruction.programIndex]
    for (const index of instruction.accountIndexes) {
      if (index >= addresses.length) {
        return { ok: false, error: `account index ${index} is outside ${addresses.length} keys` }
      }
      if (addresses[index] === relayerAddress && !payerPrograms.has(program)) {
        return { ok: false, error: 'Relayer may only pay fees and registry rent' }
      }
    }
  }

  return { ok: true, programs }
}
