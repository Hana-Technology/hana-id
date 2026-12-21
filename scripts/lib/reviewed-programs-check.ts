// check-reviewed-programs (simpler approvals piece 6, piece E: the upgrade watch). Read-only: has Sodax changed a
// program a reviewed call goes through, or who can change it? For every program in lib/reviewed-programs-record.ts,
// against BOTH of its network's public providers (an EVM network may record a third: then at least two must answer,
// every one that answers must agree, and one that doesn't answer is left out, settle):
//
//   EVM (Sonic, the hub; each Sodax spoke network the record has), every read at one block, the lowest of the
//   providers' latest:
//     - the provider is on the recorded chain (`eth_chainId`), its latest block is at most MAX_HEAD_AGE_S old, the
//       two latest heights are within the network's `maxHeightGap`, and both name the same block hash at the height
//       read;
//     - a proxy: its own code hash, the EIP-1967 implementation slot and that implementation's code hash, the EIP-1967
//       admin and beacon slots, the OpenZeppelin v5 Ownable slot (its owner);
//     - the owning Safe: its code hash, singleton (slot 0), threshold (slot 4), owners (slot 2's list), modules (slot
//       1's list), guard and fallback handler;
//     - code a recorded proxy names in a storage slot (the hub wallet's code, in the wallet factory's slot 0): the
//       address the slot holds, that code's hash, and that the code has no upgrade opcode (DELEGATECALL, CALLCODE,
//       SELFDESTRUCT; PUSH data skipped);
//     - settings a recorded program keeps in storage (the hub asset manager's message layer, wallet factory, relay
//       modes, spoke asset managers and token-to-hub-asset map; the message layer's validator sets): each recorded
//       word, as it is;
//   Stellar (Soroban RPC): the network passphrase (`getNetwork`), the latest ledger's age and the two providers' gap
//     (`getHealth`, and each answer's `latestLedger`), the contract instance's Wasm hash and its stored `Admin`,
//     that admin account's thresholds and signers, and every other value its instance stores (`settings`:
//     `Connection`, `Executor`, `HubAssetManager`, `HubChainId`, `RateLimit` today; a key added or gone is a change);
//   Sui (gRPC-web, piece M5c; lib/sui-program-read.ts): the chain identifier, the latest checkpoint's age and the two
//     providers' gap (`GetServiceInfo`); the reviewed package's version, digest, module hashes and linkage table; its
//     `UpgradeCap`'s owner, package, version and policy (a new version fails before Sodax switches the Config); the
//     Config's, the connection State's and the rate limits' type, owner and recorded fields (the hub, the package the
//     SDK calls, the validators); each admin cap's owner. An object version below the record is a stale or replayed
//     answer and fails; a cap's version above it is a notice. The multisig is checked offline, from its keys;
//   Solana (JSON-RPC at `finalized`, piece M6c; lib/solana-program-read.ts): the genesis hash, the latest finalized
//     slot's block age and the two providers' slot gap, every account at a slot no older than the provider's head;
//     each program's program-data account (last-deploy slot, upgrade authority, size, the code's sha256), each
//     recorded account's owner, size and decoded fields, the Squads multisig's threshold, members and time lock, and
//     the Squads v4 program's own program data, as for Sodax's programs. Every address the seeds give, and the
//     multisig's vault, is derived again offline, the asset manager's and the connection's heads and the config's hash
//     are held to the gate's pins, and each of the connection's validator keys to a hub validator for Solana's relay
//     id (a record problem when they differ);
//
// and compares each with the record, and the two providers with each other. Two values are watched, not compared
// (D1140): the owning Safe's transaction counter (`nonce`, slot 5, read at the same block) and the Stellar instance's
// last-change ledger (`lastModifiedLedgerSeq`). When one has moved since the record, the providers disagree on it, or
// it can't be read, the check prints a NOTICE for a person to read: never a failure, and never a pass that would
// otherwise fail; so is the Solana multisig's transaction index. Only `eth_chainId`,
// `eth_getBlockByNumber`, `eth_getStorageAt`, `eth_getCode`, `getNetwork`, `getHealth`, `getLedgerEntries`, Sui's
// `GetServiceInfo` and `GetObject`, and Solana's `getGenesisHash`, `getSlot`, `getBlockTime` and `getMultipleAccounts`:
// nothing signs, nothing is sent.
//
// A record of a trusted partner (its `trusted` field, exactly `'sodax'`; every Sodax record, decided 2026-12-21:
// Sodax's code gets no security review) is read and compared the same way, but a value that differs from the record
// is a "Note (trusted partner)" for a person to read, never a failure: the exit code, a deploy and the 2-day limit are
// as without it. Only that comparison is a note: a read that failed or came back empty, the providers disagreeing, a
// provider not answering, a network's own problem and a record problem fail even there.
//
// Any other difference from the record, the providers disagreeing, a provider behind or stuck on an old block or
// ledger, or answering empty fails the check (exit 1). A provider that doesn't answer (a timeout, unreachable, an HTTP error, a
// refusal, or a Sui call's gRPC status 8 or 14, after one more ask) fails it too: when nothing else failed, with exit 2, "the check couldn't run". An
// empty answer is never treated as a value: no code (`0x`) is never hashed, a storage word must be 32 bytes, a missing ledger entry is a failure. Run by a person (docs/operations.md "Sodax upgrade watch"), also as
// deploy-check's `reviewed-programs` group; never in the approval window. It holds no secret and prints only public
// chain values and provider hosts.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { Address, Keypair, StrKey, scValToNative, xdr } from '@stellar/stellar-base';
import { REVIEWED_PROGRAMS, SODAX_FEE_READING, SODAX_HUB_ASSETS, SODAX_SONIC_BRIDGE_READING, SODAX_SONIC_INTENT_READING, SODAX_USDT_BRIDGE_READING, SODAX_SONIC_ROUTER_READING, SODAX_NETWORKS, SODAX_SOLANA_UPGRADE_PINS, type SodaxHubAsset, type SodaxNetwork, type SodaxSolanaNetwork, type SodaxSolanaProgramPin, type SodaxSuiNetwork } from '@hana-id/core/decode';
import { sha256 } from '@noble/hashes/sha256';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Manifest, loadEnv, repoRoot } from '@hana-id/env';
import { GRPC, GrpcStatusError, type SuiGrpcTransport, grpcWebTransport } from '@hana-id/core/sui-preview';
import { CliError, parseCli } from './cli.ts';
import { PROGRAM_CHECK_BODY_LIMIT, PROGRAM_CHECK_TIMEOUT_MS, PROGRAM_RETRY_PAUSE_MS, ProgramReadError, type ProgramIo, ProviderDownError, providerLabel, realPause, rpc } from './program-rpc.ts';
import {
  type EvmNetworkRecord,
  isTrusted,
  type EvmPointedCodeRecord,
  type EvmProxyRecord,
  type EvmStorageRecord,
  type EvmKeyRecord,
  type ProgramNetwork,
  type ProgramNetworkRecord,
  type ProgramProvider,
  type ReviewedProgramRecord,
  type SafeRecord,
  type SolanaAccountRecord,
  type SolanaNetworkRecord,
  type SolanaProgramRecord,
  type SolanaSquadsRecord,
  type StellarAccountRules,
  type StellarContractRecord,
  type StellarNetworkRecord,
  type SuiDynamicFieldRecord,
  type SuiMultisigRecord,
  type SuiNetworkRecord,
  type SuiObjectRecord,
  type SuiPackageRecord,
  type SuiProgramRecord,
  type SuiUpgradeCapRecord,
  HUB_ADMIN,
  HUB_MANAGER,
  REVIEWED_PROGRAM_RECORD,
  SAFE_L2_141,
  ZERO_ADDRESS,
} from './reviewed-programs-record.ts';
import { type SolanaAccountRead, SOLANA_SYSTEM_PROGRAM, SOLANA_TOKEN_PROGRAM, SQUADS_V4_PROGRAM, decodeSolanaAccount, decodeSquadsMultisig, programAccountData, programDataHead, programDataOf, readSolanaAccounts, readSolanaHead, solanaKey, solanaPda, solanaProgramDataOf, squadsVault } from './solana-program-read.ts';
import { type SuiDynamicFieldRead, type SuiObjectRead, SuiNoAnswerError, readSuiDynamicFields, readSuiHead, readSuiObject, suiDynamicFieldId, suiMultisigAddress } from './sui-program-read.ts';

export const EIP1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';
export const EIP1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
/** ERC-7201 `openzeppelin.storage.Ownable` (OwnableUpgradeable v5). */
export const OZ_OWNABLE_SLOT = '0x9016d09d72d40fdae2fd8ceac6b6234c7706214fd39c1cd1e609a0528c199300';
/** ERC-7201 `openzeppelin.storage.Ownable2Step` (Ownable2StepUpgradeable v5): the pending owner. */
export const OZ_OWNABLE2STEP_SLOT = '0x237e158222e3e6968b72b9db0d8043aacf074ad9f650f0d1606b4d82ee432c00';
/** Safe v1.x storage: slot 0 singleton, 1 modules, 2 owners, 3 owner count, 4 threshold; the guard's own slot. */
export const SAFE_GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
/** Safe v1.x slot 5: `nonce`, the number of transactions the Safe has executed (watched, not compared: D1140). */
export const SAFE_NONCE_SLOT = '0x5';
/** keccak256("fallback_manager.handler.address"): the Safe's fallback handler. */
export const SAFE_FALLBACK_HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
/** The oldest a provider's latest block or ledger may be: older, and it may be stuck on a state from before a change. */
export const MAX_HEAD_AGE_S = 300;
const SAFE_SENTINEL = '0x0000000000000000000000000000000000000001';
/** The longest owners or modules list read (a Safe with more is a change anyway). */
const SAFE_LIST_LIMIT = 32;

const WORD_RE = /^0x[0-9a-fA-F]{64}$/u;
const HEX_RE = /^0x(?:[0-9a-fA-F]{2})*$/u;
const QUANTITY_RE = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/u;
const TAG = 'reviewed-programs';

// The JSON-RPC call and its errors live in lib/program-rpc.ts (shared with the Solana reader); named here too for the
// callers and tests that import them from the check.
export { PROGRAM_CHECK_BODY_LIMIT, PROGRAM_CHECK_TIMEOUT_MS, PROGRAM_RETRY_PAUSE_MS, ProgramReadError, type ProgramIo, ProviderDownError, providerLabel } from './program-rpc.ts';

/** keccak256 of runtime code. Never of nothing: an empty answer is a failure, not the hash of no code. */
export function codeHash(code: string, what: string): string {
  if (typeof code !== 'string' || code === '' || code === '0x' || code === '0x0') throw new ProgramReadError(`no code at ${what} (an empty answer is never hashed)`);
  if (!HEX_RE.test(code)) throw new ProgramReadError(`malformed code at ${what}`);
  return `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
}

const quantity = (v: unknown, label: string, method: string): number => {
  if (typeof v !== 'string' || !QUANTITY_RE.test(v)) throw new ProgramReadError(`${label} ${method}: a malformed number`);
  const n = BigInt(v);
  if (n <= 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProgramReadError(`${label} ${method}: ${n}`);
  return Number(n);
};

/** An EVM provider pinned to one block. */
interface EvmReader {
  readonly label: string;
  word(address: string, slot: string): Promise<string>;
  address(address: string, slot: string): Promise<string>;
  codeHash(address: string): Promise<string>;
  /** The runtime code itself, never empty (as `codeHash` refuses it). */
  code(address: string): Promise<string>;
  /** The code hash, or `'none'` for no code (a plain key's address). */
  codeOrNone(address: string): Promise<string>;
}

function evmReader(io: ProgramIo, url: string, block: number): EvmReader {
  const label = providerLabel(url);
  const at = `0x${block.toString(16)}`;
  const word = async (address: string, slot: string): Promise<string> => {
    const v = await rpc(io, url, 'eth_getStorageAt', [address, slot, at]);
    if (typeof v !== 'string' || v === '0x') throw new ProgramReadError(`${label} eth_getStorageAt ${address} ${slot}: an empty answer`);
    if (!WORD_RE.test(v)) throw new ProgramReadError(`${label} eth_getStorageAt ${address} ${slot}: not a 32-byte word`);
    return v.toLowerCase();
  };
  /** The code and its hash: never of an empty answer. */
  const code = async (address: string): Promise<{ code: string; hash: string }> => {
    const v = await rpc(io, url, 'eth_getCode', [address, at]);
    if (typeof v !== 'string') throw new ProgramReadError(`${label} eth_getCode ${address}: malformed code`);
    try {
      return { code: v.toLowerCase(), hash: codeHash(v, address) };
    } catch (e) {
      throw new ProgramReadError(`${label} eth_getCode ${address}: ${(e as Error).message}`);
    }
  };
  return {
    label,
    word,
    async address(address, slot) {
      const w = await word(address, slot);
      if (!/^0x0{24}/u.test(w)) throw new ProgramReadError(`${label} eth_getStorageAt ${address} ${slot}: not an address`);
      return `0x${w.slice(26)}`;
    },
    async codeHash(address) {
      return (await code(address)).hash;
    },
    async code(address) {
      return (await code(address)).code;
    },
    async codeOrNone(address) {
      const v = await rpc(io, url, 'eth_getCode', [address, at]);
      if (v === '0x') return 'none';
      if (typeof v !== 'string') throw new ProgramReadError(`${label} eth_getCode ${address}: malformed code`);
      try {
        return codeHash(v, address);
      } catch (e) {
        throw new ProgramReadError(`${label} eth_getCode ${address}: ${(e as Error).message}`);
      }
    },
  };
}

/** The opcodes that would give code an upgrade path: run other code as itself, or be replaced. */
const UPGRADE_OPCODES: Readonly<Record<number, string>> = Object.freeze({ 0xf2: 'CALLCODE', 0xf4: 'DELEGATECALL', 0xff: 'SELFDESTRUCT' });

/**
 * Which of DELEGATECALL, CALLCODE and SELFDESTRUCT `code` holds, read as instructions from the start (PUSH1 to PUSH32
 * data skipped, as the EVM does): sorted, each once. A byte that only looks like one inside PUSH data is not one. The
 * trailing metadata is read as instructions too, so a false "found" is possible, a false "none" is not.
 */
export function upgradeOpcodes(code: string): string[] {
  if (!HEX_RE.test(code) || code === '0x') throw new ProgramReadError('no code to read opcodes from');
  const b = hexToBytes(code.slice(2));
  const found = new Set<string>();
  for (let i = 0; i < b.length; i++) {
    const op = b[i]!;
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    else if (UPGRADE_OPCODES[op]) found.add(UPGRADE_OPCODES[op]!);
  }
  return [...found].sort();
}

/** `keccak256(pad32(key) . pad32(slot))`: a Solidity mapping's entry. */
export function mappingSlot(key: string, slot: number): string {
  const pad = (h: string) => h.replace(/^0x/u, '').toLowerCase().padStart(64, '0');
  return `0x${bytesToHex(keccak_256(hexToBytes(pad(key) + pad(slot.toString(16)))))}`;
}

/** A Safe's linked list (owners at slot 2, modules at slot 1), from the sentinel back to it; sorted. */
async function safeList(r: EvmReader, safe: string, slot: number, what: string): Promise<string[]> {
  const out: string[] = [];
  let cur = SAFE_SENTINEL;
  for (let i = 0; i <= SAFE_LIST_LIMIT; i++) {
    const next = await r.address(safe, mappingSlot(cur, slot));
    if (next === SAFE_SENTINEL) return out.sort();
    if (next === ZERO_ADDRESS) {
      // modules[SENTINEL] is zero only on a Safe that never set up its modules: no module either way.
      if (i === 0 && slot === 1) return out;
      throw new ProgramReadError(`${r.label}: ${safe}'s ${what} list is broken (ends at zero)`);
    }
    if (out.includes(next)) throw new ProgramReadError(`${r.label}: ${safe}'s ${what} list loops`);
    out.push(next);
    cur = next;
  }
  throw new ProgramReadError(`${r.label}: ${safe}'s ${what} list is longer than ${SAFE_LIST_LIMIT}`);
}

export interface EvmProxyRead {
  proxyCodeHash: string;
  implementation: string;
  implementationCodeHash: string;
  owner: string;
  /** Read only when the record holds one. */
  pendingOwner?: string;
  eip1967Admin: string;
  eip1967Beacon: string;
}

export interface SafeRead {
  codeHash: string;
  singleton: string;
  threshold: number;
  owners: string[];
  modules: string[];
  guard: string;
  fallbackHandler: string;
}

export interface EvmPointedCodeRead {
  implementation: string;
  implementationCodeHash: string;
  upgradeOpcodes: string[];
}

export interface StellarContractRead {
  wasmHash: string;
  admin: string;
  adminAccount: StellarAccountRules | null;
  /** Every other value the instance stores, by key, as `stellarSetting` writes it: compared, keys sorted. */
  settings: Record<string, string>;
  /**
   * The ledger the instance entry was last changed in (null when the answer doesn't say: a notice, not a failure) and
   * the provider's latest: watched and printed, not compared.
   */
  lastModified: number | null;
  latest: number;
}

export async function readEvmProxy(r: EvmReader, p: EvmProxyRecord): Promise<EvmProxyRead> {
  const proxyCodeHash = await r.codeHash(p.proxy);
  const implementation = await r.address(p.proxy, EIP1967_IMPLEMENTATION_SLOT);
  if (implementation === ZERO_ADDRESS) throw new ProgramReadError(`${r.label}: ${p.proxy} names no implementation (EIP-1967 slot is zero)`);
  return {
    proxyCodeHash,
    implementation,
    implementationCodeHash: await r.codeHash(implementation),
    owner: await r.address(p.proxy, OZ_OWNABLE_SLOT),
    ...(p.pendingOwner === undefined ? {} : { pendingOwner: await r.address(p.proxy, OZ_OWNABLE2STEP_SLOT) }),
    eip1967Admin: await r.address(p.proxy, EIP1967_ADMIN_SLOT),
    eip1967Beacon: await r.address(p.proxy, EIP1967_BEACON_SLOT),
  };
}

export async function readPointedCode(r: EvmReader, c: EvmPointedCodeRecord): Promise<EvmPointedCodeRead> {
  const implementation = await r.address(c.holder, c.slot);
  if (implementation === ZERO_ADDRESS) throw new ProgramReadError(`${r.label}: ${c.holder} names no code (slot ${c.slot} is zero)`);
  const code = await r.code(implementation);
  return { implementation, implementationCodeHash: codeHash(code, implementation), upgradeOpcodes: upgradeOpcodes(code) };
}

/** Each recorded word of `s`, by its label. */
export async function readStorageWords(r: EvmReader, s: EvmStorageRecord): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const w of s.words) out[w.label] = await r.word(s.contract, w.slot);
  return out;
}

/** The record's words as `readStorageWords` gives them: what `judge` compares. */
export const recordedWords = (s: EvmStorageRecord): Record<string, string> => Object.fromEntries(s.words.map((w) => [w.label, w.value]));

/** The Safe's transaction counter (slot 5) at the reader's block. Read apart from `readSafe`: it never fails the Safe. */
export async function readSafeNonce(r: EvmReader, safe: string): Promise<number> {
  const n = BigInt(await r.word(safe, SAFE_NONCE_SLOT));
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProgramReadError(`${r.label}: ${safe}'s nonce ${n} is not a transaction count`);
  return Number(n);
}

export async function readSafe(r: EvmReader, s: SafeRecord): Promise<SafeRead> {
  const codeHashValue = await r.codeHash(s.address);
  const singleton = await r.address(s.address, '0x0');
  const count = BigInt(await r.word(s.address, '0x3'));
  const threshold = BigInt(await r.word(s.address, '0x4'));
  if (threshold === 0n || threshold > BigInt(SAFE_LIST_LIMIT)) throw new ProgramReadError(`${r.label}: ${s.address} has threshold ${threshold}`);
  const owners = await safeList(r, s.address, 2, 'owners');
  if (BigInt(owners.length) !== count) throw new ProgramReadError(`${r.label}: ${s.address} lists ${owners.length} owners but counts ${count}`);
  return { codeHash: codeHashValue, singleton, threshold: Number(threshold), owners, modules: await safeList(r, s.address, 1, 'modules'), guard: await r.address(s.address, SAFE_GUARD_SLOT), fallbackHandler: await r.address(s.address, SAFE_FALLBACK_HANDLER_SLOT) };
}

/** The base64 XDR LedgerKey of a contract's instance. */
export const instanceKey = (contract: string): string =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent() })).toXDR('base64');

/** The base64 XDR LedgerKey of an account. */
export const accountKey = (account: string): string => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() })).toXDR('base64');

/** One ledger entry's XDR, never an empty answer. */
async function ledgerEntry(io: ProgramIo, url: string, key: string, what: string): Promise<{ entry: xdr.LedgerEntryData; lastModified: number | null; latest: number }> {
  const label = providerLabel(url);
  const result = (await rpc(io, url, 'getLedgerEntries', { keys: [key] })) as { entries?: unknown; latestLedger?: unknown };
  const entries = typeof result === 'object' ? result.entries : undefined;
  if (!Array.isArray(entries) || entries.length === 0) throw new ProgramReadError(`${label} getLedgerEntries ${what}: an empty answer (no entry)`);
  if (entries.length !== 1) throw new ProgramReadError(`${label} getLedgerEntries ${what}: ${entries.length} entries for one key`);
  const e = entries[0] as { key?: unknown; xdr?: unknown; lastModifiedLedgerSeq?: unknown };
  if (typeof e?.xdr !== 'string' || e.xdr === '') throw new ProgramReadError(`${label} getLedgerEntries ${what}: an empty answer (no XDR)`);
  if (e.key !== undefined && e.key !== key) throw new ProgramReadError(`${label} getLedgerEntries ${what}: an entry for another key`);
  let entry: xdr.LedgerEntryData;
  try {
    entry = xdr.LedgerEntryData.fromXDR(e.xdr, 'base64');
  } catch {
    throw new ProgramReadError(`${label} getLedgerEntries ${what}: XDR that does not parse`);
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);
  return { entry, lastModified: num(e.lastModifiedLedgerSeq) || null, latest: num(result.latestLedger) };
}

