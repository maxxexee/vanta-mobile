// V1 transaction message parsing.
//
// The v1 layout is not the legacy compact-u16 layout. It carries a config mask,
// a lifetime token, a u8 instruction count, a u8 static-account count, the
// accounts, the config values, then a fixed-size header and a payload per
// instruction. The hand-written parser this replaced assumed the legacy layout
// and threw on every real Ring v2 message, so the relay handler failed closed
// and refused ring sends. The Kit decoder is the authoritative reader for both
// the message and its instructions.
//
// Pure bytes in, indexes out. Kept out of server.js so the fee decision can be
// tested without starting a server, and reviewed as logic rather than Express.

import { getCompiledTransactionMessageDecoder } from '@solana/kit'

const V1_VERSION = 1
const MAX_KEYS = 64

/**
 * Program index and account indexes of every instruction in a v1 message.
 * Throws on a version other than 1, a bad key count, or a malformed message.
 *
 * @param {Uint8Array} msg
 * @returns {{
 *   instructions: Array<{programIndex: number, accountIndexes: number[]}>,
 *   programIndexes: number[],
 *   staticAddresses: string[],
 *   lookups: [],
 * }}
 */
export function scanTransactionMessage(msg) {
  const decoded = getCompiledTransactionMessageDecoder().decode(msg)
  if (decoded.version !== V1_VERSION) {
    throw new Error(`not a v1 message (version ${decoded.version})`)
  }

  const staticAddresses = decoded.staticAccounts.map((key) => String(key))
  if (staticAddresses.length === 0 || staticAddresses.length > MAX_KEYS) {
    throw new Error(`implausible key count ${staticAddresses.length}`)
  }
  if (decoded.instructionHeaders.length !== decoded.instructionPayloads.length) {
    throw new Error('instruction headers and payloads do not match')
  }

  const instructions = decoded.instructionHeaders.map((header, index) => ({
    programIndex: header.programAccountIndex,
    accountIndexes: Array.from(decoded.instructionPayloads[index].instructionAccountIndices),
  }))

  return {
    instructions,
    programIndexes: instructions.map((instruction) => instruction.programIndex),
    staticAddresses,
    // A v1 message keeps every account in the static list. Address table
    // lookups belong to the legacy layout this endpoint no longer accepts.
    lookups: [],
  }
}

/**
 * Map instruction program indexes to addresses.
 *
 * Static keys come first, then the addresses loaded by lookup tables. The
 * relayer only sponsors v1 messages, which have no lookups, so the second list
 * is empty in practice and kept for the policy tests.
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
 * that use it as a payer: the registry as rent payer, and the ring program,
 * whose transfer and withdrawal instructions name the fee payer as a writable
 * signer. Anywhere else, a System transfer that names the relayer as its source
 * would move the relayer's own balance, and the program allowlist alone does
 * not catch that because the System program is on it.
 *
 * @param {object} input
 * @param {{instructions: Array<{programIndex: number, accountIndexes: number[]}>, programIndexes: number[]}} input.scan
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
        return { ok: false, error: 'The relayer may only appear as a payer in a sponsored program' }
      }
    }
  }

  return { ok: true, programs }
}