const accountRules = (a: xdr.AccountEntry): StellarAccountRules => {
  const t = [...a.thresholds()];
  return {
    masterWeight: t[0] ?? -1,
    low: t[1] ?? -1,
    medium: t[2] ?? -1,
    high: t[3] ?? -1,
    signers: a
      .signers()
      .map((s) => {
        const k = s.key();
        const signer = k.switch().name === 'signerKeyTypeEd25519' ? StrKey.encodeEd25519PublicKey(k.ed25519()) : `${k.switch().name}:${k.toXDR('base64')}`;
        return { signer, weight: s.weight() };
      })
      .sort((x, y) => (x.signer < y.signer ? -1 : x.signer > y.signer ? 1 : 0)),
  };
};

/** An instance storage key as the record names it: `Connection` for `DataKey::Connection` (a vec of one symbol) or a bare symbol; anything else its XDR. */
export function stellarSettingKey(k: xdr.ScVal): string {
  if (k.switch().name === 'scvSymbol') return k.sym().toString();
  const v = k.switch().name === 'scvVec' ? (k.vec() ?? []) : [];
  if (v.length === 1 && v[0]!.switch().name === 'scvSymbol') return v[0]!.sym().toString();
  return `xdr:${k.toXDR('base64')}`;
}

/**
 * An instance storage value as the record holds it, its type first so a change of type is a change too:
 * `address C…`/`address G…`, `bytes 0x…`, `u32 5`, `u128 146` (any integer), `bool true`, `symbol X`; any other
 * type as `xdr:<base64>`, compared exactly.
 */
export function stellarSetting(v: xdr.ScVal): string {
  const t = v.switch().name;
  if (t === 'scvAddress') return `address ${Address.fromScAddress(v.address()).toString()}`;
  if (t === 'scvBytes') return `bytes 0x${Buffer.from(v.bytes()).toString('hex')}`;
  if (t === 'scvBool') return `bool ${v.b()}`;
  if (t === 'scvSymbol') return `symbol ${v.sym().toString()}`;
  if (['scvU32', 'scvI32', 'scvU64', 'scvI64', 'scvU128', 'scvI128', 'scvU256', 'scvI256'].includes(t)) return `${t.slice(3).toLowerCase()} ${String(scValToNative(v))}`;
  return `xdr:${v.toXDR('base64')}`;
}

export async function readStellarContract(io: ProgramIo, url: string, c: StellarContractRecord): Promise<StellarContractRead> {
  const label = providerLabel(url);
  const inst = await ledgerEntry(io, url, instanceKey(c.contract), c.contract);
  if (inst.entry.switch().name !== 'contractData') throw new ProgramReadError(`${label}: ${c.contract}'s instance entry is not contract data`);
  const val = inst.entry.contractData().val();
  if (val.switch().name !== 'scvContractInstance') throw new ProgramReadError(`${label}: ${c.contract} has no contract instance`);
  const instance = val.instance();
  const exec = instance.executable();
  if (exec.switch().name !== 'contractExecutableWasm') throw new ProgramReadError(`${label}: ${c.contract} runs no Wasm (${exec.switch().name})`);
  const wasmHash = Buffer.from(exec.wasmHash()).toString('hex');
  if (!/^[0-9a-f]{64}$/u.test(wasmHash) || /^0+$/u.test(wasmHash)) throw new ProgramReadError(`${label}: ${c.contract}'s Wasm hash is empty`);
  // The admin: instance storage key `Admin` as Soroban's `#[contracttype] enum DataKey { Admin, … }` stores it (a vec of
  // one symbol), or a bare symbol.
  const isAdminKey = (k: xdr.ScVal): boolean =>
    (k.switch().name === 'scvSymbol' && k.sym().toString() === 'Admin') ||
    (k.switch().name === 'scvVec' && (k.vec() ?? []).length === 1 && k.vec()![0]!.switch().name === 'scvSymbol' && k.vec()![0]!.sym().toString() === 'Admin');
  const admins = (instance.storage() ?? []).filter((e) => isAdminKey(e.key()));
  if (admins.length !== 1) throw new ProgramReadError(`${label}: ${c.contract}'s instance stores ${admins.length === 0 ? 'no' : admins.length} Admin`);
  const adminVal = admins[0]!.val();
  if (adminVal.switch().name !== 'scvAddress') throw new ProgramReadError(`${label}: ${c.contract}'s Admin is not an address`);
  const admin = Address.fromScAddress(adminVal.address()).toString();
  const settings: Record<string, string> = Object.create(null) as Record<string, string>; // no prototype: a key named __proto__ is kept
  for (const e of instance.storage() ?? []) {
    if (isAdminKey(e.key())) continue;
    const k = stellarSettingKey(e.key());
    if (Object.hasOwn(settings, k)) throw new ProgramReadError(`${label}: ${c.contract}'s instance stores ${k} twice`);
    settings[k] = stellarSetting(e.val());
  }
  let adminAccount: StellarAccountRules | null = null;
  if (admin.startsWith('G')) {
    const acc = await ledgerEntry(io, url, accountKey(admin), admin);
    if (acc.entry.switch().name !== 'account') throw new ProgramReadError(`${label}: ${admin}'s entry is not an account`);
    adminAccount = accountRules(acc.entry.account());
  }
  return { wasmHash, admin, adminAccount, settings: Object.fromEntries(Object.entries(settings).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))), lastModified: inst.lastModified, latest: inst.latest };
}

export interface ReviewedProgramsResult {
  lines: string[];
  failures: string[];
  /** The block (EVM) or latest ledger (Stellar) read at, per network of the record, when every provider of it answered. */
  at: Partial<Record<ProgramNetwork, number>>;
  /** For each program with a failure, the reviewed readings that rest on it (readingsOn): what to switch off. */
  affects: string[];
  /**
   * What differs from the record in a record of a trusted partner (its `trusted` field, exactly `'sodax'`; decided
   * 2026-12-21): a comparison line (CheckState.compared) a failure would have, for a person to read under "Note
   * (trusted partner)". Never a failure: it leaves the verdict, the exit code, a deploy and the 2-day limit as they
   * would be without it. A read that failed or came back empty, the providers disagreeing, a provider that didn't
   * answer, a network's own problem (behind, stuck, another chain) and a record problem stay failures.
   */
  trustedNotes: string[];
  /** For each trusted program with a note and no failure, the reviewed readings that rest on it (readingsOn). */
  trustedAffects: string[];
  /**
   * For a person to read, never failures (D1140): a watched counter (the owner Safe's `nonce`, the Stellar instance's
   * `lastModified`) that has moved since the record, that the two providers disagree on, or that couldn't be read.
   * Each names the Safe or contract, the recorded and the new value, where to look, and the one-line edit that
   * accepts it. Lines after the first are indented.
   */
  notices: string[];
  /**
   * `ok`: no failure. `unavailable`: every failure is a provider that didn't answer (timed out, unreachable, an HTTP
   * error or a refusal, after its one retry) or a program left with fewer than two answers: the check couldn't run,
   * and nothing read differed. `failed`: anything else (a difference, a disagreement, a record problem, a provider
   * behind, stuck, on another chain or answering empty), whether or not a provider was also down.
   */
  verdict: ProgramsVerdict;
  /** The providers that didn't answer, as `host (Network)`, in the order met. */
  down: string[];
  /**
   * The networks fully checked this run (their key): read at one block or ledger, none of their programs affected, no
   * failure of their own, and no failure the run can't place on a network or program. Only these count for the
   * 2-day limit (outageLimit).
   */
  passed: ProgramNetwork[];
}

export type ProgramsVerdict = 'ok' | 'failed' | 'unavailable';
/** check-reviewed-programs' exit code per verdict: anything but 0 blocks a deploy. */
export const PROGRAMS_EXIT: Readonly<Record<ProgramsVerdict, number>> = Object.freeze({ ok: 0, failed: 1, unavailable: 2 });

/** The check's working state: the result, and the watched counters read, made into notices once every failure is known. */
interface CheckState extends Omit<ReviewedProgramsResult, 'verdict' | 'down' | 'passed'> {
  counters: { c: WatchedCounter; reads: readonly CounterRead[] }[];
  /** The failure lines that are a provider not answering, or a program left with fewer than two answers. */
  unanswered: Set<string>;
  /**
   * The failure lines that are a comparison with the record: a value one provider answered, there and readable, that
   * isn't the recorded one (judge's `<field> is X on <provider>, the record says Y`, a Sui dynamic field added, removed
   * or changed, a Sui object used since the record). Only these become a trusted partner's notes: a read that failed,
   * an empty answer, the providers disagreeing, a provider behind, stuck or on another chain, and a record problem
   * fail on a trusted record as on any other.
   */
  compared: Set<string>;
  down: Set<string>;
}

const newState = (): CheckState => ({ lines: [], failures: [], at: {}, affects: [], trustedNotes: [], trustedAffects: [], notices: [], counters: [], unanswered: new Set(), compared: new Set(), down: new Set() });

/**
 * Whether `e` is a provider not answering, by its type only: `rpc`'s timeout, unreachable, HTTP error or refusal (after
 * its retry), `suiFetch`'s unreachable or HTTP error, `suiBusyAgain`'s gRPC status 8 or 14 (after its retry), or
 * `suiCall`'s no answer in time. Every other error is a failure.
 */
const isDown = (e: unknown): boolean => e instanceof ProviderDownError || e instanceof SuiNoAnswerError;

/** A failure line for a read that threw `e` on `provider` of `network`; marked as unanswered when the provider is down. */
function readFailed(out: CheckState, line: string, e: unknown, provider: string, network: string): void {
  out.failures.push(line);
  if (!isDown(e)) return;
  out.unanswered.add(line);
  out.down.add(`${provider} (${network})`);
}

/**
 * A failure line for a program that fewer than two providers answered. Marking it unanswered is safe only because every
 * missing read has its own failure line (readFailed, or its network's head line): that line decides the verdict. On a
 * trusted partner's record too: a read that failed is never a note (only a comparison is, CheckState.compared), so a
 * read error there still makes the run fail (exit 1), never "couldn't run".
 */
function tooFewAnswers(out: CheckState, line: string): void {
  out.failures.push(line);
  out.unanswered.add(line);
}

/**
 * The reviewed readings that rest on the program `id` of the record: core's reviewed calls whose upgrade-watch records
 * name it, the partner fee row (piece D) and the reading of a swap that starts on Sonic when it is the intents contract
 * both were read from, the Sonic router wallet's derivation when it is the router that derivation was read from or
 * one of the router's own records (the code its wallets run, its pending owner), the reading of a bridge that
 * starts on Sonic when it is one of the records that reading names (SODAX_SONIC_BRIDGE_READING.records), and the USDT
 * bridge's reading when it is one of its records (SODAX_USDT_BRIDGE_READING.records).
 */
export function readingsOn(id: string): string[] {
  const calls = REVIEWED_PROGRAMS.filter((e) => e.code.includes(id)).map((e) => e.id);
  const sonicBridge = SODAX_SONIC_BRIDGE_READING.records.includes(id) ? ['the Sonic-start bridge reading (SODAX_SONIC_BRIDGE_READING)'] : [];
  const usdtBridge = SODAX_USDT_BRIDGE_READING.records.includes(id) ? ['the USDT bridge reading (SODAX_USDT_BRIDGE_READING)'] : [];
  return [...calls, ...(id === SODAX_FEE_READING.code ? ['the partner fee row (SODAX_FEE_READING)'] : []), ...(id === SODAX_SONIC_INTENT_READING.code ? ['the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)'] : []), ...(SONIC_ROUTER_RECORDS.includes(id) ? ['the Sonic router wallet (SODAX_SONIC_ROUTER_READING)'] : []), ...sonicBridge, ...usdtBridge];
}

/**
 * The records the Sonic router wallet rests on: the router, the code every wallet it makes delegates to (the router's
 * slot 0, which its owner re-points in one transaction for the wallets already made too), and the router's pending
 * owner. A change in any of them names the reading.
 */
export const SONIC_ROUTER_RECORDS: readonly string[] = [SODAX_SONIC_ROUTER_READING.code, 'sodax-sonic-router-wallet', 'sodax-sonic-wallet-router-settings'];

const show = (v: unknown): string =>
  v === ZERO_ADDRESS ? 'none' : Array.isArray(v) ? (v.length === 0 ? 'none' : v.map((x) => (typeof x === 'object' && x !== null ? JSON.stringify(x) : String(x))).join(' ')) : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
/** `v` with every object's keys sorted, so that two equal values compare equal whatever order their keys came in. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : typeof v === 'object' && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The fields of `read` that differ from `want` (the record's fields of the same names; the record's others are not read). */
function differences(want: object, read: object): string[] {
  return Object.keys(read).filter((k) => k !== 'lastModified' && k !== 'latest' && !same((want as Record<string, unknown>)[k], (read as Record<string, unknown>)[k]));
}

/** Checks one program's reads (one per provider, null for a failed read) against its record and each other. */
/** The fewest providers that must answer, and agree, for a program to be checked: both of two, or two of three. */
export const MIN_ANSWERS = 2;
const needs = (providers: number): string => (providers === 2 ? 'both' : `at least ${MIN_ANSWERS}`);

/** A read that failed on one provider, held until the answers to it are counted (settle). */
interface HeldFailure {
  line: string;
  e: unknown;
  label: string;
}

/**
 * Held failures, once `answered` providers of `net` have answered. On a network with a spare (three providers), while
 * at least MIN_ANSWERS answered, a provider that didn't answer is a NOTE, not a failure: the others agreeing is a full
 * check. Anything else a provider did wrong, and any failure with too few answers, fails as before (readFailed).
 */
function settle(out: CheckState, held: readonly HeldFailure[], net: { name: string; providers: readonly ProgramProvider[] }, answered: number): void {
  const spare = net.providers.length > MIN_ANSWERS && answered >= MIN_ANSWERS;
  for (const h of held) {
    if (spare && isDown(h.e)) {
      out.lines.push(`  ${TAG}  NOTE ${h.line} (not needed: ${answered} of the ${net.providers.length} providers answered and are compared)`);
      out.down.add(`${h.label} (${net.name})`);
    } else readFailed(out, h.line, h.e, h.label, net.name);
  }
}

/** A failure line that is a comparison with the record (CheckState.compared): on a trusted partner's record, a note. */
function compared(out: CheckState, line: string): void {
  out.failures.push(line);
  out.compared.add(line);
}

function judge(out: CheckState, id: string, record: object, reads: readonly { label: string; read: object | null }[]): void {
  const ok = reads.filter((r): r is { label: string; read: object } => r.read !== null);
  for (const r of ok) {
    for (const k of differences(record, r.read)) {
      compared(out, `${TAG} ${id}: ${k} is ${show((r.read as Record<string, unknown>)[k])} on ${r.label}, the record says ${show((record as Record<string, unknown>)[k])}`);
    }
  }
  if (ok.length < MIN_ANSWERS) tooFewAnswers(out, `${TAG} ${id}: only ${ok.length} of the ${reads.length} providers answered: the check needs ${needs(reads.length)}`);
  else {
    // Every answer against the first: with three, a third that disagrees fails as surely as a second.
    const [a, ...rest] = ok as [{ label: string; read: object }, ...{ label: string; read: object }[]];
    for (const b of rest) {
      const diff = differences(a.read, b.read);
      if (diff.length > 0) out.failures.push(`${TAG} ${id}: the ${ok.length === 2 ? 'two ' : ''}providers disagree (${diff.map((k) => `${k}: ${show((a.read as Record<string, unknown>)[k])} on ${a.label}, ${show((b.read as Record<string, unknown>)[k])} on ${b.label}`).join('; ')})`);
    }
  }
}

/** The Safe app's EIP-3770 short name per chain id, for the link to a Safe's transaction list. */
const SAFE_APP_CHAINS: Readonly<Record<number, string>> = Object.freeze({ 1: 'eth', 10: 'oeth', 56: 'bnb', 137: 'matic', 146: 'sonic', 8453: 'base', 42161: 'arb1', 43114: 'avax' });

/** Where a person reads a Safe's transactions: the Safe app's history for that chain. */
export function safeTransactionList(chainId: number, safe: string): string {
  const short = SAFE_APP_CHAINS[chainId];
  return short ? `https://app.safe.global/transactions/history?safe=${short}:${checksumAddress(safe)}` : `the Safe's transaction history in the Safe app (app.safe.global) on chain ${chainId}, Safe ${checksumAddress(safe)}`;
}

/** An address in its EIP-55 mixed-case form (the Safe app's links use it); the record keeps addresses lowercase. */
export function checksumAddress(address: string): string {
  const hex = address.replace(/^0x/u, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/u.test(hex)) return address;
  const hash = bytesToHex(keccak_256(new TextEncoder().encode(hex)));
  return `0x${[...hex].map((ch, i) => (parseInt(hash[i]!, 16) >= 8 ? ch.toUpperCase() : ch)).join('')}`;
}

/** One provider's read of a watched counter: its value, or why there is none. */
interface CounterRead {
  label: string;
  value: number | null;
  why: string;
}

/** A watched counter of one program: what it is, its recorded value, and what to tell a person when it moves. */
interface WatchedCounter {
  id: string;
  /** The Safe or contract, as the notice names it ("the owner Safe 0x… on Sonic"), after "the <field> of". */
  what: string;
  /** The counter, as the notice names it ("transaction counter (nonce, slot 5)"). */
  field: string;
  recorded: number;
  /** The least value the record may hold (0 for a nonce, 1 for a ledger). */
  min: number;
  /** Why a value lower than the record can't be real ("A Safe's counter never goes down"). */
  never: string;
  /** Where the value was read ("at block 84,195,621"). */
  at: string;
  /** What moved up means, given the old and the new value. */
  moved: (from: number, to: number) => string;
  /** Where to look, given the new value. */
  look: (to: number) => string;
  /** The one-line record edit that accepts the new value. */
  accept: (to: number) => string;
}

/** A watched counter read: made into a notice (or none) at the end, once the whole check's result is known. */
function watchCounter(out: CheckState, c: WatchedCounter, reads: readonly CounterRead[]): void {
  out.counters.push({ c, reads });
}

/** A recorded counter the check can compare with: a whole number of at least `min` (a bad one fails in recordNetworkProblems). */
const countOk = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

/**
 * A watched counter's notice, or null: when it has moved, the two providers disagree on it, or one couldn't read it.
 * Never a failure: whatever else is wrong failed on its own rule (the check needs both providers for every compared
 * value). `status` is the real result: this program (or its network) failing, only others failing, or a pass.
 */
function counterNotice(c: WatchedCounter, reads: readonly CounterRead[], status: 'affected' | 'others' | 'noted' | 'passes'): string | null {
  if (!countOk(c.recorded, c.min)) return null;
  const rest =
    status === 'affected'
      ? 'The check fails on this program or its network (FAIL lines): that comes first.'
      : status === 'others'
        ? 'Not a failure: the values compared for it match the record, but the check fails on others (FAIL lines).'
        : status === 'noted'
          ? 'Not a failure: the check passes, and what else differs in this trusted partner\'s program is a note (Note (trusted partner) lines).'
          : 'Not a failure: the check passes, every value it compares matches the record.';
  const of = `the ${c.field} of ${c.what}`;
  const ok = reads.filter((r): r is CounterRead & { value: number } => r.value !== null);
  if (ok.length < 2) {
    const missing = reads.filter((r) => r.value === null).map((r) => `${r.label}: ${r.why}`);
    const seen = ok.map((r) => `${r.value} on ${r.label}`);
    return (
      `${TAG} ${c.id}: couldn't read ${of} (${[...missing, ...seen].join('; ')}); the record says ${c.recorded}. Informational, so not a failure by itself.${status === 'passes' ? '' : ` ${rest}`}\n` +
      `Look at: run the check again later; if one provider keeps failing, see "A provider down" in docs/operations.md "Sodax upgrade watch".`
    );
  }
  const a = ok[0]!;
  // Every provider that read it against the first: a third that disagrees is a notice as a second is.
  if (ok.some((r) => r.value !== a.value)) {
    return (
      `${TAG} ${c.id}: the ${ok.length === 2 ? 'two ' : ''}providers disagree on ${of} (${ok.map((r) => `${r.value} on ${r.label}`).join(', ')}, ${c.at}); the record says ${c.recorded}. Informational, so not a failure by itself.${status === 'passes' ? '' : ` ${rest}`}\n` +
      `Look at: ${c.look(Math.max(...ok.map((r) => r.value)))}, to see which provider is right.`
    );
  }
  if (a.value === c.recorded) return null;
  if (a.value < c.recorded) {
    // Never accepted: the record (or both providers) is wrong, and the notice says so.
    return (
      `${TAG} ${c.id}: ${of} is lower than the record: the record says ${c.recorded}, both providers read ${a.value} (${c.at}). ${c.never}, so the record looks wrong, or both providers are. ${rest}\n` +
      `Look at: ${c.look(a.value)}, and the value the record was taken from.\n` +
      `Don't accept it: find out which is right first; a wrong record is fixed in a reviewed PR of its own (docs/operations.md "Sodax upgrade watch", "A notice").`
    );
  }
  return (
    `${TAG} ${c.id}: ${of} has moved since the record: it was ${c.recorded}, it is ${a.value} (both providers, ${c.at}). ${c.moved(c.recorded, a.value)} ${rest}\n` +
    `Look at: ${c.look(a.value)}.\n` +
    `Accept, once a person has read that: ${c.accept(a.value)}.`
  );
}

/** Anything that changes a Sodax program, so that the notice asks a person to look for it, even if undone. */
const UNDONE_HINT = 'any change to a Sodax program, even one changed back in the same or a later transaction';
const RECORD_FILE = 'scripts/lib/reviewed-programs-record.ts';

/**
 * What the Sonic Safe can do to a user's router wallet that changes no recorded value (a sweep, a block), or that every
 * wallet follows at once: the counter is the only trace, so the notice names the calls to look for.
 */
export const SONIC_ROUTER_HINT = ', a call to the Sonic router: `sweepTokens`, `repayAndWithdraw`, `setBlocked`, `updateWalletImplementation`';

/** How the record file writes a Safe's entry, up to its nonce: what a notice tells a person to edit. */
export const safeCall = (p: SafeRecord): string => `safe('${p.network}', { nonce: ${p.nonce}${p.singleton === SAFE_L2_141 ? ' })' : ','}`;

const safeCounter = (net: EvmNetworkRecord, p: SafeRecord, block: number): WatchedCounter => ({
  id: p.id,
  what: `the owner Safe ${p.address} on ${net.name}`,
  field: 'transaction counter (nonce, slot 5)',
  recorded: p.nonce,
  min: 0,
  never: "A Safe's counter never goes down",
  at: `block ${block}`,
  moved: (from, to) => `It has executed ${to - from} transaction${to - from === 1 ? '' : 's'} since (nonce ${from}${to - from === 1 ? '' : ` to ${to - 1}`}).`,
  look: (to) => `${to > p.nonce ? `each transaction from nonce ${p.nonce} in ` : ''}the Safe's transaction list, ${safeTransactionList(net.chainId, p.address)}, for ${UNDONE_HINT} (an upgrade, an owner or threshold, a module or guard, a relay mode, a token map, a validator set${p.network === 'sonic' ? SONIC_ROUTER_HINT : ''})`,
  // The record file's own text: `safe('base', { nonce: 22 })`, or with another singleton after the nonce
  // `safe('ethereum', { nonce: 20, singleton: … })`, quoted up to the comma.
  accept: (to) => `in ${RECORD_FILE}, change \`${safeCall(p)}\` to \`nonce: ${to}\` (docs/operations.md "Sodax upgrade watch", "A notice")`,
});

const stellarCounter = (net: StellarNetworkRecord, c: StellarContractRecord): WatchedCounter => ({
  id: c.id,
  what: `the instance of ${c.name} ${c.contract} on ${net.name}`,
  field: 'last-change ledger (lastModifiedLedgerSeq)',
  recorded: c.lastModified,
  min: 1,
  never: "A ledger entry's last change never goes back",
  at: 'at their latest ledgers',
  moved: (_from, to) => `Its instance (its Wasm and settings) was written at ledger ${to}.`,
  look: (to) => `what changed it at ledger ${to}: https://stellar.expert/explorer/public/contract/${c.contract} (its history) and https://stellar.expert/explorer/public/ledger/${to}, for ${UNDONE_HINT} (a Wasm upgrade, its Admin, Connection, Executor, RateLimit, HubAssetManager, HubChainId)`,
  accept: (to) => `in ${RECORD_FILE}, change \`lastModified: ${c.lastModified}\` in the ${c.id} entry to \`lastModified: ${to}\` (docs/operations.md "Sodax upgrade watch", "A notice")`,
});

function providersProblem(n: { name: string; kind: string; providers: readonly ProgramProvider[] }): string | null {
  const hosts = new Set(n.providers.map((p) => providerLabel(p.url)));
  const operators = new Set(n.providers.map((p) => p.operator));
  // Three only on an EVM network (its reads leave a provider that doesn't answer out: settle); Stellar, Sui and Solana two.
  const count = n.providers.length;
  if (!(count === 2 || (count === 3 && n.kind === 'evm')) || hosts.size !== count || operators.size !== count) {
    return `${TAG}: the record must name two providers of ${n.name}${n.kind === 'evm' ? ' (or three)' : ''}, on different hosts and run by different operators`;
  }
  if (n.providers.some((p) => !p.url.startsWith('https://'))) return `${TAG}: ${n.name}'s providers must be https`;
  return null;
}

/** A block's number, timestamp and hash (`eth_getBlockByNumber`, no transactions). Never an empty answer. */
async function evmBlock(io: ProgramIo, url: string, at: 'latest' | number): Promise<{ number: number; timestamp: number; hash: string }> {
  const label = providerLabel(url);
  const b = (await rpc(io, url, 'eth_getBlockByNumber', [at === 'latest' ? 'latest' : `0x${at.toString(16)}`, false])) as { number?: unknown; timestamp?: unknown; hash?: unknown };
  if (typeof b !== 'object') throw new ProgramReadError(`${label} eth_getBlockByNumber: an empty answer`);
  const number = quantity(b.number, label, 'eth_getBlockByNumber');
  if (at !== 'latest' && number !== at) throw new ProgramReadError(`${label} eth_getBlockByNumber: block ${number} for ${at}`);
  if (typeof b.hash !== 'string' || !WORD_RE.test(b.hash)) throw new ProgramReadError(`${label} eth_getBlockByNumber: no block hash`);
  return { number, timestamp: quantity(b.timestamp, label, 'eth_getBlockByNumber'), hash: b.hash.toLowerCase() };
}

/**
 * The time in seconds, read when each provider's latest block, ledger or checkpoint arrives: a run can take minutes
 * (Sui is read last), so one time taken at the start would make a fresh head look out of shape, or a stuck one fresh.
 */
type Clock = () => number;
const clockOf = (now: (() => Date) | undefined): Clock => () => Math.floor((now ?? (() => new Date()))().getTime() / 1000);

type EvmProgramRecord = EvmProxyRecord | SafeRecord | EvmPointedCodeRecord | EvmStorageRecord | EvmKeyRecord;

async function checkEvmNetwork(out: CheckState, key: ProgramNetwork, net: EvmNetworkRecord, programs: readonly EvmProgramRecord[], io: ProgramIo, clock: Clock): Promise<void> {
  const problem = providersProblem(net);
  if (problem) out.failures.push(problem);
  // Each provider on the recorded chain, its latest block fresh, the providers close; every read then at the lowest
  // one, which every provider must name by the same hash. With a spare (three providers), one that doesn't answer is
  // left out while at least two do (settle); two providers both must answer.
  const spare = net.providers.length > MIN_ANSWERS;
  const heads: { url: string; label: string; block: number | null }[] = [];
  const headFails: HeldFailure[] = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    try {
      const chain = quantity(await rpc(io, p.url, 'eth_chainId', []), label, 'eth_chainId');
      if (chain !== net.chainId) throw new ProgramReadError(`${label} is on chain ${chain}, the record says ${net.name} (${net.chainId})`);
      const head = await evmBlock(io, p.url, 'latest');
      const age = clock() - head.timestamp;
      if (age > MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest block ${head.number} is ${age} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
      heads.push({ url: p.url, label, block: head.number });
    } catch (e) {
      headFails.push({ line: `${TAG} ${net.name}: ${(e as Error).message}`, e, label });
      heads.push({ url: p.url, label, block: null });
    }
  }
  const blocks = heads.map((h) => h.block).filter((b): b is number => b !== null);
  settle(out, headFails, net, blocks.length);
  if (blocks.length === 0) {
    for (const p of programs) tooFewAnswers(out, `${TAG} ${p.id}: no provider of ${net.name} answered: the check needs ${needs(net.providers.length)}`);
    for (const p of programs) if (p.kind === 'evm-safe') watchCounter(out, safeCounter(net, p, 0), heads.map((h) => ({ label: h.label, value: null, why: `no block read on ${net.name} (above)` })));
    return;
  }
  const block = Math.min(...blocks);
  let headsOk = blocks.length === heads.length || (spare && blocks.length >= MIN_ANSWERS);
  const live = () => heads.filter((h) => h.block !== null);
  if (headsOk && Math.max(...blocks) - block > net.maxHeightGap) {
    out.failures.push(`${TAG} ${net.name}: the providers' latest blocks are ${Math.max(...blocks) - block} apart (${live().map((h) => `${h.block} on ${h.label}`).join(', ')}; at most ${net.maxHeightGap}): one is behind`);
    headsOk = false;
  }
  if (headsOk) {
    const setter = live().find((h) => h.block === block)!;
    const hashes: { label: string; hash: string }[] = [];
    const hashFails: HeldFailure[] = [];
    for (const h of live()) {
      try {
        hashes.push({ label: h.label, hash: (await evmBlock(io, h.url, block)).hash });
      } catch (e) {
        hashFails.push({ line: `${TAG} ${net.name}: ${(e as Error).message}`, e, label: h.label });
        // With a spare, a provider not read at this block is left out of the program reads (settle decides).
        if (spare) h.block = null;
      }
    }
    settle(out, hashFails, net, hashes.length);
    if (hashFails.length > 0 && !(spare && hashes.length >= MIN_ANSWERS && hashFails.every((f) => isDown(f.e)))) headsOk = false;
    if (hashes.some((x) => x.hash !== hashes[0]!.hash)) {
      out.failures.push(`${TAG} ${net.name}: the providers name different blocks at height ${block} (${hashes.map((x) => `${x.hash} on ${x.label}`).join(', ')})`);
      headsOk = false;
    }
    // The height every read is at came from the lowest head. When the provider that named it is left out above, no
    // provider still counted named it as its latest: the reads would rest on a height only a left-out provider chose.
    // Rare (it answered its head a moment before), so not read again at another height: the check couldn't run.
    if (headsOk && !live().some((h) => h.block === block)) {
      tooFewAnswers(out, `${TAG} ${net.name}: ${setter.label}, whose latest block ${block} is the height every read is at, didn't answer at it: run the check again`);
      headsOk = false;
    }
  }
  if (headsOk) out.at[key] = block;
  for (const p of programs) {
    const reads: { label: string; read: object | null }[] = [];
    const counters: CounterRead[] = [];
    const fails: HeldFailure[] = [];
    for (const h of heads) {
      if (h.block === null) {
        reads.push({ label: h.label, read: null });
        counters.push({ label: h.label, value: null, why: `no block read on ${net.name} (above)` });
        continue;
      }
      const r = evmReader(io, h.url, block);
      // The Safe's counter, at the same block, on its own: a failed read is a notice, never the Safe's failure.
      let nonce: number | null = null;
      if (p.kind === 'evm-safe') {
        try {
          nonce = await readSafeNonce(r, p.address);
          counters.push({ label: h.label, value: nonce, why: '' });
        } catch (e) {
          counters.push({ label: h.label, value: null, why: (e as Error).message });
        }
      }
      try {
        if (p.kind === 'evm-proxy') {
          const v = await readEvmProxy(r, p);
          out.lines.push(`  ${TAG}  ${p.name} ${p.proxy} on ${net.name} via ${h.label} at block ${block}: implementation ${v.implementation} (code ${v.implementationCodeHash}), owner ${v.owner}${v.pendingOwner === undefined ? '' : `, pending owner ${show(v.pendingOwner)}`}, proxy code ${v.proxyCodeHash}, EIP-1967 admin ${show(v.eip1967Admin)}, beacon ${show(v.eip1967Beacon)}`);
          reads.push({ label: h.label, read: v });
        } else if (p.kind === 'evm-pointed-code') {
          const v = await readPointedCode(r, p);
          out.lines.push(`  ${TAG}  ${p.name} on ${net.name} via ${h.label} at block ${block}: ${p.holder} slot ${p.slot} names ${v.implementation} (code ${v.implementationCodeHash}), upgrade opcodes ${show(v.upgradeOpcodes)}`);
          reads.push({ label: h.label, read: v });
        } else if (p.kind === 'evm-storage') {
          const v = await readStorageWords(r, p);
          out.lines.push(`  ${TAG}  ${p.name} ${p.contract} on ${net.name} via ${h.label} at block ${block}: ${Object.entries(v).map(([k, w]) => `${k} ${w}`).join(', ')}`);
          reads.push({ label: h.label, read: v });
        } else if (p.kind === 'evm-key') {
          const v = { code: await r.codeOrNone(p.address) };
          out.lines.push(`  ${TAG}  ${p.name} ${p.address} on ${net.name} via ${h.label} at block ${block}: code ${v.code}`);
          reads.push({ label: h.label, read: v });
        } else {
          const v = await readSafe(r, p);
          out.lines.push(`  ${TAG}  owner Safe ${p.address} on ${net.name} via ${h.label} at block ${block}: ${v.threshold} of ${v.owners.length} (${v.owners.join(' ')}), singleton ${v.singleton}, code ${v.codeHash}, modules ${show(v.modules)}, guard ${show(v.guard)}, fallback handler ${show(v.fallbackHandler)}, nonce ${nonce ?? 'not read'}`);
          reads.push({ label: h.label, read: v });
        }
      } catch (e) {
        fails.push({ line: `${TAG} ${p.id}: ${(e as Error).message}`, e, label: h.label });
        reads.push({ label: h.label, read: null });
      }
    }
    settle(out, fails, net, reads.filter((x) => x.read !== null).length);
    judge(out, p.id, p.kind === 'evm-storage' ? recordedWords(p) : p, reads);
    if (p.kind === 'evm-safe') watchCounter(out, safeCounter(net, p, block), counters);
  }
}

async function checkStellar(out: CheckState, key: ProgramNetwork, net: StellarNetworkRecord, programs: readonly StellarContractRecord[], io: ProgramIo, clock: Clock): Promise<void> {
  const problem = providersProblem(net);
  if (problem) out.failures.push(problem);
  const live: { url: string; label: string; ok: boolean; ledger: number }[] = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    try {
      const n = (await rpc(io, p.url, 'getNetwork', {})) as { passphrase?: unknown };
      if (typeof n !== 'object' || n.passphrase !== net.networkPassphrase) throw new ProgramReadError(`${label} is on network ${JSON.stringify(typeof n === 'object' ? n.passphrase : n)}, the record says ${net.name}`);
      // getHealth, not getLatestLedger: the latter carries the whole ledger's metadata (about 1.7 MB on 2026-12-15).
      const l = (await rpc(io, p.url, 'getHealth', {})) as { status?: unknown; latestLedger?: unknown; latestLedgerCloseTime?: unknown };
      const seq = typeof l === 'object' && typeof l.latestLedger === 'number' && Number.isSafeInteger(l.latestLedger) && l.latestLedger > 0 ? l.latestLedger : null;
      const close = typeof l === 'object' && typeof l.latestLedgerCloseTime === 'string' && /^[1-9]\d{0,15}$/u.test(l.latestLedgerCloseTime) ? Number(l.latestLedgerCloseTime) : null;
      if (seq === null || close === null) throw new ProgramReadError(`${label} getHealth: an empty answer (no latest ledger or close time)`);
      if (l.status !== 'healthy') throw new ProgramReadError(`${label} getHealth: status ${JSON.stringify(l.status)}, not healthy`);
      const age = clock() - close;
      if (age > MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest ledger ${seq} is ${age} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
      live.push({ url: p.url, label, ok: true, ledger: seq });
    } catch (e) {
      readFailed(out, `${TAG} ${net.name}: ${(e as Error).message}`, e, label, net.name);
      live.push({ url: p.url, label, ok: false, ledger: 0 });
    }
  }
  // getLedgerEntries reads the latest state only: the two providers must be close, at the start and in each answer.
  const gap = (ls: readonly number[]) => (ls.length < 2 ? 0 : Math.max(...ls) - Math.min(...ls));
  let ledgersOk = live.every((l) => l.ok);
  if (ledgersOk && gap(live.map((l) => l.ledger)) > net.maxHeightGap) {
    out.failures.push(`${TAG} ${net.name}: the providers' latest ledgers are ${gap(live.map((l) => l.ledger))} apart (${live.map((l) => `${l.ledger} on ${l.label}`).join(', ')}; at most ${net.maxHeightGap}): one is behind`);
    ledgersOk = false;
  }
  const latest: number[] = [];
  for (const c of programs) {
    const reads: { label: string; read: object | null }[] = [];
    const counters: CounterRead[] = [];
    for (const l of live) {
      if (!l.ok) {
        reads.push({ label: l.label, read: null });
        counters.push({ label: l.label, value: null, why: `no ledger read on ${net.name} (above)` });
        continue;
      }
      try {
        const v = await readStellarContract(io, l.url, c);
        latest.push(v.latest);
        const a = v.adminAccount;
        out.lines.push(
          `  ${TAG}  ${c.name} ${c.contract} on ${net.name} via ${l.label} at ledger ${v.latest} (instance last changed ${v.lastModified ?? 'not said'}): wasm ${v.wasmHash}, Admin ${v.admin}${a ? ` (master weight ${a.masterWeight}, thresholds ${a.low}/${a.medium}/${a.high}, signers ${a.signers.map((s) => `${s.signer}:${s.weight}`).join(' ')})` : ''}, settings ${Object.entries(v.settings).map(([k, x]) => `${k} ${x}`).join(', ') || 'none'}`,
        );
        reads.push({ label: l.label, read: v });
        counters.push({ label: l.label, value: v.lastModified, why: v.lastModified === null ? 'getLedgerEntries gave no lastModifiedLedgerSeq' : '' });
      } catch (e) {
        readFailed(out, `${TAG} ${c.id}: ${(e as Error).message}`, e, l.label, net.name);
        reads.push({ label: l.label, read: null });
        counters.push({ label: l.label, value: null, why: (e as Error).message });
      }
    }
    judge(out, c.id, c, reads);
    watchCounter(out, stellarCounter(net, c), counters);
    const answered = reads.filter((r) => r.read !== null).map((r) => (r.read as StellarContractRead).latest);
    if (answered.length === 2 && gap(answered) > net.maxHeightGap) {
      out.failures.push(`${TAG} ${c.id}: the providers answered from ledgers ${gap(answered)} apart (${answered.join(', ')}; at most ${net.maxHeightGap}): one is behind`);
      ledgersOk = false;
    }
  }
  if (ledgersOk && latest.length === programs.length * live.length && latest.length > 0) out.at[key] = Math.min(...latest);
}

/** The Move type of a package's `UpgradeCap`. */
export const SUI_UPGRADE_CAP_TYPE = '0x0000000000000000000000000000000000000000000000000000000000000002::package::UpgradeCap';

/** How the check reaches a Sui provider: gRPC-web over `fetch` (tests pass recorded answers instead). */
export type SuiTransportOf = (url: string) => SuiGrpcTransport;

const SUISCAN_OBJECT = (id: string): string => `https://suiscan.xyz/mainnet/object/${id}/tx-blocks`;

/** What the check compares of a Sui record (the read's fields of the same names), and the read's object version. */
type SuiView = { view: object; version: bigint; read: SuiObjectRead };

/**
 * A Sui program's read on one provider, as the fields its record compares. Throws ProgramReadError for an answer of
 * the wrong kind (a package that isn't one, a cap of another type). An object version below the record is a failure:
 * a Sui object's version only grows, so the answer is stale or replayed.
 */
async function readSuiProgram(t: SuiGrpcTransport, p: Exclude<SuiProgramRecord, SuiMultisigRecord>): Promise<SuiView> {
  if (p.kind === 'sui-package') {
    const r = await readSuiObject(t, p.package, 'package', PROGRAM_CHECK_TIMEOUT_MS);
    if (r.owner.kind !== 'immutable') throw new ProgramReadError(`${p.package} is not immutable (owner ${r.owner.kind}): not a package`);
    const view = { package: r.objectId, version: r.version.toString(), digest: r.digest, modules: Object.fromEntries((r.modules ?? []).map((m) => [m.name, m.sha256])), linkage: r.linkage ?? [] };
    return { view, version: r.version, read: r };
  }
  if (p.kind === 'sui-upgrade-cap') {
    const r = await readSuiObject(t, p.cap, 'json', PROGRAM_CHECK_TIMEOUT_MS);
    if (r.objectType !== SUI_UPGRADE_CAP_TYPE) throw new ProgramReadError(`${p.cap} is a ${r.objectType}, not an UpgradeCap`);
    const j = r.json ?? {};
    const keys = Object.keys(j).sort().join(',');
    // `policy` is a u8, so a JSON number; `version` a u64, so a string; `package` the latest package's id.
    if (keys !== 'id,package,policy,version' || j.id !== p.cap || typeof j.package !== 'string' || typeof j.version !== 'string' || typeof j.policy !== 'number' || !Number.isInteger(j.policy)) throw new ProgramReadError(`${p.cap}: an UpgradeCap's value out of shape (fields ${keys || 'none'})`);
    const view = { owner: r.owner.kind === 'address' ? (r.owner.address ?? '') : `(${r.owner.kind})`, package: j.package, version: j.version, policy: String(j.policy) };
    return { view, version: r.version, read: r };
  }
  const r = await readSuiObject(t, p.object, 'json', PROGRAM_CHECK_TIMEOUT_MS);
  const j = r.json ?? {};
  // Compared as the provider's JSON gives them, type for type; what moves (a field, or one key of an object field)
  // must be there and is left out.
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(j)) if (!p.moving.includes(k)) fields[k] = v;
  for (const m of p.moving) {
    const [k, sub] = m.split('.') as [string, string | undefined];
    const v = j[k];
    if (sub === undefined) {
      if (!Object.hasOwn(j, k)) throw new ProgramReadError(`${p.object}: its value has no ${k} (an answer out of shape)`);
      continue;
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, sub)) throw new ProgramReadError(`${p.object}: its value has no ${m} (an answer out of shape)`);
    fields[k] = Object.fromEntries(Object.entries(fields[k] as Record<string, unknown>).filter(([x]) => x !== sub));
  }
  return { view: { type: r.objectType, owner: r.owner, fields }, version: r.version, read: r };
}

/** What the record holds for a Sui program, in the read's shape. */
function suiRecordView(p: Exclude<SuiProgramRecord, SuiMultisigRecord>): object {
  if (p.kind === 'sui-package') return { package: p.package, version: p.version, digest: p.digest, modules: p.modules, linkage: p.linkage };
  if (p.kind === 'sui-upgrade-cap') return { owner: p.owner, package: p.package, version: p.version, policy: p.policy };
  return { type: p.type, owner: p.owner, fields: p.fields };
}

/** The recorded object version a read must not go below, and whether moving above it is a notice. */
function suiFloor(p: Exclude<SuiProgramRecord, SuiMultisigRecord>): { floor: bigint; watch: boolean; moveFails: boolean } {
  if (p.kind === 'sui-package') return { floor: BigInt(p.version), watch: false, moveFails: false };
  if (p.kind === 'sui-upgrade-cap') return { floor: BigInt(p.objectVersion), watch: true, moveFails: false };
  return { floor: BigInt(p.objectVersion), watch: p.watch, moveFails: p.watch && p.moveFails === true };
}

const suiCounter = (net: SuiNetworkRecord, p: SuiUpgradeCapRecord | SuiObjectRecord, checkpoint: number): WatchedCounter => {
  const object = p.kind === 'sui-upgrade-cap' ? p.cap : p.object;
  return {
    id: p.id,
    what: `${p.name} ${object} on ${net.name}`,
    field: 'object version',
    recorded: p.objectVersion,
    min: 1,
    never: "A Sui object's version never goes down",
    at: `about checkpoint ${checkpoint}`,
    moved: () => `A transaction with it has run since (${p.kind === 'sui-upgrade-cap' ? 'an upgrade, or a change of its policy or owner' : 'an admin call'}).`,
    look: () => `its transactions, ${SUISCAN_OBJECT(object)}, for ${UNDONE_HINT} (an upgrade, a new owner, a hub, validator, executor or rate-limit setting)`,
    accept: (to) => `in ${RECORD_FILE}, change \`objectVersion: ${p.objectVersion}\` in the ${p.id} entry to \`objectVersion: ${to}\` (docs/operations.md "Sodax upgrade watch", "A notice")`,
  };
};

/** A dynamic field in a line: its id, then its name (type and BCS) and value type, and its child for an object field. */
const showField = (f: SuiDynamicFieldRecord): string => `${f.fieldId} (${f.kind} ${f.nameType} ${f.name} -> ${f.valueType}${f.childId ? `, child ${f.childId}` : ''})`;
/** A listed field in the record's shape (no `childId` key on a value field), for comparing. */
const fieldView = (f: SuiDynamicFieldRecord | SuiDynamicFieldRead): SuiDynamicFieldRecord => ({ kind: f.kind, fieldId: f.fieldId, nameType: f.nameType, name: f.name, valueType: f.valueType, ...(f.childId ? { childId: f.childId } : {}) });

/**
 * One provider's listing of `p`'s dynamic fields against the record, by field id: each field added, removed or
 * changed is a failure line naming the provider. A provider that leaves fields out reads as "removed".
 */
export function suiDynamicFieldChanges(p: SuiObjectRecord, listed: readonly SuiDynamicFieldRead[], label: string): string[] {
  const want = new Map((p.dynamicFields ?? []).map((f) => [f.fieldId, fieldView(f)]));
  const got = new Map(listed.map((f) => [f.fieldId, fieldView(f)]));
  const lines: string[] = [];
  for (const [id, f] of got) {
    const w = want.get(id);
    if (!w) lines.push(`${TAG} ${p.id}: a dynamic field ${showField(f)} on ${label} isn't in the record: one was added since (a new executor, key or setting); read its transactions, ${SUISCAN_OBJECT(p.object)}`);
    else if (!same(w, f)) lines.push(`${TAG} ${p.id}: the dynamic field ${id} is ${showField(f)} on ${label}, the record says ${showField(w)}`);
  }
  for (const [id, w] of want) if (!got.has(id)) lines.push(`${TAG} ${p.id}: the recorded dynamic field ${showField(w)} isn't listed on ${label}: removed since, or the provider left it out`);
  return lines;
}

/**
 * Every dynamic field of a shared object `p`, on each provider whose head was read: each listing against the record,
 * then the two against each other. Returns whether both listings were read.
 */
async function checkSuiDynamicFields(out: CheckState, net: SuiNetworkRecord, p: SuiObjectRecord, live: readonly { t: SuiGrpcTransport | null; label: string }[]): Promise<boolean> {
  const listings: { label: string; fields: readonly SuiDynamicFieldRecord[] }[] = [];
  for (const l of live) {
    if (l.t === null) continue;
    try {
      const listed = await readSuiDynamicFields(l.t, p.object, PROGRAM_CHECK_TIMEOUT_MS);
      out.lines.push(`  ${TAG}  ${p.name} on ${net.name} via ${l.label}: ${listed.length} dynamic field${listed.length === 1 ? '' : 's'}${listed.length > 0 ? ` (${listed.map((f) => f.fieldId).join(', ')})` : ''}`);
      for (const line of suiDynamicFieldChanges(p, listed, l.label)) compared(out, line);
      listings.push({ label: l.label, fields: listed.map(fieldView) });
    } catch (e) {
      readFailed(out, `${TAG} ${p.id}: ${l.label}: its dynamic fields couldn't be listed: ${(e as Error).message}`, e, l.label, net.name);
    }
  }
  if (listings.length < 2) {
    tooFewAnswers(out, `${TAG} ${p.id}: only ${listings.length} of the 2 providers listed its dynamic fields: the check needs both`);
    return false;
  }
  const [a, b] = listings as [(typeof listings)[number], (typeof listings)[number]];
  if (!same(a.fields, b.fields)) {
    const ids = (x: typeof a) => x.fields.map((f) => f.fieldId).join(' ') || 'none';
    out.failures.push(`${TAG} ${p.id}: the two providers disagree on its dynamic fields (${ids(a)} on ${a.label}; ${ids(b)} on ${b.label})`);
  }
  return true;
}

async function checkSui(out: CheckState, key: ProgramNetwork, net: SuiNetworkRecord, programs: readonly SuiProgramRecord[], transportOf: SuiTransportOf, clock: Clock, pause: (ms: number) => Promise<void>): Promise<void> {
  const problem = providersProblem(net);
  if (problem) out.failures.push(problem);
  const live: { t: SuiGrpcTransport | null; label: string; checkpoint: number }[] = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    try {
      const t = suiBusyAgain(transportOf(p.url), pause);
      const h = await readSuiHead(t, PROGRAM_CHECK_TIMEOUT_MS);
      if (h.chainId !== net.chainIdentifier) throw new ProgramReadError(`${label} is on chain ${JSON.stringify(h.chainId)}, the record says ${net.name} (${net.chainIdentifier})`);
      const age = clock() - h.timestampS;
      if (age > MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest checkpoint ${h.checkpoint} is ${age} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck, or the answer is an old one`);
      if (age < -MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest checkpoint ${h.checkpoint} is ${-age} s in the future: the answer is out of shape`);
      live.push({ t, label, checkpoint: Number(h.checkpoint) });
    } catch (e) {
      readFailed(out, `${TAG} ${net.name}: ${label}: ${(e as Error).message}`, e, label, net.name);
      live.push({ t: null, label, checkpoint: 0 });
    }
  }
  let headsOk = live.every((l) => l.t !== null);
  const cps = live.map((l) => l.checkpoint);
  if (headsOk && Math.max(...cps) - Math.min(...cps) > net.maxHeightGap) {
    out.failures.push(`${TAG} ${net.name}: the providers' latest checkpoints are ${Math.max(...cps) - Math.min(...cps)} apart (${live.map((l) => `${l.checkpoint} on ${l.label}`).join(', ')}; at most ${net.maxHeightGap}): one is behind`);
    headsOk = false;
  }
  const at = headsOk ? Math.min(...cps) : 0;
  let allRead = headsOk;
  for (const p of programs) {
    if (p.kind === 'sui-multisig') continue; // offline: recordNetworkProblems
    const reads: { label: string; read: object | null }[] = [];
    const counters: CounterRead[] = [];
    const { floor, watch, moveFails } = suiFloor(p);
    for (const l of live) {
      if (l.t === null) {
        reads.push({ label: l.label, read: null });
        counters.push({ label: l.label, value: null, why: `no checkpoint read on ${net.name} (above)` });
        continue;
      }
      try {
        const v = await readSuiProgram(l.t, p);
        if (v.version < floor) throw new ProgramReadError(`object version ${v.version} on ${l.label} is below the record's ${floor}: a stale or replayed answer`);
        if (moveFails && v.version > floor) {
          compared(out, `${TAG} ${p.id}: object version ${v.version} on ${l.label}, the record says ${floor}: it was used since the record, and what it can change isn't all readable, so any use counts as a difference; read its transactions, ${SUISCAN_OBJECT(p.kind === 'sui-object' ? p.object : '')}`);
        }
        out.lines.push(`  ${TAG}  ${p.name} on ${net.name} via ${l.label}: version ${v.version}, digest ${v.read.digest}, last transaction ${v.read.previousTransaction}, ${JSON.stringify(v.view)}`);
        reads.push({ label: l.label, read: v.view });
        counters.push({ label: l.label, value: Number(v.version), why: '' });
      } catch (e) {
        readFailed(out, `${TAG} ${p.id}: ${l.label}: ${(e as Error).message}`, e, l.label, net.name);
        reads.push({ label: l.label, read: null });
        counters.push({ label: l.label, value: null, why: (e as Error).message });
        allRead = false;
      }
    }
    // A use seen on one provider only: the providers disagree, which fails even on a trusted partner's record (only the
    // use itself, the same on every provider that answered, is a comparison).
    const versions = counters.filter((c) => c.value !== null);
    if (moveFails && versions.length >= MIN_ANSWERS && versions.some((c) => c.value! > Number(floor)) && new Set(versions.map((c) => c.value)).size > 1) {
      out.failures.push(`${TAG} ${p.id}: the providers disagree on its object version (${versions.map((c) => `${c.value} on ${c.label}`).join(', ')}; the record says ${floor})`);
    }
    judge(out, p.id, suiRecordView(p), reads);
    if (p.kind === 'sui-object' && p.dynamicFields !== undefined && !(await checkSuiDynamicFields(out, net, p, live))) allRead = false;
    if (watch && !moveFails && p.kind !== 'sui-package') watchCounter(out, suiCounter(net, p, at), counters);
  }
  // The checkpoint the run is recorded at only when every read answered: a partial run names none.
  if (allRead) out.at[key] = at;
}

/**
 * The record against core's Sui row (what the deposit reader pins): the package, the Config and the State it names
 * at their first shared versions; the Config naming that package, hub 146 and the hub asset manager the record
 * watches on Sonic, and a recorded rate limits' state; the State on relay id 21; an UpgradeCap for the Config's
 * package line at the package's version.
 */
function suiRowProblems(record: ReviewedProgramRecord, key: ProgramNetwork, sodax: SodaxSuiNetwork): string[] {
  const problems: string[] = [];
  const on = record.programs.filter((p) => p.network === key);
  const objects = on.filter((p): p is SuiObjectRecord => p.kind === 'sui-object');
  const pkg = on.find((p): p is SuiPackageRecord => p.kind === 'sui-package' && p.package === sodax.assetManager.package);
  if (!pkg) problems.push(`${TAG} ${sodax.name}: no program on it is Sodax's Sui package ${sodax.assetManager.package}`);
  const shared = (o: { objectId: string; initialSharedVersion: bigint }, what: string): SuiObjectRecord | undefined => {
    const r = objects.find((x) => x.object === o.objectId);
    if (!r || r.owner.kind !== 'shared' || r.owner.initialSharedVersion !== o.initialSharedVersion.toString()) {
      problems.push(`${TAG} ${sodax.name}: Sodax's ${what} ${o.objectId} isn't recorded as shared at ${o.initialSharedVersion}`);
      return undefined;
    }
    return r;
  };
  const config = shared(sodax.config, 'Config');
  const state = shared(sodax.connection, 'connection State');
  const hubManager = hubSettingsOf(record)?.contract.toLowerCase();
  if (config) {
    const f = config.fields;
    if (f.latest_package_id !== sodax.assetManager.package.slice(2)) problems.push(`${TAG} ${config.id}: latest_package_id isn't recorded as the reviewed package ${sodax.assetManager.package}`);
    if (f.hub_nid !== String(HUB.chainId)) problems.push(`${TAG} ${config.id}: hub_nid isn't recorded as ${HUB.chainId}`);
    const ham = typeof f.hub_asset_manager === 'string' ? `0x${Buffer.from(f.hub_asset_manager, 'base64').toString('hex')}` : '';
    // With no hub settings recorded, nothing to match: that fails here too.
    if (hubManager === undefined || ham !== hubManager) problems.push(`${TAG} ${config.id}: hub_asset_manager ${ham || 'missing'} isn't the hub asset manager the record watches on Sonic`);
    if (!objects.some((o) => o.object === f.rate_limit_state_id)) problems.push(`${TAG} ${config.id}: its rate_limit_state_id ${f.rate_limit_state_id ?? 'missing'} is no recorded Sui object`);
  }
  // The cap's `package` is the line's latest package: the reviewed one, at its version.
  const cap = on.find((p): p is SuiUpgradeCapRecord => p.kind === 'sui-upgrade-cap' && p.package === sodax.assetManager.package);
  if (!cap) problems.push(`${TAG} ${sodax.name}: no UpgradeCap is recorded naming the reviewed package ${sodax.assetManager.package}`);
  else if (pkg && cap.version !== pkg.version) problems.push(`${TAG} ${cap.id}: version ${cap.version} isn't the reviewed package's ${pkg.version}`);
  if (state && state.fields.chain_id !== String(sodax.relayChainId)) problems.push(`${TAG} ${state.id}: chain_id isn't recorded as Sui's relay id ${sodax.relayChainId}`);
  // Each line's AdminCap, owned by a recorded multisig and watched: the asset manager's, the connection's and the rate
  // limits' (what the Config's rate_limit_state_id names). The asset manager's fails on any use (moveFails): it adds
  // executors and switches the Config's package; the Config's listing sees a new executor too, and one executor field
  // must be recorded.
  const rateLimits = config ? objects.find((o) => o.object === config.fields.rate_limit_state_id) : undefined;
  const lines: [SuiObjectRecord | undefined, string, string][] = [
    [config, 'asset_manager', 'the asset manager'],
    [state, 'connectionv3', 'the connection'],
    [rateLimits, 'rate_limits', 'the rate limits'],
  ];
  for (const [holder, module, what] of lines) {
    if (!holder) continue;
    const type = `${holder.type.split('::')[0]}::${module}::AdminCap`;
    const cap = objects.find((o) => o.type === type);
    if (!cap || cap.owner.kind !== 'address' || !cap.watch) problems.push(`${TAG} ${sodax.name}: ${what}'s AdminCap (${type}) isn't recorded as an owned, watched cap`);
    else if (module === 'asset_manager' && cap.moveFails !== true) problems.push(`${TAG} ${cap.id}: a use of it must fail the check (moveFails): it adds executors and switches the Config's package`);
    else if (module === 'rate_limits' && cap.moveFails !== true) {
      // The rate limits' AdminCap may stay a notice only while every token's limit is recorded: the table's recorded
      // size, each entry a dynamic field of the table. With fewer, a raised limit on an unread token would pass.
      const table = holder.fields.token_configs as { id?: unknown; size?: unknown } | undefined;
      const size = typeof table?.size === 'string' && /^\d+$/u.test(table.size) ? Number(table.size) : null;
      const limits = typeof table?.id === 'string' ? new Set(objects.filter((o) => o.dynamicField?.parent === table.id).map((o) => o.object)).size : 0;
      if (size === null || limits < size) problems.push(`${TAG} ${cap.id}: ${limits} of the ${size ?? 'unknown number of'} token limits are recorded: record them all, or make a use of this cap fail the check (moveFails)`);
    }
  }
  if (config && !objects.some((o) => o.dynamicField?.parent === config.object && o.dynamicField.keyType.endsWith('::asset_manager::ExecutorKey'))) problems.push(`${TAG} ${sodax.name}: no executor of the Config is recorded`);
  // The UpgradeCap of each package version 11 links to (the framework's 0x1 and 0x2 aside), at the linked version.
  for (const l of pkg?.linkage ?? []) {
    if (/^0x0{63}[12]$/u.test(l.original)) continue;
    const c = on.find((p): p is SuiUpgradeCapRecord => p.kind === 'sui-upgrade-cap' && p.package === l.upgraded);
    if (!c) problems.push(`${TAG} ${sodax.name}: no UpgradeCap is recorded for the linked package ${l.upgraded}`);
    else if (c.version !== l.version) problems.push(`${TAG} ${c.id}: version ${c.version} isn't the linked version ${l.version}`);
  }
  return problems;
}

/**
 * A shared object's recorded listing, offline: required (a shared object without one would go unlisted); each field
 * in shape, listed once, in field id order; a value field with a struct name at the id its parent and name make;
 * every listed field's value read by a record of its own, unless the entry waives it in words (`unread`): a value
 * field by a dynamic-field record at its id under the same name, an object field by a record of its child (owned by
 * the field; the field object itself holds only the child's id, which the listing compares); and every dynamic field
 * recorded on its own (the executor) with this object as parent in the listing, by id and name.
 */
function suiListingProblems(p: SuiObjectRecord, sui: readonly SuiProgramRecord[]): string[] {
  const problems: string[] = [];
  if (p.owner.kind === 'shared' && p.dynamicFields === undefined) problems.push(`${TAG} ${p.id}: a shared object must record its dynamic fields (\`dynamicFields\`, \`[]\` for none)`);
  if (p.dynamicFields === undefined) return problems;
  if (p.owner.kind !== 'shared') problems.push(`${TAG} ${p.id}: only a shared object's dynamic fields are listed`);
  const ids = p.dynamicFields.map((f) => f.fieldId);
  if (ids.some((id, i) => i > 0 && id <= ids[i - 1]!)) problems.push(`${TAG} ${p.id}: its dynamic fields aren't in field id order, or one is there twice`);
  for (const f of p.dynamicFields) {
    const shape =
      /^0x[0-9a-f]{64}$/u.test(f.fieldId) &&
      /^(?:[0-9a-f]{2})+$/u.test(f.name) &&
      f.nameType !== '' &&
      f.valueType !== '' &&
      (f.kind === 'object' ? /^0x[0-9a-f]{64}$/u.test(f.childId ?? '') : f.kind === 'field' && f.childId === undefined) &&
      (f.unread === undefined || (typeof f.unread === 'string' && f.unread.trim() !== ''));
    if (!shape) {
      problems.push(`${TAG} ${p.id}: its dynamic field ${f.fieldId} is out of shape`);
      continue;
    }
    if (f.kind === 'field' && /^0x[0-9a-f]{64}::\w+::\w+$/u.test(f.nameType)) {
      let derived: string | null = null;
      try {
        derived = suiDynamicFieldId(p.object, f.nameType, f.name);
      } catch (e) {
        problems.push(`${TAG} ${p.id}: its dynamic field ${f.fieldId}: ${(e as Error).message}`);
      }
      if (derived !== null && derived !== f.fieldId) problems.push(`${TAG} ${p.id}: its dynamic field's name makes the id ${derived}, not ${f.fieldId}`);
    }
    if (f.unread !== undefined) continue; // waived in words on the entry
    const objects = sui.filter((c): c is SuiObjectRecord => c.kind === 'sui-object' && c.network === p.network);
    if (f.kind === 'field') {
      if (!objects.some((c) => c.object === f.fieldId && c.dynamicField?.parent === p.object && c.dynamicField.key === f.name && c.dynamicField.keyType === f.nameType)) {
        problems.push(`${TAG} ${p.id}: its dynamic field ${f.fieldId} has no record reading its value (a sui-object at that id, parent ${p.object}, the same key and key type), and no \`unread\` saying why none is needed`);
      }
    } else if (!objects.some((c) => c.object === f.childId && c.owner.kind === 'object' && c.owner.address === f.fieldId)) {
      problems.push(`${TAG} ${p.id}: its object field ${f.fieldId} has no record of its child ${f.childId} (owned by the field), and no \`unread\` saying why none is needed`);
    }
  }
  for (const c of sui) {
    if (c.kind !== 'sui-object' || c.network !== p.network || c.dynamicField?.parent !== p.object) continue;
    const f = p.dynamicFields.find((x) => x.fieldId === c.object);
    if (!f || f.name !== c.dynamicField.key || f.nameType !== c.dynamicField.keyType) problems.push(`${TAG} ${p.id}: its listing doesn't hold ${c.id} (${c.object}) under the same name`);
  }
  return problems;
}

/**
 * The Sui records' own problems, offline: each multisig's address is its members' hash; every cap's and every
 * address-owned object's owner is a recorded multisig of its network; a package's modules and linkage are in shape.
 */
export function suiRecordProblems(record: ReviewedProgramRecord): string[] {
  const problems: string[] = [];
  const sui = record.programs.filter((p): p is SuiProgramRecord => p.kind.startsWith('sui-'));
  const multisigs = sui.filter((p): p is SuiMultisigRecord => p.kind === 'sui-multisig');
  for (const m of multisigs) {
    let address: string | null = null;
    try {
      address = suiMultisigAddress(m.members, m.threshold);
    } catch (e) {
      problems.push(`${TAG} ${m.id}: ${(e as Error).message}`);
    }
    if (address !== null && address !== m.address) problems.push(`${TAG} ${m.id}: its members and threshold make ${address}, not ${m.address}: the keys or the address are wrong`);
    const weight = m.members.reduce((n, x) => n + x.weight, 0);
    if (m.threshold > weight) problems.push(`${TAG} ${m.id}: threshold ${m.threshold} is more than its members' weight ${weight}`);
  }
  const isAdmin = (network: ProgramNetwork, a: string) => multisigs.some((m) => m.network === network && m.address === a);
  for (const p of sui) {
    if (p.kind === 'sui-upgrade-cap' && !isAdmin(p.network, p.owner)) problems.push(`${TAG} ${p.id}: its owner ${p.owner} is no recorded multisig on ${JSON.stringify(p.network)}`);
    if (p.kind === 'sui-object' && p.dynamicField) {
      let derived: string | null = null;
      try {
        derived = suiDynamicFieldId(p.dynamicField.parent, p.dynamicField.keyType, p.dynamicField.key);
      } catch (e) {
        problems.push(`${TAG} ${p.id}: ${(e as Error).message}`);
      }
      if (derived !== null && derived !== p.object) problems.push(`${TAG} ${p.id}: its parent and key make the dynamic field ${derived}, not ${p.object}`);
      if (p.owner.kind !== 'object' || p.owner.address !== p.dynamicField.parent) problems.push(`${TAG} ${p.id}: a dynamic field must be owned by its parent ${p.dynamicField.parent}`);
      if (!sui.some((x) => x.kind === 'sui-object' && x.network === p.network && (x.object === p.dynamicField!.parent || (typeof x.fields.token_configs === 'object' && (x.fields.token_configs as { id?: unknown })?.id === p.dynamicField!.parent)))) problems.push(`${TAG} ${p.id}: its parent ${p.dynamicField.parent} is no recorded object or table`);
    }
    if (p.kind === 'sui-object') problems.push(...suiListingProblems(p, sui));
    if (p.kind === 'sui-object' && p.owner.kind === 'address' && !isAdmin(p.network, p.owner.address)) problems.push(`${TAG} ${p.id}: its owner ${p.owner.address} is no recorded multisig on ${JSON.stringify(p.network)}`);
    if (p.kind === 'sui-object' && (p.moving.some((k) => Object.hasOwn(p.fields, k)) || Object.keys(p.fields).length === 0)) problems.push(`${TAG} ${p.id}: a field is both compared and moving, or none is compared`);
    if ((p.kind === 'sui-upgrade-cap' || p.kind === 'sui-object') && !countOk(p.objectVersion, 1)) problems.push(`${TAG} ${p.id}: the record's objectVersion is ${JSON.stringify(p.objectVersion)}, not an object version`);
    if (p.kind === 'sui-package' && (Object.keys(p.modules).length === 0 || Object.values(p.modules).some((h) => !/^[0-9a-f]{64}$/u.test(h)) || p.linkage.length === 0)) problems.push(`${TAG} ${p.id}: its modules or linkage are missing or out of shape`);
  }
  return problems;
}

/** Where a person reads a Solana account's transactions. */
const SOLSCAN_ACCOUNT = (address: string): string => `https://solscan.io/account/${address}`;

/** The Solana records of a network: programs, accounts, multisigs. */
type SolanaRecordOf = SolanaProgramRecord | SolanaAccountRecord | SolanaSquadsRecord;

/** Every account one provider is asked for, each once, in the record's order: a program and its program data, an account, a multisig. */
function solanaAddresses(programs: readonly SolanaRecordOf[]): string[] {
  const out = new Set<string>();
  for (const p of programs) {
    if (p.kind === 'solana-program') out.add(p.program).add(p.programData);
    else if (p.kind === 'solana-account') out.add(p.address);
    else out.add(p.multisig);
  }
  return [...out];
}

/**
 * A Solana record's read on one provider, in the record's shape (the fields the check compares), and for a multisig
 * its transaction index. Throws ProgramReadError for an answer of the wrong kind: no account, a program whose program
 * data isn't the recorded one, an account that is a program, a layout that doesn't fit the bytes.
 */
export function solanaRecordView(p: SolanaRecordOf, accounts: ReadonlyMap<string, SolanaAccountRead | null>): { view: object; transactionIndex?: number } {
  const at = (a: string): SolanaAccountRead | null => {
    if (!accounts.has(a)) throw new ProgramReadError(`${a} wasn't read`);
    return accounts.get(a)!;
  };
  if (p.kind === 'solana-program') {
    const programData = programAccountData(at(p.program), p.program);
    if (programData !== p.programData) throw new ProgramReadError(`${p.program} names its code at ${programData}, the record says ${p.programData}`);
    const d = programDataOf(at(programData), programData);
    return { view: { program: p.program, programData, lastDeploySlot: d.lastDeploySlot, upgradeAuthority: d.upgradeAuthority, size: d.size, codeSha256: d.codeSha256 } };
  }
  if (p.kind === 'solana-account') {
    const a = at(p.address);
    if (a === null) throw new ProgramReadError(`${p.address}: no such account`);
    if (a.executable) throw new ProgramReadError(`${p.address} is a program, not an account`);
    const fields = decodeSolanaAccount(p.layout, a.data, p.address);
    return { view: { owner: a.owner, size: a.data.length, fields, ...(p.sha256 !== undefined ? { sha256: bytesToHex(sha256(a.data)) } : {}) } };
  }
  const m = decodeSquadsMultisig(at(p.multisig), p.multisig);
  return { view: { creator: m.creator, configAuthority: m.configAuthority, threshold: m.threshold, timeLock: m.timeLock, rentCollector: m.rentCollector, members: m.members }, transactionIndex: m.transactionIndex };
}

const squadsCounter = (net: SolanaNetworkRecord, p: SolanaSquadsRecord, slot: number): WatchedCounter => ({
  id: p.id,
  what: `the Squads multisig ${p.multisig} on ${net.name}`,
  field: 'transaction index (one more per proposal)',
  recorded: p.transactionIndex,
  min: 0,
  never: "A Squads multisig's transaction index never goes down",
  at: `about slot ${slot}`,
  moved: (from, to) => `${to - from} proposal${to - from === 1 ? ' has' : 's have'} been made since (index ${from + 1}${to - from === 1 ? '' : ` to ${to}`}).`,
  look: () => `its proposals, https://app.squads.so/squads/${p.multisig}/transactions (or ${SOLSCAN_ACCOUNT(p.multisig)}), for ${UNDONE_HINT} (an upgrade, a new authority, a member or threshold, a config or connection setting)`,
  accept: (to) => `in ${RECORD_FILE}, change \`transactionIndex: ${p.transactionIndex}\` in the ${p.id} entry to \`transactionIndex: ${to}\` (docs/operations.md "Sodax upgrade watch", "A notice")`,
});

/** A `notice` account's reads: a NOTICE when it changed, the providers disagree or it couldn't be read; never a failure. */
function solanaNoticeAccount(out: CheckState, p: SolanaAccountRecord, reads: readonly { label: string; read: object | null; why: string }[]): void {
  const ok = reads.filter((r): r is { label: string; read: object; why: string } => r.read !== null);
  const head = `${TAG} ${p.id}: ${p.name} ${p.address}`;
  const why = `${p.notice ?? ''} Informational, so not a failure by itself.`;
  if (ok.length < reads.length) {
    out.notices.push(`${head} couldn't be read (${reads.filter((r) => r.read === null).map((r) => `${r.label}: ${r.why}`).join('; ')}). ${why}\nLook at: run the check again later.`);
    return;
  }
  const diffs = ok.flatMap((r) => differences(p, r.read).map((k) => `${k} is ${show((r.read as Record<string, unknown>)[k])} on ${r.label}, the record says ${show((p as unknown as Record<string, unknown>)[k])}`));
  if (diffs.length === 0) return;
  out.notices.push(`${head} has changed since the record (${diffs.join('; ')}). ${why}\nLook at: ${SOLSCAN_ACCOUNT(p.address)} (its transactions), then record the new values in ${RECORD_FILE} in a reviewed PR (docs/operations.md "Sodax upgrade watch", "A notice").`);
}

async function checkSolana(out: CheckState, key: ProgramNetwork, net: SolanaNetworkRecord, programs: readonly SolanaRecordOf[], io: ProgramIo, clock: Clock): Promise<void> {
  const problem = providersProblem(net);
  if (problem) out.failures.push(problem);
  // Each provider on the recorded chain, its latest finalized block fresh, the two close; then every account at the
  // finalized commitment, no older than that provider's own latest.
  const live: { url: string; label: string; slot: number | null }[] = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    try {
      const h = await readSolanaHead(io, p.url);
      if (h.genesisHash !== net.genesisHash) throw new ProgramReadError(`${label} is on the chain of genesis ${h.genesisHash}, the record says ${net.name} (${net.genesisHash})`);
      const age = clock() - h.blockTime;
      if (age > MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest finalized slot ${h.slot} is ${age} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
      if (age < -MAX_HEAD_AGE_S) throw new ProgramReadError(`${label}'s latest finalized slot ${h.slot} is ${-age} s in the future: the answer is out of shape`);
      live.push({ url: p.url, label, slot: h.slot });
    } catch (e) {
      readFailed(out, `${TAG} ${net.name}: ${(e as Error).message}`, e, label, net.name);
      live.push({ url: p.url, label, slot: null });
    }
  }
  const gap = (xs: readonly number[]) => (xs.length < 2 ? 0 : Math.max(...xs) - Math.min(...xs));
  let allRead = live.every((l) => l.slot !== null);
  const heads = live.map((l) => l.slot).filter((s): s is number => s !== null);
  if (allRead && gap(heads) > net.maxHeightGap) {
    out.failures.push(`${TAG} ${net.name}: the providers' latest finalized slots are ${gap(heads)} apart (${live.map((l) => `${l.slot} on ${l.label}`).join(', ')}; at most ${net.maxHeightGap}): one is behind`);
    allRead = false;
  }
  const addresses = solanaAddresses(programs);
  const snapshots: { label: string; accounts: Map<string, SolanaAccountRead | null> | null; slot: number; why: string }[] = [];
  for (const l of live) {
    if (l.slot === null) {
      snapshots.push({ label: l.label, accounts: null, slot: 0, why: `no slot read on ${net.name} (above)` });
      continue;
    }
    try {
      const r = await readSolanaAccounts(io, l.url, addresses, l.slot);
      if (r.lastSlot - r.slot > net.maxHeightGap) throw new ProgramReadError(`${l.label} answered from slots ${r.lastSlot - r.slot} apart (${r.slot} to ${r.lastSlot}; at most ${net.maxHeightGap})`);
      snapshots.push({ label: l.label, accounts: new Map(addresses.map((a, i) => [a, r.accounts[i]!])), slot: r.slot, why: '' });
    } catch (e) {
      // Every record rests on this read: one failure line for the provider, as for its head.
      readFailed(out, `${TAG} ${net.name}: ${(e as Error).message}`, e, l.label, net.name);
      snapshots.push({ label: l.label, accounts: null, slot: 0, why: (e as Error).message });
      allRead = false;
    }
  }
  const slots = snapshots.filter((s) => s.accounts !== null).map((s) => s.slot);
  if (slots.length === 2 && gap(slots) > net.maxHeightGap) {
    out.failures.push(`${TAG} ${net.name}: the providers answered from slots ${gap(slots)} apart (${snapshots.map((s) => `${s.slot} on ${s.label}`).join(', ')}; at most ${net.maxHeightGap}): one is behind`);
    allRead = false;
  }
  const at = slots.length > 0 ? Math.min(...slots) : 0;
  for (const p of programs) {
    const reads: { label: string; read: object | null; why: string }[] = [];
    const counters: CounterRead[] = [];
    for (const s of snapshots) {
      if (s.accounts === null) {
        reads.push({ label: s.label, read: null, why: s.why });
        counters.push({ label: s.label, value: null, why: s.why });
        continue;
      }
      try {
        const v = solanaRecordView(p, s.accounts);
        out.lines.push(`  ${TAG}  ${p.name} on ${net.name} via ${s.label} at slot ${s.slot}: ${JSON.stringify(v.view)}${v.transactionIndex === undefined ? '' : `, transaction index ${v.transactionIndex}`}`);
        reads.push({ label: s.label, read: v.view, why: '' });
        counters.push({ label: s.label, value: v.transactionIndex ?? null, why: '' });
      } catch (e) {
        if (p.kind === 'solana-account' && p.notice !== undefined) reads.push({ label: s.label, read: null, why: (e as Error).message });
        else {
          readFailed(out, `${TAG} ${p.id}: ${s.label}: ${(e as Error).message}`, e, s.label, net.name);
          reads.push({ label: s.label, read: null, why: (e as Error).message });
          counters.push({ label: s.label, value: null, why: (e as Error).message });
          allRead = false;
        }
      }
    }
    if (p.kind === 'solana-account' && p.notice !== undefined) solanaNoticeAccount(out, p, reads);
    else judge(out, p.id, p, reads);
    if (p.kind === 'solana-squads') watchCounter(out, squadsCounter(net, p, at), counters);
  }
  if (allRead) out.at[key] = at;
}

/** Sodax's Solana row's accounts, each re-derived offline from its program and seeds: what the record must hold them at. */
function solanaDerived(row: SodaxSolanaNetwork): { what: string; recorded: string; derived: () => string }[] {
  const am = row.assetManager.program;
  return [
    { what: "the asset manager's program data", recorded: row.assetManager.programData, derived: () => solanaProgramDataOf(am) },
    { what: "the connection's program data", recorded: row.connection.programData, derived: () => solanaProgramDataOf(row.connection.program) },
    { what: "the asset manager's config (seed config-seed)", recorded: row.config, derived: () => solanaPda(['config-seed'], am) },
    { what: "the connection's config (seed config)", recorded: row.connection.config, derived: () => solanaPda(['config'], row.connection.program) },
    { what: 'the SOL vault (seed vault_native)', recorded: row.nativeVault, derived: () => solanaPda(['vault_native'], am) },
    ...Object.entries(row.tokenVaults).map(([mint, vault]) => ({ what: `the token vault of ${mint} (seeds vault_seed and the mint)`, recorded: vault, derived: () => solanaPda(['vault_seed', solanaKey(mint)], am) })),
  ];
}

/**
 * The record against core's Solana row (what the deposit reader pins) and gate 1's pins (SODAX_SOLANA_UPGRADE_PINS):
 * the asset manager and the connection at the row's program data, each program-data head (kind, last-deploy slot,
 * upgrade authority) and size equal to the pin; the asset manager's config at the row's address with the pin's size and
 * sha256, naming hub 146, the hub asset manager the record watches on Sonic, the row's connection, and a recorded
 * rate-limit program and state, and each token's limit under that program; the connection's config on relay id 1; the
 * vaults as the row names them, and each mint's account-creation fee; every account derived again from its seeds; each
 * upgrade authority and owner a recorded multisig's vault.
 */
export function solanaRowProblems(record: ReviewedProgramRecord, key: ProgramNetwork, row: SodaxSolanaNetwork, pins: typeof SODAX_SOLANA_UPGRADE_PINS = SODAX_SOLANA_UPGRADE_PINS): string[] {
  const problems: string[] = [];
  const on = record.programs.filter((p) => p.network === key);
  const progs = on.filter((p): p is SolanaProgramRecord => p.kind === 'solana-program');
  const accts = on.filter((p): p is SolanaAccountRecord => p.kind === 'solana-account');
  const vaults = new Set(on.flatMap((p) => (p.kind === 'solana-squads' ? p.vaults.map((v) => v.address) : [])));
  const account = (address: string, layout: SolanaAccountRecord['layout'], what: string): SolanaAccountRecord | undefined => {
    const r = accts.find((a) => a.address === address && a.layout === layout && a.notice === undefined);
    if (!r) problems.push(`${TAG} ${row.name}: Sodax's ${what} ${address} isn't recorded (a compared solana-account of layout ${layout})`);
    return r;
  };
  for (const d of solanaDerived(row)) {
    let derived = '';
    try {
      derived = d.derived();
    } catch (e) {
      derived = `(${(e as Error).message})`;
    }
    if (derived !== d.recorded) problems.push(`${TAG} ${row.name}: ${d.what} derives to ${derived}, but Sodax's row names ${d.recorded}`);
  }
  const pinned: [string, string, SodaxSolanaProgramPin][] = [
    [row.assetManager.program, row.assetManager.programData, pins.assetManager],
    [row.connection.program, row.connection.programData, pins.connection],
  ];
  for (const [program, programData, pin] of pinned) {
    const r = progs.find((p) => p.program === program);
    if (!r) {
      problems.push(`${TAG} ${row.name}: no program on it is Sodax's ${program}`);
      continue;
    }
    if (r.programData !== programData) problems.push(`${TAG} ${r.id}: its program data ${r.programData} isn't the row's ${programData}`);
    let head = '';
    try {
      head = programDataHead(r.lastDeploySlot, r.upgradeAuthority);
    } catch (e) {
      head = `(${(e as Error).message})`;
    }
    if (head !== pin.head || r.size !== pin.size) problems.push(`${TAG} ${r.id}: the record (last deployed in slot ${r.lastDeploySlot}, authority ${r.upgradeAuthority ?? 'none'}, ${r.size} bytes) isn't gate 1's pin (head ${pin.head}, ${pin.size} bytes): the watch and the vault's gate must hold the same reviewed code`);
  }
  for (const p of progs) {
    let derived = '';
    try {
      derived = solanaProgramDataOf(p.program);
    } catch (e) {
      derived = `(${(e as Error).message})`;
    }
    if (derived !== p.programData) problems.push(`${TAG} ${p.id}: ${p.program}'s program data derives to ${derived}, not ${p.programData}`);
    // Sodax's own programs answer to the multisig's vault; the Squads program the multisig runs on is Squads', and
    // must be recorded frozen (no authority): an authority there could change what the multisig lets its members do.
    if (p.program === SQUADS_V4_PROGRAM) {
      if (p.upgradeAuthority !== null) problems.push(`${TAG} ${p.id}: the Squads v4 program is recorded with the upgrade authority ${p.upgradeAuthority}: it must be recorded frozen (none), as read`);
    } else if (p.upgradeAuthority === null || !vaults.has(p.upgradeAuthority)) problems.push(`${TAG} ${p.id}: its upgrade authority ${p.upgradeAuthority ?? 'none'} is no recorded multisig vault on ${JSON.stringify(key)}`);
    if (!countOk(p.lastDeploySlot, 1) || !countOk(p.size, 46) || !/^[0-9a-f]{64}$/u.test(p.codeSha256)) problems.push(`${TAG} ${p.id}: its slot, size or code hash is out of shape`);
  }
  const config = account(row.config, 'sodax-asset-manager-config', "asset manager's config");
  if (config) {
    const f = config.fields;
    if (config.owner !== row.assetManager.program || config.size !== pins.config.size || config.sha256 !== pins.config.sha256) problems.push(`${TAG} ${config.id}: its owner, size or sha256 isn't gate 1's pin (${row.assetManager.program}, ${pins.config.size} bytes, ${pins.config.sha256})`);
    const hubManager = hubSettingsOf(record)?.contract.toLowerCase();
    if (f.hubChainId !== String(HUB.chainId) || f.hubChainId !== String(row.hub.chainId)) problems.push(`${TAG} ${config.id}: hubChainId isn't recorded as ${HUB.chainId}`);
    if (f.hubAssetManager !== row.hub.assetManager.toLowerCase() || hubManager === undefined || f.hubAssetManager !== hubManager) problems.push(`${TAG} ${config.id}: hubAssetManager ${f.hubAssetManager ?? 'missing'} isn't the row's ${row.hub.assetManager} and the hub asset manager the record watches on Sonic`);
    if (f.connectionProgram !== row.connection.program) problems.push(`${TAG} ${config.id}: connectionProgram isn't the row's connection ${row.connection.program}`);
    if (!vaults.has(f.owner ?? '')) problems.push(`${TAG} ${config.id}: its owner ${f.owner ?? 'missing'} is no recorded multisig vault`);
    const limit = progs.find((p) => p.program === f.rateLimitProgram);
    const state = accts.find((a) => a.address === f.rateLimitConfig && a.layout === 'sodax-rate-limit-state' && a.notice === undefined);
    if (!limit || !state || state.owner !== limit.program) problems.push(`${TAG} ${config.id}: its rate-limit program ${f.rateLimitProgram ?? 'missing'} and state ${f.rateLimitConfig ?? 'missing'} aren't both recorded (the program, and its state owned by it)`);
    else if (state.fields.assetManager !== row.assetManager.program || state.fields.connection !== row.connection.program) problems.push(`${TAG} ${state.id}: it doesn't name the row's asset manager and connection`);
    // Each token's limit on payouts (seeds "rate_limit" and the token; SOL's is all zero bytes), under the rate-limit
    // program the config names: recorded, owned by that program, for that token.
    if (limit) {
      for (const token of [SOLANA_SYSTEM_PROGRAM, ...Object.keys(row.tokenVaults)]) {
        let address = '';
        try {
          address = solanaPda(['rate_limit', solanaKey(token)], limit.program);
        } catch (e) {
          address = `(${(e as Error).message})`;
        }
        const what = `rate limit of ${token === SOLANA_SYSTEM_PROGRAM ? 'SOL' : token} (seeds rate_limit and the token)`;
        const r = account(address, 'sodax-rate-limit-config', what);
        if (r && (r.owner !== limit.program || r.fields.tokenMint !== token || r.fields.isInitialized !== 'true')) problems.push(`${TAG} ${r.id}: it isn't recorded as the ${what}, owned by ${limit.program} and initialized`);
      }
    }
  }
  // Each listed mint's account-creation fee (seeds "ta_creation_account_seed" and the mint), the asset manager's.
  for (const mint of Object.keys(row.tokenVaults)) {
    let address = '';
    try {
      address = solanaPda(['ta_creation_account_seed', solanaKey(mint)], row.assetManager.program);
    } catch (e) {
      address = `(${(e as Error).message})`;
    }
    const fee = account(address, 'sodax-token-account-fee', `account-creation fee of ${mint}`);
    if (fee && (fee.owner !== row.assetManager.program || fee.fields.token !== mint)) problems.push(`${TAG} ${fee.id}: it isn't recorded as the asset manager's account-creation fee of ${mint}`);
  }
  const conn = account(row.connection.config, 'sodax-connection-config', "connection's config");
  if (conn) {
    if (conn.owner !== row.connection.program) problems.push(`${TAG} ${conn.id}: its owner isn't the connection ${row.connection.program}`);
    if (conn.fields.chainId !== String(row.relayChainId)) problems.push(`${TAG} ${conn.id}: chainId isn't recorded as Solana's relay id ${row.relayChainId}`);
    if (!vaults.has(conn.fields.admin ?? '')) problems.push(`${TAG} ${conn.id}: its admin ${conn.fields.admin ?? 'missing'} is no recorded multisig vault`);
    problems.push(...solanaValidatorProblems(record, conn, row.relayChainId));
  }
  const sol = account(row.nativeVault, 'sodax-vault-native', 'SOL vault');
  if (sol && sol.owner !== row.assetManager.program) problems.push(`${TAG} ${sol.id}: its owner isn't the asset manager ${row.assetManager.program}`);
  for (const [mint, address] of Object.entries(row.tokenVaults)) {
    const v = account(address, 'token-account', `token vault of ${mint}`);
    if (v && (v.owner !== SOLANA_TOKEN_PROGRAM || v.fields.mint !== mint || v.fields.owner !== row.config || v.fields.delegate !== 'none' || v.fields.closeAuthority !== 'none')) problems.push(`${TAG} ${v.id}: it isn't recorded as a classic token account of ${mint}, owned by the config ${row.config}, with no delegate and no close authority`);
  }
  return problems;
}

/**
 * The hub's validators for `relay` as the record holds them, and only there: the storage record of the message layer
 * the hub asset manager's `connection` names, its `perChain[relay] validators length` word at the mapping entry's slot
 * (keccak256(pad(relay) ‖ pad(5))), and each `perChain[relay] validators[i]` word below that length at its array slot
 * (keccak256(entry) + i), holding an address. A word on another contract, past the length or at another slot counts
 * for nothing. Null when the hub settings or the message layer's record is missing: recordNetworkProblems says so.
 */
function hubValidatorsFor(record: ReviewedProgramRecord, relay: number): string[] | null {
  const hubStored = record.programs.filter((p): p is EvmStorageRecord => p.kind === 'evm-storage' && p.network === HUB.key);
  const connection = hubSettingsOf(record)?.words.find((w) => w.label === 'connection');
  if (!connection) return null;
  const layer = hubStored.find((p) => p.contract.toLowerCase() === wordAddress(connection.value));
  if (!layer) return null;
  const entry = mappingSlot(`0x${relay.toString(16)}`, 5);
  const length = layer.words.find((w) => w.label === `perChain[${relay}] validators length`);
  if (!length || BigInt(length.slot) !== BigInt(entry)) return [];
  const n = BigInt(length.value);
  const data = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(entry.slice(2))))}`);
  const out: string[] = [];
  for (const w of layer.words) {
    const m = /^perChain\[(\d+)\] validators\[(\d+)\]$/u.exec(w.label);
    if (!m || Number(m[1]) !== relay) continue;
    const i = BigInt(m[2]!);
    if (i < n && BigInt(w.slot) === data + i && /^0x0{24}[0-9a-f]{40}$/iu.test(w.value)) out.push(wordAddress(w.value));
  }
  return out;
}

/**
 * The Solana connection's validators held to the hub's: each recorded key (65 bytes, uncompressed secp256k1) is, as an
 * EVM address (the last 20 bytes of keccak256 of its 64 bytes after the 0x04), one of the validators the record holds
 * on Sonic for Solana's relay id; none twice, and the threshold between 1 and their number. A key no hub validator
 * holds would sign deliveries to Solana that no check links to Sodax's validators.
 */
function solanaValidatorProblems(record: ReviewedProgramRecord, conn: SolanaAccountRecord, relay: number): string[] {
  const listed = hubValidatorsFor(record, relay);
  if (listed === null) return [];
  const hub = new Set(listed);
  const keys = (conn.fields.validators ?? '').split(' ').filter((k) => k !== '' && k !== 'none');
  if (keys.length === 0) return [`${TAG} ${conn.id}: no validator is recorded`];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const k of keys) {
    if (!/^0x04[0-9a-f]{128}$/u.test(k)) {
      problems.push(`${TAG} ${conn.id}: the validator key ${k} isn't an uncompressed secp256k1 key (65 bytes, 0x04 first)`);
      continue;
    }
    const address = `0x${bytesToHex(keccak_256(hexToBytes(k.slice(4))).subarray(12))}`;
    if (seen.has(address)) problems.push(`${TAG} ${conn.id}: the validator ${address} is recorded twice`);
    seen.add(address);
    if (!hub.has(address)) problems.push(`${TAG} ${conn.id}: the validator key ${k.slice(0, 12)}… is the address ${address}, which isn't one of the hub's validators for relay id ${relay} recorded on Sonic (${[...hub].join(', ') || 'none'})`);
  }
  const threshold = Number(conn.fields.threshold);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > keys.length) problems.push(`${TAG} ${conn.id}: threshold ${conn.fields.threshold ?? 'missing'} isn't between 1 and its ${keys.length} validators`);
  return problems;
}

/**
 * The Solana records' own problems, offline: each multisig's vaults are its addresses for their indexes (derived, no
 * provider asked); its members, threshold and counter in shape; every address a Solana address; a `notice` account
 * says why in words.
 */
export function solanaRecordProblems(record: ReviewedProgramRecord): string[] {
  const problems: string[] = [];
  for (const p of record.programs) {
    if (p.kind === 'solana-squads') {
      // The multisig's rules are the Squads program's code: that program is recorded on the same network and compared.
      if (!record.programs.some((q) => q.kind === 'solana-program' && q.network === p.network && q.program === SQUADS_V4_PROGRAM)) problems.push(`${TAG} ${p.id}: the Squads v4 program ${SQUADS_V4_PROGRAM} it runs on isn't recorded on ${JSON.stringify(p.network)} (a compared solana-program: its code and upgrade authority)`);
      for (const v of p.vaults) {
        let derived = '';
        try {
          derived = squadsVault(p.multisig, v.index);
        } catch (e) {
          derived = `(${(e as Error).message})`;
        }
        if (derived !== v.address) problems.push(`${TAG} ${p.id}: its vault ${v.index} derives to ${derived}, not ${v.address}: the multisig or the vault is wrong`);
      }
      const keys = new Set(p.members.map((m) => m.member));
      if (p.vaults.length === 0 || keys.size !== p.members.length || p.members.some((m) => !Number.isInteger(m.permissions) || m.permissions < 0 || m.permissions > 7)) problems.push(`${TAG} ${p.id}: its vaults, members or permissions are out of shape`);
      if (!Number.isInteger(p.threshold) || p.threshold < 1 || p.threshold > p.members.length) problems.push(`${TAG} ${p.id}: threshold ${p.threshold} isn't between 1 and its ${p.members.length} members`);
      if (!countOk(p.transactionIndex, 0)) problems.push(`${TAG} ${p.id}: the record's transactionIndex is ${JSON.stringify(p.transactionIndex)}, not a transaction count`);
    }
    if (p.kind === 'solana-account' && p.notice !== undefined && p.notice.trim() === '') problems.push(`${TAG} ${p.id}: a notice-only account must say why in words`);
    // Only a published interface may be notice-only: nothing reads it, and its key can't touch the code. Any other
    // account a deposit or payout runs through is compared, its change a failure.
    if (p.kind === 'solana-account' && p.notice !== undefined && p.layout !== 'anchor-idl') problems.push(`${TAG} ${p.id}: only a published interface (layout anchor-idl) may be notice-only; a ${p.layout} account is compared`);
    if (p.kind === 'solana-account' && (Object.keys(p.fields).length === 0 || (p.sha256 !== undefined && !/^[0-9a-f]{64}$/u.test(p.sha256)))) problems.push(`${TAG} ${p.id}: no field is compared, or its sha256 is out of shape`);
    if (p.kind === 'solana-program' || p.kind === 'solana-account' || p.kind === 'solana-squads') {
      const addresses = p.kind === 'solana-program' ? [p.program, p.programData] : p.kind === 'solana-account' ? [p.address, p.owner] : [p.multisig, ...p.vaults.map((v) => v.address)];
      for (const a of addresses) {
        try {
          solanaKey(a);
        } catch {
          problems.push(`${TAG} ${p.id}: ${JSON.stringify(a)} is not a Solana address`);
        }
      }
    }
  }
  return problems;
}

/** Where a record sits: the one address (or object) on its network that no other record of its kind may share. */
function recordAddressOf(p: ReviewedProgramRecord['programs'][number]): string {
  switch (p.kind) {
    case 'evm-proxy':
      return p.proxy;
    case 'evm-safe':
    case 'evm-key':
    case 'sui-multisig':
    case 'solana-account':
      return p.address;
    case 'stellar-contract':
    case 'evm-storage':
      return p.contract;
    case 'evm-pointed-code':
      return `${p.holder} slot ${p.slot}`;
    case 'sui-package':
      return p.package;
    case 'sui-upgrade-cap':
      return p.cap;
    case 'sui-object':
      return p.object;
    case 'solana-program':
      return p.program;
    case 'solana-squads':
      return p.multisig;
  }
}

/** Sodax's hub, as the record keys it: Sonic, chain 146. */
const HUB = { key: 'sonic', chainId: 146 } as const;

/**
 * The one proxy whose owner may be a plain key: Sodax's hub manager on Sonic, owned by `hubAdmin`, a known risk the
 * Tech Lead accepted (2026-12-21). Only this record (its id, network and proxy), only this owner, and only with its
 * pending owner recorded as none: any other proxy owned by a key, or this one owned by another key, fails the record.
 */
export const PLAIN_KEY_OWNER = { id: 'sodax-hub-manager', network: HUB.key, proxy: HUB_MANAGER, owner: HUB_ADMIN } as const;
/** The hub asset manager's settings record, whose `connection` is the hub's message layer. */
const HUB_ASSET_MANAGER_SETTINGS_ID = 'sodax-hub-asset-manager-settings';
/** The hub asset manager's settings, found by their record's id (never the first Sonic record with a `connection`). */
function hubSettingsOf(record: ReviewedProgramRecord): EvmStorageRecord | undefined {
  return record.programs.find((p): p is EvmStorageRecord => p.kind === 'evm-storage' && p.id === HUB_ASSET_MANAGER_SETTINGS_ID && p.network === HUB.key);
}
/** The hub manager's slot 0, pinned raw (its code is unverified): the message layer it sends through. */
export const HUB_MANAGER_SLOT0 = { id: 'sodax-hub-manager-settings', label: 'hub manager slot 0 (message layer)' } as const;
const isPlainKeyOwner = (p: EvmProxyRecord): boolean =>
  p.id === PLAIN_KEY_OWNER.id && p.network === PLAIN_KEY_OWNER.network && p.proxy.toLowerCase() === PLAIN_KEY_OWNER.proxy && p.owner.toLowerCase() === PLAIN_KEY_OWNER.owner && p.pendingOwner?.toLowerCase() === ZERO_ADDRESS;

/**
 * The Solana and Sui rate limits' hub fields held to the hub manager's record, offline: each rate-limit state's
 * `hubManager` is the recorded hub manager's proxy and its `hubAdmin` that proxy's owner (Solana as 0x-hex, Sui as the
 * 20 bytes in base64; each state the one its network's asset manager config names). A state naming another contract or key
 * would take admin messages the watch doesn't follow. And the hub manager's slot 0 is recorded, as the hub's message
 * layer.
 */
export function hubManagerTieProblems(record: ReviewedProgramRecord, networks: readonly WatchedSodaxNetwork[] = WATCHED_SODAX_NETWORKS): string[] {
  const problems: string[] = [];
  const manager = record.programs.find((p): p is EvmProxyRecord => p.kind === 'evm-proxy' && p.id === PLAIN_KEY_OWNER.id && p.network === HUB.key);
  const want = manager ? { hubManager: manager.proxy.toLowerCase(), hubAdmin: manager.owner.toLowerCase() } : null;
  const hexOfBase64 = (v: unknown): string => {
    if (typeof v !== 'string' || !/^[A-Za-z0-9+/]{27}=$/u.test(v)) return `${JSON.stringify(v) ?? 'missing'} (not 20 bytes in base64)`;
    return `0x${Buffer.from(v, 'base64').toString('hex')}`;
  };
  const tie = (id: string, fields: Record<'hubManager' | 'hubAdmin', string>, names: Record<'hubManager' | 'hubAdmin', string>): void => {
    if (want === null) {
      problems.push(`${TAG} ${id}: it names the hub manager ${fields.hubManager}, but the record watches no hub manager on Sonic (an evm-proxy ${PLAIN_KEY_OWNER.id})`);
      return;
    }
    for (const k of ['hubManager', 'hubAdmin'] as const) {
      if (fields[k] !== want[k]) problems.push(`${TAG} ${id}: ${names[k]} is ${fields[k]}, not the ${k === 'hubManager' ? 'hub manager' : "hub manager's owner"} ${want[k]} the record watches on Sonic (${PLAIN_KEY_OWNER.id})`);
    }
  };
  // Each network's rate-limit state is found by the address its asset manager's config names (Solana's
  // `rateLimitConfig`, Sui's `rate_limit_state_id`), never by its recorded layout or type. A config or state not
  // recorded fails in the network row's own rules.
  // Each plain key the hub names (the hub manager's owner, each rate-limit state's signers) is watched for code
  // appearing at it: an evm-key record on Sonic.
  const keyed = (id: string, what: string, address: string): void => {
    if (!record.programs.some((p) => p.kind === 'evm-key' && p.network === HUB.key && p.address.toLowerCase() === address)) problems.push(`${TAG} ${id}: ${what} ${address} has no evm-key record on Sonic (no code at it, watched)`);
  };
  if (manager) keyed(PLAIN_KEY_OWNER.id, 'its owner', manager.owner.toLowerCase());
  for (const n of networks) {
    if (n.kind !== 'solana' || !Object.hasOwn(record.networks, n.id)) continue;
    const accounts = record.programs.filter((p): p is SolanaAccountRecord => p.kind === 'solana-account' && p.network === n.id);
    const config = accounts.find((a) => a.address === n.config);
    const named = config?.fields.rateLimitConfig;
    // A rate-limit state no config names: nothing ties it, so it may not be recorded as if it were watched.
    for (const a of accounts) if (a.layout === 'sodax-rate-limit-state' && a.address !== named) problems.push(`${TAG} ${a.id}: it is recorded as a rate-limit state, but the asset manager config names ${named ?? 'none'}`);
    const state = config ? accounts.find((a) => a.address === named) : undefined;
    if (!state) continue;
    tie(state.id, { hubManager: String(state.fields.hubManager ?? 'missing').toLowerCase(), hubAdmin: String(state.fields.hubAdmin ?? 'missing').toLowerCase() }, { hubManager: 'hubManager', hubAdmin: 'hubAdmin' });
    keyed(state.id, 'its hubSigners', String(state.fields.hubSigners ?? 'missing').toLowerCase());
  }
  for (const n of networks) {
    if (n.kind !== 'sui' || !Object.hasOwn(record.networks, n.id)) continue;
    const objects = record.programs.filter((p): p is SuiObjectRecord => p.kind === 'sui-object' && p.network === n.id);
    const config = objects.find((o) => o.object === n.config.objectId);
    const named = config?.fields.rate_limit_state_id;
    for (const o of objects) if (o.type.endsWith('::rate_limits::Config') && o.object !== named) problems.push(`${TAG} ${o.id}: it is recorded as the rate limits' Config, but the asset manager's Config names ${typeof named === 'string' ? named : 'none'}`);
    const state = config ? objects.find((o) => o.object === named) : undefined;
    if (!state) continue;
    const f = state.fields as Record<string, unknown>;
    tie(state.id, { hubManager: hexOfBase64(f.hub_manager), hubAdmin: hexOfBase64(f.hub_admin) }, { hubManager: 'hub_manager', hubAdmin: 'hub_admin' });
    const signers = Array.isArray(f.hub_signers) ? f.hub_signers : [f.hub_signers];
    for (const s of signers) keyed(state.id, 'its hub_signers entry', hexOfBase64(s));
  }
  // The hub manager's slot 0 (the message layer it sends through), pinned raw: recorded, on the hub manager, as the
  // message layer the hub asset manager's settings name.
  if (manager) {
    const hubLayer = hubSettingsOf(record)?.words.find((w) => w.label === 'connection')?.value.toLowerCase();
    const slot0 = record.programs.find((p): p is EvmStorageRecord => p.kind === 'evm-storage' && p.id === HUB_MANAGER_SLOT0.id);
    const where = `${TAG} ${HUB_MANAGER_SLOT0.id}`;
    if (!slot0) problems.push(`${TAG} ${PLAIN_KEY_OWNER.id}: its slot 0 (the message layer it sends through) isn't recorded (an evm-storage ${HUB_MANAGER_SLOT0.id})`);
    else {
      const w = slot0.words.find((x) => x.label === HUB_MANAGER_SLOT0.label);
      if (slot0.network !== HUB.key || slot0.contract.toLowerCase() !== manager.proxy.toLowerCase()) problems.push(`${where}: it isn't on the hub manager ${manager.proxy} on Sonic`);
      if (!w || BigInt(w.slot) !== 0n || slot0.words.length !== 1) problems.push(`${where}: it must hold one word, ${JSON.stringify(HUB_MANAGER_SLOT0.label)} at slot 0x0`);
      else if (hubLayer === undefined) problems.push(`${where}: no hub asset manager settings (${HUB_ASSET_MANAGER_SETTINGS_ID}) with a connection word are recorded to hold slot 0 to`);
      else if (w.value.toLowerCase() !== hubLayer) problems.push(`${where}: slot 0 is recorded as ${w.value}, not the message layer the hub asset manager's settings name (${hubLayer})`);
    }
  }
  return problems;
}

/** A 32-byte storage word's low 20 bytes, as a lowercase address. */
const wordAddress = (w: string): string => `0x${w.slice(-40).toLowerCase()}`;
/** A 20-byte `bytes` value as Solidity stores it short, in one word: the bytes, then 2 × 20 at the end. */
const shortBytesWord = (address: string): string => `0x${address.slice(2).toLowerCase()}${'0'.repeat(22)}28`;

/**
 * Where the record disagrees with Sodax's own tables (packages/core's sodax-networks.ts and sodax-hub-assets.ts, what
 * the reviewed calls read with), before any provider is asked. A record keyed or shaped wrongly would otherwise pass:
 * Sodax's EVM spokes share one proxy, implementation and code hash, and one message layer address.
 * - Networks: the hub keyed `sonic` on chain 146; every other key a Sodax network id, of that network's kind, with its
 *   name and chain id (EVM) or passphrase (Stellar), and a program on it at that network's asset manager; every Sodax
 *   network in the record.
 * - The hub asset manager's settings (the storage record on Sonic with a `connection` word): for every Sodax network,
 *   its `relayMode[relay id]` and `spokeAssetManager[relay id]` (for an EVM network, its asset manager), and for every
 *   hub asset of the table an `assets[relay id][…]` word naming it.
 * - The message layer (what `connection` names): its proxy and its validator set recorded on the hub and on every EVM
 *   spoke, and the hub's validator set holding one per Sodax network (`perChain[relay id]`).
 * - Ownership: a storage record's contract and a pointed code's holder are recorded proxies of the same network; each
 *   proxy's owner is a Safe or a proxy recorded on the same network; each Safe owns a recorded proxy on its network.
 */
/**
 * A network the watch records: every Sodax network. EVM and Stellar first; Sui since piece M5c (its hub words for relay
 * id 21 since piece M5d, once an entry names Sui); Solana since piece M6c (its programs, accounts and multisig, and its
 * hub words for relay id 1 always).
 */
export type WatchedSodaxNetwork = SodaxNetwork;
/** The Sodax networks the watch records: all of them. */
export const WATCHED_SODAX_NETWORKS: readonly WatchedSodaxNetwork[] = SODAX_NETWORKS;
/** The hub assets whose hub words the record holds: all of them. */
export const WATCHED_SODAX_HUB_ASSETS: readonly SodaxHubAsset[] = SODAX_HUB_ASSETS;

/**
 * Solana's `spokeAssetManager[1]` on the hub: a long Solidity `bytes` holding the asset manager program's 32-byte id,
 * so the length word (2 × 32 + 1) at the slot and one data word at keccak256(slot), both held to the row's program id;
 * no data word past it.
 */
function solanaSpokeWordProblems(settings: EvmStorageRecord, relay: number, n: SodaxSolanaNetwork): string[] {
  const where = `${TAG} ${settings.id}: spokeAssetManager[${relay}]`;
  let id: string;
  try {
    id = `0x${bytesToHex(solanaKey(n.assetManager.program))}`;
  } catch {
    return [`${where}: the row's asset manager ${n.assetManager.program} is not a Solana address`];
  }
  const base = mappingSlot(`0x${relay.toString(16)}`, 3);
  const want = [
    { label: `spokeAssetManager[${relay}]`, slot: BigInt(base), value: `0x${(65).toString(16).padStart(64, '0')}` },
    { label: `spokeAssetManager[${relay}] data 0`, slot: BigInt(`0x${bytesToHex(keccak_256(hexToBytes(base.slice(2))))}`), value: id },
  ];
  const problems: string[] = [];
  for (const w of want) {
    const got = settings.words.find((x) => x.label === w.label);
    if (!got || BigInt(got.slot) !== w.slot || got.value.toLowerCase() !== w.value) problems.push(`${where}: ${w.label} isn't recorded as the program id ${n.assetManager.program} (32 bytes) at its own slot`);
  }
  if (settings.words.some((x) => x.label.startsWith(`spokeAssetManager[${relay}] data `) && !want.some((w) => w.label === x.label))) problems.push(`${where}: data words past the id's end are recorded`);
  return problems;
}

/**
 * Solana's `assets[1][token]` words: each of the row's hub assets at the slot its own key makes (32 zero bytes for
 * SOL, the mint's 32 bytes for a token: keccak256(key ‖ keccak256(pad(1) ‖ pad(4)))), naming that hub asset.
 */
function solanaAssetWordProblems(settings: EvmStorageRecord, relay: number, assets: readonly SodaxHubAsset[]): string[] {
  const inner = mappingSlot(`0x${relay.toString(16)}`, 4).slice(2);
  const problems: string[] = [];
  for (const h of assets) {
    let key: string;
    try {
      key = h.spoke === 'native' ? '00'.repeat(32) : bytesToHex(solanaKey(h.spoke));
    } catch {
      problems.push(`${TAG} ${settings.id}: the hub asset ${h.hubAsset}'s Solana token ${h.spoke} is not a Solana address`);
      continue;
    }
    const slot = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(key + inner)))}`);
    const w = settings.words.find((x) => BigInt(x.slot) === slot);
    if (!w || w.value.toLowerCase() !== `0x${h.hubAsset.slice(2).toLowerCase().padStart(64, '0')}`) problems.push(`${TAG} ${settings.id}: no assets[${relay}][${h.symbol}] word at its key's slot names the hub asset ${h.hubAsset}`);
  }
  return problems;
}

/**
 * Sui's `spokeAssetManager[relay]` on the hub: a long Solidity `bytes` holding the UTF-8 text
 * "{the Config's type origin}::asset_manager::{the Config's id}" (as @sodax/types names the asset manager). The text is
 * derived from the record's own Config (its type's package, which must equal its `publisher.package`), never from the
 * word itself, and the length word (2 × length + 1) and every data word (at keccak256(slot) + i) are held to it, slot
 * and value, so a word re-pointed to another package or Config, or one missing, fails.
 */
function suiSpokeWordProblems(record: ReviewedProgramRecord, settings: EvmStorageRecord, relay: number, n: SodaxSuiNetwork): string[] {
  const where = `${TAG} ${settings.id}: spokeAssetManager[${relay}]`;
  const config = record.programs.find((p): p is SuiObjectRecord => p.kind === 'sui-object' && p.network === n.id && p.object === n.config.objectId);
  const origin = config?.type.split('::')[0];
  const publisher = (config?.fields as { publisher?: { package?: unknown } } | undefined)?.publisher?.package;
  if (!config || !origin || !/^0x[0-9a-f]{64}$/u.test(origin) || publisher !== origin.slice(2)) return [`${where}: no recorded Config of ${n.name} ${n.config.objectId} whose type's package is its publisher's, to derive the word from`];
  const text = Array.from(new TextEncoder().encode(`${origin}::asset_manager::${n.config.objectId}`), (b) => b.toString(16).padStart(2, '0')).join('');
  const length = text.length / 2;
  const base = mappingSlot(`0x${relay.toString(16)}`, 3);
  const dataAt = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(base.slice(2))))}`);
  const want = [
    { label: `spokeAssetManager[${relay}]`, slot: BigInt(base), value: `0x${(length * 2 + 1).toString(16).padStart(64, '0')}` },
    ...Array.from({ length: Math.ceil(length / 32) }, (_, i) => ({ label: `spokeAssetManager[${relay}] data ${i}`, slot: dataAt + BigInt(i), value: `0x${text.slice(i * 64, i * 64 + 64).padEnd(64, '0')}` })),
  ];
  const problems: string[] = [];
  for (const w of want) {
    const got = settings.words.find((x) => x.label === w.label);
    if (!got || BigInt(got.slot) !== w.slot || got.value.toLowerCase() !== w.value) problems.push(`${where}: ${w.label} isn't recorded as the text ${origin}::asset_manager::${n.config.objectId} (${length} bytes) at its own slot`);
  }
  const extra = settings.words.filter((x) => x.label.startsWith(`spokeAssetManager[${relay}] data `) && !want.some((w) => w.label === x.label));
  if (extra.length > 0) problems.push(`${where}: data words past the text's end are recorded (${extra.map((x) => x.label).join(', ')})`);
  return problems;
}

export function recordNetworkProblems(
  record: ReviewedProgramRecord,
  networks: readonly WatchedSodaxNetwork[] = WATCHED_SODAX_NETWORKS,
  hubAssets: readonly SodaxHubAsset[] = WATCHED_SODAX_HUB_ASSETS,
  entries: readonly { readonly id: string; readonly network: string; readonly code: readonly string[] }[] = REVIEWED_PROGRAMS,
): string[] {
  const problems: string[] = [];
  // Each record once: a repeated id, or a second record of a kind at one address on one network, would let a lookup
  // take a copy the check doesn't read (or read one twice).
  const ids = new Set<string>();
  const places = new Map<string, string>();
  for (const p of record.programs) {
    if (ids.has(p.id)) problems.push(`${TAG} ${p.id}: the id is recorded more than once`);
    ids.add(p.id);
    const raw = recordAddressOf(p);
    const place = `${p.kind} ${JSON.stringify(p.network)} ${raw.startsWith('0x') ? raw.toLowerCase() : raw}`;
    const first = places.get(place);
    if (first !== undefined && first !== p.id) problems.push(`${TAG} ${p.id}: ${first} is already a ${p.kind} record of ${raw} on ${JSON.stringify(p.network)}`);
    else places.set(place, p.id);
  }
  // The guard for Sui's entries (piece M5d): once any entry is on Sui or names a Sui record, the hub's words for a Sui
  // network (relay id 21: relayMode, spokeAssetManager, assets for each of its hub assets, the validator set) are held
  // like any other network's, so a Sui entry can't stand without them.
  const suiRecords = new Set(record.programs.filter((p) => p.kind.startsWith('sui-')).map((p) => p.id));
  const suiHub = entries.some((e) => networks.some((n) => n.kind === 'sui' && n.id === e.network) || e.code.some((c) => suiRecords.has(c)));
  const skipHub = (n: WatchedSodaxNetwork): boolean => n.kind === 'sui' && !suiHub;
  const assetsOf = (n: WatchedSodaxNetwork): readonly SodaxHubAsset[] => (n.kind === 'sui' ? SODAX_HUB_ASSETS : hubAssets).filter((x) => x.network === n.id);
  /** Keys that name the hub or a Sodax network rightly: only those are held to the shape below. */
  const good = new Set<ProgramNetwork>();
  const hub = Object.hasOwn(record.networks, HUB.key) ? record.networks[HUB.key] : undefined;
  if (hub?.kind !== 'evm' || hub.chainId !== HUB.chainId) problems.push(`${TAG}: the record has no hub network "${HUB.key}" on chain ${HUB.chainId}`);
  else good.add(HUB.key);
  for (const [key, net] of Object.entries(record.networks)) {
    if (key === HUB.key) continue;
    const sodax = networks.find((n) => n.id === key);
    if (!sodax) {
      problems.push(`${TAG} ${net.name}: the record keys it ${JSON.stringify(key)}, which is no Sodax network`);
      continue;
    }
    const same =
      sodax.kind === 'evm'
        ? net.kind === 'evm' && net.chainId === sodax.chainId
        : sodax.kind === 'stellar'
          ? net.kind === 'stellar' && net.networkPassphrase === sodax.networkPassphrase
          : sodax.kind === 'sui'
            ? net.kind === 'sui' && net.chainIdentifier === sodax.chainIdentifier
            : net.kind === 'solana' && net.genesisHash === sodax.genesisHash;
    if (!same || net.name !== sodax.name) {
      const where = (n: ProgramNetworkRecord | SodaxNetwork): string =>
        n.kind === 'evm' ? `chain ${n.chainId}` : n.kind === 'stellar' ? `network ${JSON.stringify(n.networkPassphrase)}` : n.kind === 'solana' ? `Solana genesis ${JSON.stringify(n.genesisHash)}` : `Sui chain ${JSON.stringify(n.chainIdentifier)}`;
      const was = where(net);
      const is = where(sodax);
      problems.push(`${TAG} ${net.name}: keyed ${JSON.stringify(key)} on ${was}, but Sodax's ${JSON.stringify(key)} is ${sodax.name} on ${is}`);
      continue;
    }
    good.add(key);
    if (sodax.kind === 'sui') {
      problems.push(...suiRowProblems(record, key, sodax));
      continue;
    }
    if (sodax.kind === 'solana') {
      problems.push(...solanaRowProblems(record, key, sodax));
      continue;
    }
    const manager = sodax.assetManager.toLowerCase();
    const onIt = record.programs.filter((p) => p.network === key);
    if (!onIt.some((p) => (p.kind === 'evm-proxy' ? p.proxy.toLowerCase() === manager : p.kind === 'stellar-contract' ? p.contract.toLowerCase() === manager : false))) {
      problems.push(`${TAG} ${net.name}: no program on it is Sodax's asset manager ${sodax.assetManager}`);
    }
  }
  for (const n of networks) if (!Object.hasOwn(record.networks, n.id)) problems.push(`${TAG}: the record has no network for Sodax's ${n.name} (${JSON.stringify(n.id)})`);

  const proxies = record.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy');
  const proxyOn = (network: ProgramNetwork, address: string) => proxies.find((p) => p.network === network && p.proxy.toLowerCase() === address.toLowerCase());
  const stored = record.programs.filter((p): p is EvmStorageRecord => p.kind === 'evm-storage');
  const wordOf = (r: EvmStorageRecord, label: string) => r.words.find((w) => w.label === label);

  // The hub asset manager's settings: every Sodax network and every hub asset of the table.
  const settings = hubSettingsOf(record);
  if (!settings || wordOf(settings, 'connection') === undefined) problems.push(`${TAG}: the record watches no hub asset manager settings on Sonic (a storage record ${HUB_ASSET_MANAGER_SETTINGS_ID} with a "connection" word)`);
  else {
    for (const n of networks) {
      if (skipHub(n)) continue; // a Sui network with no entry and no record naming it: its hub words aren't required
      const relay = n.relayChainId;
      if (!wordOf(settings, `relayMode[${relay}]`)) problems.push(`${TAG} ${settings.id}: no relayMode[${relay}] word for Sodax's ${n.name}`);
      const spoke = wordOf(settings, `spokeAssetManager[${relay}]`);
      if (!spoke || (n.kind === 'evm' && spoke.value.toLowerCase() !== shortBytesWord(n.assetManager))) problems.push(`${TAG} ${settings.id}: spokeAssetManager[${relay}] isn't recorded as Sodax's ${n.name} asset manager ${n.kind === 'sui' ? n.assetManager.package : n.kind === 'solana' ? n.assetManager.program : n.assetManager}`);
      else if (n.kind === 'sui') problems.push(...suiSpokeWordProblems(record, settings, relay, n));
      else if (n.kind === 'solana') problems.push(...solanaSpokeWordProblems(settings, relay, n));
      if (n.kind === 'solana') problems.push(...solanaAssetWordProblems(settings, relay, assetsOf(n)));
      for (const h of assetsOf(n)) {
        if (!settings.words.some((w) => w.label.startsWith(`assets[${relay}][`) && wordAddress(w.value) === h.hubAsset.toLowerCase() && /^0x0{24}/u.test(w.value))) {
          problems.push(`${TAG} ${settings.id}: no assets[${relay}][…] word names the hub asset ${h.hubAsset} (${n.name} ${h.symbol})`);
        }
      }
    }
    // The message layer `connection` names: on the hub and on every EVM spoke, its proxy and its validator set. A spoke
    // whose message layer has its own address (BNB Chain's) names it in its network record.
    const layer = wordAddress(wordOf(settings, 'connection')!.value);
    for (const [key, net] of Object.entries(record.networks)) {
      if (net.kind !== 'evm' || !good.has(key)) continue;
      const own = key === HUB.key ? layer : (net.messageLayer?.toLowerCase() ?? layer);
      if (!proxyOn(key, own) || !stored.some((r) => r.network === key && r.contract.toLowerCase() === own)) problems.push(`${TAG} ${net.name}: the message layer ${own} isn't recorded on it (its proxy and its validator set)`);
      if (key === HUB.key) continue;
      // The spoke asset manager's own settings (PR 509's review): the Safe re-points `connection` and `rateLimit` with no
      // upgrade. Its `connection` must be this network's message layer above, its `rateLimit` a proxy recorded here.
      const sodax = networks.find((n) => n.id === key);
      if (sodax?.kind !== 'evm') continue;
      const am = sodax.assetManager.toLowerCase();
      const mine = stored.find((r) => r.network === key && r.contract.toLowerCase() === am);
      const conn = mine && wordOf(mine, 'connection');
      const limit = mine && wordOf(mine, 'rateLimit');
      if (!mine || !conn || !limit || !wordOf(mine, 'hubAssetManager') || !wordOf(mine, 'hubChainId')) {
        problems.push(`${TAG} ${net.name}: its asset manager ${sodax.assetManager}'s settings aren't recorded (a storage record with its connection, rateLimit, hubAssetManager and hubChainId words)`);
        continue;
      }
      if (BigInt(conn.slot) !== 0n || conn.value.toLowerCase() !== `0x${own.slice(2).padStart(64, '0')}`) problems.push(`${TAG} ${mine.id}: connection isn't recorded as ${net.name}'s message layer ${own} (slot 0)`);
      if (BigInt(limit.slot) !== 1n || !/^0x0{24}/u.test(limit.value) || !proxyOn(key, wordAddress(limit.value))) problems.push(`${TAG} ${mine.id}: rateLimit ${wordAddress(limit.value)} (slot 1) is no recorded proxy on ${JSON.stringify(key)}`);
      const hamWord = wordOf(mine, 'hubAssetManager')!;
      if (BigInt(hamWord.slot) !== 2n || hamWord.value.toLowerCase() !== shortBytesWord(settings.contract)) problems.push(`${TAG} ${mine.id}: hubAssetManager isn't recorded as the hub asset manager ${settings.contract} (slot 2)`);
      const chainWord = wordOf(mine, 'hubChainId')!;
      if (BigInt(chainWord.slot) !== 3n || BigInt(chainWord.value) !== BigInt(HUB.chainId)) problems.push(`${TAG} ${mine.id}: hubChainId isn't recorded as ${HUB.chainId} (slot 3)`);
    }
    const hubValidators = stored.find((r) => r.network === HUB.key && r.contract.toLowerCase() === layer);
    if (hubValidators) {
      for (const n of networks) {
        if (skipHub(n)) continue;
        if (!wordOf(hubValidators, `perChain[${n.relayChainId}] validators length`) || !wordOf(hubValidators, `perChain[${n.relayChainId}] threshold`)) problems.push(`${TAG} ${hubValidators.id}: no validator set for Sodax's ${n.name} (perChain[${n.relayChainId}])`);
      }
    }
  }

  // A storage record's words: each slot in shape (hex, at most 32 bytes), one word per slot and one per label. A second
  // word at a slot would hold a second value for one word. A second word under a label would hide the first: the read
  // keeps one value per label (the last), while these rules see the first, so the first's slot could change unseen.
  for (const r of stored) {
    const slots = new Map<bigint, string>();
    const labels = new Set<string>();
    for (const w of r.words) {
      if (labels.has(w.label)) problems.push(`${TAG} ${r.id}: the label ${w.label} is recorded twice`);
      labels.add(w.label);
      if (typeof w.slot !== 'string' || !/^0x[0-9a-f]{1,64}$/iu.test(w.slot)) {
        problems.push(`${TAG} ${r.id}: ${w.label}'s slot ${JSON.stringify(w.slot)} is out of shape (0x and 1 to 64 hex digits)`);
        continue;
      }
      const at = BigInt(w.slot);
      const first = slots.get(at);
      if (first === undefined) slots.set(at, w.label);
      else problems.push(`${TAG} ${r.id}: slot ${w.slot} is recorded twice (${first} and ${w.label})`);
    }
  }

  // Ownership, on each record's own network.
  for (const p of record.programs) {
    if (p.kind === 'evm-storage' && !proxyOn(p.network, p.contract)) problems.push(`${TAG} ${p.id}: ${p.contract} is no recorded proxy on ${JSON.stringify(p.network)}`);
    if (p.kind === 'evm-pointed-code' && !proxyOn(p.network, p.holder)) problems.push(`${TAG} ${p.id}: ${p.holder} is no recorded proxy on ${JSON.stringify(p.network)}`);
  }
  for (const p of record.programs) {
    if (p.kind !== 'evm-key') continue;
    // A key on a network the record doesn't hold fails in the network rules.
    if (!Object.hasOwn(record.networks, p.network)) continue;
    if (record.networks[p.network]?.kind !== 'evm' || !/^0x[0-9a-f]{40}$/u.test(p.address) || p.code !== 'none') problems.push(`${TAG} ${p.id}: a plain key is recorded as a lowercase address on an EVM network, with code 'none'`);
  }
  const safes = record.programs.filter((p): p is SafeRecord => p.kind === 'evm-safe');
  const safeOn = (network: ProgramNetwork, address: string) => safes.some((f) => f.network === network && f.address.toLowerCase() === address.toLowerCase());
  for (const p of proxies) {
    const owner = p.owner.toLowerCase();
    if (safeOn(p.network, owner) || isPlainKeyOwner(p)) continue;
    const owning = proxyOn(p.network, owner);
    if (!owning) problems.push(`${TAG} ${p.id}: its owner ${p.owner} is no Safe or proxy recorded on ${JSON.stringify(p.network)}`);
    // An owning proxy must be a Safe's itself (the hub assets' owner, the hub asset manager): a proxy owned by a key,
    // such as the hub manager, passes that key on to everything it owns.
    else if (!safeOn(owning.network, owning.owner)) problems.push(`${TAG} ${p.id}: its owner ${p.owner} is the recorded proxy ${owning.id}, whose own owner ${owning.owner} is no Safe recorded on ${JSON.stringify(p.network)}`);
  }
  for (const f of safes) {
    if (!proxies.some((p) => p.network === f.network && p.owner.toLowerCase() === f.address.toLowerCase())) problems.push(`${TAG} ${f.id}: ${f.address} owns no recorded proxy on ${JSON.stringify(f.network)}`);
    // The watched counter (D1140): without a real one, every run would print the same notice and pass.
    if (!countOk((f as { nonce?: unknown }).nonce, 0)) problems.push(`${TAG} ${f.id}: the record's nonce is ${JSON.stringify((f as { nonce?: unknown }).nonce) ?? 'missing'}, not a transaction count: record the Safe's slot 5 (\`safe('${f.network}', { nonce: <n> })\`)`);
  }
  for (const c of record.programs.filter((p): p is StellarContractRecord => p.kind === 'stellar-contract')) {
    if (!countOk((c as { lastModified?: unknown }).lastModified, 1)) problems.push(`${TAG} ${c.id}: the record's lastModified is ${JSON.stringify((c as { lastModified?: unknown }).lastModified) ?? 'missing'}, not a ledger: record the instance's lastModifiedLedgerSeq`);
    const settings = (c as { settings?: unknown }).settings;
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings) || Object.values(settings).some((v) => typeof v !== 'string' || v === '')) problems.push(`${TAG} ${c.id}: the record's settings are missing or not each a value: record every value the instance stores but Admin`);
  }
  problems.push(...suiRecordProblems(record));
  problems.push(...solanaRecordProblems(record));
  problems.push(...hubManagerTieProblems(record));
  return problems;
}

/**
 * The Sui transport's fetch: a provider that can't be reached (not one aborted for its time limit, which suiCall names)
 * throws "unreachable", and an HTTP error status "HTTP <status>", both as ProviderDownError: a provider down. Any
 * other answer goes to the transport, which judges it (a gRPC status or a malformed answer is a failure).
 */
const suiFetch =
  (f: typeof fetch): typeof fetch =>
  async (input, init) => {
    let res: Response;
    try {
      res = await f(input, init);
    } catch (e) {
      if (init?.signal?.aborted) throw e;
      throw new ProviderDownError('unreachable', false);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderDownError(`HTTP ${res.status}`, false);
    }
    return res;
  };

/** The gRPC statuses that say a Sui provider is down, not what it read: RESOURCE_EXHAUSTED (a rate limit), UNAVAILABLE. */
const SUI_DOWN_STATUSES: ReadonlySet<number> = new Set([GRPC.RESOURCE_EXHAUSTED, GRPC.UNAVAILABLE]);

/**
 * A Sui transport whose call, when the provider answers it with gRPC status 8 or 14 as the call's own status (the
 * transport's GrpcStatusError, never a value inside an answer), is asked once more after PROGRAM_RETRY_PAUSE_MS; a
 * second 8 or 14 throws ProviderDownError: a provider down, so the check couldn't run (exit 2). Any other status, on
 * either ask, is thrown as it is: a failure (exit 1). The pause and the second ask share the call's time limit
 * (suiCall's): one that runs out meanwhile is "no answer in time", a provider down too.
 */
export const suiBusyAgain = (t: SuiGrpcTransport, pause: (ms: number) => Promise<void>): SuiGrpcTransport => ({
  name: t.name,
  async unary(method, request, signal) {
    const down = (e: unknown): e is GrpcStatusError => e instanceof GrpcStatusError && SUI_DOWN_STATUSES.has(e.code);
    try {
      return await t.unary(method, request, signal);
    } catch (e) {
      if (!down(e)) throw e;
    }
    await pause(PROGRAM_RETRY_PAUSE_MS);
    signal.throwIfAborted();
    try {
      return await t.unary(method, request, signal);
    } catch (e) {
      if (down(e)) throw new ProviderDownError(e.message, false);
      throw e;
    }
  },
});

/** Every program in the record, on both providers of its network. Never throws for what a provider answers. */
export async function checkReviewedPrograms(opts: { fetch: typeof fetch; now?: () => Date; record?: ReviewedProgramRecord; networks?: readonly WatchedSodaxNetwork[]; suiTransport?: SuiTransportOf; pause?: (ms: number) => Promise<void> }): Promise<ReviewedProgramsResult> {
  const io: ProgramIo = { fetch: opts.fetch, pause: opts.pause ?? realPause };
  const record: ReviewedProgramRecord = opts.record ?? REVIEWED_PROGRAM_RECORD;
  const out = newState();
  const now = (opts.now ?? (() => new Date()))();
  const clock = clockOf(opts.now);
  out.lines.push(`  ${TAG}  checked at ${now.toISOString()} against the record of ${record.read.date}`);
  // The record's own networks, by key: EVM first, then Stellar, each in the record's order.
  const networks: readonly [ProgramNetwork, ProgramNetworkRecord][] = Object.entries(record.networks);
  const networkOf = (key: ProgramNetwork) => (Object.hasOwn(record.networks, key) ? record.networks[key] : undefined);
  // The record's networks against Sodax's own table: a network keyed wrongly fails, and its programs are affected.
  const problems = recordNetworkProblems(record, opts.networks);
  // A program on a network the record doesn't have, or on one of the other kind, can't be checked: that fails.
  for (const p of record.programs) {
    const kind = p.kind === 'stellar-contract' ? 'stellar' : p.kind.startsWith('sui-') ? 'sui' : p.kind.startsWith('solana-') ? 'solana' : 'evm';
    if (networkOf(p.network)?.kind !== kind) problems.push(`${TAG} ${p.id}: the record has no ${({ evm: 'EVM', sui: 'Sui', stellar: 'Stellar', solana: 'Solana' } as const)[kind]} network ${JSON.stringify(p.network)}`);
  }
  // The record's own problems fail even for a trusted partner's record: they are no comparison with the chain.
  out.failures.push(...problems);
  for (const [key, net] of networks) {
    if (net.kind !== 'evm') continue;
    const programs = record.programs.filter((p): p is EvmProgramRecord => p.kind.startsWith('evm-') && p.network === key);
    if (programs.length > 0) await checkEvmNetwork(out, key, net, programs, io, clock);
  }
  for (const [key, net] of networks) {
    if (net.kind !== 'stellar') continue;
    const programs = record.programs.filter((p): p is StellarContractRecord => p.kind === 'stellar-contract' && p.network === key);
    if (programs.length > 0) await checkStellar(out, key, net, programs, io, clock);
  }
  const suiTransport: SuiTransportOf = opts.suiTransport ?? ((url) => grpcWebTransport(url, suiFetch(opts.fetch), PROGRAM_CHECK_BODY_LIMIT));
  for (const [key, net] of networks) {
    if (net.kind !== 'sui') continue;
    const programs = record.programs.filter((p): p is SuiProgramRecord => p.kind.startsWith('sui-') && p.network === key);
    if (programs.length > 0) await checkSui(out, key, net, programs, suiTransport, clock, io.pause);
  }
  for (const [key, net] of networks) {
    if (net.kind !== 'solana') continue;
    const programs = record.programs.filter((p): p is SolanaRecordOf => p.kind.startsWith('solana-') && p.network === key);
    if (programs.length > 0) await checkSolana(out, key, net, programs, io, clock);
  }
  if (record.programs.length === 0) out.failures.push(`${TAG}: the record lists no program`);
  return finish(out, record);
}

/**
 * The result's last part: each program affected by its own failures or its network's, and the watched counters'
 * notices, whose wording rests on the whole result (D1140).
 */
function finish(out: CheckState, record: ReviewedProgramRecord): ReviewedProgramsResult {
  const networkOf = (key: ProgramNetwork) => (Object.hasOwn(record.networks, key) ? record.networks[key] : undefined);
  // A trusted partner's record (its explicit `trusted` field, never its id; isTrusted's allow-list, `'sodax'` only):
  // a comparison that differs from the record is a note, not a failure. Everything else fails as on any record.
  const trustedIds = record.programs.filter(isTrusted).map((p) => p.id);
  const isNote = (f: string): boolean => out.compared.has(f) && trustedIds.some((id) => f.startsWith(`${TAG} ${id}:`));
  out.trustedNotes = out.failures.filter(isNote);
  out.failures = out.failures.filter((f) => !isNote(f));
  // A program is affected by its own failures and by its network's (a provider stuck, behind, on another fork, or the
  // record's providers of that network not two independent https ones): either way it wasn't checked.
  // A program whose every failure (its own and its network's) is a provider not answering wasn't checked; any other
  // failure means it differs or was read wrong.
  const networkFailures = (net: { name: string; kind: string; providers: readonly ProgramProvider[] }): string[] => {
    const problem = providersProblem(net);
    return out.failures.filter((f) => f.startsWith(`${TAG} ${net.name}:`) || (problem !== null && f === problem));
  };
  for (const p of record.programs) {
    const net = networkOf(p.network);
    const own = [...out.failures.filter((f) => f.startsWith(`${TAG} ${p.id}:`)), ...(net === undefined ? [] : networkFailures(net))];
    const on = readingsOn(p.id);
    const carries = on.length > 0 ? `it carries ${on.join(', ')}` : 'no reviewed reading names it';
    if (own.length === 0 && net !== undefined) {
      if (out.trustedNotes.some((f) => f.startsWith(`${TAG} ${p.id}:`))) out.trustedAffects.push(`${p.id} (trusted: ${p.trusted}) differs: ${carries}`);
      continue;
    }
    out.affects.push(net !== undefined && own.every((f) => out.unanswered.has(f)) ? `${p.id} wasn’t checked: a provider didn’t answer: ${carries}` : `${p.id} differs or wasn’t read: ${carries}`);
  }
  // The watched counters' notices, last: their wording rests on the whole result (D1140).
  const affected = new Set(out.affects.map((a) => a.slice(0, a.indexOf(' '))));
  const noted = new Set(out.trustedAffects.map((a) => a.slice(0, a.indexOf(' '))));
  for (const { c, reads } of out.counters) {
    const n = counterNotice(c, reads, affected.has(c.id) ? 'affected' : out.failures.length > 0 ? 'others' : noted.has(c.id) ? 'noted' : 'passes');
    if (n !== null) out.notices.push(n);
  }
  const placed = (f: string): boolean => record.programs.some((p) => f.startsWith(`${TAG} ${p.id}:`)) || Object.values(record.networks).some((n) => f.startsWith(`${TAG} ${n.name}:`) || f === providersProblem(n));
  const passed = out.failures.some((f) => !placed(f))
    ? []
    : Object.entries(record.networks)
        .filter(([key]) => {
          const on = record.programs.filter((p) => p.network === key);
          // A failure of the network itself affects every program on it (above), so "none affected" covers it.
          return on.length > 0 && !on.some((p) => affected.has(p.id));
        })
        .map(([key]) => key);
  const verdict: ProgramsVerdict = out.failures.length === 0 ? 'ok' : out.failures.every((f) => out.unanswered.has(f)) ? 'unavailable' : 'failed';
  const { counters: _counters, unanswered: _unanswered, compared: _compared, down, ...result } = out;
  return { ...result, verdict, down: [...down], passed };
}

/**
 * Only the Sui networks of the record, on both providers (no other network asked, no table compared): for the Sui
 * tests (test/reviewed-programs-sui.test.ts). The full check (checkReviewedPrograms) runs the same reads.
 */
export async function checkSuiPrograms(opts: { suiTransport: SuiTransportOf; now?: () => Date; record?: ReviewedProgramRecord; pause?: (ms: number) => Promise<void> }): Promise<ReviewedProgramsResult> {
  const record: ReviewedProgramRecord = opts.record ?? REVIEWED_PROGRAM_RECORD;
  const out = newState();
  const clock = clockOf(opts.now);
  const sui = { ...record, programs: record.programs.filter((p) => p.kind.startsWith('sui-')) };
  for (const [key, net] of Object.entries(record.networks)) {
    if (net.kind !== 'sui') continue;
    const programs = sui.programs.filter((p): p is SuiProgramRecord => p.kind.startsWith('sui-') && p.network === key);
    if (programs.length > 0) await checkSui(out, key, net, programs, opts.suiTransport, clock, opts.pause ?? realPause);
  }
  return finish(out, sui);
}

/**
 * Only the Solana networks of the record, on both providers (no other network asked, no table compared): for the
 * Solana tests (test/reviewed-programs-solana.test.ts). The full check (checkReviewedPrograms) runs the same reads.
 */
export async function checkSolanaPrograms(opts: { fetch: typeof fetch; now?: () => Date; record?: ReviewedProgramRecord; pause?: (ms: number) => Promise<void> }): Promise<ReviewedProgramsResult> {
  const record: ReviewedProgramRecord = opts.record ?? REVIEWED_PROGRAM_RECORD;
  const out = newState();
  const io: ProgramIo = { fetch: opts.fetch, pause: opts.pause ?? realPause };
  const solana = { ...record, programs: record.programs.filter((p) => p.kind.startsWith('solana-')) };
  for (const [key, net] of Object.entries(record.networks)) {
    if (net.kind !== 'solana') continue;
    const programs = solana.programs.filter((p): p is SolanaRecordOf => p.kind.startsWith('solana-') && p.network === key);
    if (programs.length > 0) await checkSolana(out, key, net, programs, io, clockOf(opts.now));
  }
  return finish(out, solana);
}

export const CHECK_REVIEWED_PROGRAMS_USAGE = `Usage: check-reviewed-programs.ts <env>
  Read-only. For every Sodax program in scripts/lib/reviewed-programs-record.ts (mainnet: the same record for every
  env), on the recorded public providers of its network (two; or three, of which at least two must answer): EVM (Sonic and each spoke) the proxy's EIP-1967 implementation and
  its code hash, the owner (and the hub manager's pending owner) and the owning Safe's signers, threshold, modules,
  guard and fallback handler, and the hub
  wallet's code as the wallet factory names it (address, code hash, no upgrade opcode), and the recorded storage
  words of the hub asset manager's settings and the message layer's validator sets; Stellar the
  contract's Wasm hash, its Admin's signers and every other value its instance stores; Sui the package (version,
  modules, linkage), its UpgradeCap, the Config, connection State and rate limits' fields, and each admin cap's
  owner; Solana each program's code (last-deploy slot, upgrade authority, size, sha256), the asset manager's and the
  connection's configs, the rate-limit state, the vaults and the Squads multisig (members, threshold, time lock). Every
  Sodax record is a trusted partner's: what differs in one is a "Note (trusted partner)" line, never a failure (exit
  0 when nothing else fails). Any other difference from the record, the providers disagreeing, a provider
  behind, stuck on an old block or ledger, or answering empty is a failure (exit 1). A provider that doesn't answer
  (a timeout, unreachable, an HTTP error, a refusal, or Sui's gRPC status 8 or 14, each asked once more after a 2 s
  pause), when nothing else
  failed, means the check couldn't run (exit 2): run it again later. Either blocks a deploy. On a network with three
  providers, one that doesn't answer is left out (a NOTE) while the other two answer and agree. A network with no full
  check for more than 2 days since its last recorded one (.watch/, local) gets a SWITCH OFF NOW line. The owner Safe's
  transaction counter (nonce), the Stellar instance's last-change ledger and the Squads multisig's transaction
  index are watched, not compared: when one has
  moved, the providers disagree on it or it can't be read, a NOTICE says what to look at and the one-line record edit
  that accepts it; it never fails the check. Nothing signs, nothing is sent.`;

/** A notice as printed: `NOTICE <first line>`, the rest indented under it. */
export const noticeLines = (n: string, indent = ''): string[] => n.split('\n').map((l, i) => (i === 0 ? `${indent}NOTICE ${l}` : `${indent}  ${l}`));

/**
 * The "Note (trusted partner)" block as printed (empty when there is none): its heading, each note, and the reviewed
 * readings each noted program carries. A trusted partner's change is for a person to read, never a failure.
 */
export function trustedNoteLines(r: Pick<ReviewedProgramsResult, 'trustedNotes' | 'trustedAffects'>, indent = ''): string[] {
  if (r.trustedNotes.length === 0) return [];
  const n = r.trustedNotes.length;
  return [
    `${indent}Note (trusted partner): ${n} value${n === 1 ? '' : 's'} of a trusted partner's programs (Sodax's) differ${n === 1 ? 's' : ''} from the record. Not a failure: Sodax is trusted, so its code gets no security review; bring the record up to date when convenient (docs/operations.md "Sodax upgrade watch", "A trusted partner's note")`,
    ...r.trustedNotes.map((f) => `${indent}  NOTE ${f}`),
    ...r.trustedAffects.map((a) => `${indent}  noted: ${a}`),
  ];
}

/** The end of the last line when there are trusted-partner notes: for a person to read, not failures. */
export const trustedSummary = (notes: readonly string[]): string => (notes.length === 0 ? '' : `; ${notes.length} trusted-partner note${notes.length === 1 ? '' : 's'} above (not failures)`);

/** The end of the last line when there are notices: they are for a person to read, not failures. */
export const noticesSummary = (notices: readonly string[]): string => (notices.length === 0 ? '' : `; ${notices.length} notice${notices.length === 1 ? '' : 's'} above for a person to read (not failures)`);

/** How long a network may go without a full check before its reviewed calls are switched off. */
export const OUTAGE_LIMIT_MS = 2 * 24 * 60 * 60 * 1000;
/** The last full pass of each network, kept in this checkout: gitignored, not a secret (public chain facts only). */
export const LAST_PASS_FILE = join(repoRoot, '.watch', 'reviewed-programs-last-pass.json');

/** Where the last full pass per network (key → ISO time) is kept; `read` throws when the record can't be read. */
export interface LastPassStore {
  read(): Record<ProgramNetwork, string>;
  write(passes: Record<ProgramNetwork, string>): void;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/** The file store: none yet reads as no record; anything malformed throws (and is then left as it is). */
export const fileLastPassStore = (path: string = LAST_PASS_FILE): LastPassStore => ({
  read() {
    if (!existsSync(path)) return {};
    let v: unknown;
    try {
      v = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      // Not the parser's own text: it can quote the file.
      if (e instanceof SyntaxError) throw new Error('not valid JSON');
      throw e;
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.values(v).some((t) => typeof t !== 'string' || !ISO_RE.test(t))) throw new Error('not a map of network to ISO time');
    return v as Record<string, string>;
  },
  write(passes) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(passes, null, 2)}\n`);
    renameSync(tmp, path);
  },
});

/** What a person does when a network passes the limit: the one switch there is (docs/operations.md, item 1). */
export const SWITCH_OFF_STEP = 'set `approvalWindow.reviewedPrograms` to `false` in every env\'s manifest and deploy the pages (docs/operations.md "Sodax upgrade watch", "The 2-day limit")';

/**
 * The 2-day limit: records `now` as the last full pass of each network that fully passed this run (and only then), and
 * returns a line for each network whose last recorded full pass is more than OUTAGE_LIMIT_MS old. A network with no
 * record yet gets no line; a recorded time that isn't a time, or is later than now, counts as no record and gets a
 * NOTE saying so. A record that can't be read or written is a NOTE too. Never throws, never changes the exit code.
 */
export function outageLimit(r: ReviewedProgramsResult, record: ReviewedProgramRecord, store: LastPassStore, now: Date): string[] {
  let passes: Record<string, string>;
  try {
    passes = { ...store.read() };
  } catch (e) {
    return [`NOTE the record of each network's last full check can't be read (${(e as Error).message}): the 2-day limit isn't told this run; fix or delete ${LAST_PASS_FILE}`];
  }
  for (const key of r.passed) passes[key] = now.toISOString();
  const lines: string[] = [];
  if (r.passed.length > 0) {
    try {
      store.write(passes);
    } catch (e) {
      lines.push(`NOTE the record of each network's last full check can't be written (${(e as Error).message}): this run's full pass of ${r.passed.map((k) => record.networks[k]?.name ?? k).join(', ')} isn't recorded, so the 2-day limit may count from an older one; fix ${LAST_PASS_FILE}`);
    }
  }
  for (const [key, net] of Object.entries(record.networks)) {
    const last = passes[key];
    if (r.passed.includes(key) || last === undefined || !record.programs.some((p) => p.network === key)) continue;
    const at = Date.parse(last);
    if (Number.isNaN(at) || at > now.getTime()) {
      lines.push(`NOTE the last full pass recorded for ${net.name} ${Number.isNaN(at) ? "isn't a time" : 'is later than now'}: read as no record, so ${net.name} gets no 2-day line this run; fix or delete ${LAST_PASS_FILE}`);
      continue;
    }
    const age = now.getTime() - at;
    if (age > OUTAGE_LIMIT_MS) lines.push(`SWITCH OFF NOW: ${net.name} has had no full check for more than 2 days (the last full pass was ${last}): switch the reviewed calls off now: ${SWITCH_OFF_STEP}; on again only after a full check passes`);
  }
  return lines;
}

/** Where a pass was read: both providers of each network; for a network with three, all 3 or 2 of 3 (one left out). */
export function answeredOn(r: ReviewedProgramsResult, record: ReviewedProgramRecord): string {
  const three = Object.entries(record.networks).filter(([key, n]) => n.providers.length > MIN_ANSWERS && record.programs.some((p) => p.network === key));
  const each = three.map(([, n]) => {
    const left = r.down.filter((d) => d.endsWith(` (${n.name})`)).length;
    return `${n.name}: on ${left === 0 ? `all ${n.providers.length}` : `${Math.max(n.providers.length - left, MIN_ANSWERS)} of ${n.providers.length} providers`}`;
  });
  return each.length === 0 ? 'on both providers' : `on both providers (${each.join('; ')})`;
}

/** The last line when the check couldn't run (verdict `unavailable`): which providers, and what to do. */
export const unavailableSummary = (down: readonly string[], trustedNotes = 0): string =>
  `UNAVAILABLE: the check couldn’t run: no answer from ${down.length > 0 ? down.join(', ') : 'a provider'}. ${trustedNotes === 0 ? 'Nothing read differs' : 'Nothing read differs but the trusted partner’s notes above'}. Run it again later; deploys stay blocked until it passes (docs/operations.md "Sodax upgrade watch")`;

/**
 * check-reviewed-programs.ts's body: 0 when every check passes, 1 when anything differs or was read wrong (switch the
 * reviewed calls off), 2 when the only failures are providers not answering (run it again later); a notice, or a
 * trusted partner's note, never changes it. Both 1 and 2 block a deploy.
 */
export async function checkReviewedProgramsMain(argv: readonly string[], deps: { fetch?: typeof fetch; log?: (line: string) => void; loadManifest?: (name: string) => Manifest; now?: () => Date; record?: ReviewedProgramRecord; suiTransport?: SuiTransportOf; pause?: (ms: number) => Promise<void>; lastPass?: LastPassStore } = {}): Promise<number> {
  const args = parseCli(argv, {});
  if (args.positionals.length !== 1) throw new CliError('Name one env');
  const m = (deps.loadManifest ?? loadEnv)(args.positionals[0]!);
  const log = deps.log ?? ((line: string) => console.log(line));
  log(`${m.name}: Sodax's programs are on mainnet; the record is the same for every env`);
  const r = await checkReviewedPrograms({ fetch: deps.fetch ?? fetch, ...(deps.now ? { now: deps.now } : {}), ...(deps.record ? { record: deps.record } : {}), ...(deps.suiTransport ? { suiTransport: deps.suiTransport } : {}), ...(deps.pause ? { pause: deps.pause } : {}) });
  for (const l of r.lines) log(l);
  for (const f of r.failures) log(`FAIL ${f}`);
  for (const a of r.affects) log(`  affected: ${a}`);
  for (const l of trustedNoteLines(r)) log(l);
  for (const n of r.notices) for (const l of noticeLines(n)) log(l);
  const read = `${trustedSummary(r.trustedNotes)}${noticesSummary(r.notices)}`;
  for (const l of outageLimit(r, deps.record ?? REVIEWED_PROGRAM_RECORD, deps.lastPass ?? fileLastPassStore(), (deps.now ?? (() => new Date()))())) log(l);
  if (r.verdict === 'ok' && r.trustedNotes.length > 0) log(`OK: nothing that blocks differs, ${answeredOn(r, deps.record ?? REVIEWED_PROGRAM_RECORD)}; what differs is Sodax's, a trusted partner's${read}`);
  else if (r.verdict === 'ok') log(`OK: Sodax's recorded programs run the recorded code under the recorded owners, ${answeredOn(r, deps.record ?? REVIEWED_PROGRAM_RECORD)}${read}`);
  else if (r.verdict === 'unavailable') log(`${unavailableSummary(r.down, r.trustedNotes.length)}${read}`);
  else log(`FAILED: ${r.failures.length} problem${r.failures.length === 1 ? '' : 's'}: see docs/operations.md "Sodax upgrade watch" (switch the reviewed calls off)${read}`);
  return PROGRAMS_EXIT[r.verdict];
}
