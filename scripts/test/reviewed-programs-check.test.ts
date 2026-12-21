// check-reviewed-programs (simpler approvals piece 6, piece E), against stub JSON-RPC answers: every recorded Sodax
// program passes when both providers of its network answer the record; anything else fails, naming the program and
// the provider: another implementation, owner, code, Safe signer set, module, Wasm hash or Stellar admin; the two
// providers disagreeing; a provider down, on another chain, refusing; an empty answer of any kind (never hashed, never
// read as zero). The hub wallet's code, the sodaUSDC vault and the six hub asset tokens (added 2026-12-16) each pass
// unchanged and fail, naming themselves, when changed. Plus the record's own rules, and deploy-check's
// `reviewed-programs` group.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { Address, Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-base';
import { type Manifest, loadEnv } from '@hana-id/env';
import { STELLAR_MAINNET_PASSPHRASE, VERIFIED_CONTRACTS } from '@hana-id/core';
import { MAINNET_DEMO } from '@hana-id/core/mainnet-demo';
import { REVIEWED_PROGRAMS, SODAX_BRIDGE_VAULTS, SODAX_FEE_READING, SODAX_USDT_BRIDGE_READING, SODAX_USDT_VAULT_MEMBERS, type SodaxNetwork } from '@hana-id/core/decode';
// The watch's tables: every Sodax network (Sui since piece M5c), and the hub assets whose hub words it records.
import { WATCHED_SODAX_HUB_ASSETS as SODAX_HUB_ASSETS, WATCHED_SODAX_NETWORKS as SODAX_NETWORKS } from '../lib/reviewed-programs-check.ts';
import { grpcWebResponse, suiReplay } from './sui-programs-fixture.ts';
import { SOLANA_FIXTURE, solanaReplay, solanaTestRecord } from './solana-programs-fixture.ts';
import { untrusted } from './untrusted-record.ts';
import { base58Decode } from '../lib/sui-bcs.ts';
import { describe, expect, it, vi } from 'vitest';
import { deployCheck } from '../lib/deploy-check.ts';
import { judgeCommand } from '../lib/deploy-env.ts';
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  MAX_HEAD_AGE_S,
  OZ_OWNABLE_SLOT,
  OZ_OWNABLE2STEP_SLOT,
  PLAIN_KEY_OWNER,
  hubManagerTieProblems,
  MIN_ANSWERS,
  OUTAGE_LIMIT_MS,
  PROGRAMS_EXIT,
  LAST_PASS_FILE,
  fileLastPassStore,
  outageLimit,
  PROGRAM_RETRY_PAUSE_MS,
  SAFE_FALLBACK_HANDLER_SLOT,
  SAFE_GUARD_SLOT,
  SAFE_NONCE_SLOT,
  checkReviewedPrograms,
  recordNetworkProblems,
  unavailableSummary,
  checkReviewedProgramsMain,
  codeHash,
  safeCall,
  mappingSlot,
  readingsOn,
  SONIC_ROUTER_HINT,
  SONIC_ROUTER_RECORDS,
  checksumAddress,
  safeTransactionList,
  stellarSetting,
  stellarSettingKey,
  upgradeOpcodes,
} from '../lib/reviewed-programs-check.ts';
import {
  type EvmNetworkRecord,
  type EvmPointedCodeRecord,
  type EvmProxyRecord,
  type EvmStorageRecord,
  type ReviewedProgramRecord,
  type SafeRecord,
  type StellarContractRecord,
  type SolanaAccountRecord,
  type SuiObjectRecord,
  HUB_ADMIN,
  HUB_MANAGER,
  REVIEWED_PROGRAM_RECORD,
  ZERO_ADDRESS,
} from '../lib/reviewed-programs-record.ts';

const env = loadEnv('sandbox-dev');
const NOW = () => new Date('2026-12-15T12:00:00.000Z');
/** The retry's pause, instant: the tests make no real wait. */
const instant = async (_ms: number): Promise<void> => undefined;
/** An in-memory record of each network's last full pass (the tests never write the checkout's file). */
const passStore = (init: Record<string, string> = {}) => {
  const st = {
    passes: { ...init } as Record<string, string>,
    writes: 0,
    read: () => ({ ...st.passes }),
    write: (p: Record<string, string>) => {
      st.passes = { ...p };
      st.writes++;
    },
  };
  return st;
};
const NOW_S = Math.floor(NOW().getTime() / 1000);
const SENTINEL = '0x0000000000000000000000000000000000000001';
const ZERO_WORD = `0x${'0'.repeat(64)}`;

// The stub's code: made-up bytes (a hash can't be run backwards), and a record whose code hashes are theirs. Every
// other value is the real record's.
// One stub proxy code per proxy build the real record holds (the ERC-1967 proxy, the hub assets' two builds, the
// message layer's), so a proxy given another build's code fails offline as it would on the chain.
const PROXY_BUILDS = [...new Set(REVIEWED_PROGRAM_RECORD.programs.flatMap((p) => (p.kind === 'evm-proxy' ? [p.proxyCodeHash] : [])))];
const proxyCodeOf = (realHash: string) => `0x60806040523661001357610011610017565b00${PROXY_BUILDS.indexOf(realHash).toString(16).padStart(2, '0')}`;
const realProxyCodeHash = (id: string) => (REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === id) as EvmProxyRecord).proxyCodeHash;
const SAFE_CODE = '0x608060405273ffffffffffffffffffffffffffffffffffffffff600054';
const implCode = (impl: string) => `0x6080${impl.slice(2, 10)}`;
// The hub wallet's code in the stub: PUSH1 0x80 PUSH1 0x40 MSTORE, a PUSH2 whose data is DELEGATECALL and SELFDESTRUCT
// bytes (data, not opcodes), CALL, STOP. No upgrade opcode.
const WALLET_CODE = '0x608060405261f4fff100';
// The record's Sonic has three providers (the third, Tenderly, a spare): the two-provider rule is tested on Sonic's first
// two, the three-provider rule on all three ("three providers on a network" below).
const SONIC_PROVIDERS = REVIEWED_PROGRAM_RECORD.networks.sonic.providers;
// Solana's programs run stand-in code of their recorded sizes (solana-programs-fixture.ts): the copy names its hash.
// With no program trusted (untrusted-record.ts): every difference below fails, as a record of anyone but Sodax would.
const RECORD: ReviewedProgramRecord<typeof REVIEWED_PROGRAM_RECORD.networks> = {
  ...solanaTestRecord(untrusted(REVIEWED_PROGRAM_RECORD)),
  networks: { ...REVIEWED_PROGRAM_RECORD.networks, sonic: { ...REVIEWED_PROGRAM_RECORD.networks.sonic, providers: [SONIC_PROVIDERS[0], SONIC_PROVIDERS[1]] as never } },
  programs: solanaTestRecord(untrusted(REVIEWED_PROGRAM_RECORD)).programs.map((p) =>
    p.kind === 'evm-proxy'
      ? { ...p, proxyCodeHash: codeHash(proxyCodeOf(p.proxyCodeHash), 'proxy'), implementationCodeHash: codeHash(implCode(p.implementation), 'impl') }
      : p.kind === 'evm-safe'
        ? { ...p, codeHash: codeHash(SAFE_CODE, 'safe') }
        : p.kind === 'evm-pointed-code'
          ? { ...p, implementationCodeHash: codeHash(WALLET_CODE, 'wallet') }
          : p,
  ),
};
const proxies = RECORD.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy');
const safes = RECORD.programs.filter((p): p is SafeRecord => p.kind === 'evm-safe');
const pointed = RECORD.programs.filter((p): p is EvmPointedCodeRecord => p.kind === 'evm-pointed-code');
const stored = RECORD.programs.filter((p): p is EvmStorageRecord => p.kind === 'evm-storage');
const HAM_SETTINGS = stored.find((p) => p.id === 'sodax-hub-asset-manager-settings')!;
const VALIDATORS_SONIC = stored.find((p) => p.id === 'sodax-message-validators-sonic')!;
const VALIDATORS_BASE = stored.find((p) => p.id === 'sodax-message-validators-base')!;
const HUB_WALLET = pointed.find((p) => p.id === 'sodax-hub-wallet')!;
const ROUTER_WALLET = pointed.find((p) => p.id === 'sodax-sonic-router-wallet')!;
const ROUTER_SETTINGS = stored.find((p) => p.id === 'sodax-sonic-wallet-router-settings')!;
const ROUTER = proxies.find((p) => p.id === 'sodax-sonic-wallet-router')!;
const VAULT = proxies.find((p) => p.id === 'sodax-usdc-vault')!;
const HUB_ASSETS = proxies.filter((p) => p.id.startsWith('sodax-hub-asset-') && p.id !== 'sodax-hub-asset-manager');
const stellar = RECORD.programs.find((p): p is StellarContractRecord => p.kind === 'stellar-contract')!;
const INTENTS = proxies.find((p) => p.id === 'sodax-intents')!;
const BASE_AM = proxies.find((p) => p.id === 'sodax-asset-manager-base')!;
const ARB_AM = proxies.find((p) => p.id === 'sodax-asset-manager-arbitrum')!;

const host = (url: string) => new URL(url).host;
/** What fetch throws when AbortSignal.timeout fires. */
const timeOut = (): never => {
  throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
};
const [SONIC_A, SONIC_B] = RECORD.networks.sonic.providers.map((p) => host(p.url)) as [string, string];
const [BASE_A, BASE_B] = RECORD.networks.base.providers.map((p) => host(p.url)) as [string, string];
const [XLM_A, XLM_B] = RECORD.networks.stellar.providers.map((p) => host(p.url)) as [string, string];
const [ARB_A, ARB_B] = RECORD.networks.arbitrum.providers.map((p) => host(p.url)) as [string, string];
/** Every EVM network's two provider hosts, in the record's order. */
const EVM_HOSTS: Record<string, [string, string]> = Object.fromEntries(Object.entries(RECORD.networks).flatMap(([id, n]) => (n.kind === 'evm' ? [[id, n.providers.map((p) => host(p.url)) as [string, string]]] : [])));
/** The stub's latest block per EVM network (the first provider's; a network not here, a fixture's, is at Base's). */
const BLOCKS: Record<string, number> = { sonic: 84_106_936, base: 70_631_196, arbitrum: 533_888_494, optimism: 160_927_781, polygon: 99_165_891, bnb: 139_748_550, avalanche: 103_304_945, ethereum: 26_645_401 };
/** How far ahead the second provider is: within each network's maxHeightGap. */
const AHEAD: Record<string, number> = { sonic: 3, base: 2, arbitrum: 5 };
const ALL_HOSTS = [...Object.values(EVM_HOSTS).flat(), XLM_A, XLM_B];
const STELLAR_LEDGER = 66_005_064;
const SUI_HOSTS = RECORD.networks.sui.providers.map((p) => host(p.url));
const SUI_REPLAY = suiReplay(NOW_S);
const SOLANA_HOSTS = RECORD.networks.solana.providers.map((p) => host(p.url));
/** Solana (piece M6c): the recorded answers (solana-programs-fixture.ts; its own tests are in reviewed-programs-solana.test.ts). */
const SOLANA_REPLAY = solanaReplay(NOW_S);
// Every full check now reads Solana's three programs whole (about 1.6 MB as base64 per provider): the tests that run
// dozens of checks take a second or two alone, more beside the other suites.
vi.setConfig({ testTimeout: 30_000 });
/**
 * For a test that runs one full check per hub asset token (over a dozen, each reading every network, Solana's 3.2 MB
 * of answers included): a few seconds alone, and on a small machine running every package's tests at once about ten
 * times that, past the file's 30 s.
 */
const PER_TOKEN_TIMEOUT_MS = 120_000;
/** The Solana slot the check is recorded at: the lower of the two recorded providers' answers. */
const SOLANA_SLOT = Math.min(...Object.values(SOLANA_FIXTURE.providers).map((p) => p.slot));
/** The Sui checkpoint the check reads at: the lower of the two recorded providers'. */
const SUI_CHECKPOINT = 357_165_550;
/** Every reviewed entry, every swap entry, every bridge entry, as the check names them. */
const ALL_IDS = REVIEWED_PROGRAMS.map((e) => e.id);
const SWAP_IDS = REVIEWED_PROGRAMS.filter((e) => e.reading === 'swap').map((e) => e.id);
const BRIDGE_IDS = REVIEWED_PROGRAMS.filter((e) => e.reading === 'bridge').map((e) => e.id);
/** The reading of a bridge that starts on Sonic (piece D3): named by every record SODAX_SONIC_BRIDGE_READING lists. */
const SONIC_BRIDGE = 'the Sonic-start bridge reading (SODAX_SONIC_BRIDGE_READING)';
const ALL_AND_BRIDGE = [...ALL_IDS, SONIC_BRIDGE];
/** The USDT bridge's reading (the USDT bridge piece): named by every record SODAX_USDT_BRIDGE_READING lists. */
const USDT_BRIDGE = 'the USDT bridge reading (SODAX_USDT_BRIDGE_READING)';
/** What a record of the hub or of Base or Arbitrum carries: every entry, the Sonic-start bridge and the USDT bridge. */
const ALL_AND_BOTH = [...ALL_AND_BRIDGE, USDT_BRIDGE];

const word = (v: string | bigint | number) => `0x${(typeof v === 'string' ? v.replace(/^0x/u, '') : v.toString(16)).toLowerCase().padStart(64, '0')}`;
const slotKey = (slot: string) => BigInt(slot).toString(16);

/** One network's chain state, as the stub serves it. */
interface EvmState {
  chainId: number;
  block: number;
  /** The latest block's time (seconds). */
  timestamp: number;
  /** A tag mixed into every block hash: providers with different tags are on different forks. */
  fork: string;
  storage: Map<string, Map<string, string>>;
  code: Map<string, string>;
}

function evmState(network: string, record: ReviewedProgramRecord = RECORD): EvmState {
  const net = record.networks[network];
  if (net?.kind !== 'evm') throw new Error(`no EVM network ${network}`);
  const proxies = record.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy');
  const safes = record.programs.filter((p): p is SafeRecord => p.kind === 'evm-safe');
  const stored = record.programs.filter((p): p is EvmStorageRecord => p.kind === 'evm-storage');
  const pointed = record.programs.filter((p): p is EvmPointedCodeRecord => p.kind === 'evm-pointed-code');
  const s: EvmState = { chainId: net.chainId, block: BLOCKS[network] ?? BLOCKS.base!, timestamp: NOW_S - 10, fork: '', storage: new Map(), code: new Map() };
  const put = (a: string, slot: string, v: string) => {
    if (!s.storage.has(a)) s.storage.set(a, new Map());
    s.storage.get(a)!.set(slotKey(slot), v);
  };
  for (const p of proxies.filter((x) => x.network === network)) {
    // A fixture's own proxy (a third network's) runs the real proxy build at its address.
    s.code.set(p.proxy, proxyCodeOf(REVIEWED_PROGRAM_RECORD.programs.some((x) => x.id === p.id) ? realProxyCodeHash(p.id) : (REVIEWED_PROGRAM_RECORD.programs.find((x): x is EvmProxyRecord => x.kind === 'evm-proxy' && x.proxy === p.proxy)!).proxyCodeHash));
    s.code.set(p.implementation, implCode(p.implementation));
    put(p.proxy, EIP1967_IMPLEMENTATION_SLOT, word(p.implementation));
    put(p.proxy, OZ_OWNABLE_SLOT, word(p.owner));
  }
  for (const w of stored.filter((x) => x.network === network)) for (const x of w.words) put(w.contract, x.slot, x.value);
  for (const c of pointed.filter((x) => x.network === network)) {
    put(c.holder, c.slot, word(c.implementation));
    s.code.set(c.implementation, WALLET_CODE);
  }
  for (const f of safes.filter((x) => x.network === network)) {
    s.code.set(f.address, SAFE_CODE);
    put(f.address, '0x0', word(f.singleton));
    put(f.address, '0x3', word(f.owners.length));
    put(f.address, '0x4', word(f.threshold));
    // The chain keeps the owners in its own order (Base's differs from Sonic's): the check sorts.
    const order = network === 'base' ? [...f.owners].reverse() : [...f.owners];
    let prev = SENTINEL;
    for (const o of order) {
      put(f.address, mappingSlot(prev, 2), word(o));
      prev = o;
    }
    put(f.address, mappingSlot(prev, 2), word(SENTINEL));
    put(f.address, mappingSlot(SENTINEL, 1), word(SENTINEL));
    put(f.address, SAFE_FALLBACK_HANDLER_SLOT, word(f.fallbackHandler));
    put(f.address, SAFE_NONCE_SLOT, word(f.nonce));
  }
  return s;
}

interface StellarState {
  passphrase: string;
  /** The latest ledger and its close time (seconds). */
  ledger: number;
  closeTime: number;
  healthy: boolean;
  wasm: string;
  admin: string;
  thresholds: [number, number, number, number];
  signers: { signer: string; weight: number }[];
  /** No instance entry at all (an empty `entries`). */
  noInstance?: boolean;
  /** The instance entry's `lastModifiedLedgerSeq`; undefined: the answer leaves it out. */
  lastModified: number | unknown;
  /** The rest of the instance storage, as the record writes it (`address C…`, `u128 146`, …), or a raw ScVal. */
  settings: Record<string, string | xdr.ScVal>;
  /** Extra raw instance storage entries (a key of another shape, a duplicate). */
  extraStorage?: xdr.ScMapEntry[];
}

const stellarState = (): StellarState => ({
  passphrase: STELLAR_MAINNET_PASSPHRASE,
  ledger: 66_005_064,
  closeTime: NOW_S - 5,
  healthy: true,
  wasm: stellar.wasmHash,
  admin: stellar.admin,
  thresholds: [stellar.adminAccount!.masterWeight, stellar.adminAccount!.low, stellar.adminAccount!.medium, stellar.adminAccount!.high],
  signers: stellar.adminAccount!.signers.map((s) => ({ ...s })),
  lastModified: stellar.lastModified,
  settings: { ...stellar.settings },
});

/** A recorded setting back to the ScVal the chain stores. */
function settingScVal(v: string | xdr.ScVal): xdr.ScVal {
  if (typeof v !== 'string') return v;
  const [type, value] = v.split(' ') as [string, string];
  if (type === 'address') return new Address(value).toScVal();
  if (type === 'bytes') return xdr.ScVal.scvBytes(Buffer.from(value.slice(2), 'hex'));
  if (type === 'u32') return xdr.ScVal.scvU32(Number(value));
  return nativeToScVal(BigInt(value), { type: type as 'u128' });
}

function instanceXdr(s: StellarState): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(stellar.contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(s.wasm, 'hex')),
          // The chain keeps instance storage sorted by key; the check sorts anyway.
          storage: [
            new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Admin')]), val: new Address(s.admin).toScVal() }),
            ...Object.entries(s.settings).map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(k)]), val: settingScVal(v) })),
            ...(s.extraStorage ?? []),
          ],
        }),
      ),
    }),
  ).toXDR('base64');
}

function accountXdr(s: StellarState, account: string): string {
  return xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: Keypair.fromPublicKey(account).xdrAccountId(),
      balance: xdr.Int64.fromString('100000000'),
      seqNum: xdr.Int64.fromString('1'),
      numSubEntries: s.signers.length,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: Buffer.from(s.thresholds),
      // The ledger keeps signers in its own order: the check sorts.
      signers: [...s.signers].reverse().map((g) => new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeEd25519(StrKey.decodeEd25519PublicKey(g.signer)), weight: g.weight })),
      ext: new xdr.AccountEntryExt(0),
    }),
  ).toXDR('base64');
}

/** Per host: its state, and optionally a hook that replaces the result of one call (`undefined`: no change). */
interface HostStub {
  evm?: EvmState;
  stellar?: StellarState;
  down?: boolean;
  /** Return a Response to answer the call with, or undefined for the normal answer. */
  raw?: (method: string, params: unknown) => Response | undefined;
}

function world(tweak: (hosts: Record<string, HostStub>) => void = () => undefined) {
  const hosts: Record<string, HostStub> = { [XLM_A]: { stellar: stellarState() }, [XLM_B]: { stellar: stellarState() } };
  // The second provider of each EVM network is a few blocks ahead: every read must be at the lower one.
  for (const [id, [a, b]] of Object.entries(EVM_HOSTS)) {
    hosts[a] = { evm: evmState(id) };
    hosts[b] = { evm: evmState(id) };
    hosts[b].evm!.block += AHEAD[id] ?? 1;
  }
  tweak(hosts);
  const seen: { host: string; method: string; params: unknown }[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const h = host(String(url));
    const stub = hosts[h];
    if (init?.method !== 'POST') throw new Error('only POST');
    // Sui (piece M5c): the recorded answers, over gRPC-web (sui-programs-fixture.ts; its own tests are in
    // reviewed-programs-sui.test.ts).
    if (SOLANA_HOSTS.includes(h)) return SOLANA_REPLAY.fetch(url, init);
    if (SUI_HOSTS.includes(h)) {
      const u = new URL(String(url));
      return grpcWebResponse(await SUI_REPLAY.transportOf(u.origin).unary(u.pathname.slice(1), (init.body as Uint8Array).subarray(5), new AbortController().signal));
    }
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown };
    seen.push({ host: h, method, params });
    if (!stub || stub.down) throw new TypeError('fetch failed');
    const raw = stub.raw?.(method, params);
    if (raw) return raw;
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result });
    if (stub.evm) {
      const s = stub.evm;
      const p = params as string[];
      if (method === 'eth_chainId') return ok(`0x${s.chainId.toString(16)}`);
      if (method === 'eth_getBlockByNumber') {
        const at = p[0] === 'latest' ? s.block : Number(BigInt(p[0]!));
        if (at > s.block) return ok(null);
        const hash = `0x${Buffer.from(`${s.chainId}:${at}:${s.fork}`).toString('hex').padEnd(64, '0').slice(0, 64)}`;
        return ok({ number: `0x${at.toString(16)}`, timestamp: `0x${(s.timestamp - (s.block - at)).toString(16)}`, hash, transactions: [] });
      }
      if (method === 'eth_getStorageAt') return ok(s.storage.get(p[0]!.toLowerCase())?.get(slotKey(p[1]!)) ?? ZERO_WORD);
      if (method === 'eth_getCode') return ok(s.code.get(p[0]!.toLowerCase()) ?? '0x');
      return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found' } });
    }
    const s = stub.stellar!;
    if (method === 'getNetwork') return ok({ passphrase: s.passphrase, protocolVersion: 23 });
    if (method === 'getHealth') return ok({ status: s.healthy ? 'healthy' : 'unhealthy', latestLedger: s.ledger, latestLedgerCloseTime: String(s.closeTime), oldestLedger: s.ledger - 120_960, ledgerRetentionWindow: 120_960 });
    if (method === 'getLedgerEntries') {
      const key = (params as { keys: string[] }).keys[0]!;
      const k = xdr.LedgerKey.fromXDR(key, 'base64');
      if (k.switch().name === 'contractData') {
        if (s.noInstance) return ok({ entries: [], latestLedger: s.ledger });
        return ok({ entries: [{ key, xdr: instanceXdr(s), ...(s.lastModified === undefined ? {} : { lastModifiedLedgerSeq: s.lastModified }), liveUntilLedgerSeq: 67_605_379 }], latestLedger: s.ledger });
      }
      const account = StrKey.encodeEd25519PublicKey(k.account().accountId().ed25519());
      return ok({ entries: [{ key, xdr: accountXdr(s, account), lastModifiedLedgerSeq: 66_002_180 }], latestLedger: s.ledger });
    }
    return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found' } });
  }) as typeof fetch;
  return { fetch: fetchFn, seen, hosts };
}

const check = (w: ReturnType<typeof world>) => checkReviewedPrograms({ fetch: w.fetch, now: NOW, pause: instant, record: RECORD });

describe('checkReviewedPrograms: the record on both providers', () => {
  it('passes when both providers of every network answer the record, reading only, every EVM read at the lower block', async () => {
    const w = world();
    const r = await check(w);
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    // The Safe's counter and the Stellar instance's last change as recorded: no notice.
    expect(r.notices).toEqual([]);
    expect(r.at).toEqual({ ...BLOCKS, stellar: STELLAR_LEDGER, sui: SUI_CHECKPOINT, solana: SOLANA_SLOT });
    // Each program read from both providers.
    for (const p of proxies) for (const h of EVM_HOSTS[p.network]!) expect(r.lines.some((l) => l.includes(p.proxy) && l.includes(`via ${h} `))).toBe(true);
    for (const h of [XLM_A, XLM_B]) expect(r.lines.some((l) => l.includes(stellar.contract) && l.includes(`via ${h} `))).toBe(true);
    expect(r.lines.join('\n')).toContain('3 of 4');
    // Only reads: nothing signs, nothing is sent.
    expect(new Set(w.seen.map((s) => s.method))).toEqual(new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getStorageAt', 'eth_getCode', 'getNetwork', 'getHealth', 'getLedgerEntries']));
    // Every EVM read names the block, the lower of the two providers' latest, never "latest".
    for (const s of w.seen.filter((x) => x.method === 'eth_getStorageAt' || x.method === 'eth_getCode')) {
      const at = (s.params as string[]).at(-1);
      const network = Object.keys(EVM_HOSTS).find((id) => EVM_HOSTS[id]!.includes(s.host))!;
      expect(at).toBe('0x' + BLOCKS[network]!.toString(16));
    }
  });

  it('the CLI prints the checks and exits 0; it needs exactly one env', async () => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world().fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    expect(code).toBe(0);
    expect(lines[0]).toBe("sandbox-dev: Sodax's programs are on mainnet; the record is the same for every env");
    expect(lines.at(-1)).toBe("OK: Sodax's recorded programs run the recorded code under the recorded owners, on both providers");
    expect(lines.some((l) => l.startsWith('NOTICE'))).toBe(false);
    for (const f of safes) expect(lines.filter((l) => l.includes(`owner Safe ${f.address} on ${(RECORD.networks as ReviewedProgramRecord['networks'])[f.network]!.name} via`) && l.endsWith(`, nonce ${f.nonce}`)), f.id).toHaveLength(2);
    await expect(checkReviewedProgramsMain([], { loadManifest: () => env })).rejects.toThrow(/Name one env/u);
    await expect(checkReviewedProgramsMain(['a', 'b'], { loadManifest: () => env })).rejects.toThrow(/Name one env/u);
  });
});

describe('a difference from the record fails, on every provider that shows it', () => {
  const failsWith = async (tweak: (h: Record<string, HostStub>) => void, ...want: RegExp[]) => {
    const r = await check(world(tweak));
    for (const re of want) expect(r.failures.some((f) => re.test(f)), `${re} in\n${r.failures.join('\n')}`).toBe(true);
    const lines: string[] = [];
    expect(await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world(tweak).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD })).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: .*Sodax upgrade watch.*switch the reviewed calls off/u);
    return r;
  };
  const upgrade = (h: Record<string, HostStub>, hosts: string[], proxy: string, impl: string) => {
    for (const x of hosts) {
      h[x]!.evm!.storage.get(proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(impl));
      h[x]!.evm!.code.set(impl, '0x60806040deadbeef');
    }
  };
  const NEW_IMPL = '0x1111111111111111111111111111111111111111';

  it('an upgrade: a new implementation behind the proxy (both providers agree, so it is real)', async () => {
    const r = await failsWith((h) => upgrade(h, [SONIC_A, SONIC_B], INTENTS.proxy, NEW_IMPL), new RegExp(`sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${INTENTS.implementation}`, 'u'), new RegExp(`sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_B}`, 'u'), /sodax-intents: implementationCodeHash is 0x/u);
    expect(r.failures.some((f) => /disagree/u.test(f))).toBe(false);
  });

  it('the same implementation address with other code (e.g. a CREATE2 redeploy)', async () => {
    await failsWith((h) => {
      for (const x of [BASE_A, BASE_B]) h[x]!.evm!.code.set(BASE_AM.implementation, '0x6080600099');
    }, /sodax-asset-manager-base: implementationCodeHash is 0x[0-9a-f]{64} on mainnet\.base\.org, the record says 0x/u);
  });

  it('a new owner, a beacon or an EIP-1967 admin set, other proxy code', async () => {
    const OTHER = '0x2222222222222222222222222222222222222222';
    await failsWith(
      (h) => {
        for (const x of [SONIC_A, SONIC_B]) {
          const s = h[x]!.evm!;
          s.storage.get(INTENTS.proxy)!.set(slotKey(OZ_OWNABLE_SLOT), word(OTHER));
          s.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_ADMIN_SLOT), word(OTHER));
          s.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_BEACON_SLOT), word(OTHER));
          s.code.set(INTENTS.proxy, '0x6080600055');
        }
      },
      new RegExp(`sodax-intents: owner is ${OTHER} on ${SONIC_A}, the record says ${INTENTS.owner}`, 'u'),
      new RegExp(`sodax-intents: eip1967Admin is ${OTHER} on ${SONIC_A}, the record says none`, 'u'),
      /sodax-intents: eip1967Beacon is 0x2{40}/u,
      /sodax-intents: proxyCodeHash is/u,
    );
  });

  it("the owning Safe: a lower threshold, a new signer, a module, a guard, another singleton", async () => {
    const SAFE = safes[0]!.address;
    const MODULE = '0x3333333333333333333333333333333333333333';
    await failsWith(
      (h) => {
        for (const x of [BASE_A, BASE_B]) {
          const s = h[x]!.evm!.storage.get(SAFE)!;
          s.set(slotKey('0x4'), word(1));
          s.set(slotKey(mappingSlot(SENTINEL, 1)), word(MODULE));
          s.set(slotKey(mappingSlot(MODULE, 1)), word(SENTINEL));
          s.set(slotKey(SAFE_GUARD_SLOT), word(MODULE));
          s.set(slotKey('0x0'), word(MODULE));
          s.set(slotKey(SAFE_FALLBACK_HANDLER_SLOT), word(MODULE));
        }
      },
      new RegExp(`sodax-owner-safe-base: fallbackHandler is ${MODULE}`, 'u'),
      /sodax-owner-safe-base: threshold is 1 on mainnet\.base\.org, the record says 3/u,
      new RegExp(`sodax-owner-safe-base: modules is ${MODULE} on ${BASE_A}, the record says none`, 'u'),
      new RegExp(`sodax-owner-safe-base: guard is ${MODULE}`, 'u'),
      new RegExp(`sodax-owner-safe-base: singleton is ${MODULE}`, 'u'),
    );
    const NEW_OWNER = '0x4444444444444444444444444444444444444444';
    await failsWith((h) => {
      for (const x of [SONIC_A, SONIC_B]) {
        const s = h[x]!.evm!.storage.get(SAFE)!;
        const last = safes[0]!.owners.at(-1)!;
        s.set(slotKey(mappingSlot(last, 2)), word(NEW_OWNER));
        s.set(slotKey(mappingSlot(NEW_OWNER, 2)), word(SENTINEL));
        s.set(slotKey('0x3'), word(5));
      }
    }, new RegExp(`sodax-owner-safe-sonic: owners is .*${NEW_OWNER}.* on ${SONIC_A}`, 'u'));
  });

  it('Stellar: another Wasm hash, another Admin, other signers or thresholds', async () => {
    await failsWith((h) => {
      for (const x of [XLM_A, XLM_B]) h[x]!.stellar!.wasm = 'ab'.repeat(32);
    }, new RegExp(`sodax-asset-manager-stellar: wasmHash is ${'ab'.repeat(32)} on ${XLM_A.replace(/\./gu, '\\.')}, the record says ${stellar.wasmHash}`, 'u'));
    const OTHER = Keypair.random().publicKey();
    await failsWith((h) => {
      for (const x of [XLM_A, XLM_B]) {
        h[x]!.stellar!.thresholds = [0, 1, 1, 1];
        h[x]!.stellar!.signers.push({ signer: OTHER, weight: 1 });
      }
    }, /sodax-asset-manager-stellar: adminAccount is \{"masterWeight":0,"low":1/u);
    await failsWith((h) => {
      for (const x of [XLM_A, XLM_B]) h[x]!.stellar!.admin = OTHER;
    }, new RegExp(`sodax-asset-manager-stellar: admin is ${OTHER}`, 'u'));
  });

  // The gaps a draft review found on 2026-12-16: the code the hub runs a deposit through.
  const SONIC = [SONIC_A, SONIC_B];
  const ALL_FOUR = `it carries ${ALL_IDS.join(', ')}`;
  // A record a bridge from Sonic also goes through (its hub asset manager, the delivering networks' own records).
  const ALL_FIVE = `it carries ${ALL_AND_BRIDGE.join(', ')}`;
  /** A record a USDT bridge also goes through (the hub's, Base's or Arbitrum's): every entry and both bridge readings. */
  const ALL_SIX = `it carries ${ALL_AND_BOTH.join(', ')}`;

  it('the hub wallet’s code, unchanged: read from the factory’s slot, hashed, no upgrade opcode, on both providers', async () => {
    const w = world();
    const r = await check(w);
    expect(r.failures).toEqual([]);
    for (const h of SONIC) expect(r.lines).toContain(`  reviewed-programs  ${HUB_WALLET.name} on Sonic via ${h} at block 84106936: ${HUB_WALLET.holder} slot 0x0 names ${HUB_WALLET.implementation} (code ${HUB_WALLET.implementationCodeHash}), upgrade opcodes none`);
    expect(w.seen.some((x) => x.method === 'eth_getStorageAt' && (x.params as string[])[0] === HUB_WALLET.holder && (x.params as string[])[1] === '0x0')).toBe(true);
  });

  it('the hub wallet’s code: the factory names other code (`updateWalletImplementation`), the same address with other code, code that can delegate or self-destruct, no code named', async () => {
    const NEW = '0x6666666666666666666666666666666666666666';
    const repoint = await failsWith(
      (h) => {
        for (const x of SONIC) {
          h[x]!.evm!.storage.get(HUB_WALLET.holder)!.set(slotKey('0x0'), word(NEW));
          h[x]!.evm!.code.set(NEW, '0x6080604052600080fd');
        }
      },
      new RegExp(`sodax-hub-wallet: implementation is ${NEW} on ${SONIC_A}, the record says ${HUB_WALLET.implementation}`, 'u'),
      new RegExp(`sodax-hub-wallet: implementation is ${NEW} on ${SONIC_B}`, 'u'),
      /sodax-hub-wallet: implementationCodeHash is 0x[0-9a-f]{64} on /u,
    );
    expect(repoint.affects).toEqual([`sodax-hub-wallet differs or wasn’t read: ${ALL_FOUR}, ${USDT_BRIDGE}`]);
    await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(HUB_WALLET.implementation, '0x6080604052600080fd');
    }, new RegExp(`sodax-hub-wallet: implementationCodeHash is 0x[0-9a-f]{64} on ${SONIC_A}, the record says ${HUB_WALLET.implementationCodeHash}`, 'u'));
    // Code with a DELEGATECALL (f4) and a SELFDESTRUCT (ff) as instructions: fails even under a record of that very
    // code's hash (an upgrade path is a change by itself).
    const DELEGATING = '0x6080604052f4ff';
    const delegating: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => (p.id === HUB_WALLET.id ? { ...HUB_WALLET, implementationCodeHash: codeHash(DELEGATING, 'x') } : p)) };
    const d = await checkReviewedPrograms({
      fetch: world((h) => {
        for (const x of SONIC) h[x]!.evm!.code.set(HUB_WALLET.implementation, DELEGATING);
      }).fetch,
      now: NOW,
      record: delegating,
    });
    expect(d.failures).toEqual([`reviewed-programs sodax-hub-wallet: upgradeOpcodes is DELEGATECALL SELFDESTRUCT on ${SONIC_A}, the record says none`, `reviewed-programs sodax-hub-wallet: upgradeOpcodes is DELEGATECALL SELFDESTRUCT on ${SONIC_B}, the record says none`]);
    const none = await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.storage.get(HUB_WALLET.holder)!.set(slotKey('0x0'), ZERO_WORD);
    }, new RegExp(`sodax-hub-wallet: ${SONIC_A}: ${HUB_WALLET.holder} names no code \\(slot 0x0 is zero\\)`, 'u'), /sodax-hub-wallet: only 0 of the 2 providers answered/u);
    expect(none.lines.join('\n')).not.toContain('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  });

  it('the Sonic router wallet’s code: the router names other code (`updateWalletImplementation`, which every wallet already made follows), the same address with other code, a pending owner named', async () => {
    const CARRIES = `it carries the Sonic router wallet (SODAX_SONIC_ROUTER_READING), ${SONIC_BRIDGE}, ${USDT_BRIDGE}`;
    const NEW = '0x7777777777777777777777777777777777777777';
    expect(ROUTER_WALLET).toMatchObject({ kind: 'evm-pointed-code', network: 'sonic', holder: ROUTER.proxy, slot: '0x0', upgradeOpcodes: [] });
    expect(ROUTER_SETTINGS).toMatchObject({ kind: 'evm-storage', network: 'sonic', contract: ROUTER.proxy });
    const repoint = await failsWith(
      (h) => {
        for (const x of SONIC) {
          h[x]!.evm!.storage.get(ROUTER_WALLET.holder)!.set(slotKey('0x0'), word(NEW));
          h[x]!.evm!.code.set(NEW, '0x6080604052600080fd');
        }
      },
      new RegExp(`sodax-sonic-router-wallet: implementation is ${NEW} on ${SONIC_A}, the record says ${ROUTER_WALLET.implementation}`, 'u'),
      new RegExp(`sodax-sonic-router-wallet: implementation is ${NEW} on ${SONIC_B}`, 'u'),
      /sodax-sonic-router-wallet: implementationCodeHash is 0x[0-9a-f]{64} on /u,
    );
    // Only the router's wallet reading: the hub wallet (another factory's slot 0) is untouched.
    expect(repoint.affects).toEqual([`sodax-sonic-router-wallet differs or wasn’t read: ${CARRIES}`]);
    const recoded = await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(ROUTER_WALLET.implementation, '0x6080604052600080fd');
    }, new RegExp(`sodax-sonic-router-wallet: implementationCodeHash is 0x[0-9a-f]{64} on ${SONIC_A}, the record says ${ROUTER_WALLET.implementationCodeHash}`, 'u'));
    expect(recoded.affects).toEqual([`sodax-sonic-router-wallet differs or wasn’t read: ${CARRIES}`]);
    // Code that can delegate: fails under a record of that very code's hash.
    const DELEGATING = '0x6080604052f4';
    const d = await checkReviewedPrograms({
      fetch: world((h) => {
        for (const x of SONIC) h[x]!.evm!.code.set(ROUTER_WALLET.implementation, DELEGATING);
      }).fetch,
      now: NOW,
      record: { ...RECORD, programs: RECORD.programs.map((p) => (p.id === ROUTER_WALLET.id ? { ...ROUTER_WALLET, implementationCodeHash: codeHash(DELEGATING, 'x') } : p)) },
    });
    expect(d.failures).toEqual(SONIC.map((x) => `reviewed-programs sodax-sonic-router-wallet: upgradeOpcodes is DELEGATECALL on ${x}, the record says none`));
    // A pending owner (`transferOwnership`, the step before the owner changes).
    const pending = ROUTER_SETTINGS.words.find((w) => w.label === 'pendingOwner')!;
    const named = await failsWith((h) => setWord(h, SONIC, ROUTER_SETTINGS.contract, pending.slot, word(NEW)), new RegExp(`sodax-sonic-wallet-router-settings: pendingOwner is ${word(NEW)} on ${SONIC_A}, the record says ${ZERO_WORD}`, 'u'));
    expect(named.affects).toEqual([`sodax-sonic-wallet-router-settings differs or wasn’t read: ${CARRIES}`]);
  });

  it('the Sonic router itself: a new implementation, the same address with other code, a new owner: each fails and names the Sonic router wallet', async () => {
    const CARRIES = `sodax-sonic-wallet-router differs or wasn’t read: it carries the Sonic router wallet (SODAX_SONIC_ROUTER_READING), ${SONIC_BRIDGE}, ${USDT_BRIDGE}`;
    const NEW = '0x8888888888888888888888888888888888888888';
    const OWNER = '0x9999999999999999999999999999999999999999';
    const upgraded = await failsWith(
      (h) => upgrade(h, SONIC, ROUTER.proxy, NEW),
      new RegExp(`sodax-sonic-wallet-router: implementation is ${NEW} on ${SONIC_A}, the record says ${ROUTER.implementation}`, 'u'),
      new RegExp(`sodax-sonic-wallet-router: implementation is ${NEW} on ${SONIC_B}`, 'u'),
      /sodax-sonic-wallet-router: implementationCodeHash is 0x[0-9a-f]{64} on /u,
    );
    expect(upgraded.affects).toEqual([CARRIES]);
    const recoded = await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(ROUTER.implementation, '0x6080600099');
    }, new RegExp(`sodax-sonic-wallet-router: implementationCodeHash is 0x[0-9a-f]{64} on ${SONIC_A}, the record says ${ROUTER.implementationCodeHash}`, 'u'));
    expect(recoded.affects).toEqual([CARRIES]);
    const owned = await failsWith((h) => setWord(h, SONIC, ROUTER.proxy, OZ_OWNABLE_SLOT, word(OWNER)), new RegExp(`sodax-sonic-wallet-router: owner is ${OWNER} on ${SONIC_A}, the record says ${ROUTER.owner}`, 'u'));
    expect(owned.affects).toEqual([CARRIES]);
    // All three at once: one program, one line naming the reading.
    const all = await failsWith(
      (h) => {
        upgrade(h, SONIC, ROUTER.proxy, NEW);
        setWord(h, SONIC, ROUTER.proxy, OZ_OWNABLE_SLOT, word(OWNER));
      },
      new RegExp(`sodax-sonic-wallet-router: implementation is ${NEW} on ${SONIC_A}`, 'u'),
      /sodax-sonic-wallet-router: implementationCodeHash is 0x[0-9a-f]{64} on /u,
      new RegExp(`sodax-sonic-wallet-router: owner is ${OWNER} on ${SONIC_A}`, 'u'),
    );
    expect(all.affects).toEqual([CARRIES]);
  });

  it('the Sonic router’s records equal the reading they were taken from (packages/core/test/fixtures/sodax-sonic-router-read.json)', () => {
    const read = JSON.parse(readFileSync(join(import.meta.dirname, '../../packages/core/test/fixtures/sodax-sonic-router-read.json'), 'utf8')) as {
      router: { proxy: string; proxyCodeHash: string; implementation: string; implementationCodeHash: string; owner: string; pendingOwnerSlot: string; pendingOwner: string; walletImplementationSlot: string };
      wallet: { implementation: string; implementationCodeHash: string; upgradeOpcodes: string[] };
      ownerSafe: { address: string; threshold: number; owners: string[]; modules: string[]; guard: string; singleton: string; nonce: number };
    };
    const R = REVIEWED_PROGRAM_RECORD.programs;
    expect(R.find((p) => p.id === 'sodax-sonic-wallet-router')).toMatchObject({ kind: 'evm-proxy', proxy: read.router.proxy, proxyCodeHash: read.router.proxyCodeHash, implementation: read.router.implementation, implementationCodeHash: read.router.implementationCodeHash, owner: read.router.owner });
    expect(R.find((p) => p.id === 'sodax-sonic-router-wallet')).toMatchObject({ holder: read.router.proxy, slot: read.router.walletImplementationSlot, implementation: read.wallet.implementation, implementationCodeHash: read.wallet.implementationCodeHash, upgradeOpcodes: read.wallet.upgradeOpcodes });
    expect(R.find((p) => p.id === 'sodax-sonic-wallet-router-settings')).toMatchObject({ contract: read.router.proxy, words: [{ label: 'pendingOwner', slot: read.router.pendingOwnerSlot, value: word(read.router.pendingOwner) }] });
    // The pending owner's slot, derived again: the first word of OpenZeppelin v5's Ownable2Step namespace (ERC-7201).
    const inner = BigInt(`0x${bytesToHex(keccak_256(new TextEncoder().encode('openzeppelin.storage.Ownable2Step')))}`) - 1n;
    const outer = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(inner.toString(16).padStart(64, '0'))))}`) & ~0xffn;
    expect(read.router.pendingOwnerSlot).toBe(`0x${outer.toString(16).padStart(64, '0')}`);
    // The owner is the Safe the watch already records on Sonic, as it was read with the router.
    const { nonce, ...safe } = read.ownerSafe;
    expect(R.find((p) => p.id === 'sodax-owner-safe-sonic')).toMatchObject(safe);
    expect(read.router.owner).toBe(read.ownerSafe.address);
    // The counter read with the router is the record's: the Safe had made no transaction between the two reads.
    expect(nonce).toBe(449);
    expect(nonce).toBe((R.find((p) => p.id === 'sodax-owner-safe-sonic') as SafeRecord).nonce);
  });

  it('the opcode reader: PUSH data is skipped, every instruction counted, each name once, an empty answer refused', () => {
    expect(upgradeOpcodes(WALLET_CODE)).toEqual([]);
    expect(upgradeOpcodes('0x7f' + 'f4'.repeat(32) + '00')).toEqual([]);
    expect(upgradeOpcodes('0x60f4f4')).toEqual(['DELEGATECALL']);
    expect(upgradeOpcodes('0xf2f4ff00F4')).toEqual(['CALLCODE', 'DELEGATECALL', 'SELFDESTRUCT']);
    expect(() => upgradeOpcodes('0x')).toThrow(/no code/u);
    expect(() => upgradeOpcodes('0xzz')).toThrow(/no code/u);
  });

  it('the sodaUSDC vault: unchanged passes; an upgrade, or a new owner, fails naming the vault and the two bridges', async () => {
    const r = await check(world());
    for (const h of SONIC) expect(r.lines.some((l) => l.includes(`${VAULT.name} ${VAULT.proxy} on Sonic via ${h} `) && l.includes(`implementation ${VAULT.implementation}`))).toBe(true);
    const up = await failsWith((h) => upgrade(h, SONIC, VAULT.proxy, NEW_IMPL), new RegExp(`sodax-usdc-vault: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${VAULT.implementation}`, 'u'), /sodax-usdc-vault: implementationCodeHash is/u);
    expect(up.affects).toEqual([`sodax-usdc-vault differs or wasn’t read: it carries ${[...BRIDGE_IDS, SONIC_BRIDGE].join(', ')}`]);
    const OTHER = '0x7777777777777777777777777777777777777777';
    await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.storage.get(VAULT.proxy)!.set(slotKey(OZ_OWNABLE_SLOT), word(OTHER));
    }, new RegExp(`sodax-usdc-vault: owner is ${OTHER} on ${SONIC_A}, the record says ${VAULT.owner}`, 'u'));
  });

  it('the sodaUSDT vault and both vaults’ rate limits (the USDT bridge piece): unchanged passes; an upgrade, other code at the same address, or a new owner fails, naming both bridge readings', async () => {
    const r = await check(world());
    for (const id of ['sodax-usdt-vault', 'sodax-vault-rate-limits']) {
      const p = proxies.find((x) => x.id === id)!;
      // The pins and the records agree, and the USDT vault runs the USDC vault's very code, under the same owner Safe.
      const pin = id === 'sodax-usdt-vault' ? SODAX_USDT_BRIDGE_READING.vault : SODAX_USDT_BRIDGE_READING.rateLimits;
      const real = (x: string) => REVIEWED_PROGRAM_RECORD.programs.find((q) => q.id === x) as EvmProxyRecord;
      expect(real(id), id).toMatchObject({ network: 'sonic', proxy: pin.proxy, implementation: pin.implementation, implementationCodeHash: pin.implementationCodeHash, owner: VAULT.owner, proxyCodeHash: real('sodax-usdc-vault').proxyCodeHash, eip1967Admin: VAULT.eip1967Admin });
      if (id === 'sodax-usdt-vault') expect([real(id).implementation, real(id).implementationCodeHash]).toEqual([real('sodax-usdc-vault').implementation, real('sodax-usdc-vault').implementationCodeHash]);
      for (const h of SONIC) expect(r.lines.some((l) => l.includes(`${p.name} ${p.proxy} on Sonic via ${h} `) && l.includes(`implementation ${p.implementation}`)), `${id} via ${h}`).toBe(true);
      const up = await failsWith((h) => upgrade(h, SONIC, p.proxy, NEW_IMPL), new RegExp(`${id}: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${p.implementation}`, 'u'), new RegExp(`${id}: implementationCodeHash is`, 'u'));
      // The rate limits are also the USDC vault's, so every reviewed bridge entry rests on them too.
      const carried = id === 'sodax-vault-rate-limits' ? [...BRIDGE_IDS, SONIC_BRIDGE, USDT_BRIDGE] : [SONIC_BRIDGE, USDT_BRIDGE];
      expect(up.affects, id).toEqual([`${id} differs or wasn’t read: it carries ${carried.join(', ')}`]);
      const recode = await failsWith((h) => {
        for (const x of SONIC) h[x]!.evm!.code.set(p.implementation, '0x60016000f3');
      }, new RegExp(`${id}: implementationCodeHash is 0x[0-9a-f]{64} on ${SONIC_A}`, 'u'));
      expect(recode.failures.every((f) => f.startsWith(`reviewed-programs ${id}:`) || f.startsWith('reviewed-programs sodax-usdc-vault:') || f.startsWith('reviewed-programs sodax-usdt-vault:')), id).toBe(true);
      const OTHER = '0x7777777777777777777777777777777777777777';
      await failsWith((h) => {
        for (const x of SONIC) h[x]!.evm!.storage.get(p.proxy)!.set(slotKey(OZ_OWNABLE_SLOT), word(OTHER));
      }, new RegExp(`${id}: owner is ${OTHER} on ${SONIC_A}, the record says ${p.owner}`, 'u'));
    }
    expect(VAULT.implementation).toBe(SODAX_USDT_BRIDGE_READING.vault.implementation);
  });

  it('each hub asset token: unchanged passes; an upgrade (`upgradeToken`), or a new owner, fails naming that token', async () => {
    // The hub-asset table's, and the sodaUSDT vault's two members (the USDT bridge piece; no swap lists them).
    expect(HUB_ASSETS.map((p) => p.proxy).sort()).toEqual([...SODAX_HUB_ASSETS.map((h) => h.hubAsset.toLowerCase()), ...SODAX_USDT_VAULT_MEMBERS.map((m) => m.hubAsset.toLowerCase())].sort());
    const r = await check(world());
    for (const a of HUB_ASSETS) for (const h of SONIC) expect(r.lines.some((l) => l.includes(`${a.name} ${a.proxy} on Sonic via ${h} `) && l.includes(`owner ${a.owner}`)), `${a.id} via ${h}`).toBe(true);
    for (const a of HUB_ASSETS) {
      const up = await failsWith((h) => upgrade(h, SONIC, a.proxy, NEW_IMPL), new RegExp(`${a.id}: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${a.implementation}`, 'u'), new RegExp(`${a.id}: implementationCodeHash is`, 'u'));
      // Only that token: the others, sharing its implementation, still pass.
      expect(up.failures.every((f) => f.startsWith(`reviewed-programs ${a.id}:`)), a.id).toBe(true);
      // Every token carries a reading (Solana's two since Solana's entries, piece M6d).
      expect(readingsOn(a.id).length, a.id).toBeGreaterThan(0);
      expect(up.affects).toEqual([`${a.id} differs or wasn’t read: it carries ${readingsOn(a.id).join(', ')}`]);
    }
    const a = HUB_ASSETS[0]!;
    const OTHER = '0x8888888888888888888888888888888888888888';
    await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.storage.get(a.proxy)!.set(slotKey(OZ_OWNABLE_SLOT), word(OTHER));
    }, new RegExp(`${a.id}: owner is ${OTHER} on ${SONIC_A}, the record says ${a.owner}`, 'u'));
  }, PER_TOKEN_TIMEOUT_MS);

  it('the delivering asset manager: a change on Stellar names every other network’s entries too, a change on Base or Arbitrum every other network’s', async () => {
    const xlm = await check(world((h) => {
      for (const x of [XLM_A, XLM_B]) h[x]!.stellar!.wasm = 'ef'.repeat(32);
    }));
    expect(xlm.affects).toEqual([`sodax-asset-manager-stellar differs or wasn’t read: ${ALL_FIVE}`]);
    const base = await check(world((h) => upgrade(h, [BASE_A, BASE_B], BASE_AM.proxy, NEW_IMPL)));
    expect(base.affects).toEqual([`sodax-asset-manager-base differs or wasn’t read: ${ALL_SIX}`]);
    const arbitrum = await check(world((h) => upgrade(h, [ARB_A, ARB_B], ARB_AM.proxy, NEW_IMPL)));
    expect(arbitrum.affects).toEqual([`sodax-asset-manager-arbitrum differs or wasn’t read: ${ALL_SIX}`]);
    for (const e of REVIEWED_PROGRAMS) expect(e.code, e.id).toEqual(expect.arrayContaining(['sodax-asset-manager-base', 'sodax-asset-manager-stellar', 'sodax-asset-manager-arbitrum']));
    // Piece F4: a change on one of the five names every entry that goes there or delivers there; BNB Chain's only the
    // swaps (no bridge reaches it).
    for (const [id, net] of [['optimism', 'optimism'], ['polygon', 'polygon'], ['bnb', 'bnb'], ['avalanche', 'avalanche'], ['ethereum', 'ethereum']] as const) {
      const am = proxies.find((p) => p.id === `sodax-asset-manager-${id}`)!;
      const r = await check(world((h) => upgrade(h, EVM_HOSTS[net]!, am.proxy, NEW_IMPL)));
      expect(r.affects, id).toEqual([`sodax-asset-manager-${id} differs or wasn’t read: it carries ${(id === 'bnb' ? SWAP_IDS : ALL_AND_BRIDGE).join(', ')}`]);
      expect(r.failures.every((f) => f.startsWith(`reviewed-programs sodax-asset-manager-${id}:`)), id).toBe(true);
    }
  });

  // The security review of PR 493: settings the Safe changes with no upgrade, and the message layer.
  const setWord = (h: Record<string, HostStub>, hosts: string[], contract: string, slot: string, value: string) => {
    for (const x of hosts) h[x]!.evm!.storage.get(contract)!.set(slotKey(slot), value);
  };
  const wordOf = (r: EvmStorageRecord, label: string) => r.words.find((w) => w.label === label)!;
  const esc = (t: string) => t.replace(/[[\]().]/gu, '\\$&');

  it('the sodaUSDT vault’s `rateLimits()` word: as read on 2026-12-21, the same slot and contract as the sodaUSDC vault’s; unchanged passes; re-pointed, it fails naming the Sonic-start and USDT bridge readings only', async () => {
    const settings = stored.find((p) => p.id === 'sodax-usdt-vault-settings')!;
    const usdc = stored.find((p) => p.id === 'sodax-usdc-vault-settings')!;
    const vault = proxies.find((p) => p.id === 'sodax-usdt-vault')!;
    const limits = proxies.find((p) => p.id === 'sodax-vault-rate-limits')!;
    expect(settings).toMatchObject({ kind: 'evm-storage', network: 'sonic', contract: vault.proxy });
    expect(settings.contract).toBe(SODAX_USDT_BRIDGE_READING.vault.proxy);
    // The same implementation as the sodaUSDC vault, so the same slot; the one rate-limit contract both vaults call.
    expect([vault.implementation, vault.implementationCodeHash]).toEqual([VAULT.implementation, VAULT.implementationCodeHash]);
    expect(settings.words).toEqual(usdc.words);
    expect(settings.words).toEqual([{ label: 'rateLimits', slot: '0x6', value: word(limits.proxy) }]);
    expect(REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === 'sodax-usdt-vault-settings')?.trusted).toBe('sodax');
    const d5 = JSON.parse(readFileSync(join(import.meta.dirname, '../../packages/core/test/fixtures/sodax-usdt-vault-reads.json'), 'utf8')) as { vault: string; calls: Record<string, { request: { to: string; data: string }; answer: string }> };
    const read = d5.calls['usdtVault.rateLimits()']!;
    expect(d5.vault.toLowerCase()).toBe(settings.contract);
    expect([read.request.to.toLowerCase(), read.request.data, read.answer]).toEqual([settings.contract, `0x${bytesToHex(keccak_256(new TextEncoder().encode('rateLimits()'))).slice(0, 8)}`, settings.words[0]!.value]);
    expect((await check(world())).failures).toEqual([]);
    expect(readingsOn('sodax-usdt-vault-settings')).toEqual([SONIC_BRIDGE, USDT_BRIDGE]);
    const OTHER = '0x7777777777777777777777777777777777777777';
    const moved = await failsWith((h) => setWord(h, SONIC, settings.contract, '0x6', word(OTHER)), new RegExp(`sodax-usdt-vault-settings: rateLimits is ${word(OTHER)} on ${SONIC_A}, the record says ${esc(settings.words[0]!.value)}`, 'u'));
    expect(moved.affects).toEqual([`sodax-usdt-vault-settings differs or wasn’t read: it carries ${[SONIC_BRIDGE, USDT_BRIDGE].join(', ')}`]);
    expect(moved.failures.every((f) => f.startsWith('reviewed-programs sodax-usdt-vault-settings:')), moved.failures.join('\n')).toBe(true);
    // The sodaUSDC vault's word is apart: re-pointing it doesn't name this record.
    const other = await check(world((h) => setWord(h, SONIC, usdc.contract, '0x6', word(OTHER))));
    expect(other.failures.some((f) => f.includes('sodax-usdt-vault-settings'))).toBe(false);
  });

  it('the sodaUSDC vault’s `rateLimits()` word: as read on 2026-12-21, the contract the rate-limit record watches; unchanged passes; re-pointed, it fails naming every USDC bridge reading', async () => {
    const settings = stored.find((p) => p.id === 'sodax-usdc-vault-settings')!;
    const limits = proxies.find((p) => p.id === 'sodax-vault-rate-limits')!;
    expect(settings).toMatchObject({ kind: 'evm-storage', network: 'sonic', contract: VAULT.proxy });
    expect(settings.words).toEqual([{ label: 'rateLimits', slot: '0x6', value: word(limits.proxy) }]);
    expect(REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === 'sodax-usdc-vault-settings')?.trusted).toBe('sodax');
    // The value is the vault's `rateLimits()` as both providers answered it in the two Sonic vault readings.
    const fixtures = join(import.meta.dirname, '../../packages/core/test/fixtures');
    const d1 = JSON.parse(readFileSync(join(fixtures, 'sodax-sonic-vault-reads.json'), 'utf8')) as { vault: string; 'rateLimits()': { proxy: string } };
    const d5 = JSON.parse(readFileSync(join(fixtures, 'sodax-usdt-vault-reads.json'), 'utf8')) as { calls: Record<string, { request: { to: string; data: string }; answer: string }> };
    expect(d1.vault.toLowerCase()).toBe(settings.contract);
    expect(word(d1['rateLimits()'].proxy)).toBe(settings.words[0]!.value);
    const read = d5.calls['usdcVault.rateLimits()']!;
    expect([read.request.to.toLowerCase(), read.request.data, read.answer]).toEqual([settings.contract, `0x${bytesToHex(keccak_256(new TextEncoder().encode('rateLimits()'))).slice(0, 8)}`, settings.words[0]!.value]);
    // The same contract the sodaUSDT vault names (one rate-limit contract for both vaults).
    expect(d5.calls['usdtVault.rateLimits()']!.answer).toBe(settings.words[0]!.value);
    const r = await check(world());
    expect(r.failures).toEqual([]);
    expect(readingsOn('sodax-usdc-vault-settings')).toEqual([...BRIDGE_IDS, SONIC_BRIDGE]);
    const OTHER = '0x7777777777777777777777777777777777777777';
    const moved = await failsWith((h) => setWord(h, SONIC, settings.contract, '0x6', word(OTHER)), new RegExp(`sodax-usdc-vault-settings: rateLimits is ${word(OTHER)} on ${SONIC_A}, the record says ${esc(settings.words[0]!.value)}`, 'u'));
    expect(moved.affects).toEqual([`sodax-usdc-vault-settings differs or wasn’t read: it carries ${[...BRIDGE_IDS, SONIC_BRIDGE].join(', ')}`]);
    expect(moved.failures.every((f) => f.startsWith('reviewed-programs sodax-usdc-vault-settings:')), moved.failures.join('\n')).toBe(true);
    // Another word of the vault (its fee recipient, slot 5) isn't watched: no difference.
    expect((await check(world((h) => setWord(h, SONIC, settings.contract, '0x5', word(OTHER))))).failures).toEqual([]);
  });

  it('the hub asset manager’s settings, unchanged: every recorded word read on both providers', async () => {
    const w = world();
    const r = await check(w);
    expect(r.failures).toEqual([]);
    for (const h of SONIC) {
      const line = r.lines.find((l) => l.startsWith(`  reviewed-programs  ${HAM_SETTINGS.name} ${HAM_SETTINGS.contract} on Sonic via ${h} `))!;
      for (const x of HAM_SETTINGS.words) expect(line, x.label).toContain(`${x.label} ${x.value}`);
    }
    for (const x of HAM_SETTINGS.words) expect(w.seen.filter((c) => c.method === 'eth_getStorageAt' && (c.params as string[])[0] === HAM_SETTINGS.contract && BigInt((c.params as string[])[1]!) === BigInt(x.slot))).toHaveLength(2);
  });

  it('the MPC relay switched on (`setRelayMode`), for Base or for Stellar: fails, naming all four entries', async () => {
    for (const label of ['relayMode[30]', 'relayMode[27]']) {
      const x = wordOf(HAM_SETTINGS, label);
      const r = await failsWith((h) => setWord(h, SONIC, HAM_SETTINGS.contract, x.slot, word(1)), new RegExp(`sodax-hub-asset-manager-settings: ${esc(label)} is ${word(1)} on ${SONIC_A}, the record says ${ZERO_WORD}`, 'u'));
      expect(r.affects).toEqual([`sodax-hub-asset-manager-settings differs or wasn’t read: ${ALL_SIX}`]);
    }
  });

  it('a token re-pointed to another hub asset (`overrideToken`), another message layer, wallet factory or spoke asset manager: fails', async () => {
    const OTHER = word('0x9999999999999999999999999999999999999999');
    for (const label of ['assets[30][USDC]', 'assets[27][XLM]', 'connection', 'walletFactory', 'spokeAssetManager[30]', 'spokeAssetManager[27] data 1']) {
      await failsWith((h) => setWord(h, SONIC, HAM_SETTINGS.contract, wordOf(HAM_SETTINGS, label).slot, OTHER), new RegExp(`sodax-hub-asset-manager-settings: ${esc(label)} is ${OTHER} on ${SONIC_A}, the record says ${wordOf(HAM_SETTINGS, label).value}`, 'u'));
    }
  });

  it('the message layer: an upgrade on Sonic or on Base fails, naming that chain’s record', async () => {
    for (const [id, hosts] of [['sodax-message-layer-sonic', SONIC], ['sodax-message-layer-base', [BASE_A, BASE_B]]] as const) {
      const m = proxies.find((p) => p.id === id)!;
      const r = await failsWith((h) => upgrade(h, [...hosts], m.proxy, NEW_IMPL), new RegExp(`${id}: implementation is ${NEW_IMPL} on ${hosts[0]!.replace(/\./gu, '\\.')}, the record says ${m.implementation}`, 'u'));
      expect(r.affects).toEqual([`${id} differs or wasn’t read: ${ALL_SIX}`]);
    }
  });

  it('the validator sets (`updatePerChainValidators`, `updateValidators`): a lower threshold, a new validator, a longer list fail', async () => {
    await failsWith((h) => setWord(h, SONIC, VALIDATORS_SONIC.contract, wordOf(VALIDATORS_SONIC, 'perChain[30] threshold').slot, word(1)), new RegExp(`sodax-message-validators-sonic: perChain\\[30\\] threshold is ${word(1)} on ${SONIC_A}, the record says ${word(3)}`, 'u'));
    const NEW_VALIDATOR = word('0x5555555555555555555555555555555555555555');
    await failsWith((h) => setWord(h, SONIC, VALIDATORS_SONIC.contract, wordOf(VALIDATORS_SONIC, 'perChain[27] validators[2]').slot, NEW_VALIDATOR), /sodax-message-validators-sonic: perChain\[27\] validators\[2\] is 0x0{24}5{40} on /u);
    await failsWith((h) => setWord(h, SONIC, VALIDATORS_SONIC.contract, wordOf(VALIDATORS_SONIC, 'perChain[27] validators length').slot, word(4)), /sodax-message-validators-sonic: perChain\[27\] validators length is 0x0{63}4 on /u);
    // Base checks every delivery from the hub against its global set: 2 of 2 today.
    const r = await failsWith((h) => setWord(h, [BASE_A, BASE_B], VALIDATORS_BASE.contract, wordOf(VALIDATORS_BASE, 'validatorsThreshold').slot, word(1)), new RegExp(`sodax-message-validators-base: validatorsThreshold is ${word(1)} on ${BASE_A.replace(/\./gu, '\\.')}, the record says ${word(2)}`, 'u'));
    expect(r.affects).toEqual([`sodax-message-validators-base differs or wasn’t read: ${ALL_SIX}`]);
  });

  it('a storage word the two providers disagree on fails, even when one matches the record', async () => {
    const x = wordOf(HAM_SETTINGS, 'relayMode[27]');
    const r = await check(world((h) => setWord(h, [SONIC_B], HAM_SETTINGS.contract, x.slot, word(2))));
    expect(r.failures).toContain(`reviewed-programs sodax-hub-asset-manager-settings: the two providers disagree (relayMode[27]: ${ZERO_WORD} on ${SONIC_A}, ${word(2)} on ${SONIC_B})`);
  });

  it('a hub asset given the other proxy build’s code (the EURC pair is its own build) fails on its proxy code hash', async () => {
    const eurc = HUB_ASSETS.find((a) => a.id === 'sodax-hub-asset-base-eurc')!;
    const eth = HUB_ASSETS.find((a) => a.id === 'sodax-hub-asset-base-eth')!;
    expect(eurc.proxyCodeHash).not.toBe(eth.proxyCodeHash);
    await failsWith((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(eurc.proxy, proxyCodeOf(realProxyCodeHash(eth.id)));
    }, new RegExp(`sodax-hub-asset-base-eurc: proxyCodeHash is ${eth.proxyCodeHash} on ${SONIC_A}, the record says ${eurc.proxyCodeHash}`, 'u'));
  });

  it('every hub asset with a new owner fails, naming that token', async () => {
    const OTHER = '0x8888888888888888888888888888888888888888';
    for (const a of HUB_ASSETS) {
      const r = await failsWith((h) => setWord(h, SONIC, a.proxy, OZ_OWNABLE_SLOT, word(OTHER)), new RegExp(`${a.id}: owner is ${OTHER} on ${SONIC_A}, the record says ${a.owner}`, 'u'));
      expect(r.failures.every((f) => f.startsWith(`reviewed-programs ${a.id}:`)), a.id).toBe(true);
    }
  }, PER_TOKEN_TIMEOUT_MS);

  it('the hub wallet’s code: the two providers disagree, or one errs: fails, the check needs both', async () => {
    const NEW = '0x6666666666666666666666666666666666666666';
    const split = await check(world((h) => {
      h[SONIC_B]!.evm!.storage.get(HUB_WALLET.holder)!.set(slotKey('0x0'), word(NEW));
      h[SONIC_B]!.evm!.code.set(NEW, WALLET_CODE);
    }));
    expect(split.failures).toContain(`reviewed-programs sodax-hub-wallet: implementation is ${NEW} on ${SONIC_B}, the record says ${HUB_WALLET.implementation}`);
    expect(split.failures).toContain(`reviewed-programs sodax-hub-wallet: the two providers disagree (implementation: ${HUB_WALLET.implementation} on ${SONIC_A}, ${NEW} on ${SONIC_B})`);
    const err = await check(world((h) => (h[SONIC_A]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === HUB_WALLET.implementation ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'missing trie node' } }) : undefined))));
    expect(err.failures).toContain(`reviewed-programs sodax-hub-wallet: ${SONIC_A} eth_getCode: refused (error -32000)`);
    expect(err.failures).toContain('reviewed-programs sodax-hub-wallet: only 1 of the 2 providers answered: the check needs both');
    // Refused twice, nothing else wrong: the check couldn't run, it found no difference.
    expect(err.affects).toEqual([`sodax-hub-wallet wasn’t checked: a provider didn’t answer: ${ALL_FOUR}, ${USDT_BRIDGE}`]);
    expect(err.verdict).toBe('unavailable');
  });
});

// PR 509's security review: each spoke asset manager's owner-only `setConnection` and `setRateLimit` re-point it with
// no upgrade (a message layer that takes any message would release the spoke's deposits). Every EVM spoke's settings
// and its rate-limit contract are watched: a change, a disagreement or a missing record fails, naming the entries.
describe('each EVM spoke asset manager’s own settings and its rate limit (PR 509’s review)', () => {
  const SPOKES = SODAX_NETWORKS.filter((n) => n.kind === 'evm').map((n) => n.id);
  const OTHER = '0x9999999999999999999999999999999999999999';
  const NEW_IMPL = '0x1111111111111111111111111111111111111111';
  const settingsOf = (n: string) => stored.find((p) => p.id === `sodax-asset-manager-settings-${n}`)!;
  const limitOf = (n: string) => proxies.find((p) => p.id === `sodax-rate-limit-${n}`)!;
  const slotOf = (r: EvmStorageRecord, label: string) => r.words.find((w) => w.label === label)!;
  const esc = (t: string) => t.replace(/[.]/gu, '\\.');
  const drop = (id: string): ReviewedProgramRecord => ({ ...RECORD, programs: RECORD.programs.filter((p) => p.id !== id) });

  it('every EVM spoke has both records, read on both of its providers, and every entry that reaches it carries them', async () => {
    expect(SPOKES).toEqual(['base', 'arbitrum', 'optimism', 'polygon', 'bnb', 'avalanche', 'ethereum']);
    const r = await check(world());
    expect(r.failures).toEqual([]);
    for (const n of SPOKES) {
      const st = settingsOf(n);
      const rl = limitOf(n);
      for (const h of EVM_HOSTS[n]!) {
        const line = r.lines.find((l) => l.includes(`${st.name} ${st.contract} on `) && l.includes(` via ${h} `));
        expect(line, `${n} via ${h}`).toBeDefined();
        for (const w of st.words) expect(line, `${n} ${w.label}`).toContain(`${w.label} ${w.value}`);
        expect(r.lines.some((l) => l.includes(rl.proxy) && l.includes(` via ${h} `) && l.includes(`owner ${rl.owner}`)), `${n} rate limit via ${h}`).toBe(true);
      }
      expect(readingsOn(st.id), n).toEqual(readingsOn(`sodax-asset-manager-${n}`));
      expect(readingsOn(rl.id), n).toEqual(readingsOn(`sodax-asset-manager-${n}`));
    }
  });

  it.each(SPOKES)('%s: `setConnection` or `setRateLimit` on both providers fails, naming the setting and every entry that reaches it', async (n) => {
    const st = settingsOf(n);
    const [a, b] = EVM_HOSTS[n]!;
    for (const label of ['connection', 'rateLimit']) {
      const x = slotOf(st, label);
      const r = await check(world((h) => {
        for (const host of [a, b]) h[host]!.evm!.storage.get(st.contract)!.set(slotKey(x.slot), word(OTHER));
      }));
      expect(r.failures, `${n} ${label}`).toContain(`reviewed-programs ${st.id}: ${label} is ${word(OTHER)} on ${a}, the record says ${x.value}`);
      expect(r.failures, `${n} ${label}`).toContain(`reviewed-programs ${st.id}: ${label} is ${word(OTHER)} on ${b}, the record says ${x.value}`);
      expect(r.failures.every((f) => f.startsWith(`reviewed-programs ${st.id}:`)), `${n} ${label}`).toBe(true);
      expect(r.affects, `${n} ${label}`).toEqual([`${st.id} differs or wasn’t read: it carries ${readingsOn(st.id).join(', ')}`]);
    }
  });

  it.each(SPOKES)('%s: the two providers disagree on its connection, or one answers empty: fails, the check needs both', async (n) => {
    const st = settingsOf(n);
    const [a, b] = EVM_HOSTS[n]!;
    const x = slotOf(st, 'connection');
    const split = await check(world((h) => h[b]!.evm!.storage.get(st.contract)!.set(slotKey(x.slot), word(OTHER))));
    expect(split.failures).toContain(`reviewed-programs ${st.id}: the two providers disagree (connection: ${x.value} on ${a}, ${word(OTHER)} on ${b})`);
    const empty = await check(world((h) => (h[a]!.raw = (m, p) => (m === 'eth_getStorageAt' && (p as string[])[0] === st.contract && BigInt((p as string[])[1]!) === 0n ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x' }) : undefined))));
    expect(empty.failures.some((f) => f.startsWith(`reviewed-programs ${st.id}: `) && f.includes(`${a} eth_getStorageAt`))).toBe(true);
    expect(empty.failures).toContain(`reviewed-programs ${st.id}: only 1 of the 2 providers answered: the check needs both`);
  });

  it.each(SPOKES)('%s: its rate limit upgraded or given a new owner fails, naming it', async (n) => {
    const rl = limitOf(n);
    const hosts = EVM_HOSTS[n]!;
    const up = await check(world((h) => {
      for (const x of hosts) {
        h[x]!.evm!.storage.get(rl.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW_IMPL));
        h[x]!.evm!.code.set(NEW_IMPL, '0x60806040deadbeef');
      }
    }));
    expect(up.failures).toContain(`reviewed-programs ${rl.id}: implementation is ${NEW_IMPL} on ${hosts[0]}, the record says ${rl.implementation}`);
    expect(up.affects).toEqual([`${rl.id} differs or wasn’t read: it carries ${readingsOn(rl.id).join(', ')}`]);
    const owned = await check(world((h) => {
      for (const x of hosts) h[x]!.evm!.storage.get(rl.proxy)!.set(slotKey(OZ_OWNABLE_SLOT), word(OTHER));
    }));
    expect(owned.failures.some((f) => new RegExp(`^reviewed-programs ${rl.id}: owner is ${OTHER} on ${esc(hosts[0])}, the record says ${rl.owner}$`, 'u').test(f))).toBe(true);
  });

  it.each(SPOKES)('%s: a record without the settings or the rate limit, or with them pointing elsewhere, is a shape problem', (n) => {
    const net = RECORD.networks[n as keyof typeof RECORD.networks];
    const st = settingsOf(n);
    const rl = limitOf(n);
    const layer = ((net as EvmNetworkRecord).messageLayer ?? '0x4555ac13d7338d9e671584c1d118c06b2a3c88ed').toLowerCase();
    expect(recordNetworkProblems(drop(st.id))).toEqual([`reviewed-programs ${net.name}: its asset manager ${SODAX_NETWORKS.find((x) => x.id === n)!.assetManager}'s settings aren't recorded (a storage record with its connection, rateLimit, hubAssetManager and hubChainId words)`]);
    expect(recordNetworkProblems(drop(rl.id))).toEqual([`reviewed-programs ${st.id}: rateLimit ${rl.proxy} (slot 1) is no recorded proxy on ${JSON.stringify(n)}`]);
    const reword = (label: string, value: string): ReviewedProgramRecord => ({ ...RECORD, programs: RECORD.programs.map((p) => (p.id === st.id && p.kind === 'evm-storage' ? { ...p, words: p.words.map((w) => (w.label === label ? { ...w, value } : w)) } : p)) });
    expect(recordNetworkProblems(reword('connection', word(OTHER)))).toEqual([`reviewed-programs ${st.id}: connection isn't recorded as ${net.name}'s message layer ${layer} (slot 0)`]);
    expect(recordNetworkProblems(reword('rateLimit', word(OTHER)))).toEqual([`reviewed-programs ${st.id}: rateLimit ${OTHER} (slot 1) is no recorded proxy on ${JSON.stringify(n)}`]);
    expect(recordNetworkProblems(reword('hubChainId', word(1)))).toEqual([`reviewed-programs ${st.id}: hubChainId isn't recorded as 146 (slot 3)`]);
    expect(recordNetworkProblems(reword('hubAssetManager', word(OTHER)))).toEqual([`reviewed-programs ${st.id}: hubAssetManager isn't recorded as the hub asset manager 0x60c5681bd1db4e50735c4ca3386005a4ba4937c0 (slot 2)`]);
  });
});

describe('what a failing program carries (piece D: the partner fee row rests on the intents contract)', () => {
  it('names the reviewed calls whose records include it, and the fee row for the intents contract the fee was read from', () => {
    const ALL = ALL_IDS;
    expect(readingsOn('sodax-intents')).toEqual([...SWAP_IDS, 'the partner fee row (SODAX_FEE_READING)', 'the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)']);
    // The Sonic router (piece A1 of the Sonic swaps plan): no reviewed call names it yet, only the router wallet's derivation.
    expect(readingsOn('sodax-sonic-wallet-router')).toEqual(['the Sonic router wallet (SODAX_SONIC_ROUTER_READING)', SONIC_BRIDGE, USDT_BRIDGE]);
    // The router's own records: the code its wallets run (re-pointed by the owner for every wallet at once) and its pending owner.
    for (const id of ['sodax-sonic-router-wallet', 'sodax-sonic-wallet-router-settings']) expect(readingsOn(id), id).toEqual(['the Sonic router wallet (SODAX_SONIC_ROUTER_READING)', SONIC_BRIDGE, USDT_BRIDGE]);
    expect(SONIC_ROUTER_RECORDS.every((id) => REVIEWED_PROGRAM_RECORD.programs.some((p) => p.id === id))).toBe(true);
    // Each asset manager carries the entries that go to it and the ones it delivers for.
    expect(readingsOn('sodax-asset-manager-base')).toEqual(ALL_AND_BOTH);
    expect(readingsOn('sodax-asset-manager-stellar')).toEqual(ALL_AND_BRIDGE);
    expect(readingsOn('sodax-asset-manager-arbitrum')).toEqual(ALL_AND_BOTH);
    // Who can change the code, and the code every hub call runs through: Arbitrum's message layer and Safe are in every
    // entry, since each may deliver to Arbitrum.
    // A bridge from Sonic goes through each of these but the hub wallet and its factory (its router wallet stands in).
    for (const id of ['sodax-owner-safe-sonic', 'sodax-owner-safe-base', 'sodax-owner-safe-arbitrum', 'sodax-message-layer-arbitrum', 'sodax-message-validators-arbitrum', 'sodax-hub-asset-manager']) expect(readingsOn(id), id).toEqual(ALL_AND_BOTH);
    for (const id of ['sodax-hub-wallet', 'sodax-hub-wallet-factory']) expect(readingsOn(id), id).toEqual([...ALL, USDT_BRIDGE]);
    expect(readingsOn('sodax-usdc-vault')).toEqual([...BRIDGE_IDS, SONIC_BRIDGE]);
    expect(readingsOn('sodax-hub-asset-base-usdc')).toEqual(ALL_AND_BRIDGE);
    expect(readingsOn('sodax-hub-asset-arbitrum-usdc')).toEqual(ALL_AND_BRIDGE);
    expect(readingsOn('sodax-hub-asset-stellar-eurc')).toEqual(SWAP_IDS);
    expect(readingsOn('sodax-hub-asset-arbitrum-eth')).toEqual(SWAP_IDS);
    // Piece F4: each network's spoke records in every entry that may reach it; BNB Chain's in the swaps only.
    for (const n of ['optimism', 'polygon', 'avalanche', 'ethereum']) {
      for (const id of [`sodax-asset-manager-${n}`, `sodax-owner-safe-${n}`, `sodax-message-layer-${n}`, `sodax-message-validators-${n}`, `sodax-hub-asset-${n}-usdc`]) expect(readingsOn(id), id).toEqual(ALL_AND_BRIDGE);
    }
    for (const id of ['sodax-asset-manager-bnb', 'sodax-owner-safe-bnb', 'sodax-message-layer-bnb', 'sodax-message-validators-bnb', 'sodax-hub-asset-bnb-bnb', 'sodax-hub-asset-optimism-eth', 'sodax-hub-asset-polygon-pol', 'sodax-hub-asset-avalanche-avax', 'sodax-hub-asset-ethereum-eth']) expect(readingsOn(id), id).toEqual(SWAP_IDS);
    // Every record carries at least one reading: none is watched for nothing (Sui's since its entries, piece M5d;
    // Solana's since its entries, piece M6d).
    for (const p of REVIEWED_PROGRAM_RECORD.programs) expect(readingsOn(p.id).length, p.id).toBeGreaterThan(0);
    // Sui's and Solana's records are in their own two entries and in every entry that may deliver there: all of them.
    for (const p of REVIEWED_PROGRAM_RECORD.programs.filter((x) => x.kind.startsWith('sui-') || x.kind.startsWith('solana-'))) expect(readingsOn(p.id), p.id).toEqual(ALL_AND_BRIDGE);
    // Solana's hub assets: SOL's in every swap entry, USDC's (a vault member) in every entry.
    expect(readingsOn('sodax-hub-asset-solana-sol')).toEqual(SWAP_IDS);
    expect(readingsOn('sodax-hub-asset-solana-usdc')).toEqual(ALL_AND_BRIDGE);
    // The USDT bridge piece: the USDT bridge's own records carry both bridge readings and no reviewed entry (no entry reads USDT).
    for (const id of ['sodax-usdt-vault', 'sodax-usdt-vault-settings', 'sodax-hub-asset-base-usdt', 'sodax-hub-asset-arbitrum-usdt']) expect(readingsOn(id), id).toEqual([SONIC_BRIDGE, USDT_BRIDGE]);
    // The rate limits both vaults call: every USDC bridge entry too.
    expect(readingsOn('sodax-vault-rate-limits')).toEqual([...BRIDGE_IDS, SONIC_BRIDGE, USDT_BRIDGE]);
    // Its hub and its member networks: what every entry and both readings go through; other networks none of it.
    for (const id of ['sodax-hub-asset-manager', 'sodax-owner-safe-sonic', 'sodax-asset-manager-base', 'sodax-message-layer-arbitrum', 'sodax-owner-safe-arbitrum']) expect(readingsOn(id), id).toEqual(ALL_AND_BOTH);
    for (const id of ['sodax-hub-wallet', 'sodax-hub-wallet-factory']) expect(readingsOn(id), id).toEqual([...ALL_IDS, USDT_BRIDGE]);
    for (const id of ['sodax-asset-manager-stellar', 'sodax-asset-manager-optimism', 'sodax-intents']) expect(readingsOn(id), id).not.toContain(USDT_BRIDGE);
    // The fee reading's program is in this record, with the very implementation and code the fee was read from.
    expect(REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === SODAX_FEE_READING.code)).toMatchObject({ implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash });
  });
});

describe('the two providers must agree', () => {
  it('fails when they disagree, naming both answers, even when one matches the record', async () => {
    const r = await check(world((h) => h[SONIC_B]!.evm!.code.set(INTENTS.implementation, '0x60806040cafe')));
    // Piece D: the intents contract carries both swap entries and the partner fee row: the check names them.
    expect(r.affects).toEqual([`sodax-intents differs or wasn’t read: it carries ${SWAP_IDS.join(', ')}, the partner fee row (SODAX_FEE_READING), the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)`]);
    const lines: string[] = [];
    await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => h[SONIC_B]!.evm!.code.set(INTENTS.implementation, '0x60806040cafe')).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    expect(lines).toContain(`  affected: sodax-intents differs or wasn’t read: it carries ${SWAP_IDS.join(', ')}, the partner fee row (SODAX_FEE_READING), the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)`);
    expect(r.failures.some((f) => new RegExp(`sodax-intents: the two providers disagree \\(implementationCodeHash: 0x[0-9a-f]{64} on ${SONIC_A}, 0x[0-9a-f]{64} on ${SONIC_B}\\)`, 'u').test(f))).toBe(true);
    expect(r.failures.some((f) => f.includes(`implementationCodeHash is`) && f.includes(`on ${SONIC_B}`))).toBe(true);
    expect(r.failures.every((f) => !f.includes(`on ${SONIC_A}, the record`))).toBe(true);
  });

  it('Stellar too', async () => {
    const r = await check(world((h) => (h[XLM_B]!.stellar!.wasm = 'cd'.repeat(32))));
    expect(r.failures.some((f) => /sodax-asset-manager-stellar: the two providers disagree \(wasmHash/u.test(f))).toBe(true);
  });

  it('a refusal, an HTTP 429 or 5xx, a timeout or an unreachable provider is asked once more of the same provider after a pause; a second one or a bad answer is not (PR 509: PublicNode Ethereum refused one eth_getCode once)', async () => {
    const [ethA] = EVM_HOSTS.ethereum!;
    const rl = RECORD.programs.find((p): p is EvmProxyRecord => p.id === 'sodax-rate-limit-ethereum')!;
    const isTarget = (m: string, p: unknown) => m === 'eth_getCode' && (p as string[])[0] === rl.proxy;
    const refuse = () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal error' } });
    // Refused once, then answered: passes, read twice of the same provider at the same block.
    let n = 0;
    const once = world((h) => (h[ethA]!.raw = (m, p) => (isTarget(m, p) && n++ === 0 ? refuse() : undefined)));
    expect((await check(once)).failures).toEqual([]);
    const asked = once.seen.filter((x) => x.host === ethA && isTarget(x.method, x.params));
    expect(asked).toHaveLength(2);
    expect(asked[0]!.params).toEqual(asked[1]!.params);
    // HTTP 503 then 429 once each, on other calls: still passes.
    for (const status of [503, 429]) {
      let k = 0;
      const busy = world((h) => (h[ethA]!.raw = (m, p) => (isTarget(m, p) && k++ === 0 ? new Response('busy', { status }) : undefined)));
      expect((await check(busy)).failures, String(status)).toEqual([]);
    }
    // Refused twice: fails closed exactly as before, and is not asked a third time.
    const twice = world((h) => (h[ethA]!.raw = (m, p) => (isTarget(m, p) ? refuse() : undefined)));
    const r = await check(twice);
    expect(r.failures).toContain(`reviewed-programs ${rl.id}: ${ethA} eth_getCode: refused (error -32603)`);
    expect(twice.seen.filter((x) => x.host === ethA && isTarget(x.method, x.params))).toHaveLength(2);
    // A malformed or empty answer, or another HTTP status, is not asked again.
    for (const [what, answer] of [['empty', () => Response.json({ jsonrpc: '2.0', id: 1, result: '0x' })], ['not JSON', () => new Response('<html>')], ['HTTP 404', () => new Response('no', { status: 404 })]] as const) {
      const bad = world((h) => (h[ethA]!.raw = (m, p) => (isTarget(m, p) ? answer() : undefined)));
      expect((await check(bad)).failures.length, what).toBeGreaterThan(0);
      expect(bad.seen.filter((x) => x.host === ethA && isTarget(x.method, x.params)), what).toHaveLength(1);
    }
    // Unreachable: asked twice, then no more.
    const down = world((h) => (h[ethA]!.down = true));
    await check(down);
    expect(down.seen.filter((x) => x.host === ethA && x.method === 'eth_chainId')).toHaveLength(2);
  });

  it('a timeout, then an answer: asked again at the same block after a 2 s pause, and the check passes', async () => {
    const isTarget = (m: string, p: unknown) => m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation;
    let n = 0;
    const w = world((h) => (h[SONIC_A]!.raw = (m, p) => (isTarget(m, p) && n++ === 0 ? timeOut() : undefined)));
    const pauses: number[] = [];
    const r = await checkReviewedPrograms({ fetch: w.fetch, now: NOW, record: RECORD, pause: async (ms) => void pauses.push(ms) });
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('ok');
    expect(pauses).toEqual([PROGRAM_RETRY_PAUSE_MS]);
    expect(PROGRAM_RETRY_PAUSE_MS).toBe(2_000);
    const asked = w.seen.filter((x) => x.host === SONIC_A && isTarget(x.method, x.params));
    expect(asked).toHaveLength(2);
    expect(asked[0]!.params).toEqual(asked[1]!.params);
    // The same for a head read that times out once.
    let k = 0;
    const head = world((h) => (h[SONIC_A]!.raw = (m) => (m === 'eth_chainId' && k++ === 0 ? timeOut() : undefined)));
    expect((await check(head)).verdict).toBe('ok');
  });

  it('a timeout twice: the provider is down, the check couldn’t run (unavailable), never "differs"', async () => {
    const isTarget = (m: string, p: unknown) => m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation;
    const w = world((h) => (h[SONIC_A]!.raw = (m, p) => (isTarget(m, p) ? timeOut() : undefined)));
    const r = await check(w);
    expect(w.seen.filter((x) => x.host === SONIC_A && isTarget(x.method, x.params))).toHaveLength(2);
    expect(r.failures).toEqual([`reviewed-programs sodax-intents: ${SONIC_A} eth_getCode: timed out`, 'reviewed-programs sodax-intents: only 1 of the 2 providers answered: the check needs both']);
    expect(r.verdict).toBe('unavailable');
    expect(r.down).toEqual([`${SONIC_A} (Sonic)`]);
    expect(r.affects).toEqual([`sodax-intents wasn’t checked: a provider didn’t answer: it carries ${SWAP_IDS.join(', ')}, the partner fee row (SODAX_FEE_READING), the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)`]);
  });

  it('a provider down, refusing, on another chain or network: the check needs both', async () => {
    const down = await check(world((h) => (h[BASE_B]!.down = true)));
    expect(down.failures).toContain(`reviewed-programs Base: ${BASE_B} eth_chainId: unreachable`);
    expect(down.failures.some((f) => f === 'reviewed-programs sodax-asset-manager-base: only 1 of the 2 providers answered: the check needs both')).toBe(true);
    expect(down.at.base).toBeUndefined();
    const refused = await check(world((h) => (h[SONIC_A]!.raw = (m) => (m === 'eth_getCode' ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'missing trie node' } }) : undefined))));
    expect(refused.failures.some((f) => f.includes(`${SONIC_A} eth_getCode: refused (error -32000)`))).toBe(true);
    const http = await check(world((h) => (h[XLM_A]!.raw = () => new Response('busy', { status: 429 }))));
    expect(http.failures.some((f) => f.includes(`${XLM_A} getNetwork: HTTP 429`))).toBe(true);
    expect(http.failures.some((f) => f.includes('sodax-asset-manager-stellar: only 1 of the 2 providers answered'))).toBe(true);
    const chain = await check(world((h) => (h[BASE_A]!.evm!.chainId = 84532)));
    expect(chain.failures).toContain(`reviewed-programs Base: ${BASE_A} is on chain 84532, the record says Base (8453)`);
    const sick = await check(world((h) => (h[XLM_A]!.stellar!.healthy = false)));
    expect(sick.failures.some((f) => f.includes(`${XLM_A} getHealth: status "unhealthy", not healthy`))).toBe(true);
    const net = await check(world((h) => (h[XLM_B]!.stellar!.passphrase = 'Test SDF Network ; September 2015')));
    expect(net.failures.some((f) => f.includes(`${XLM_B} is on network "Test SDF Network ; September 2015"`))).toBe(true);
  });
});

describe('the watched counters (D1140): the owner Safe’s nonce and the Stellar instance’s last change print a notice, never a failure', () => {
  const SONIC_SAFE = safes.find((f) => f.network === 'sonic')!;
  const BASE_SAFE = safes.find((f) => f.network === 'base')!;
  const SONIC = [SONIC_A, SONIC_B];
  const XLM = [XLM_A, XLM_B];
  const SAFE_LINK = (short: string) => `https://app.safe.global/transactions/history?safe=${short}:${checksumAddress(SONIC_SAFE.address)}`;
  const PASSES = 'Not a failure: the check passes, every value it compares matches the record.';
  const OTHERS = 'Not a failure: the values compared for it match the record, but the check fails on others (FAIL lines).';
  const AFFECTED = 'The check fails on this program or its network (FAIL lines): that comes first.';
  const nonceOn = (h: Record<string, HostStub>, hosts: readonly string[], f: SafeRecord, n: number | bigint) => {
    for (const x of hosts) h[x]!.evm!.storage.get(f.address)!.set(slotKey(SAFE_NONCE_SLOT), word(n));
  };
  const lastOn = (h: Record<string, HostStub>, hosts: readonly string[], v: unknown) => {
    for (const x of hosts) h[x]!.stellar!.lastModified = v;
  };
  const run = async (tweak: (h: Record<string, HostStub>) => void) => {
    const r = await check(world(tweak));
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world(tweak).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    return { r, lines, code };
  };

  it('moved: the Safe made transactions since the record: a notice naming the Safe, old and new nonce, its transaction list and the edit; the check still passes', async () => {
    const { r, lines, code } = await run((h) => nonceOn(h, SONIC, SONIC_SAFE, SONIC_SAFE.nonce + 3));
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.at.sonic).toBe(84_106_936);
    expect(r.notices).toEqual([
      `reviewed-programs sodax-owner-safe-sonic: the transaction counter (nonce, slot 5) of the owner Safe ${SONIC_SAFE.address} on Sonic has moved since the record: it was ${SONIC_SAFE.nonce}, it is ${SONIC_SAFE.nonce + 3} (both providers, block 84106936). It has executed 3 transactions since (nonce ${SONIC_SAFE.nonce} to ${SONIC_SAFE.nonce + 2}). ${PASSES}\n` +
        `Look at: each transaction from nonce ${SONIC_SAFE.nonce} in the Safe's transaction list, ${SAFE_LINK('sonic')}, for any change to a Sodax program, even one changed back in the same or a later transaction (an upgrade, an owner or threshold, a module or guard, a relay mode, a token map, a validator set${SONIC_ROUTER_HINT}).\n` +
        `Accept, once a person has read that: in scripts/lib/reviewed-programs-record.ts, change \`safe('sonic', { nonce: ${SONIC_SAFE.nonce} })\` to \`nonce: ${SONIC_SAFE.nonce + 3}\` (docs/operations.md "Sodax upgrade watch", "A notice").`,
    ]);
    // The CLI: exit 0, the notice printed for a person, the last line still OK and saying so.
    expect(code).toBe(0);
    expect(lines).toContain(`NOTICE ${r.notices[0]!.split('\n')[0]}`);
    expect(lines).toContain(`  Look at: ${r.notices[0]!.split('\n')[1]!.slice('Look at: '.length)}`);
    expect(lines.some((l) => l.startsWith('FAIL'))).toBe(false);
    expect(lines.at(-1)).toBe("OK: Sodax's recorded programs run the recorded code under the recorded owners, on both providers; 1 notice above for a person to read (not failures)");
    // The accept line quotes the record file's own text: the edit it names exists, once.
    const file = readFileSync(new URL('../lib/reviewed-programs-record.ts', import.meta.url), 'utf8');
    for (const f of REVIEWED_PROGRAM_RECORD.programs) {
      if (f.kind === 'evm-safe') expect(file.split(safeCall(f)).length - 1, f.id).toBe(1);
      if (f.kind === 'stellar-contract') expect(file.split(`lastModified: ${f.lastModified},`).length - 1, f.id).toBe(1);
    }
    // One transaction: singular, and on Base its own link.
    const one = await check(world((h) => nonceOn(h, [BASE_A, BASE_B], BASE_SAFE, BASE_SAFE.nonce + 1)));
    expect(one.failures).toEqual([]);
    expect(one.notices).toHaveLength(1);
    expect(one.notices[0]).toContain(`It has executed 1 transaction since (nonce ${BASE_SAFE.nonce}).`);
    expect(one.notices[0]).toContain(SAFE_LINK('base'));
    // Only the Sonic Safe's notice names the router calls (a sweep or a block changes no recorded value: the counter is their only trace).
    expect(SONIC_ROUTER_HINT).toBe(', a call to the Sonic router: `sweepTokens`, `repayAndWithdraw`, `setBlocked`, `updateWalletImplementation`');
    expect(one.notices[0]).not.toContain('the Sonic router');
    // Ethereum's Safe runs another singleton, written after its nonce: the edit quotes the entry up to the comma, and
    // its link is the Safe app's Ethereum one.
    const ETH_SAFE = safes.find((f) => f.network === 'ethereum')!;
    expect(safeCall(ETH_SAFE)).toBe(`safe('ethereum', { nonce: ${ETH_SAFE.nonce},`);
    expect(file).toContain(`${safeCall(ETH_SAFE)} singleton: SAFE_L1_141 })`);
    const eth = await check(world((h) => nonceOn(h, EVM_HOSTS.ethereum!, ETH_SAFE, ETH_SAFE.nonce + 2)));
    expect(eth.failures).toEqual([]);
    expect(eth.notices).toHaveLength(1);
    expect(eth.notices[0]).toContain(`change \`safe('ethereum', { nonce: ${ETH_SAFE.nonce},\` to \`nonce: ${ETH_SAFE.nonce + 2}\``);
    expect(eth.notices[0]).toContain('https://app.safe.global/transactions/history?safe=eth:');
    // Every network's Safe has its own counter: a move on Polygon names Polygon's Safe only.
    const POLY_SAFE = safes.find((f) => f.network === 'polygon')!;
    const poly = await check(world((h) => nonceOn(h, EVM_HOSTS.polygon!, POLY_SAFE, POLY_SAFE.nonce + 1)));
    expect(poly.notices.map((n) => n.split(':')[0])).toEqual(['reviewed-programs sodax-owner-safe-polygon']);
    expect(poly.notices[0]).toContain('safe=matic:');
  });

  it('moved: the Stellar instance was written since the record: a notice naming the contract, both ledgers, where to look and the edit; the check still passes', async () => {
    const { r, lines, code } = await run((h) => lastOn(h, XLM, 66_000_000));
    expect(r.failures).toEqual([]);
    expect(r.notices).toEqual([
      `reviewed-programs sodax-asset-manager-stellar: the last-change ledger (lastModifiedLedgerSeq) of the instance of Sodax Asset Manager ${stellar.contract} on Stellar has moved since the record: it was ${stellar.lastModified}, it is 66000000 (both providers, at their latest ledgers). Its instance (its Wasm and settings) was written at ledger 66000000. ${PASSES}\n` +
        `Look at: what changed it at ledger 66000000: https://stellar.expert/explorer/public/contract/${stellar.contract} (its history) and https://stellar.expert/explorer/public/ledger/66000000, for any change to a Sodax program, even one changed back in the same or a later transaction (a Wasm upgrade, its Admin, Connection, Executor, RateLimit, HubAssetManager, HubChainId).\n` +
        `Accept, once a person has read that: in scripts/lib/reviewed-programs-record.ts, change \`lastModified: ${stellar.lastModified}\` in the sodax-asset-manager-stellar entry to \`lastModified: 66000000\` (docs/operations.md "Sodax upgrade watch", "A notice").`,
    ]);
    expect(code).toBe(0);
    expect(lines.at(-1)).toMatch(/^OK: .*; 1 notice above for a person to read \(not failures\)$/u);
  });

  it('moved, with a real change too: the change fails as before, the notice says the failure comes first (Safe and Stellar)', async () => {
    const { r, lines, code } = await run((h) => {
      nonceOn(h, SONIC, SONIC_SAFE, SONIC_SAFE.nonce + 1);
      for (const x of SONIC) h[x]!.evm!.storage.get(SONIC_SAFE.address)!.set(slotKey('0x4'), word(1));
    });
    expect(r.failures.some((f) => f.startsWith('reviewed-programs sodax-owner-safe-sonic: threshold is 1'))).toBe(true);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toContain(AFFECTED);
    expect(r.notices[0]).toContain('Accept, once a person has read that:');
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: .*switch the reviewed calls off\); 1 notice above/u);
    // Stellar: the instance written and Connection re-pointed in it.
    const OTHER = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
    const xlm = await run((h) => {
      lastOn(h, XLM, stellar.lastModified + 10);
      for (const x of XLM) h[x]!.stellar!.settings.Connection = `address ${OTHER}`;
    });
    expect(xlm.r.failures).toContain(`reviewed-programs sodax-asset-manager-stellar: settings is {"Connection":"address ${OTHER}","Executor":"${stellar.settings.Executor}","HubAssetManager":"${stellar.settings.HubAssetManager}","HubChainId":"u128 146","RateLimit":"${stellar.settings.RateLimit}"} on ${XLM_A}, the record says ${JSON.stringify(stellar.settings)}`);
    expect(xlm.r.notices).toEqual([expect.stringContaining(`it is ${stellar.lastModified + 10} (both providers, at their latest ledgers). Its instance (its Wasm and settings) was written at ledger ${stellar.lastModified + 10}. ${AFFECTED}`)]);
    expect(xlm.code).toBe(1);
  });

  it('moved, on a provider that then fails a read of the same program: the failure stands, the notice says it comes first', async () => {
    // Stellar: one provider's admin account read refused; the instance (and its last change) read on both.
    const r = await check(world((h) => {
      lastOn(h, XLM, stellar.lastModified + 1);
      h[XLM_B]!.raw = (m, p) => (m === 'getLedgerEntries' && xdr.LedgerKey.fromXDR((p as { keys: string[] }).keys[0]!, 'base64').switch().name === 'account' ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000 } }) : undefined);
    }));
    expect(r.failures.some((f) => f.includes('sodax-asset-manager-stellar: only 1 of the 2 providers answered'))).toBe(true);
    expect(r.notices).toEqual([expect.stringContaining(`couldn't read the last-change ledger (lastModifiedLedgerSeq) of the instance of Sodax Asset Manager ${stellar.contract} on Stellar (${XLM_B}: ${XLM_B} getLedgerEntries: refused (error -32000); ${stellar.lastModified + 1} on ${XLM_A})`)]);
    expect(r.notices[0]).toContain(AFFECTED);
  });

  it('the wording rests on the whole result: a network-level failure, a Stellar ledger gap, or another program failing', async () => {
    // A Sonic fork mismatch: no Sonic program fails by name, but all are affected; the Safe's notice says so.
    const fork = await check(world((h) => {
      nonceOn(h, SONIC, SONIC_SAFE, SONIC_SAFE.nonce + 1);
      h[SONIC_A]!.evm!.fork = 'other';
    }));
    expect(fork.failures.some((f) => f.startsWith(`reviewed-programs ${SONIC_SAFE.id}:`))).toBe(false);
    expect(fork.notices).toEqual([expect.stringContaining(AFFECTED)]);
    // The record's Sonic providers not two independent ones: a network failure too.
    const [a] = RECORD.networks.sonic.providers;
    const twin = await checkReviewedPrograms({ fetch: world((h) => nonceOn(h, SONIC, SONIC_SAFE, SONIC_SAFE.nonce + 1)).fetch, now: NOW, pause: instant, record: { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: [a!, a!] } } } });
    expect(twin.notices).toEqual([expect.stringContaining(AFFECTED)]);
    // Stellar's two answers from ledgers too far apart (a failure found after the instance was read).
    const gap = RECORD.networks.stellar.maxHeightGap;
    let calls = 0;
    const apart = await check(world((h) => {
      lastOn(h, XLM, stellar.lastModified + 1);
      const base = h[XLM_B]!.stellar!;
      h[XLM_B]!.raw = (m, p) => {
        if (m !== 'getLedgerEntries' || xdr.LedgerKey.fromXDR((p as { keys: string[] }).keys[0]!, 'base64').switch().name !== 'contractData' || calls++ > 0) return undefined;
        return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [{ key: (p as { keys: string[] }).keys[0], xdr: instanceXdr(base), lastModifiedLedgerSeq: base.lastModified }], latestLedger: base.ledger + gap + 1 } });
      };
    }));
    expect(apart.failures.some((f) => f.startsWith(`reviewed-programs sodax-asset-manager-stellar: the providers answered from ledgers ${gap + 1} apart`))).toBe(true);
    expect(apart.notices).toEqual([expect.stringContaining(AFFECTED)]);
    // Another program failing (the intents contract upgraded): the Safe's own values match, the check fails.
    const other = await check(world((h) => {
      nonceOn(h, [BASE_A, BASE_B], BASE_SAFE, BASE_SAFE.nonce + 1);
      for (const x of SONIC) h[x]!.evm!.code.set(INTENTS.implementation, '0x60806040cafe');
    }));
    expect(other.failures.length).toBeGreaterThan(0);
    expect(other.notices).toEqual([expect.stringContaining(OTHERS)]);
    expect(other.notices[0]).not.toContain(PASSES);
  });

  it('lower than the record (the record looks wrong): a notice saying so with no Accept line, not a failure; Safe and Stellar', async () => {
    const r = await check(world((h) => nonceOn(h, SONIC, SONIC_SAFE, SONIC_SAFE.nonce - 1)));
    expect(r.failures).toEqual([]);
    expect(r.notices).toEqual([
      `reviewed-programs sodax-owner-safe-sonic: the transaction counter (nonce, slot 5) of the owner Safe ${SONIC_SAFE.address} on Sonic is lower than the record: the record says ${SONIC_SAFE.nonce}, both providers read ${SONIC_SAFE.nonce - 1} (block 84106936). A Safe's counter never goes down, so the record looks wrong, or both providers are. ${PASSES}\n` +
        `Look at: the Safe's transaction list, ${SAFE_LINK('sonic')}, for any change to a Sodax program, even one changed back in the same or a later transaction (an upgrade, an owner or threshold, a module or guard, a relay mode, a token map, a validator set${SONIC_ROUTER_HINT}), and the value the record was taken from.\n` +
        `Don't accept it: find out which is right first; a wrong record is fixed in a reviewed PR of its own (docs/operations.md "Sodax upgrade watch", "A notice").`,
    ]);
    const xlm = await check(world((h) => lastOn(h, XLM, stellar.lastModified - 1)));
    expect(xlm.failures).toEqual([]);
    expect(xlm.notices).toHaveLength(1);
    expect(xlm.notices[0]).toContain(`is lower than the record: the record says ${stellar.lastModified}, both providers read ${stellar.lastModified - 1} (at their latest ledgers). A ledger entry's last change never goes back, so the record looks wrong, or both providers are.`);
    for (const n of [...r.notices, ...xlm.notices]) {
      expect(n).not.toContain('Accept');
      expect(n).toContain("Don't accept it");
    }
  });

  it('the two providers disagree on the counter: a notice naming both values and the record, not a failure (the compared values still need both)', async () => {
    const { r, code } = await run((h) => nonceOn(h, [SONIC_B], SONIC_SAFE, SONIC_SAFE.nonce + 1));
    expect(r.failures).toEqual([]);
    expect(r.notices).toEqual([
      `reviewed-programs sodax-owner-safe-sonic: the two providers disagree on the transaction counter (nonce, slot 5) of the owner Safe ${SONIC_SAFE.address} on Sonic (${SONIC_SAFE.nonce} on ${SONIC_A}, ${SONIC_SAFE.nonce + 1} on ${SONIC_B}, block 84106936); the record says ${SONIC_SAFE.nonce}. Informational, so not a failure by itself.\n` +
        `Look at: each transaction from nonce ${SONIC_SAFE.nonce} in the Safe's transaction list, ${SAFE_LINK('sonic')}, for any change to a Sodax program, even one changed back in the same or a later transaction (an upgrade, an owner or threshold, a module or guard, a relay mode, a token map, a validator set${SONIC_ROUTER_HINT}), to see which provider is right.`,
    ]);
    expect(code).toBe(0);
    // Stellar: the two answers name different last changes.
    const xlm = await check(world((h) => lastOn(h, [XLM_B], stellar.lastModified + 5)));
    expect(xlm.failures).toEqual([]);
    expect(xlm.notices).toHaveLength(1);
    expect(xlm.notices[0]).toContain(`the two providers disagree on the last-change ledger (lastModifiedLedgerSeq) of the instance of Sodax Asset Manager ${stellar.contract} on Stellar (${stellar.lastModified} on ${XLM_A}, ${stellar.lastModified + 5} on ${XLM_B}`);
    // A real disagreement elsewhere still fails as before.
    const both = await check(world((h) => {
      nonceOn(h, [SONIC_B], SONIC_SAFE, SONIC_SAFE.nonce + 1);
      h[SONIC_B]!.evm!.storage.get(SONIC_SAFE.address)!.set(slotKey(SAFE_GUARD_SLOT), word('0x3333333333333333333333333333333333333333'));
    }));
    expect(both.failures.some((f) => f.startsWith('reviewed-programs sodax-owner-safe-sonic: the two providers disagree (guard'))).toBe(true);
    expect(both.notices[0]).toContain(AFFECTED);
  });

  it('a read error on the counter alone: a "couldn’t read" notice, the Safe and the check still pass', async () => {
    const refuseNonce = (m: string, p: unknown) => (m === 'eth_getStorageAt' && (p as string[])[1] === SAFE_NONCE_SLOT ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'missing trie node' } }) : undefined);
    const { r, lines, code } = await run((h) => (h[BASE_A]!.raw = refuseNonce));
    expect(r.failures).toEqual([]);
    expect(r.at.base).toBe(70_631_196);
    expect(r.notices).toEqual([
      `reviewed-programs sodax-owner-safe-base: couldn't read the transaction counter (nonce, slot 5) of the owner Safe ${BASE_SAFE.address} on Base (${BASE_A}: ${BASE_A} eth_getStorageAt: refused (error -32000); ${BASE_SAFE.nonce} on ${BASE_B}); the record says ${BASE_SAFE.nonce}. Informational, so not a failure by itself.\n` +
        'Look at: run the check again later; if one provider keeps failing, see "A provider down" in docs/operations.md "Sodax upgrade watch".',
    ]);
    expect(code).toBe(0);
    expect(lines.some((l) => l.includes(`owner Safe ${BASE_SAFE.address} on Base via ${BASE_A} `) && l.endsWith(', nonce not read'))).toBe(true);
    // A word that isn't 32 bytes, on both: the same notice, naming each.
    const short = await check(world((h) => {
      for (const x of SONIC) h[x]!.raw = (m, p) => (m === 'eth_getStorageAt' && (p as string[])[1] === SAFE_NONCE_SLOT ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x01' }) : undefined);
    }));
    expect(short.failures).toEqual([]);
    expect(short.notices).toHaveLength(1);
    expect(short.notices[0]).toMatch(new RegExp(`couldn't read the transaction counter .* \\(${SONIC_A}: .*not a 32-byte word; ${SONIC_B}: .*not a 32-byte word\\)`, 'u'));
    // A nonce above the safe-integer limit: not a transaction count, a notice; the Safe still passes.
    const huge = await check(world((h) => nonceOn(h, SONIC, SONIC_SAFE, 2n ** 53n)));
    expect(huge.failures).toEqual([]);
    expect(huge.notices).toEqual([expect.stringContaining(`(${SONIC_A}: ${SONIC_A}: ${SONIC_SAFE.address}'s nonce 9007199254740992 is not a transaction count; ${SONIC_B}: ${SONIC_B}: ${SONIC_SAFE.address}'s nonce 9007199254740992 is not a transaction count)`)]);
    // Stellar: an answer without lastModifiedLedgerSeq, or with one that isn't a number.
    for (const bad of [undefined, '64329098', -1, 1.5, null]) {
      const xlm = await check(world((h) => lastOn(h, [XLM_A], bad)));
      expect(xlm.failures, String(bad)).toEqual([]);
      expect(xlm.notices, String(bad)).toHaveLength(1);
      expect(xlm.notices[0]).toContain(`couldn't read the last-change ledger (lastModifiedLedgerSeq) of the instance of Sodax Asset Manager ${stellar.contract} on Stellar (${XLM_A}: getLedgerEntries gave no lastModifiedLedgerSeq; ${stellar.lastModified} on ${XLM_B})`);
      expect(xlm.lines.some((l) => l.includes(`via ${XLM_A} `) && l.includes('(instance last changed not said)'))).toBe(true);
    }
  });

  it('a provider down: the existing failures, unchanged, and a "couldn’t read" notice; never a pass', async () => {
    const r = await check(world((h) => (h[BASE_B]!.down = true)));
    expect(r.failures).toContain('reviewed-programs sodax-owner-safe-base: only 1 of the 2 providers answered: the check needs both');
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toContain(`couldn't read the transaction counter (nonce, slot 5) of the owner Safe ${BASE_SAFE.address} on Base (${BASE_B}: no block read on Base (above); ${BASE_SAFE.nonce} on ${BASE_A})`);
    expect(r.notices[0]).toContain(AFFECTED);
    const none = await check(world((h) => {
      for (const x of XLM) h[x]!.down = true;
    }));
    expect(none.failures.some((f) => f.includes('sodax-asset-manager-stellar: only 0 of the 2 providers answered'))).toBe(true);
    expect(none.notices).toEqual([expect.stringContaining(`(${XLM_A}: no ledger read on Stellar (above); ${XLM_B}: no ledger read on Stellar (above))`)]);
    // Every EVM provider of a network stuck: the Safe fails, and its counter is not read.
    const stuck = await check(world((h) => {
      for (const x of SONIC) h[x]!.evm!.timestamp = NOW_S - 3600;
    }));
    expect(stuck.failures.some((f) => f.startsWith('reviewed-programs sodax-owner-safe-sonic: no provider of Sonic answered'))).toBe(true);
    expect(stuck.notices).toEqual([expect.stringContaining(`couldn't read the transaction counter (nonce, slot 5) of the owner Safe ${SONIC_SAFE.address} on Sonic (${SONIC_A}: no block read on Sonic (above); ${SONIC_B}: no block read on Sonic (above))`)]);
  });

  it('a record with no real counter fails (no notice forever): a Safe without a nonce, Stellar without a last change or settings', async () => {
    const noNonce: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => (p.id === SONIC_SAFE.id ? ({ ...p, nonce: undefined } as never) : p)) };
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: noNonce });
    expect(r.failures).toEqual([`reviewed-programs sodax-owner-safe-sonic: the record's nonce is missing, not a transaction count: record the Safe's slot 5 (\`safe('sonic', { nonce: <n> })\`)`]);
    expect(r.notices).toEqual([]);
    expect(r.affects.map((a) => a.split(' ')[0])).toEqual([SONIC_SAFE.id]);
    for (const bad of [-1, 1.5, '449', Number.MAX_SAFE_INTEGER + 1]) {
      const rec: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => (p.id === BASE_SAFE.id ? ({ ...p, nonce: bad } as never) : p)) };
      expect(recordNetworkProblems(rec), String(bad)).toEqual([`reviewed-programs sodax-owner-safe-base: the record's nonce is ${JSON.stringify(bad)}, not a transaction count: record the Safe's slot 5 (\`safe('base', { nonce: <n> })\`)`]);
    }
    for (const bad of [undefined, 0, -5, '64329098']) {
      const rec: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => (p.kind === 'stellar-contract' ? ({ ...p, lastModified: bad } as never) : p)) };
      expect(recordNetworkProblems(rec), String(bad)).toEqual([`reviewed-programs sodax-asset-manager-stellar: the record's lastModified is ${JSON.stringify(bad) ?? 'missing'}, not a ledger: record the instance's lastModifiedLedgerSeq`]);
    }
    for (const bad of [undefined, null, [], { Connection: '' }, { Connection: 5 }]) {
      const rec: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => (p.kind === 'stellar-contract' ? ({ ...p, settings: bad } as never) : p)) };
      expect(recordNetworkProblems(rec), JSON.stringify(bad)).toEqual(["reviewed-programs sodax-asset-manager-stellar: the record's settings are missing or not each a value: record every value the instance stores but Admin"]);
    }
  });

  it('the link to a Safe’s transactions: the Safe app’s short name and the EIP-55 address for a known chain, a plain pointer otherwise', () => {
    // EIP-55's own test vectors.
    for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) expect(checksumAddress(a.toLowerCase())).toBe(a);
    const safe = '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f';
    expect(safeTransactionList(146, safe)).toBe(`https://app.safe.global/transactions/history?safe=sonic:${checksumAddress(safe)}`);
    expect(safeTransactionList(8453, safe)).toBe(`https://app.safe.global/transactions/history?safe=base:${checksumAddress(safe)}`);
    expect(safeTransactionList(42161, safe)).toBe(`https://app.safe.global/transactions/history?safe=arb1:${checksumAddress(safe)}`);
    expect(checksumAddress(safe)).toBe('0x36BB43bED1338Ab7D9F07e06bF5e330D4FdBfd6f');
    expect(checksumAddress(safe).toLowerCase()).toBe(safe);
    expect(safeTransactionList(990_001, safe)).toBe(`the Safe's transaction history in the Safe app (app.safe.global) on chain 990001, Safe ${checksumAddress(safe)}`);
  });
});

describe('the Stellar asset manager’s settings: every value its instance stores but Admin, compared (a change fails)', () => {
  const XLM = [XLM_A, XLM_B];
  const OTHER = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
  const failsOn = async (tweak: (h: Record<string, HostStub>) => void, want: string | RegExp) => {
    const r = await check(world(tweak));
    expect(r.failures.some((f) => (typeof want === 'string' ? f.includes(want) : want.test(f))), `${want} in\n${r.failures.join('\n')}`).toBe(true);
    expect(r.affects.some((a) => a.startsWith('sodax-asset-manager-stellar differs'))).toBe(true);
    return r;
  };

  it('unchanged: read on both providers and printed, the check passes', async () => {
    const r = await check(world());
    expect(r.failures).toEqual([]);
    for (const h of XLM) expect(r.lines.some((l) => l.includes(`via ${h} `) && l.endsWith(`settings Connection ${stellar.settings.Connection}, Executor ${stellar.settings.Executor}, HubAssetManager ${stellar.settings.HubAssetManager}, HubChainId u128 146, RateLimit ${stellar.settings.RateLimit}`))).toBe(true);
  });

  it('Connection, Executor or RateLimit re-pointed, the hub or its chain id changed: fails, naming the program', async () => {
    for (const [k, v] of [['Connection', `address ${OTHER}`], ['Executor', `address ${Keypair.random().publicKey()}`], ['RateLimit', `address ${OTHER}`], ['HubAssetManager', 'bytes 0x1111111111111111111111111111111111111111'], ['HubChainId', 'u128 147']] as const) {
      await failsOn((h) => {
        for (const x of XLM) h[x]!.stellar!.settings[k] = v;
      }, new RegExp(`^reviewed-programs sodax-asset-manager-stellar: settings is .*"${k}":"${v}".* on ${XLM_A.replace(/\./gu, '\\.')}, the record says`, 'u'));
    }
  });

  it('the same number as another type, a setting added, a setting gone: fails', async () => {
    await failsOn((h) => {
      for (const x of XLM) h[x]!.stellar!.settings.HubChainId = xdr.ScVal.scvU32(146);
    }, '"HubChainId":"u32 146"');
    await failsOn((h) => {
      for (const x of XLM) h[x]!.stellar!.settings.Paused = xdr.ScVal.scvBool(true);
    }, '"Paused":"bool true"');
    await failsOn((h) => {
      for (const x of XLM) delete h[x]!.stellar!.settings.RateLimit;
    }, /settings is \{"Connection":.*"HubChainId":"u128 146"\} on/u);
    // A value of another kind is held as its XDR, exactly.
    await failsOn((h) => {
      for (const x of XLM) h[x]!.stellar!.settings.Limits = xdr.ScVal.scvVec([xdr.ScVal.scvU32(1)]);
    }, /"Limits":"xdr:[A-Za-z0-9+/=]+"/u);
  });

  it('the two providers disagree on a setting: fails, naming both answers', async () => {
    await failsOn((h) => (h[XLM_B]!.stellar!.settings.Connection = `address ${OTHER}`), /sodax-asset-manager-stellar: the two providers disagree \(settings: /u);
  });

  it('a key stored twice (bare and as a DataKey), or a key of another shape, is read as it is: twice fails as a read error', async () => {
    const twice = await check(world((h) => {
      for (const x of XLM) h[x]!.stellar!.extraStorage = [new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('Connection'), val: new Address(OTHER).toScVal() })];
    }));
    expect(twice.failures.some((f) => f.includes(`${stellar.contract}'s instance stores Connection twice`))).toBe(true);
    const other = await check(world((h) => {
      for (const x of XLM) h[x]!.stellar!.extraStorage = [new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), xdr.ScVal.scvU32(1)]), val: xdr.ScVal.scvU32(9) })];
    }));
    expect(other.failures.some((f) => /settings is \{.*"xdr:[A-Za-z0-9+/=]+":"u32 9".*\} on/u.test(f))).toBe(true);
  });

  it('the value format: types first, an address in its strkey, bytes in hex', () => {
    expect(stellarSetting(new Address(OTHER).toScVal())).toBe(`address ${OTHER}`);
    expect(stellarSetting(xdr.ScVal.scvBytes(Buffer.from('60c5', 'hex')))).toBe('bytes 0x60c5');
    expect(stellarSetting(nativeToScVal(146n, { type: 'u128' }))).toBe('u128 146');
    expect(stellarSetting(xdr.ScVal.scvU32(7))).toBe('u32 7');
    expect(stellarSettingKey(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Connection')]))).toBe('Connection');
    expect(stellarSettingKey(xdr.ScVal.scvSymbol('Connection'))).toBe('Connection');
  });
});

describe('a provider stuck on old state, or behind the other, fails', () => {
  it('EVM: a latest block older than MAX_HEAD_AGE_S (an "OK" on stale state otherwise)', async () => {
    const r = await check(world((h) => (h[SONIC_B]!.evm!.timestamp = NOW_S - MAX_HEAD_AGE_S - 1)));
    expect(r.failures).toContain(`reviewed-programs Sonic: ${SONIC_B}'s latest block 84106939 is ${MAX_HEAD_AGE_S + 1} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
    expect(r.failures.some((f) => f.includes('sodax-intents: only 1 of the 2 providers answered'))).toBe(true);
    expect(r.at.sonic).toBeUndefined();
    // Both stuck the same way: they agree with each other and the record, and still fail.
    const both = await check(world((h) => {
      for (const x of [BASE_A, BASE_B]) h[x]!.evm!.timestamp = NOW_S - 3600;
    }));
    expect(both.failures.filter((f) => /Base: .* s old/u.test(f))).toHaveLength(2);
    expect(both.failures.some((f) => f.includes('sodax-asset-manager-base: no provider of Base answered'))).toBe(true);
  });

  it('EVM: latest heights further apart than maxHeightGap', async () => {
    const gap = RECORD.networks.base.maxHeightGap;
    const r = await check(world((h) => (h[BASE_B]!.evm!.block = h[BASE_A]!.evm!.block + gap + 1)));
    expect(r.failures).toContain(`reviewed-programs Base: the providers' latest blocks are ${gap + 1} apart (70631196 on ${BASE_A}, ${70_631_196 + gap + 1} on ${BASE_B}; at most ${gap}): one is behind`);
    expect(r.at.base).toBeUndefined();
    // Within the margin it passes, read at the lower block.
    const ok = await check(world((h) => (h[BASE_B]!.evm!.block = h[BASE_A]!.evm!.block + gap)));
    expect(ok.failures).toEqual([]);
    expect(ok.at.base).toBe(70_631_196);
  });

  it('EVM: the two providers name different blocks at the height read (another fork, or one lying)', async () => {
    const r = await check(world((h) => (h[SONIC_A]!.evm!.fork = 'other')));
    expect(r.failures.some((f) => f.startsWith('reviewed-programs Sonic: the providers name different blocks at height 84106936'))).toBe(true);
    expect(r.at.sonic).toBeUndefined();
  });

  // Piece D: a network-level failure on Sonic leaves the intents contract unchecked, so the fee row is named too.
  const FEE_AFFECTED = `sodax-intents differs or wasn’t read: it carries ${SWAP_IDS.join(', ')}, the partner fee row (SODAX_FEE_READING), the Sonic-start swap reading (SODAX_SONIC_INTENT_READING)`;
  it('a Sonic block mismatch names every Sonic program as affected, the partner fee row with the intents contract', async () => {
    const r = await check(world((h) => (h[SONIC_A]!.evm!.fork = 'other')));
    // No failure names a program: the network's alone.
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${INTENTS.id}:`))).toBe(false);
    expect(r.affects).toContain(FEE_AFFECTED);
    for (const p of RECORD.programs) expect(r.affects.some((a) => a.startsWith(`${p.id} `))).toBe(p.network === 'sonic');
    const lines: string[] = [];
    await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => (h[SONIC_A]!.evm!.fork = 'other')).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    expect(lines).toContain(`  affected: ${FEE_AFFECTED}`);
  });

  it('a stale Sonic provider, or one behind, names the partner fee row; a stale Base one does not', async () => {
    const stale = await check(world((h) => (h[SONIC_B]!.evm!.timestamp = NOW_S - MAX_HEAD_AGE_S - 1)));
    expect(stale.affects).toContain(FEE_AFFECTED);
    const gap = RECORD.networks.sonic.maxHeightGap;
    const behind = await check(world((h) => (h[SONIC_B]!.evm!.block = h[SONIC_A]!.evm!.block + gap + 1)));
    expect(behind.failures.some((f) => f.startsWith("reviewed-programs Sonic: the providers' latest blocks are"))).toBe(true);
    expect(behind.affects).toContain(FEE_AFFECTED);
    const base = await check(world((h) => (h[BASE_B]!.evm!.timestamp = NOW_S - MAX_HEAD_AGE_S - 1)));
    expect(base.affects.length).toBeGreaterThan(0);
    expect(base.affects.some((a) => a.includes('the partner fee row'))).toBe(false);
  });

  it("the record's Sonic providers not two independent https ones: the fee row is named", async () => {
    const [a] = RECORD.networks.sonic.providers;
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: [a!, a!] } } } });
    expect(r.failures).toContain('reviewed-programs: the record must name two providers of Sonic (or three), on different hosts and run by different operators');
    expect(r.affects).toContain(FEE_AFFECTED);
  });

  it('Stellar: a latest ledger older than MAX_HEAD_AGE_S, and ledgers further apart than maxHeightGap', async () => {
    const stale = await check(world((h) => (h[XLM_B]!.stellar!.closeTime = NOW_S - MAX_HEAD_AGE_S - 30)));
    expect(stale.failures).toContain(`reviewed-programs Stellar: ${XLM_B}'s latest ledger 66005064 is ${MAX_HEAD_AGE_S + 30} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
    expect(stale.failures.some((f) => f.includes('sodax-asset-manager-stellar: only 1 of the 2 providers answered'))).toBe(true);
    const gap = RECORD.networks.stellar.maxHeightGap;
    const behind = await check(world((h) => (h[XLM_A]!.stellar!.ledger -= gap + 1)));
    expect(behind.failures.some((f) => f.startsWith(`reviewed-programs Stellar: the providers' latest ledgers are ${gap + 1} apart`))).toBe(true);
    expect(behind.failures.some((f) => f.startsWith(`reviewed-programs sodax-asset-manager-stellar: the providers answered from ledgers ${gap + 1} apart`))).toBe(true);
    expect(behind.at.stellar).toBeUndefined();
  });
});

describe('an empty answer is a loud failure, never a value', () => {
  const both = (hosts: string[], raw: HostStub['raw']) => (h: Record<string, HostStub>) => {
    for (const x of hosts) h[x]!.raw = raw;
  };
  const empty = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result });

  it('no code (`0x`) at an implementation is never hashed', async () => {
    expect(() => codeHash('0x', 'x')).toThrow(/never hashed/u);
    expect(() => codeHash('', 'x')).toThrow(/never hashed/u);
    const r = await check(world(both([SONIC_A, SONIC_B], (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? empty('0x') : undefined))));
    expect(r.failures.some((f) => f.includes(`eth_getCode ${INTENTS.implementation}: no code at ${INTENTS.implementation} (an empty answer is never hashed)`))).toBe(true);
    expect(r.failures.some((f) => f.includes('sodax-intents: only 0 of the 2 providers answered'))).toBe(true);
    // keccak256 of no code (0xc5d2…a470) appears nowhere.
    expect(r.lines.join('\n')).not.toContain('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  });

  it('a null or missing result, an empty body, an empty storage word', async () => {
    for (const [raw, want] of [
      [() => empty(null), 'an empty answer'],
      [() => Response.json({ jsonrpc: '2.0', id: 1 }), 'an empty answer'],
      [() => new Response('', { status: 200 }), 'an empty answer'],
      [() => Response.json(null), 'an empty answer'],
      [() => new Response('not json', { status: 200 }), 'an answer that is not JSON'],
    ] as const) {
      const r = await check(world(both([BASE_A], raw)));
      expect(r.failures.some((f) => f.includes(`${BASE_A} eth_chainId: ${want}`)), want).toBe(true);
      expect(r.failures.some((f) => f.includes('sodax-asset-manager-base: only 1 of the 2 providers answered'))).toBe(true);
    }
    const word0x = await check(world(both([SONIC_A, SONIC_B], (m) => (m === 'eth_getStorageAt' ? empty('0x') : undefined))));
    expect(word0x.failures.some((f) => /eth_getStorageAt 0x[0-9a-f]{40} 0x[0-9a-f]+: an empty answer/u.test(f))).toBe(true);
    expect(word0x.failures.filter((f) => /only 0 of the 2 providers answered/u.test(f)).length).toBe(RECORD.programs.filter((p) => p.network === 'sonic' && p.kind !== 'evm-key').length);
    const noBlock = await check(world(both([BASE_B], (m) => (m === 'eth_getBlockByNumber' ? empty(null) : undefined))));
    expect(noBlock.failures).toContain(`reviewed-programs Base: ${BASE_B} eth_getBlockByNumber: an empty answer`);
    const noHealth = await check(world(both([XLM_A], (m) => (m === 'getHealth' ? empty({}) : undefined))));
    expect(noHealth.failures.some((f) => f.includes(`${XLM_A} getHealth: an empty answer`))).toBe(true);
    const short = await check(world(both([SONIC_A], (m) => (m === 'eth_getStorageAt' ? empty('0x01') : undefined))));
    expect(short.failures.some((f) => f.includes('not a 32-byte word'))).toBe(true);
  });

  it('an implementation slot of zero (no implementation) fails; it is not "the zero address"', async () => {
    const r = await check(world((h) => {
      for (const x of [BASE_A, BASE_B]) h[x]!.evm!.storage.get(BASE_AM.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), ZERO_WORD);
    }));
    expect(r.failures.some((f) => f.includes(`${BASE_AM.proxy} names no implementation (EIP-1967 slot is zero)`))).toBe(true);
  });

  it('Stellar: no entry, an entry without XDR, an instance without an Admin', async () => {
    const none = await check(world((h) => (h[XLM_A]!.stellar!.noInstance = true)));
    expect(none.failures.some((f) => f.includes(`${XLM_A} getLedgerEntries ${stellar.contract}: an empty answer (no entry)`))).toBe(true);
    expect(none.failures.some((f) => f.includes('sodax-asset-manager-stellar: only 1 of the 2 providers answered'))).toBe(true);
    const noXdr = await check(world(both([XLM_B], (m) => (m === 'getLedgerEntries' ? empty({ entries: [{ xdr: '' }], latestLedger: 1 }) : undefined))));
    expect(noXdr.failures.some((f) => f.includes(`${XLM_B} getLedgerEntries ${stellar.contract}: an empty answer (no XDR)`))).toBe(true);
    const nothing = await check(world(both([XLM_B], (m) => (m === 'getLedgerEntries' ? empty({}) : undefined))));
    expect(nothing.failures.some((f) => f.includes('an empty answer (no entry)'))).toBe(true);
  });
});

describe('the record’s networks against Sodax’s own table (packages/core sodax-networks.ts)', () => {
  it('the checked-in record agrees: the hub, then each Sodax network under its id, name and chain, its asset manager recorded', () => {
    expect(recordNetworkProblems(RECORD)).toEqual([]);
    expect(Object.keys(RECORD.networks)).toEqual(['sonic', ...SODAX_NETWORKS.map((n) => n.id)]);
  });

  it('a spoke keyed under another Sodax id, or Stellar on another passphrase, or no hub, is a problem', () => {
    const { base, stellar: xlm, sonic } = RECORD.networks;
    const { arbitrum } = RECORD.networks;
    const { sonic: _hub, ...spokes } = RECORD.networks;
    const swapped: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, base: { ...base, name: 'BNB Chain', chainId: 56 } } };
    expect(recordNetworkProblems(swapped)).toEqual(['reviewed-programs BNB Chain: keyed "base" on chain 56, but Sodax\'s "base" is Base on chain 8453']);
    const testnet: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, stellar: { ...xlm, networkPassphrase: 'Test SDF Network ; September 2015' } } };
    expect(recordNetworkProblems(testnet)).toEqual(['reviewed-programs Stellar: keyed "stellar" on network "Test SDF Network ; September 2015", but Sodax\'s "stellar" is Stellar on network "Public Global Stellar Network ; September 2015"']);
    const kind: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, stellar: base } };
    expect(recordNetworkProblems(kind)).toEqual(['reviewed-programs Base: keyed "stellar" on chain 8453, but Sodax\'s "stellar" is Stellar on network "Public Global Stellar Network ; September 2015"']);
    const noHub: ReviewedProgramRecord = { ...RECORD, networks: { hub: { ...sonic, chainId: 1 }, ...spokes } };
    // Arbitrum's values keyed as Base (one asset manager address on both): its chain id gives it away.
    const arbAsBase: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, base: arbitrum } };
    // Piece F4: Polygon's values keyed as Optimism (the same asset manager address on both), Ethereum's as Avalanche.
    const { optimism, polygon, avalanche, ethereum } = RECORD.networks;
    expect(optimism.chainId).not.toBe(polygon.chainId);
    expect(recordNetworkProblems({ ...RECORD, networks: { ...RECORD.networks, optimism: polygon } })).toEqual(['reviewed-programs Polygon: keyed "optimism" on chain 137, but Sodax\'s "optimism" is Optimism on chain 10']);
    expect(recordNetworkProblems({ ...RECORD, networks: { ...RECORD.networks, avalanche: ethereum } })).toEqual(['reviewed-programs Ethereum: keyed "avalanche" on chain 1, but Sodax\'s "avalanche" is Avalanche on chain 43114']);
    expect(avalanche.kind).toBe('evm');
    expect(recordNetworkProblems(arbAsBase)).toEqual(['reviewed-programs Arbitrum: keyed "base" on chain 42161, but Sodax\'s "base" is Base on chain 8453']);
    expect(recordNetworkProblems(noHub)).toEqual(['reviewed-programs: the record has no hub network "sonic" on chain 146', 'reviewed-programs Sonic: the record keys it "hub", which is no Sodax network']);
  });

  // The real record with one change to its programs.
  const withPrograms = (f: (p: (typeof RECORD.programs)[number]) => (typeof RECORD.programs)[number] | null): ReviewedProgramRecord => ({ ...RECORD, programs: RECORD.programs.flatMap((p) => f(p) ?? []) });
  const withoutWords = (id: string, drop: (label: string) => boolean) => withPrograms((p) => (p.id === id && p.kind === 'evm-storage' ? { ...p, words: p.words.filter((w) => !drop(w.label)) } : p));

  it('the hub asset manager’s settings must hold every Sodax network and every hub asset of the table', () => {
    const id = 'sodax-hub-asset-manager-settings';
    expect(recordNetworkProblems(withoutWords(id, (l) => l === 'relayMode[30]'))).toEqual([`reviewed-programs ${id}: no relayMode[30] word for Sodax's Base`]);
    expect(recordNetworkProblems(withoutWords(id, (l) => l === 'spokeAssetManager[27]'))).toEqual([`reviewed-programs ${id}: spokeAssetManager[27] isn't recorded as Sodax's Stellar asset manager ${SODAX_NETWORKS[1]!.assetManager}`]);
    // Another chain's asset manager recorded as Base's.
    const otherAm = withPrograms((p) => (p.id === id && p.kind === 'evm-storage' ? { ...p, words: p.words.map((w) => (w.label === 'spokeAssetManager[30]' ? { ...w, value: `0x${'11'.repeat(20)}${'0'.repeat(22)}28` } : w)) } : p));
    expect(recordNetworkProblems(otherAm)).toEqual([`reviewed-programs ${id}: spokeAssetManager[30] isn't recorded as Sodax's Base asset manager ${SODAX_NETWORKS[0]!.assetManager}`]);
    const usdc = SODAX_HUB_ASSETS.find((h) => h.network === 'stellar' && h.symbol === 'USDC')!;
    expect(recordNetworkProblems(withoutWords(id, (l) => l === 'assets[27][USDC]'))).toEqual([`reviewed-programs ${id}: no assets[27][…] word names the hub asset ${usdc.hubAsset} (Stellar USDC)`]);
    // A hub asset the record watches under another relay id doesn't count for this one.
    expect(recordNetworkProblems(RECORD, SODAX_NETWORKS, [...SODAX_HUB_ASSETS, { ...usdc, network: 'base' }])).toEqual([`reviewed-programs ${id}: no assets[30][…] word names the hub asset ${usdc.hubAsset} (Base USDC)`]);
    // Missing: the rule says so, and everything held to it fails too (slot 0, the Sui and Solana configs' hub asset manager).
    const HAM = HAM_SETTINGS.contract;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === id ? null : p))).sort()).toEqual([
      'reviewed-programs: the record watches no hub asset manager settings on Sonic (a storage record sodax-hub-asset-manager-settings with a "connection" word)',
      'reviewed-programs sodax-hub-manager-settings: no hub asset manager settings (sodax-hub-asset-manager-settings) with a connection word are recorded to hold slot 0 to',
      `reviewed-programs sodax-sui-asset-manager-config: hub_asset_manager ${HAM} isn't the hub asset manager the record watches on Sonic`,
      `reviewed-programs sodax-solana-asset-manager-config: hubAssetManager ${HAM} isn't the row's ${(SODAX_NETWORKS.find((n) => n.kind === 'solana') as unknown as { hub: { assetManager: string } }).hub.assetManager} and the hub asset manager the record watches on Sonic`,
    ].sort());
  });

  it('the message layer and its validator sets must be recorded on the hub and on every EVM spoke, the hub’s per Sodax network', () => {
    const layer = (RECORD.programs.find((p) => p.id === 'sodax-message-layer-base') as EvmProxyRecord).proxy;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-message-layer-base' ? null : p)))).toEqual([`reviewed-programs Base: the message layer ${layer} isn't recorded on it (its proxy and its validator set)`, `reviewed-programs sodax-message-validators-base: ${layer} is no recorded proxy on "base"`]);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-message-validators-base' ? null : p)))).toEqual([`reviewed-programs Base: the message layer ${layer} isn't recorded on it (its proxy and its validator set)`]);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-message-layer-sonic' ? null : p)))).toEqual([`reviewed-programs Sonic: the message layer ${layer} isn't recorded on it (its proxy and its validator set)`, `reviewed-programs sodax-message-validators-sonic: ${layer} is no recorded proxy on "sonic"`]);
    expect(recordNetworkProblems(withoutWords('sodax-message-validators-sonic', (l) => l.startsWith('perChain[27]')))).toEqual(['reviewed-programs sodax-message-validators-sonic: no validator set for Sodax\'s Stellar (perChain[27])']);
    expect(recordNetworkProblems(withoutWords('sodax-message-validators-sonic', (l) => l.startsWith('perChain[4]')))).toEqual(['reviewed-programs sodax-message-validators-sonic: no validator set for Sodax\'s BNB Chain (perChain[4])']);
  });

  it('BNB Chain’s message layer is at its own address (the network record’s messageLayer), the other spokes’ at the hub’s', () => {
    const bnbLayer = (RECORD.programs.find((p) => p.id === 'sodax-message-layer-bnb') as EvmProxyRecord).proxy;
    const hubLayer = (RECORD.programs.find((p) => p.id === 'sodax-message-layer-sonic') as EvmProxyRecord).proxy;
    expect(RECORD.networks.bnb.messageLayer).toBe(bnbLayer);
    expect(bnbLayer).not.toBe(hubLayer);
    for (const [id, n] of Object.entries(RECORD.networks)) if (n.kind === 'evm' && id !== 'bnb') expect((n as EvmNetworkRecord).messageLayer, id).toBeUndefined();
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-message-layer-bnb' ? null : p)))).toEqual([`reviewed-programs BNB Chain: the message layer ${bnbLayer} isn't recorded on it (its proxy and its validator set)`, `reviewed-programs sodax-message-validators-bnb: ${bnbLayer} is no recorded proxy on "bnb"`]);
    // BNB Chain's record at the hub's address: not its message layer.
    const atHub = withPrograms((p) => (p.id === 'sodax-message-layer-bnb' && p.kind === 'evm-proxy' ? { ...p, proxy: hubLayer } : p.id === 'sodax-message-validators-bnb' && p.kind === 'evm-storage' ? { ...p, contract: hubLayer } : p));
    expect(recordNetworkProblems(atHub)).toEqual([`reviewed-programs BNB Chain: the message layer ${bnbLayer} isn't recorded on it (its proxy and its validator set)`]);
    // The network record without its own address: the hub's is expected there, and not found.
    const { messageLayer: _own, ...plain } = RECORD.networks.bnb;
    // …and its asset manager's recorded `connection`, BNB Chain's own layer, isn't that one: the two are tied.
    expect(recordNetworkProblems({ ...RECORD, networks: { ...RECORD.networks, bnb: plain } })).toEqual([
      `reviewed-programs BNB Chain: the message layer ${hubLayer} isn't recorded on it (its proxy and its validator set)`,
      `reviewed-programs sodax-asset-manager-settings-bnb: connection isn't recorded as BNB Chain's message layer ${hubLayer} (slot 0)`,
    ]);
  });

  it('each owner Safe sits at its proxies’ owner on its own network; each proxy’s owner is a Safe or a proxy recorded there', () => {
    const other = '0x00000000000000000000000000000000000005af';
    // Base's Safe record at another address: it owns nothing on Base, and Base's proxies' owner is no recorded Safe.
    const moved = recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-owner-safe-base' && p.kind === 'evm-safe' ? { ...p, address: other } : p)));
    expect(moved).toContain(`reviewed-programs sodax-owner-safe-base: ${other} owns no recorded proxy on "base"`);
    for (const p of RECORD.programs.filter((x) => x.kind === 'evm-proxy' && x.network === 'base')) expect(moved).toContain(`reviewed-programs ${p.id}: its owner ${(p as EvmProxyRecord).owner} is no Safe or proxy recorded on "base"`);
    // The Safe recorded on Sonic only: Base's proxies have no owner record on their own network.
    const sonicOnly = recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-owner-safe-base' ? null : p)));
    expect(sonicOnly).toEqual(RECORD.programs.filter((x) => x.kind === 'evm-proxy' && x.network === 'base').map((x) => `reviewed-programs ${x.id}: its owner ${(x as EvmProxyRecord).owner} is no Safe or proxy recorded on "base"`));
    // A hub asset owned by an unrecorded contract; the factory's pointed code and a storage record on something not recorded.
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-hub-asset-base-usdc' && p.kind === 'evm-proxy' ? { ...p, owner: other } : p)))).toEqual([`reviewed-programs sodax-hub-asset-base-usdc: its owner ${other} is no Safe or proxy recorded on "sonic"`]);
    expect(recordNetworkProblems(withPrograms((p) => (p.kind === 'evm-pointed-code' ? { ...p, holder: other } : p)))).toEqual([`reviewed-programs sodax-hub-wallet: sodax-sonic-router-wallet is already a evm-pointed-code record of ${other} slot 0x0 on "sonic"`, `reviewed-programs sodax-sonic-router-wallet: ${other} is no recorded proxy on "sonic"`, `reviewed-programs sodax-hub-wallet: ${other} is no recorded proxy on "sonic"`]);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-sonic-wallet-router-settings' && p.kind === 'evm-storage' ? { ...p, contract: other } : p)))).toEqual([`reviewed-programs sodax-sonic-wallet-router-settings: ${other} is no recorded proxy on "sonic"`]);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-message-validators-base' && p.kind === 'evm-storage' ? { ...p, network: 'sonic' } : p)))).toEqual([`reviewed-programs sodax-message-validators-base: sodax-message-validators-sonic is already a evm-storage record of 0x4555ac13d7338d9e671584c1d118c06b2a3c88ed on "sonic"`, `reviewed-programs Base: the message layer ${(RECORD.programs.find((x) => x.id === 'sodax-message-layer-base') as EvmProxyRecord).proxy} isn't recorded on it (its proxy and its validator set)`]);
  });

  it('Arbitrum’s owner Safe must be recorded on Arbitrum itself: the same Safe address recorded on Base does not count', () => {
    const arbProxies = RECORD.programs.filter((x): x is EvmProxyRecord => x.kind === 'evm-proxy' && x.network === 'arbitrum');
    expect(arbProxies.map((p) => p.id)).toEqual(['sodax-asset-manager-arbitrum', 'sodax-message-layer-arbitrum', 'sodax-rate-limit-arbitrum']);
    const missing = arbProxies.map((x) => `reviewed-programs ${x.id}: its owner ${x.owner} is no Safe or proxy recorded on "arbitrum"`);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-owner-safe-arbitrum' ? null : p)))).toEqual(missing);
    // Its record keyed to Base (a second Base Safe at the same address): Arbitrum's proxies still have no owner record.
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-owner-safe-arbitrum' && p.kind === 'evm-safe' ? { ...p, network: 'base' } : p)))).toEqual([`reviewed-programs sodax-owner-safe-arbitrum: sodax-owner-safe-base is already a evm-safe record of 0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f on "base"`, ...missing]);
    expect(safes.find((f) => f.id === 'sodax-owner-safe-arbitrum')).toMatchObject({ network: 'arbitrum', address: '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f', threshold: 3, singleton: '0x29fcb43b46531bca003ddc8fcb67ffe91900c762' });
  });

  it('a shape problem fails the check and its program is affected', async () => {
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: withPrograms((p) => (p.id === 'sodax-owner-safe-base' && p.kind === 'evm-safe' ? { ...p, address: '0x00000000000000000000000000000000000005af' } : p)) });
    expect(r.failures).toContain('reviewed-programs sodax-owner-safe-base: 0x00000000000000000000000000000000000005af owns no recorded proxy on "base"');
    expect(r.affects.some((a) => a.startsWith('sodax-owner-safe-base '))).toBe(true);
    expect(r.affects.some((a) => a.startsWith('sodax-asset-manager-base '))).toBe(true);
  });

  it('no slot is recorded twice in a storage record: a second word at a slot is a record problem, exit 1', async () => {
    // The real record: every storage record's words each at a slot of their own.
    for (const r of stored) expect(new Set(r.words.map((w) => BigInt(w.slot))).size, r.id).toBe(r.words.length);
    const conn = HAM_SETTINGS.words.find((w) => w.label === 'connection')!;
    const threshold = VALIDATORS_SONIC.words.find((w) => w.label === 'perChain[30] threshold')!;
    const addWord = (id: string, w: { label: string; slot: string; value: string }) => withPrograms((p) => (p.id === id && p.kind === 'evm-storage' ? { ...p, words: [...p.words, w] } : p));
    // The same slot under another label, with the same value or another.
    expect(recordNetworkProblems(addWord(VALIDATORS_SONIC.id, { label: 'perChain[30] quorum', slot: threshold.slot, value: threshold.value }))).toEqual([`reviewed-programs ${VALIDATORS_SONIC.id}: slot ${threshold.slot} is recorded twice (perChain[30] threshold and perChain[30] quorum)`]);
    expect(recordNetworkProblems(addWord(VALIDATORS_SONIC.id, { label: 'perChain[30] quorum', slot: threshold.slot, value: word(1) }))).toEqual([`reviewed-programs ${VALIDATORS_SONIC.id}: slot ${threshold.slot} is recorded twice (perChain[30] threshold and perChain[30] quorum)`]);
    // The same slot written another way (slot 0, padded to 32 bytes) is the same slot.
    const padded = `0x${'0'.repeat(64)}`;
    expect(conn.slot).toBe('0x0');
    const twice = addWord(HAM_SETTINGS.id, { label: 'owner', slot: padded, value: conn.value });
    expect(recordNetworkProblems(twice)).toEqual([`reviewed-programs ${HAM_SETTINGS.id}: slot ${padded} is recorded twice (connection and owner)`]);
    // The same slot on two storage records (two contracts) is no problem.
    expect(recordNetworkProblems(addWord(VALIDATORS_SONIC.id, { label: 'slot zero', slot: conn.slot, value: ZERO_WORD }))).toEqual([]);
    // In a run: a plain record problem, exit 1, the record affected, though every provider matches.
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: twice });
    expect(r.failures).toContain(`reviewed-programs ${HAM_SETTINGS.id}: slot ${padded} is recorded twice (connection and owner)`);
    expect(r.verdict).toBe('failed');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    expect(r.affects.some((a) => a.startsWith(`${HAM_SETTINGS.id} `))).toBe(true);
  });

  it('no label is recorded twice in a storage record: a second `connection` word would hide the real one, so it is a record problem, exit 1', async () => {
    // The real record: every storage record's labels each once.
    for (const r of stored) expect(new Set(r.words.map((w) => w.label)).size, r.id).toBe(r.words.length);
    const unused = `0x${'f'.repeat(64)}`;
    // A second `connection` at an unused slot, recorded as what the chain holds there (zero). The read keeps one value
    // per label (the last word's), so without this rule the real slot 0 could change and the check would pass.
    const hidden = withPrograms((p) => (p.id === HAM_SETTINGS.id && p.kind === 'evm-storage' ? { ...p, words: [...p.words, { label: 'connection', slot: unused, value: ZERO_WORD }] } : p));
    const want = `reviewed-programs ${HAM_SETTINGS.id}: the label connection is recorded twice`;
    expect(recordNetworkProblems(hidden)).toEqual([want]);
    const repointed = world((h) => {
      for (const x of EVM_HOSTS.sonic!) h[x]!.evm!.storage.get(HAM_SETTINGS.contract)!.set(slotKey('0x0'), word('0x9999999999999999999999999999999999999999'));
    });
    const r = await checkReviewedPrograms({ fetch: repointed.fetch, now: NOW, pause: instant, record: hidden });
    expect(r.failures).toContain(want);
    expect(r.verdict).toBe('failed');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    expect(r.affects.some((a) => a.startsWith(`${HAM_SETTINGS.id} `))).toBe(true);
    // Twice under one label at one slot: both problems.
    const conn = HAM_SETTINGS.words.find((w) => w.label === 'connection')!;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === HAM_SETTINGS.id && p.kind === 'evm-storage' ? { ...p, words: [...p.words, conn] } : p)))).toEqual([want, `reviewed-programs ${HAM_SETTINGS.id}: slot 0x0 is recorded twice (connection and connection)`]);
  });

  it('a slot out of shape (not 0x and 1 to 64 hex digits) is a record problem, never compared as text', () => {
    const add = (slot: string) => withPrograms((p) => (p.id === VALIDATORS_SONIC.id && p.kind === 'evm-storage' ? { ...p, words: [...p.words, { label: 'extra', slot, value: ZERO_WORD }] } : p));
    for (const slot of ['0', ' 0x0', `0x${'0'.repeat(65)}`, '0x', '0x0g', '']) {
      expect(recordNetworkProblems(add(slot)), JSON.stringify(slot)).toEqual([`reviewed-programs ${VALIDATORS_SONIC.id}: extra's slot ${JSON.stringify(slot)} is out of shape (0x and 1 to 64 hex digits)`]);
    }
    for (const slot of [`0x${'0'.repeat(64)}`, '0xABC', `0x${'f'.repeat(64)}`]) expect(recordNetworkProblems(add(slot)), slot).toEqual([]);
  });

  it('a wrongly keyed spoke fails the whole check, and its programs are affected', async () => {
    const { base, stellar: xlm, sonic } = RECORD.networks;
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...RECORD, networks: { sonic, base: { ...base, name: 'BNB Chain', chainId: 56 }, stellar: xlm } } });
    expect(r.failures).toContain('reviewed-programs BNB Chain: keyed "base" on chain 56, but Sodax\'s "base" is Base on chain 8453');
    for (const p of RECORD.programs.filter((x) => x.network === 'base')) expect(r.affects.some((a) => a.startsWith(`${p.id} `))).toBe(true);
  });
});

describe('a third EVM network in the record (a fixture record: Testchain, chain 990001)', () => {
  const TESTCHAIN = { kind: 'evm', name: 'Testchain', chainId: 990_001, maxHeightGap: 60, providers: [{ url: 'https://rpc.testchain.example', operator: 'Testchain Labs' }, { url: 'https://testchain-rpc.publicnode.example', operator: 'Allnodes (PublicNode)' }] } as const;
  const OTHER_SINGLETON = '0x41675c099f32341bf84bfc5382af534df5c7461a';
  const testProxy: EvmProxyRecord = { ...BASE_AM, id: 'sodax-asset-manager-testchain', network: 'testchain', implementation: '0x6bc8c37cba91f76e68c9e6d689a9c21e4d32079b', implementationCodeHash: codeHash(implCode('0x6bc8c37cba91f76e68c9e6d689a9c21e4d32079b'), 'impl') };
  const testSafe: SafeRecord = { ...safes.find((f) => f.network === 'base')!, id: 'sodax-owner-safe-testchain', network: 'testchain', singleton: OTHER_SINGLETON };
  // Sonic, Base, Testchain, then Stellar: EVM networks in the record's order, then Stellar.
  const { stellar: xlm, ...evm } = RECORD.networks;
  // What the hub records of a third spoke (relay id 91): its relay mode and asset manager in the hub asset manager's
  // settings, its validator set on Sonic's message layer; and the message layer and its validator set on Testchain.
  const hubWords = (p: (typeof RECORD.programs)[number]) =>
    p.kind !== 'evm-storage'
      ? p
      : p.id === 'sodax-hub-asset-manager-settings'
        ? { ...p, words: [...p.words, { label: 'relayMode[91]', slot: '0x91', value: ZERO_WORD }, { label: 'spokeAssetManager[91]', slot: '0x92', value: `0x${testProxy.proxy.slice(2)}${'0'.repeat(22)}28` }] }
        : p.id === 'sodax-message-validators-sonic'
          ? { ...p, words: [...p.words, { label: 'perChain[91] validators length', slot: '0x93', value: ZERO_WORD }, { label: 'perChain[91] threshold', slot: '0x94', value: ZERO_WORD }] }
          : p;
  const layerOn = (id: string) => ({ ...RECORD.programs.find((p) => p.id === `${id}-base`)!, id: `${id}-testchain`, network: 'testchain' }) as (typeof RECORD.programs)[number];
  const R3: ReviewedProgramRecord = { ...RECORD, networks: { ...evm, testchain: TESTCHAIN, stellar: xlm }, programs: [...RECORD.programs.map(hubWords), testProxy, layerOn('sodax-asset-manager-settings'), layerOn('sodax-rate-limit'), layerOn('sodax-message-layer'), layerOn('sodax-message-validators'), testSafe] };
  const [T_A, T_B] = TESTCHAIN.providers.map((p) => host(p.url)) as [string, string];
  const world3 = (tweak: (hosts: Record<string, HostStub>) => void = () => undefined) =>
    world((h) => {
      h[SONIC_A] = { evm: evmState('sonic', R3) };
      h[SONIC_B] = { evm: evmState('sonic', R3) };
      h[T_A] = { evm: evmState('testchain', R3) };
      h[T_B] = { evm: evmState('testchain', R3) };
      tweak(h);
    });
  // Sodax's network table with Testchain in it, as a table with a third network would be.
  const TABLE3: readonly (typeof SODAX_NETWORKS)[number][] = [...SODAX_NETWORKS, { id: 'testchain' as never, name: 'Testchain' as never, kind: 'evm', chainId: 990_001, relayChainId: 91, assetManager: testProxy.proxy }];
  const TESTCHAIN_PROGRAMS = ['sodax-asset-manager-testchain', 'sodax-asset-manager-settings-testchain', 'sodax-rate-limit-testchain', 'sodax-message-layer-testchain', 'sodax-message-validators-testchain', 'sodax-owner-safe-testchain'];
  const check3 = (w: ReturnType<typeof world>, record: ReviewedProgramRecord = R3, networks: readonly (typeof SODAX_NETWORKS)[number][] = TABLE3) => checkReviewedPrograms({ fetch: w.fetch, now: NOW, pause: instant, record, networks });

  it('passes on both of its providers, read in the record’s order, its own Safe singleton recorded', async () => {
    const w = world3();
    const r = await check3(w);
    expect(r.failures).toEqual([]);
    expect(r.at).toEqual({ ...BLOCKS, testchain: BLOCKS.base, stellar: STELLAR_LEDGER, sui: SUI_CHECKPOINT, solana: SOLANA_SLOT });
    for (const h of [T_A, T_B]) expect(r.lines.some((l) => l.includes(testProxy.proxy) && l.includes(`on Testchain via ${h} `))).toBe(true);
    expect(r.lines.some((l) => l.includes(`singleton ${OTHER_SINGLETON}`) && l.includes('on Testchain'))).toBe(true);
    const order = ['on Sonic via', 'on Base via', 'on Testchain via', 'on Stellar via'].map((k) => r.lines.findIndex((l) => l.includes(k)));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Each read on Testchain went to its own providers only, and asked them for Testchain's chain id.
    expect(w.seen.filter((x) => x.host === T_A || x.host === T_B).some((x) => x.method === 'eth_chainId')).toBe(true);
  });

  it('a change on it fails, names its program, and leaves the other networks read', async () => {
    const r = await check3(world3((h) => h[T_B]!.evm!.code.set(testProxy.implementation, '0x60806040cafe')));
    expect(r.failures.some((f) => f.startsWith('reviewed-programs sodax-asset-manager-testchain: the two providers disagree (implementationCodeHash'))).toBe(true);
    expect(r.affects).toEqual(['sodax-asset-manager-testchain differs or wasn’t read: no reviewed reading names it']);
    expect(r.at.base).toBe(70_631_196);
    const singleton = await check3(world3((h) => {
      for (const x of [T_A, T_B]) h[x]!.evm!.storage.get(testSafe.address)!.set('0', `0x${'0'.repeat(24)}29fcb43b46531bca003ddc8fcb67ffe91900c762`);
    }));
    expect(singleton.failures).toContain(`reviewed-programs sodax-owner-safe-testchain: singleton is 0x29fcb43b46531bca003ddc8fcb67ffe91900c762 on ${T_A}, the record says ${OTHER_SINGLETON}`);
  });

  it('its provider down: its programs fail, on its name; the others pass', async () => {
    const r = await check3(world3((h) => (h[T_A]!.down = true)));
    expect(r.failures).toContain(`reviewed-programs Testchain: ${T_A} eth_chainId: unreachable`);
    expect(r.failures.every((f) => f.includes('Testchain') || f.includes('testchain'))).toBe(true);
    expect(r.at.testchain).toBeUndefined();
    expect(r.at.sonic).toBe(84_106_936);
    expect(r.affects.map((a) => a.split(' ')[0])).toEqual(TESTCHAIN_PROGRAMS);
  });

  it('a network keyed wrongly (another chain’s values under a Sodax id), or one Sodax doesn’t have, fails and its programs are affected', async () => {
    // Another chain's values (Monad, 143: a Sodax chain Journear doesn't take; BNB Chain was this example before piece
    // F4 made it a network of the record) keyed as Testchain: the same proxy and code as Base's would pass every read.
    const monad: ReviewedProgramRecord = { ...R3, networks: { ...R3.networks, testchain: { ...TESTCHAIN, name: 'Monad', chainId: 143 } } };
    const wrong = await check3(world3((h) => {
      for (const x of [T_A, T_B]) h[x]!.evm!.chainId = 143;
    }), monad);
    expect(wrong.failures).toEqual(['reviewed-programs Monad: keyed "testchain" on chain 143, but Sodax\'s "testchain" is Testchain on chain 990001']);
    expect(wrong.affects.map((a) => a.split(' ')[0])).toEqual(TESTCHAIN_PROGRAMS);
    // Under its own name but the wrong chain id, or its name changed: the same.
    const named = await check3(world3(), { ...R3, networks: { ...R3.networks, testchain: { ...TESTCHAIN, name: 'Testnet' } } });
    expect(named.failures).toContain('reviewed-programs Testnet: keyed "testchain" on chain 990001, but Sodax\'s "testchain" is Testchain on chain 990001');
    // Testchain in the record but not in Sodax's table: no Sodax network.
    const unknown = await check3(world3(), R3, SODAX_NETWORKS);
    expect(unknown.failures).toEqual(['reviewed-programs Testchain: the record keys it "testchain", which is no Sodax network']);
    expect(unknown.affects.map((a) => a.split(' ')[0])).toEqual(TESTCHAIN_PROGRAMS);
    // A Sodax network with no record: nothing of it is watched.
    const missing = await check3(world3(), RECORD, TABLE3);
    expect(missing.failures).toEqual([
      'reviewed-programs: the record has no network for Sodax\'s Testchain ("testchain")',
      'reviewed-programs sodax-hub-asset-manager-settings: no relayMode[91] word for Sodax\'s Testchain',
      `reviewed-programs sodax-hub-asset-manager-settings: spokeAssetManager[91] isn't recorded as Sodax's Testchain asset manager ${testProxy.proxy}`,
      'reviewed-programs sodax-message-validators-sonic: no validator set for Sodax\'s Testchain (perChain[91])',
    ]);
    // The network's asset manager not among its programs (another proxy recorded on it).
    const other = await check3(world3(), R3, TABLE3.map((n) => (n.id === ('testchain' as never) && n.kind === 'evm' ? { ...n, assetManager: '0x0000000000000000000000000000000000000abc' } : n)));
    expect(other.failures).toEqual([
      'reviewed-programs Testchain: no program on it is Sodax\'s asset manager 0x0000000000000000000000000000000000000abc',
      // The hub's record of Testchain's asset manager names the old one too.
      'reviewed-programs sodax-hub-asset-manager-settings: spokeAssetManager[91] isn\'t recorded as Sodax\'s Testchain asset manager 0x0000000000000000000000000000000000000abc',
      // And no settings record sits on the new address.
      'reviewed-programs Testchain: its asset manager 0x0000000000000000000000000000000000000abc\'s settings aren\'t recorded (a storage record with its connection, rateLimit, hubAssetManager and hubChainId words)',
    ]);
    expect(other.affects.map((a) => a.split(' ')[0])).toEqual(['sodax-hub-asset-manager-settings', ...TESTCHAIN_PROGRAMS]);
  });

  it('a program on a network the record doesn’t have, or of the other kind, fails and is affected', async () => {
    const nowhere = await check3(world3(), { ...R3, programs: [...R3.programs, { ...testProxy, id: 'sodax-asset-manager-nowhere', network: 'nowhere' }] });
    expect(nowhere.failures).toEqual([`reviewed-programs sodax-asset-manager-nowhere: its owner ${testProxy.owner} is no Safe or proxy recorded on "nowhere"`, 'reviewed-programs sodax-asset-manager-nowhere: the record has no EVM network "nowhere"']);
    expect(nowhere.affects).toEqual(['sodax-asset-manager-nowhere differs or wasn’t read: no reviewed reading names it']);
    const wrongKind = await check3(world3(), { ...R3, programs: [...R3.programs, { ...stellar, id: 'sodax-asset-manager-stellar-on-base', network: 'base' }] });
    expect(wrongKind.failures).toEqual(['reviewed-programs sodax-asset-manager-stellar-on-base: the record has no Stellar network "base"']);
  });
});

describe('the record', () => {
  const R = REVIEWED_PROGRAM_RECORD;

  it('names two https providers per network (Sonic three: Tenderly the spare), on different hosts and run by different operators, with no key in the URL', () => {
    for (const n of Object.values(R.networks)) {
      const count = n === R.networks.sonic ? 3 : 2;
      expect(n.providers, n.name).toHaveLength(count);
      expect(new Set(n.providers.map((p) => host(p.url))).size).toBe(count);
      expect(new Set(n.providers.map((p) => p.operator)).size).toBe(count);
      for (const p of n.providers) {
        const u = new URL(p.url);
        expect(u.protocol).toBe('https:');
        expect(u.search + u.hash + u.username + u.password).toBe('');
        // No path, but for the two providers that need one: Offchain Labs' Arbitrum endpoint answers on /rpc only, Ava
        // Labs' public C-Chain endpoint on /ext/bc/C/rpc only.
        expect(u.pathname, p.url).toBe(u.host === 'arb1.arbitrum.io' ? '/rpc' : u.host === 'api.avax.network' ? '/ext/bc/C/rpc' : '/');
      }
    }
    expect(R.networks.stellar.networkPassphrase).toBe(STELLAR_MAINNET_PASSPHRASE);
    for (const n of Object.values(R.networks)) expect(n.maxHeightGap).toBeGreaterThan(0);
  });

  it('every program is on the verified list for that exact chain, and is what the mainnet demo reads', () => {
    const chainId = { sonic: 146, base: 8453, arbitrum: 42161, optimism: 10, polygon: 137, bnb: 56, avalanche: 43114, ethereum: 1 } as const;
    // BNB Chain's message layer is at its own address (the network record's messageLayer): inner too.
    const ownLayers = new Set(Object.values(R.networks).flatMap((n) => (n.kind === 'evm' && (n as EvmNetworkRecord).messageLayer ? [(n as EvmNetworkRecord).messageLayer!] : [])));
    // Not programs a user's transaction names, so not on the verified list: the code those programs run the deposit
    // through, each pinned in core (the shared reader's vault and hub-asset table).
    const hubAssets = new Set(SODAX_HUB_ASSETS.map((h) => h.hubAsset.toLowerCase()));
    // The USDT bridge piece: the sodaUSDT vault, its members' hub assets and both vaults' rate-limit contract, all on Sonic and
    // called only by a user's hub wallet or router wallet (no user's transaction names them).
    const usdtOnly = new Set([...SODAX_BRIDGE_VAULTS.map((v) => v.vault.toLowerCase()), ...SODAX_USDT_VAULT_MEMBERS.map((m) => m.hubAsset.toLowerCase()), SODAX_USDT_BRIDGE_READING.rateLimits.proxy]);
    // The message layer is the address the hub asset manager's own slot 0 names (its `connection`, recorded below). The
    // hub manager sends the hub's admin messages to the Solana and Sui rate limits: no user transaction names it.
    const messageLayer = R.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-hub-asset-manager-settings')!.words.find((w) => w.label === 'connection')!.value;
    const inner = (p: (typeof R.programs)[number]) =>
      p.kind === 'evm-pointed-code' || (p.kind === 'evm-proxy' && (p.id === `sodax-rate-limit-${p.network}` || p.proxy === MAINNET_DEMO.sodaxBridge.vault.toLowerCase() || usdtOnly.has(p.proxy) || (hubAssets.has(p.proxy) && p.network === 'sonic') || `0x${p.proxy.slice(2).padStart(64, '0')}` === messageLayer || (p.id === `sodax-message-layer-${p.network}` && ownLayers.has(p.proxy)) || p.id === 'sodax-hub-manager'));
    for (const p of R.programs) {
      // Sui's package and Solana's asset manager are on the verified list (below); their objects, accounts, caps,
      // multisigs and the other Solana programs are no program a user calls.
      // A plain key (evm-key) is no program at all.
      if (p.kind === 'evm-safe' || p.kind === 'evm-key' || p.kind === 'evm-pointed-code' || p.kind === 'evm-storage' || p.kind.startsWith('sui-') || p.kind.startsWith('solana-') || inner(p)) continue;
      const on = VERIFIED_CONTRACTS.find((v) =>
        p.kind === 'evm-proxy' ? v.chain.kind === 'evm' && v.chain.chainId === chainId[p.network as keyof typeof chainId] && v.address.toLowerCase() === p.proxy : p.kind === 'stellar-contract' && v.chain.kind === 'stellar' && v.chain.networkPassphrase === STELLAR_MAINNET_PASSPHRASE && v.address === p.contract,
      );
      expect(on?.name, p.id).toBe(p.name);
    }
    // Sui's package (piece M5d): on the verified list as Sodax's asset manager on Sui mainnet, exactly its id.
    const suiPackage = R.programs.find((p) => p.kind === 'sui-package')!;
    expect(VERIFIED_CONTRACTS.find((v) => v.chain.kind === 'sui' && v.address === (suiPackage as { package: string }).package)?.name).toBe('Sodax Asset Manager');
    // Solana's asset manager (piece M6d): on the verified list on Solana mainnet's genesis hash, exactly the recorded
    // program; the connection and rate-limit programs are not (a deposit names them only as accounts).
    const solanaNet = R.networks.solana as { genesisHash: string };
    const solanaPrograms = R.programs.filter((p): p is typeof p & { program: string } => p.kind === 'solana-program');
    const onSolana = (address: string) => VERIFIED_CONTRACTS.find((v) => v.chain.kind === 'solana' && v.chain.genesisHash === solanaNet.genesisHash && v.address === address)?.name;
    expect(solanaPrograms.map((p) => [p.id, onSolana(p.program) ?? null])).toEqual([
      ['sodax-solana-asset-manager', 'Sodax Asset Manager'],
      ['sodax-solana-connection', null],
      ['sodax-solana-rate-limit', null],
      ['squads-v4-program', null],
    ]);
    // The inner ones: the vault, all six hub assets of the table (each once, on Sonic), the hub wallet's code named by
    // the recorded wallet factory.
    const recordedHubAssets = R.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy' && hubAssets.has(p.proxy));
    expect(recordedHubAssets.map((p) => p.proxy).sort()).toEqual([...hubAssets].sort());
    expect(R.programs.filter((p) => inner(p) && !p.id.startsWith('sodax-message-layer-') && !p.id.startsWith('sodax-rate-limit-')).every((p) => p.network === 'sonic')).toBe(true);
    // Each EVM spoke's rate limit: the one its asset manager's recorded `rateLimit` names, on that network.
    for (const n of SODAX_NETWORKS.filter((x) => x.kind === 'evm')) {
      const rl = R.programs.find((p): p is EvmProxyRecord => p.id === `sodax-rate-limit-${n.id}`)!;
      const settings = R.programs.find((p): p is EvmStorageRecord => p.id === `sodax-asset-manager-settings-${n.id}`)!;
      expect(rl.network, n.id).toBe(n.id);
      expect(settings.contract, n.id).toBe(n.assetManager.toLowerCase());
      expect(settings.words.find((w) => w.label === 'rateLimit')!.value, n.id).toBe(`0x${rl.proxy.slice(2).padStart(64, '0')}`);
    }
    // The message layer on every EVM network, at the one address, but BNB Chain's at its own.
    expect(R.programs.filter((p) => p.kind === 'evm-proxy' && `0x${p.proxy.slice(2).padStart(64, '0')}` === messageLayer).map((p) => p.network).sort()).toEqual(['arbitrum', 'avalanche', 'base', 'ethereum', 'optimism', 'polygon', 'sonic']);
    expect([...ownLayers]).toEqual([(R.programs.find((p) => p.id === 'sodax-message-layer-bnb') as EvmProxyRecord).proxy]);
    const factory = R.programs.find((p): p is EvmProxyRecord => p.kind === 'evm-proxy' && p.proxy === MAINNET_DEMO.sodaxBridge.hubWalletFactory.toLowerCase())!;
    expect(R.programs.find((p) => p.id === 'sodax-hub-wallet')).toMatchObject({ kind: 'evm-pointed-code', network: 'sonic', holder: factory.proxy, slot: '0x0' });
    expect(R.programs.find((p) => p.id === 'sodax-usdc-vault')).toMatchObject({ kind: 'evm-proxy', network: 'sonic', proxy: MAINNET_DEMO.sodaxBridge.vault.toLowerCase() });
    const ids = (p: (typeof R.programs)[number]) => (p.kind === 'evm-proxy' ? p.proxy : p.kind === 'stellar-contract' ? p.contract : p.kind === 'evm-safe' ? p.address : p.kind === 'evm-storage' ? p.contract : p.kind === 'evm-pointed-code' ? p.implementation : '');
    const all = R.programs.map(ids);
    expect(all).toContain(MAINNET_DEMO.sodaxIntents.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.sodaxBridge.hubAssetManager.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.sodaxBridge.hubWalletFactory.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.evm[8453]!.sodaxAssetManager!.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.stellar.sodaxAssetManager);
  });

  it('each storage word’s slot is derived again from its layout, and its value agrees with the rest of the record and core', () => {
    const k = (hex: string) => `0x${bytesToHex(keccak_256(hexToBytes(hex.replace(/^0x/u, ''))))}`;
    const pad = (v: bigint | number | string) => BigInt(v).toString(16).padStart(64, '0');
    const at = (base: string, i: number) => `0x${pad(BigInt(base) + BigInt(i))}`;
    const map = (key: number, slot: number) => k(pad(key) + pad(slot));
    const bytesKey = (key: string, inner: string) => k(key.replace(/^0x/u, '') + inner.slice(2));
    const xdr = (c: string) => `0x0000001200000001${Buffer.from(StrKey.decodeContract(c)).toString('hex')}`;
    const ham = R.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-hub-asset-manager-settings')!;
    const slot = (r: EvmStorageRecord, label: string) => BigInt(r.words.find((w) => w.label === label)!.slot);
    const value = (r: EvmStorageRecord, label: string) => r.words.find((w) => w.label === label)!.value;
    const addrWord = (a: string) => `0x${a.toLowerCase().slice(2).padStart(64, '0')}`;
    expect(slot(ham, 'connection')).toBe(0n);
    expect(slot(ham, 'walletFactory')).toBe(1n);
    expect(value(ham, 'walletFactory')).toBe(addrWord(MAINNET_DEMO.sodaxBridge.hubWalletFactory));
    // Every network's, Sui's (relay id 21) since piece M5d.
    for (const n of SODAX_NETWORKS) expect(slot(ham, `relayMode[${n.relayChainId}]`), n.id).toBe(BigInt(map(n.relayChainId, 8)));
    expect(slot(ham, 'spokeAssetManager[30]')).toBe(BigInt(map(30, 3)));
    expect(value(ham, 'spokeAssetManager[30]')).toBe(`${MAINNET_DEMO.evm[8453]!.sodaxAssetManager!.toLowerCase()}${'0'.repeat(22)}28`);
    // Every other EVM network's (20 bytes, short): Arbitrum's 23.
    for (const n of SODAX_NETWORKS.filter((x) => x.kind === 'evm')) {
      expect(slot(ham, `spokeAssetManager[${n.relayChainId}]`), n.id).toBe(BigInt(map(n.relayChainId, 3)));
      expect(value(ham, `spokeAssetManager[${n.relayChainId}]`), n.id).toBe(`${n.assetManager.toLowerCase()}${'0'.repeat(22)}28`);
    }
    expect(slot(ham, 'spokeAssetManager[27]')).toBe(BigInt(map(27, 3)));
    const stellarAm = xdr(MAINNET_DEMO.stellar.sodaxAssetManager).slice(2);
    expect(slot(ham, 'spokeAssetManager[27] data 0')).toBe(BigInt(k(map(27, 3))));
    expect(slot(ham, 'spokeAssetManager[27] data 1')).toBe(BigInt(at(k(map(27, 3)), 1)));
    expect(value(ham, 'spokeAssetManager[27]')).toBe(`0x${pad(stellarAm.length + 1)}`);
    expect(value(ham, 'spokeAssetManager[27] data 0').slice(2) + value(ham, 'spokeAssetManager[27] data 1').slice(2)).toBe(stellarAm.padEnd(128, '0'));
    // Sui's (piece M5d): the UTF-8 text "{the package its types were first published in}::asset_manager::{the Config}",
    // as @sodax/types names the asset manager, 149 bytes long, so five data words from keccak256(slot).
    const sui = SODAX_NETWORKS.find((n) => n.kind === 'sui')!;
    if (sui.kind !== 'sui') throw new Error('no Sui network');
    const suiAm = Buffer.from(`0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922::asset_manager::${sui.config.objectId}`, 'utf8').toString('hex');
    expect(suiAm.length / 2).toBe(149);
    expect(slot(ham, 'spokeAssetManager[21]')).toBe(BigInt(map(21, 3)));
    expect(value(ham, 'spokeAssetManager[21]')).toBe(`0x${pad((suiAm.length / 2) * 2 + 1)}`);
    for (let i = 0; i < 5; i++) expect(slot(ham, `spokeAssetManager[21] data ${i}`), `data ${i}`).toBe(BigInt(at(k(map(21, 3)), i)));
    expect([0, 1, 2, 3, 4].map((i) => value(ham, `spokeAssetManager[21] data ${i}`).slice(2)).join('')).toBe(suiAm.padEnd(320, '0'));
    // The token map: every hub asset of core's table, from its token's own key (an EVM token's 20 bytes, the zero
    // address for the chain's coin, a Stellar asset contract's ScVal XDR, a Sui coin type's UTF-8 text in full).
    const suiKey = (spoke: string) => `0x${Buffer.from(spoke === 'native' ? `0x${'0'.repeat(63)}2::sui::SUI` : spoke, 'utf8').toString('hex')}`;
    for (const h of SODAX_HUB_ASSETS) {
      const net = SODAX_NETWORKS.find((n) => n.id === h.network)!;
      const relay = net.relayChainId;
      // A Solana token's key is its mint's 32 bytes; SOL's is 32 zero bytes.
      const solKey = (spoke: string) => `0x${spoke === 'native' ? '00'.repeat(32) : bytesToHex(base58Decode(spoke))}`;
      const key = net.kind === 'evm' ? (h.spoke === 'native' ? ZERO_ADDRESS : h.spoke.toLowerCase()) : net.kind === 'sui' ? suiKey(h.spoke) : net.kind === 'solana' ? solKey(h.spoke) : xdr(h.assetContract!);
      const label = `assets[${relay}][${h.symbol}]`;
      expect(slot(ham, label), label).toBe(BigInt(bytesKey(key, map(relay, 4))));
      expect(value(ham, label), label).toBe(addrWord(h.hubAsset));
    }
    // The validator sets: the array's length at its slot, its items from keccak256(slot), the struct's threshold next.
    const message = R.programs.find((p): p is EvmProxyRecord => p.id === 'sodax-message-layer-sonic')!;
    expect(value(ham, 'connection')).toBe(addrWord(message.proxy));
    const validatorRecords = R.programs.filter((p) => p.kind === 'evm-storage' && p.id.startsWith('sodax-message-validators-')).map((p) => p.id);
    expect(validatorRecords).toEqual(['sonic', ...SODAX_NETWORKS.filter((n) => n.kind === 'evm').map((n) => n.id)].map((n) => `sodax-message-validators-${n}`));
    for (const id of validatorRecords) {
      const v = R.programs.find((p): p is EvmStorageRecord => p.id === id)!;
      const net = R.networks[v.network as keyof typeof R.networks];
      const own = net.kind === 'evm' ? (net as EvmNetworkRecord).messageLayer : undefined;
      expect(v.contract, id).toBe(own ?? message.proxy);
      expect(v.contract, id).toBe((R.programs.find((p) => p.id === `sodax-message-layer-${v.network}`) as EvmProxyRecord).proxy);
      expect(slot(v, 'chainId')).toBe(2n);
      expect(slot(v, 'validators length')).toBe(3n);
      expect(slot(v, 'validatorsThreshold')).toBe(4n);
      const arr = (prefix: string, base: string) => {
        const n = Number(BigInt(value(v, `${prefix}validators length`)));
        expect(slot(v, `${prefix}validators length`)).toBe(BigInt(base));
        for (let i = 0; i < n; i++) expect(slot(v, `${prefix}validators[${i}]`), `${id} ${prefix}${i}`).toBe(BigInt(at(k(pad(base)), i)));
        expect(v.words.filter((w) => w.label.startsWith(`${prefix}validators[`))).toHaveLength(n);
        return n;
      };
      const n = arr('', '0x3');
      expect(Number(BigInt(value(v, 'validatorsThreshold')))).toBeLessThanOrEqual(n);
      if (v.network === 'sonic') {
        expect(value(v, 'chainId')).toBe(`0x${pad(146)}`);
        for (const c of SODAX_NETWORKS.map((n) => n.relayChainId)) {
          const m = arr(`perChain[${c}] `, map(c, 5));
          expect(slot(v, `perChain[${c}] threshold`)).toBe(BigInt(at(map(c, 5), 1)));
          expect(Number(BigInt(value(v, `perChain[${c}] threshold`)))).toBeLessThanOrEqual(m);
        }
      } else expect(value(v, 'chainId')).toBe(`0x${pad(SODAX_NETWORKS.find((n) => n.id === v.network)!.relayChainId)}`);
    }
  });

  it('every value is well formed: lowercase addresses, 32-byte hashes, ids unique, the owner Safe recorded on each chain', () => {
    const addr = /^0x[0-9a-f]{40}$/u;
    const hash = /^0x[0-9a-f]{64}$/u;
    expect(new Set(R.programs.map((p) => p.id)).size).toBe(R.programs.length);
    for (const p of R.programs) {
      if (p.kind === 'evm-proxy') {
        for (const a of [p.proxy, p.implementation, p.owner, p.eip1967Admin, p.eip1967Beacon]) expect(a).toMatch(addr);
        for (const h of [p.proxyCodeHash, p.implementationCodeHash]) expect(h).toMatch(hash);
        expect(p.implementation).not.toBe(ZERO_ADDRESS);
        if (p.pendingOwner !== undefined) expect(p.pendingOwner).toMatch(addr);
        // The owner is a recorded Safe, or a recorded program on the same chain (the hub assets' owner is the hub asset
        // manager, which the Safe upgrades and acts through): either way watched. The one exception, a known risk: the
        // hub manager on Sonic, owned by the plain key `hubAdmin`, with no pending owner.
        if (p.id === 'sodax-hub-manager') {
          expect([p.network, p.proxy, p.owner, p.pendingOwner]).toEqual(['sonic', '0x84173cb4dc74686fd15054edc7ade9bd3b66cb77', '0x6be3a4afbd5983604385bcba71aaa3645918e2e2', ZERO_ADDRESS]);
          continue;
        }
        const owner = R.programs.find((s) => s.network === p.network && ((s.kind === 'evm-safe' && s.address === p.owner) || (s.kind === 'evm-proxy' && s.proxy === p.owner && s.id !== p.id)));
        expect(owner, `${p.id}'s owner`).toBeDefined();
        if (owner?.kind === 'evm-proxy') expect(R.programs.some((s) => s.kind === 'evm-safe' && s.network === p.network && s.address === owner.owner), `${owner.id}'s owner Safe`).toBe(true);
      } else if (p.kind === 'evm-pointed-code') {
        for (const a of [p.holder, p.implementation]) expect(a).toMatch(addr);
        expect(p.implementationCodeHash).toMatch(hash);
        expect(p.slot).toMatch(/^0x[0-9a-f]{1,64}$/u);
        expect(p.implementation).not.toBe(ZERO_ADDRESS);
        // No upgrade path, and how that was proven: the check reads the opcodes again on every run.
        expect(p.upgradeOpcodes).toEqual([]);
        expect(p.immutable).toMatch(/DELEGATECALL.*SELFDESTRUCT/u);
        expect(R.programs.some((s) => s.kind === 'evm-proxy' && s.network === p.network && s.proxy === p.holder), `${p.id}'s holder`).toBe(true);
      } else if (p.kind === 'evm-storage') {
        expect(p.contract).toMatch(addr);
        expect(R.programs.some((s) => s.kind === 'evm-proxy' && s.network === p.network && s.proxy === p.contract), `${p.id}'s contract`).toBe(true);
        expect(p.words.length).toBeGreaterThan(0);
        expect(new Set(p.words.map((w) => w.label)).size, p.id).toBe(p.words.length);
        expect(new Set(p.words.map((w) => BigInt(w.slot))).size, p.id).toBe(p.words.length);
        for (const w of p.words) {
          expect(w.slot, `${p.id} ${w.label}`).toMatch(/^0x[0-9a-f]{1,64}$/u);
          expect(w.value, `${p.id} ${w.label}`).toMatch(hash);
        }
        expect(p.layout.length).toBeGreaterThan(0);
      } else if (p.kind === 'evm-safe') {
        for (const a of [p.address, p.singleton, p.guard, p.fallbackHandler, ...p.owners, ...p.modules]) expect(a).toMatch(addr);
        expect(p.codeHash).toMatch(hash);
        expect([...p.owners].sort()).toEqual(p.owners);
        expect(p.threshold).toBeGreaterThan(0);
        expect(p.threshold).toBeLessThanOrEqual(p.owners.length);
        // The watched counter (D1140): a transaction count.
        expect(Number.isSafeInteger(p.nonce) && p.nonce >= 0, `${p.id} nonce`).toBe(true);
      } else if (p.kind.startsWith('sui-')) {
        // Sui (piece M5c): ids canonical; its own rules are in reviewed-programs-sui.test.ts.
        const id = p.kind === 'sui-package' ? p.package : p.kind === 'sui-upgrade-cap' ? p.cap : p.kind === 'sui-object' ? p.object : p.kind === 'sui-multisig' ? p.address : '';
        expect(id, p.id).toMatch(/^0x[0-9a-f]{64}$/u);
      } else if (p.kind === 'stellar-contract') {
        expect(StrKey.isValidContract(p.contract)).toBe(true);
        expect(p.wasmHash).toMatch(/^[0-9a-f]{64}$/u);
        expect(StrKey.isValidEd25519PublicKey(p.admin) || StrKey.isValidContract(p.admin)).toBe(true);
        for (const s of p.adminAccount?.signers ?? []) expect(StrKey.isValidEd25519PublicKey(s.signer)).toBe(true);
        // Every other instance value: typed, the hub asset manager the Sonic record names, Sonic's chain id.
        expect(Object.keys(p.settings)).toEqual([...Object.keys(p.settings)].sort());
        expect(p.settings).toMatchObject({ HubAssetManager: `bytes ${MAINNET_DEMO.sodaxBridge.hubAssetManager.toLowerCase()}`, HubChainId: 'u128 146' });
        for (const v of Object.values(p.settings)) expect(v).toMatch(/^(address [CG][A-Z2-7]{55}|bytes 0x[0-9a-f]+|u128 \d+)$/u);
        // The watched last change (D1140): a ledger at or before the record's read.
        expect(Number.isSafeInteger(p.lastModified) && p.lastModified > 0, `${p.id} lastModified`).toBe(true);
        expect(p.lastModified).toBeLessThanOrEqual(R.read.at[p.network as 'stellar']);
      }
    }
    expect(R.read.date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    for (const n of Object.keys(R.networks) as (keyof typeof R.networks)[]) expect(R.read.at[n]).toBeGreaterThan(0);
    for (const s of R.sources) expect(s).toMatch(/^https:\/\//u);
  });
});

describe("deploy-check's reviewed-programs group", () => {
  const m = { ...env, name: 'sandbox-dev' } as Manifest;
  const deps = (fetchFn: typeof fetch, lines: string[]) => ({
    fetch: fetchFn,
    loadManifest: () => m,
    log: (l: string) => lines.push(l),
    env: {},
    localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
    programRecord: RECORD,
    programPause: instant,
    programLastPass: passStore(),
    now: NOW,
    wrangler: () => {
      throw new Error('no wrangler for a chain read');
    },
    pnpm: () => {
      throw new Error('no pnpm for a chain read');
    },
  });

  it('--only reviewed-programs reads the chains only (no Worker, no wrangler) and passes on the record', async () => {
    const w = world();
    const lines: string[] = [];
    expect(await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], deps(w.fetch, lines))).toBe(0);
    expect(lines.at(-1)).toBe("OK: sandbox-dev's Sodax programs check out; not read: api, pages, issuer, console, console-auth, files, admin, watchdog, near-reviewed");
    expect(w.seen.every((s) => ALL_HOSTS.includes(s.host))).toBe(true);
    // Every network's two providers were read.
    for (const h of ALL_HOSTS) expect(w.seen.some((s) => s.host === h), h).toBe(true);
  });

  it('a moved Safe counter: the notice under the group and a warning at the end; it still passes', async () => {
    const f = safes.find((x) => x.network === 'base')!;
    const w = world((h) => {
      for (const x of [BASE_A, BASE_B]) h[x]!.evm!.storage.get(f.address)!.set(slotKey(SAFE_NONCE_SLOT), word(f.nonce + 2));
    });
    const lines: string[] = [];
    expect(await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], deps(w.fetch, lines))).toBe(0);
    expect(lines.some((l) => l.startsWith(`  reviewed-programs  NOTICE reviewed-programs sodax-owner-safe-base: the transaction counter (nonce, slot 5) of the owner Safe ${f.address} on Base has moved since the record: it was ${f.nonce}, it is ${f.nonce + 2}`))).toBe(true);
    expect(lines).toContain(`  reviewed-programs    Accept, once a person has read that: in scripts/lib/reviewed-programs-record.ts, change \`safe('base', { nonce: ${f.nonce} })\` to \`nonce: ${f.nonce + 2}\` (docs/operations.md "Sodax upgrade watch", "A notice").`);
    expect(lines).toContain('warning: reviewed-programs: 1 notice above for a person to read (not failures; docs/operations.md "Sodax upgrade watch", "A notice")');
    expect(lines.at(-1)).toMatch(/^OK: /u);
  });

  it('fails on an upgrade', async () => {
    const w = world((h) => {
      for (const x of [SONIC_A, SONIC_B]) {
        h[x]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word('0x5555555555555555555555555555555555555555'));
        h[x]!.evm!.code.set('0x5555555555555555555555555555555555555555', '0x6080604055');
      }
    });
    const lines: string[] = [];
    expect(await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], deps(w.fetch, lines))).toBe(1);
    expect(lines.some((l) => l.startsWith('FAIL: reviewed-programs sodax-intents: implementation is 0x5555'))).toBe(true);
  });
});

// 2026-12-18: rpc.soniclabs.com timed out from one network, every Sonic program failed "only 1 of the 2 providers
// answered", and the last line said to switch the reviewed calls off. A provider not answering is "the check couldn't
// run" (exit 2), never "a program changed" (exit 1); both block.
describe('a provider that doesn’t answer: the check couldn’t run (exit 2), still blocking', () => {
  const SONIC_PROGRAMS = RECORD.programs.filter((p) => p.network === 'sonic');
  const main = async (w: ReturnType<typeof world>) => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: w.fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    return { code, lines };
  };
  const UNAVAILABLE = (down: string) => `UNAVAILABLE: the check couldn’t run: no answer from ${down}. Nothing read differs. Run it again later; deploys stay blocked until it passes (docs/operations.md "Sodax upgrade watch")`;

  it('Sonic’s first provider timing out (today’s case): exit 2, the line names it, every Sonic program “wasn’t checked”, no switch-off', async () => {
    const w = world((h) => (h[SONIC_A]!.raw = () => timeOut()));
    const { code, lines } = await main(w);
    expect(SONIC_A).toBe('rpc.soniclabs.com');
    expect(code).toBe(2);
    expect(code).toBe(PROGRAMS_EXIT.unavailable);
    expect(lines.at(-1)!.replace(/; \d+ notices? above for a person to read \(not failures\)$/u, '')).toBe(UNAVAILABLE('rpc.soniclabs.com (Sonic)'));
    expect(lines.join('\n')).not.toMatch(/switch the reviewed calls off/u);
    expect(lines).toContain(`FAIL reviewed-programs Sonic: ${SONIC_A} eth_chainId: timed out`);
    const affected = lines.filter((l) => l.startsWith('  affected: '));
    expect(affected).toHaveLength(SONIC_PROGRAMS.length);
    for (const p of SONIC_PROGRAMS) expect(affected.some((l) => l.startsWith(`  affected: ${p.id} wasn’t checked: a provider didn’t answer: `)), p.id).toBe(true);
    // Asked twice (the retry), at the head read, then not again: no program read on it.
    expect(w.seen.filter((x) => x.host === SONIC_A).map((x) => x.method)).toEqual(['eth_chainId', 'eth_chainId']);
  });

  it('both Stellar providers unreachable: exit 2 naming both', async () => {
    const { code, lines } = await main(world((h) => {
      h[XLM_A]!.down = true;
      h[XLM_B]!.down = true;
    }));
    expect(code).toBe(2);
    expect(lines.at(-1)!.replace(/; \d+ notices? above for a person to read \(not failures\)$/u, '')).toBe(UNAVAILABLE(`${XLM_A} (Stellar), ${XLM_B} (Stellar)`));
  });

  it('an HTTP 503 twice, or a refusal twice: unavailable too', async () => {
    for (const answer of [() => new Response('busy', { status: 503 }), () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal error' } })]) {
      const { code, lines } = await main(world((h) => (h[BASE_B]!.raw = answer)));
      expect(code).toBe(2);
      expect(lines.at(-1)!.replace(/; \d+ notices? above for a person to read \(not failures\)$/u, '')).toBe(UNAVAILABLE(`${BASE_B} (Base)`));
    }
  });

  it('a Sui provider unreachable or timing out: unavailable', async () => {
    for (const fail of [() => Promise.reject(new TypeError('fetch failed')), null] as const) {
      const w = world();
      const inner = w.fetch;
      const fetchFn = ((url: string | URL, init?: RequestInit) => {
        if (host(String(url)) !== SUI_HOSTS[0]) return inner(url, init);
        if (fail) return fail();
        // No answer: wait for the abort of the call's time limit.
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      }) as typeof fetch;
      if (!fail) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const run = checkReviewedPrograms({ fetch: fetchFn, now: NOW, record: RECORD, pause: instant });
        if (!fail) await vi.runAllTimersAsync();
        const r = await run;
        expect(r.verdict, fail ? 'unreachable' : 'timeout').toBe('unavailable');
        expect(r.down).toEqual([`${SUI_HOSTS[0]} (Sui)`]);
        expect(r.failures[0]).toBe(`reviewed-programs Sui: ${SUI_HOSTS[0]}: ${fail ? 'unreachable' : `no answer in ${10_000} ms`}`);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('a Sui provider answering an HTTP error, through the real transport: unavailable', async () => {
    const w = world();
    const inner = w.fetch;
    const fetchFn = ((url: string | URL, init?: RequestInit) => (host(String(url)) === SUI_HOSTS[1] ? Promise.resolve(new Response('busy', { status: 503 })) : inner(url, init))) as typeof fetch;
    const r = await checkReviewedPrograms({ fetch: fetchFn, now: NOW, record: RECORD, pause: instant });
    expect(r.failures[0]).toBe(`reviewed-programs Sui: ${SUI_HOSTS[1]}: HTTP 503`);
    expect(r.verdict).toBe('unavailable');
    expect(r.down).toEqual([`${SUI_HOSTS[1]} (Sui)`]);
  });

  it('a real difference while a provider is down: exit 1 and the switch-off line; the affected lines tell the two apart', async () => {
    const NEW = '0x5555555555555555555555555555555555555555';
    const w = world((h) => {
      h[SONIC_A]!.raw = () => timeOut();
      // Base's asset manager upgraded, on both Base providers.
      for (const x of [BASE_A, BASE_B]) {
        h[x]!.evm!.storage.get(BASE_AM.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW));
        h[x]!.evm!.code.set(NEW, '0x6080604055');
      }
    });
    const { code, lines } = await main(w);
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: .*Sodax upgrade watch.*\(switch the reviewed calls off\)(?:;|$)/u);
    expect(lines.some((l) => l.startsWith(`  affected: ${BASE_AM.id} differs or wasn’t read: `))).toBe(true);
    expect(lines.some((l) => l.startsWith(`  affected: ${INTENTS.id} wasn’t checked: a provider didn’t answer: `))).toBe(true);
    const r = await check(w);
    expect(r.verdict).toBe('failed');
    expect(r.down).toEqual([`${SONIC_A} (Sonic)`]);
  });

  it('the providers disagreeing, a provider on another chain, or one answering empty: exit 1, not 2', async () => {
    const disagree = await main(world((h) => (h[XLM_B]!.stellar!.wasm = 'cd'.repeat(32))));
    expect(disagree.code).toBe(1);
    expect(disagree.lines.at(-1)).toMatch(/switch the reviewed calls off/u);
    expect(disagree.lines.some((l) => l.includes('the two providers disagree'))).toBe(true);
    expect((await main(world((h) => (h[BASE_A]!.evm!.chainId = 84532)))).code).toBe(1);
    const empty = await main(world((h) => (h[SONIC_B]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x' }) : undefined))));
    expect(empty.code).toBe(1);
    // A record problem with a provider down: still 1.
    const lines: string[] = [];
    const noProgram = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => (h[SONIC_A]!.down = true)).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, chainId: 1 } } } });
    expect(noProgram).toBe(1);
  });

  it('a Sui provider answering gRPC status 8 or 14, through the real transport: asked once more, then unavailable (exit 2)', async () => {
    for (const status of ['8', '14']) {
      const w = world();
      const inner = w.fetch;
      let asks = 0;
      const fetchFn = ((url: string | URL, init?: RequestInit) => {
        if (host(String(url)) !== SUI_HOSTS[1]) return inner(url, init);
        asks += 1;
        return Promise.resolve(new Response(new Uint8Array(0), { headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': status, 'grpc-message': 'busy' } }));
      }) as typeof fetch;
      const lines: string[] = [];
      const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: fetchFn, now: NOW, record: RECORD, pause: instant, log: (l) => lines.push(l), loadManifest: () => env, lastPass: passStore() });
      expect(asks, status).toBe(2);
      expect(code, `${status}\n${lines.join('\n')}`).toBe(2);
      expect(lines.at(-1), status).toMatch(/^UNAVAILABLE: /u);
    }
  });

  it('fail-closed: each of these on its own is "failed" (exit 1), never "unavailable", even with a provider left unanswered', async () => {
    const rpcOk = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result });
    const onCode = (answer: () => Response) => (h: Record<string, HostStub>) => (h[SONIC_B]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? answer() : undefined));
    /** Sui's second provider answering `answer` through the real gRPC-web transport. */
    const suiAnswer = (answer: () => Response) => {
      const w = world();
      const inner = w.fetch;
      return ((url: string | URL, init?: RequestInit) => (host(String(url)) === SUI_HOSTS[1] ? Promise.resolve(answer()) : inner(url, init))) as typeof fetch;
    };
    const [sonicA] = RECORD.networks.sonic.providers;
    const cases: [string, () => Promise<Awaited<ReturnType<typeof checkReviewedPrograms>>>][] = [
      ['EVM: an empty body', () => check(world(onCode(() => new Response(''))))],
      ['EVM: an empty result', () => check(world(onCode(() => rpcOk(''))))],
      ['EVM: a null result', () => check(world(onCode(() => rpcOk(null))))],
      ['EVM: not JSON', () => check(world(onCode(() => new Response('<html>'))))],
      ['EVM: too large', () => check(world(onCode(() => new Response('x'.repeat(256 * 1024 + 1)))))],
      ['EVM: a storage word not 32 bytes', () => check(world((h) => (h[SONIC_B]!.raw = (m, p) => (m === 'eth_getStorageAt' && (p as string[])[0] === INTENTS.proxy ? rpcOk('0x1234') : undefined))))],
      ['Stellar: not healthy', () => check(world((h) => (h[XLM_A]!.stellar!.healthy = false)))],
      ['Stellar: no ledger entry', () => check(world((h) => (h[XLM_A]!.stellar!.noInstance = true)))],
      [
        'Stellar: the latest ledgers too far apart',
        () => check(world((h) => (h[XLM_B]!.raw = (m) => (m === 'getHealth' ? rpcOk({ status: 'healthy', latestLedger: STELLAR_LEDGER + 100, latestLedgerCloseTime: String(h[XLM_B]!.stellar!.closeTime) }) : undefined)))),
      ],
      [
        'Stellar: the answers’ ledgers too far apart',
        () =>
          check(
            world((h) => {
              const st = h[XLM_B]!.stellar!;
              st.ledger += 100;
              h[XLM_B]!.raw = (m) => (m === 'getHealth' ? rpcOk({ status: 'healthy', latestLedger: STELLAR_LEDGER, latestLedgerCloseTime: String(st.closeTime) }) : undefined);
            }),
          ),
      ],
      ['Sui: a gRPC status (13, INTERNAL) through the real transport', () => checkReviewedPrograms({ fetch: suiAnswer(() => new Response(new Uint8Array(0), { headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '13', 'grpc-message': 'internal' } })), now: NOW, record: RECORD, pause: instant })],
      ['Sui: a gRPC-web answer out of shape through the real transport', () => checkReviewedPrograms({ fetch: suiAnswer(() => new Response('<html>', { headers: { 'content-type': 'text/html' } })), now: NOW, record: RECORD, pause: instant })],
      ['a record problem (the same provider twice)', () => checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: [sonicA!, sonicA!] } } } })],
    ];
    const WANT: Record<string, RegExp> = {
      'EVM: an empty body': /eth_getCode: an empty answer$/u,
      'EVM: an empty result': /eth_getCode: an empty answer$/u,
      'EVM: a null result': /eth_getCode: an empty answer$/u,
      'EVM: not JSON': /eth_getCode: an answer that is not JSON$/u,
      'EVM: too large': /eth_getCode: answer too large$/u,
      'EVM: a storage word not 32 bytes': /eth_getStorageAt .*: not a 32-byte word$/u,
      'Stellar: not healthy': /getHealth: status "unhealthy", not healthy$/u,
      'Stellar: no ledger entry': /getLedgerEntries .*: an empty answer \(no entry\)$/u,
      'Stellar: the latest ledgers too far apart': /^reviewed-programs Stellar: the providers' latest ledgers are 100 apart .*one is behind$/u,
      'Stellar: the answers’ ledgers too far apart': /: the providers answered from ledgers 100 apart .*one is behind$/u,
      'Sui: a gRPC status (13, INTERNAL) through the real transport': /^reviewed-programs Sui: rpc-mainnet\.suiscan\.xyz: gRPC status 13: internal$/u,
      'Sui: a gRPC-web answer out of shape through the real transport': /^reviewed-programs Sui: rpc-mainnet\.suiscan\.xyz: grpc-web: content-type text\/html$/u,
      'a record problem (the same provider twice)': /^reviewed-programs: the record must name two providers of Sonic/u,
    };
    for (const [what, run] of cases) {
      const r = await run();
      // The case's own line comes first; the rest, if any, is "only N of the 2 providers answered".
      expect(r.failures[0], what).toMatch(WANT[what]!);
      for (const f of r.failures.slice(1)) expect(f, what).toMatch(/: only 1 of the 2 providers (?:answered|listed its dynamic fields): the check needs both$/u);
      expect(r.verdict, `${what}\n${r.failures.join('\n')}`).toBe('failed');
      expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    }
  });

  describe('every caller blocks on 2', () => {
    it('check-reviewed-programs.ts passes the exit code through unchanged', () => {
      const src = readFileSync(new URL('../check-reviewed-programs.ts', import.meta.url), 'utf8');
      expect(src).toMatch(/^\s*process\.exitCode = await checkReviewedProgramsMain\(process\.argv\.slice\(2\)\);$/mu);
      expect(src.match(/process\.exitCode/gu)).toHaveLength(1);
    });

    it('deploy-check --only reviewed-programs: fails (exit 1) with the "couldn’t run" line, never OK', async () => {
      const lines: string[] = [];
      const code = await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], {
        fetch: world((h) => (h[SONIC_A]!.raw = () => timeOut())).fetch,
        loadManifest: () => env,
        log: (l) => lines.push(l),
        env: {},
        localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
        programRecord: RECORD,
        programPause: instant,
        programLastPass: passStore(),
        now: NOW,
      });
      expect(code).not.toBe(0);
      expect(lines).toContain(`  reviewed-programs  ${UNAVAILABLE('rpc.soniclabs.com (Sonic)')}`);
      expect(lines).toContain(`FAIL: reviewed-programs Sonic: ${SONIC_A} eth_chainId: timed out`);
      expect(lines.some((l) => l.startsWith('OK'))).toBe(false);
    });

    it('deploy:env, deploy:all and the deploy console (their step judge, judgeCommand): exit 2 is a failure', () => {
      for (const kind of ['check', 'deploy', 'gen'] as const) expect(judgeCommand({ code: 2, output: UNAVAILABLE('x (Sonic)') }, kind), kind).toEqual({ ok: false, why: 'exit 2' });
      expect(PROGRAMS_EXIT).toEqual({ ok: 0, failed: 1, unavailable: 2 });
    });
  });
});

// A network with three providers: at least two must answer, and every one that answers must agree with the others and
// with the record. One that doesn't answer is left out (a NOTE); two providers keep the old rule (both).
describe('three providers on a network: at least two answering, all agreeing', () => {
  // The record's own third Sonic provider (Tenderly).
  const THIRD = host(SONIC_PROVIDERS[2]!.url);
  const SONIC_PROGRAMS = RECORD.programs.filter((p) => p.network === 'sonic');
  const R3: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: SONIC_PROVIDERS } } };
  const world3 = (tweak: (h: Record<string, HostStub>) => void = () => undefined) =>
    world((h) => {
      h[THIRD] = { evm: evmState('sonic') };
      h[THIRD].evm!.block += 1;
      tweak(h);
    });
  const run3 = (w: ReturnType<typeof world>) => checkReviewedPrograms({ fetch: w.fetch, now: NOW, record: R3, pause: instant });
  const main3 = async (w: ReturnType<typeof world>, store = passStore()) => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: w.fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, record: R3, lastPass: store });
    return { code, lines, store };
  };
  const NEW = '0x5555555555555555555555555555555555555555';

  it('all three answering and agreeing: a pass, every program read on each', async () => {
    const w = world3();
    const r = await run3(w);
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('ok');
    expect(r.at.sonic).toBe(BLOCKS.sonic);
    for (const p of SONIC_PROGRAMS.filter((x) => x.kind === 'evm-proxy')) expect(r.lines.some((l) => l.includes(p.name) && l.includes(`via ${THIRD} `)), p.id).toBe(true);
    expect(MIN_ANSWERS).toBe(2);
    expect((await main3(world3())).lines.at(-1)).toBe("OK: Sodax's recorded programs run the recorded code under the recorded owners, on both providers (Sonic: on all 3)");
  });

  it('one down (today’s Sonic timeout): the other two agreeing is a full pass, exit 0, the network recorded as fully checked', async () => {
    const { code, lines, store } = await main3(world3((h) => (h[SONIC_A]!.raw = () => timeOut())));
    expect(code).toBe(0);
    expect(lines.at(-1)).toBe("OK: Sodax's recorded programs run the recorded code under the recorded owners, on both providers (Sonic: on 2 of 3 providers)");
    expect(lines).toContain(`  reviewed-programs  NOTE reviewed-programs Sonic: ${SONIC_A} eth_chainId: timed out (not needed: 2 of the 3 providers answered and are compared)`);
    expect(lines.some((l) => l.startsWith('FAIL'))).toBe(false);
    expect(store.passes.sonic).toBe(NOW().toISOString());
    const r = await run3(world3((h) => (h[SONIC_A]!.raw = () => timeOut())));
    expect(r.passed).toContain('sonic');
    // Read at the lower of the two that answered (the third is one block ahead).
    expect(r.at.sonic).toBe(BLOCKS.sonic! + 1);
  });

  it('one down at a program read only: still a pass, a NOTE for it', async () => {
    const isTarget = (m: string, p: unknown) => m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation;
    const r = await run3(world3((h) => (h[THIRD]!.raw = (m, p) => (isTarget(m, p) ? timeOut() : undefined))));
    expect(r.verdict).toBe('ok');
    expect(r.lines).toContain(`  reviewed-programs  NOTE reviewed-programs sodax-intents: ${THIRD} eth_getCode: timed out (not needed: 2 of the 3 providers answered and are compared)`);
  });

  it('one disagreeing (a third that reads another implementation): exit 1, the disagreement named', async () => {
    const w = world3((h) => {
      h[THIRD]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW));
      h[THIRD]!.evm!.code.set(NEW, '0x6080604055');
    });
    const r = await run3(w);
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs sodax-intents: implementation is ${NEW} on ${THIRD}, the record says ${INTENTS.implementation}`);
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs sodax-intents: the providers disagree (implementation: ${INTENTS.implementation} on ${SONIC_A}, ${NEW} on ${THIRD}`))).toBe(true);
    expect(r.passed).not.toContain('sonic');
    expect((await main3(world3((h) => h[THIRD]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW))))).code).toBe(1);
  });

  it('a third reading another Safe counter (nonce): the disagreement notice names all three', async () => {
    const safe = safes.find((f) => f.network === 'sonic')!;
    const r = await run3(world3((h) => h[THIRD]!.evm!.storage.get(safe.address)!.set(slotKey(SAFE_NONCE_SLOT), word(safe.nonce + 1))));
    expect(r.verdict).toBe('ok');
    expect(r.notices).toEqual([expect.stringMatching(new RegExp(`^reviewed-programs ${safe.id}: the providers disagree on the transaction counter .*\\(${safe.nonce} on ${SONIC_A}, ${safe.nonce} on ${SONIC_B}, ${safe.nonce + 1} on ${THIRD}, `, 'u'))]);
  });

  it('a disagreeing third even with another one down: exit 1, never a pass on the two', async () => {
    const r = await run3(
      world3((h) => {
        h[SONIC_B]!.down = true;
        h[THIRD]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW));
      }),
    );
    expect(r.verdict).toBe('failed');
  });

  it('a third on another chain, on another fork, or answering empty: exit 1 (only a provider not answering is left out)', async () => {
    expect((await run3(world3((h) => (h[THIRD]!.evm!.chainId = 1)))).verdict).toBe('failed');
    const fork = await run3(world3((h) => (h[THIRD]!.evm!.fork = 'other')));
    expect(fork.verdict).toBe('failed');
    expect(fork.failures.some((f) => f.startsWith('reviewed-programs Sonic: the providers name different blocks at height'))).toBe(true);
    const empty = await run3(world3((h) => (h[THIRD]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x' }) : undefined))));
    expect(empty.verdict).toBe('failed');
    // One down and one answering empty: only one good answer: fails, and not as "unavailable".
    const both = await run3(world3((h) => {
      h[SONIC_A]!.down = true;
      h[THIRD]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x' }) : undefined);
    }));
    expect(both.verdict).toBe('failed');
  });

  it('two down: fewer than two answering is unavailable, exit 2', async () => {
    const w = world3((h) => {
      h[SONIC_A]!.raw = () => timeOut();
      h[THIRD]!.down = true;
    });
    const r = await run3(w);
    expect(r.verdict).toBe('unavailable');
    expect(r.failures).toContain(`reviewed-programs ${INTENTS.id}: only 1 of the 3 providers answered: the check needs at least 2`);
    expect(r.down).toEqual([`${SONIC_A} (Sonic)`, `${THIRD} (Sonic)`]);
    expect(r.passed).not.toContain('sonic');
    // One head is no block to read at: the network isn't read at a block.
    expect(r.at.sonic).toBeUndefined();
    const { code, lines } = await main3(world3((h) => {
      h[SONIC_A]!.raw = () => timeOut();
      h[THIRD]!.down = true;
    }));
    expect(code).toBe(2);
    expect(lines.at(-1)).toMatch(/^UNAVAILABLE: the check couldn’t run: no answer from rpc\.soniclabs\.com \(Sonic\), sonic\.gateway\.tenderly\.co \(Sonic\)\./u);
    // One down at the head, another down at one program read: that program has one answer: unavailable.
    const isTarget = (m: string, p: unknown) => m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation;
    const split = await run3(world3((h) => {
      h[SONIC_A]!.down = true;
      h[THIRD]!.raw = (m, p) => (isTarget(m, p) ? timeOut() : undefined);
    }));
    expect(split.verdict).toBe('unavailable');
    // The head that didn't answer is a NOTE (two heads answered); the program then has one answer and fails on that.
    expect(split.failures).toEqual([`reviewed-programs sodax-intents: ${THIRD} eth_getCode: timed out`, `reviewed-programs ${INTENTS.id}: only 1 of the 3 providers answered: the check needs at least 2`]);
    expect(split.lines.some((l) => l.includes(`NOTE reviewed-programs Sonic: ${SONIC_A} eth_chainId: unreachable`))).toBe(true);
    expect(split.down).toEqual([`${SONIC_A} (Sonic)`, `${THIRD} (Sonic)`]);
    expect(split.affects.find((a) => a.startsWith(`${INTENTS.id} `))).toMatch(/^sodax-intents wasn’t checked: a provider didn’t answer: /u);
    expect(split.passed).not.toContain('sonic');
  });

  it('a provider that didn’t answer at the block read is left out of the program reads too (whatever it answers there)', async () => {
    // The third answers its head, then times out at the pinned block, then would read another implementation.
    const w = world3((h) => {
      h[THIRD]!.raw = (m, p) => (m === 'eth_getBlockByNumber' && (p as string[])[0] !== 'latest' ? timeOut() : undefined);
      h[THIRD]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW));
    });
    const r = await run3(w);
    expect(r.verdict).toBe('ok');
    expect(r.lines).toContain(`  reviewed-programs  NOTE reviewed-programs Sonic: ${THIRD} eth_getBlockByNumber: timed out (not needed: 2 of the 3 providers answered and are compared)`);
    expect(r.lines.some((l) => l.includes(`via ${THIRD} `))).toBe(false);
    expect(w.seen.some((x) => x.host === THIRD && x.method === 'eth_getStorageAt')).toBe(false);
    expect(r.at.sonic).toBe(BLOCKS.sonic);
  });

  it('a third behind the others by more than the gap: exit 1, even with two answering close', async () => {
    const gap = RECORD.networks.sonic.maxHeightGap;
    const behind = (h: Record<string, HostStub>) => (h[THIRD]!.evm!.block = BLOCKS.sonic! - gap - 1);
    const r = await run3(world3(behind));
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs Sonic: the providers' latest blocks are ${gap + 1 + AHEAD.sonic!} apart (${BLOCKS.sonic} on ${SONIC_A}, ${BLOCKS.sonic! + AHEAD.sonic!} on ${SONIC_B}, ${BLOCKS.sonic! - gap - 1} on ${THIRD}; at most ${gap}): one is behind`);
    expect(r.at.sonic).toBeUndefined();
    expect((await main3(world3(behind))).code).toBe(1);
    // Just within the gap of the highest: a pass, read at the third's block.
    const close = await run3(world3((h) => (h[THIRD]!.evm!.block = BLOCKS.sonic! + AHEAD.sonic! - gap)));
    expect(close.verdict).toBe('ok');
    expect(close.at.sonic).toBe(BLOCKS.sonic! + AHEAD.sonic! - gap);
  });

  it('the provider whose head set the height read, left out at it: the check couldn’t run (exit 2), never a pass at that height', async () => {
    // Sonic A has the lowest head (the others are ahead); it answers its head, then times out at the pinned block.
    const setterDown = (h: Record<string, HostStub>) => (h[SONIC_A]!.raw = (m, p) => (m === 'eth_getBlockByNumber' && (p as string[])[0] !== 'latest' ? timeOut() : undefined));
    const r = await run3(world3(setterDown));
    expect(r.verdict).toBe('unavailable');
    expect(r.failures).toEqual([`reviewed-programs Sonic: ${SONIC_A}, whose latest block ${BLOCKS.sonic} is the height every read is at, didn't answer at it: run the check again`]);
    expect(r.at.sonic).toBeUndefined();
    expect(r.passed).not.toContain('sonic');
    expect(r.down).toEqual([`${SONIC_A} (Sonic)`]);
    expect((await main3(world3(setterDown))).code).toBe(2);
    // Another provider at the same lowest head still counted: a pass at that height.
    const twin = await run3(world3((h) => {
      setterDown(h);
      h[THIRD]!.evm!.block = BLOCKS.sonic!;
    }));
    expect(twin.verdict).toBe('ok');
    expect(twin.at.sonic).toBe(BLOCKS.sonic);
  });

  it('two providers keep the old rule: one down is unavailable', async () => {
    expect((await check(world((h) => (h[SONIC_A]!.raw = () => timeOut())))).verdict).toBe('unavailable');
  });

  it('three only on an EVM network, each a different host and operator', async () => {
    const xlm = RECORD.networks.stellar;
    const badXlm = { ...RECORD, networks: { ...RECORD.networks, stellar: { ...xlm, providers: [...xlm.providers, { url: `https://${THIRD}`, operator: 'A third operator' }] as never } } };
    expect((await checkReviewedPrograms({ fetch: world().fetch, now: NOW, record: badXlm, pause: instant })).failures).toContain('reviewed-programs: the record must name two providers of Stellar, on different hosts and run by different operators');
    const sameOp = { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: [...RECORD.networks.sonic.providers, { url: `https://${THIRD}`, operator: RECORD.networks.sonic.providers[0].operator }] as never } } };
    expect((await checkReviewedPrograms({ fetch: world3().fetch, now: NOW, record: sameOp, pause: instant })).failures).toContain('reviewed-programs: the record must name two providers of Sonic (or three), on different hosts and run by different operators');
  });
});

// 2026-12-18's live run took over 5 minutes, Sui last: with one time taken at the start, Sui's fresh checkpoints read
// "354 s in the future" and failed. Each head's age is taken when it arrives.
describe('a long run: each provider’s head is aged at the time it arrives', () => {
  const T0 = NOW_S;
  const STEP = MAX_HEAD_AGE_S + 100;
  // The clock moves on as the run reaches each kind of network: EVM at T0, Stellar a step later, Sui two steps later.
  const longRun = (xlmClose: number, suiHeadAt: number, evmAt = T0) => {
    let t = T0;
    const w = world((h) => {
      for (const x of [XLM_A, XLM_B]) h[x]!.stellar!.closeTime = xlmClose;
    });
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const h = host(String(url));
      if (SOLANA_HOSTS.includes(h)) return solFetch(url, init);
      if ([XLM_A, XLM_B].includes(h)) t = Math.max(t, T0 + STEP);
      else if (!SUI_HOSTS.includes(h)) t = Math.max(t, evmAt);
      return w.fetch(url, init);
    }) as typeof fetch;
    const replay = suiReplay(suiHeadAt);
    // Solana is read last, with Sui's time.
    const sol = solanaReplay(suiHeadAt);
    const solFetch = (async (url: string | URL, init?: RequestInit) => sol.fetch(url, init)) as typeof fetch;
    const suiTransport = (url: string) => {
      const tr = replay.transportOf(url);
      return { ...tr, unary: (m: string, req: Uint8Array, sig: AbortSignal) => ((t = T0 + 2 * STEP), tr.unary(m, req, sig)) };
    };
    return checkReviewedPrograms({ fetch: fetchFn, now: () => new Date(t * 1000), pause: instant, record: RECORD, suiTransport });
  };

  it('fresh heads on every network pass, though the run spans more than the age limit', async () => {
    const r = await longRun(T0 + STEP - 5, T0 + 2 * STEP);
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('ok');
    // The run's own line keeps its start time.
    expect(r.lines[0]).toBe(`  reviewed-programs  checked at ${new Date(T0 * 1000).toISOString()} against the record of ${RECORD.read.date}`);
  });

  it('a head fresh at the start but old when it arrives is stuck', async () => {
    const r = await longRun(T0 - 5, T0 + 2 * STEP);
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs Stellar: ${XLM_A}'s latest ledger ${STELLAR_LEDGER} is ${STEP + 5} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
    // The same on EVM: the time moves on before the first block arrives.
    const evm = await longRun(T0 + STEP - 5, T0 + 2 * STEP, T0 + STEP);
    expect(evm.failures).toContain(`reviewed-programs Sonic: ${SONIC_A}'s latest block ${BLOCKS.sonic} is ${STEP + 10} s old (more than ${MAX_HEAD_AGE_S} s): the provider may be stuck`);
  });

  it('a Sui checkpoint ahead of the time it arrives is still out of shape', async () => {
    const r = await longRun(T0 + STEP - 5, T0 + 3 * STEP);
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.endsWith(`is ${STEP} s in the future: the answer is out of shape`))).toBe(true);
  });
});

// A network with no full check for more than 2 days gets its reviewed calls switched off (by a person). The check
// keeps each network's last full pass locally and says so; the exit code is unchanged.
describe('the 2-day limit: the last full pass per network', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const at = (ms: number) => new Date(NOW().getTime() - ms).toISOString();
  const sonicDown = () => world((h) => (h[SONIC_A]!.raw = () => timeOut()));
  const main = async (w: ReturnType<typeof world>, store: ReturnType<typeof passStore>) => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: w.fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, record: RECORD, lastPass: store });
    return { code, lines };
  };
  const limitLines = (lines: string[]) => lines.filter((l) => l.startsWith('SWITCH OFF NOW'));

  it('a full pass records every network at this run’s time; no record yet says nothing', async () => {
    const store = passStore();
    const { code, lines } = await main(world(), store);
    expect(code).toBe(0);
    expect(limitLines(lines)).toEqual([]);
    expect(Object.keys(store.passes).sort()).toEqual(Object.keys(RECORD.networks).sort());
    for (const t of Object.values(store.passes)) expect(t).toBe(NOW().toISOString());
    // A network that didn't pass, with no record yet: no line (not "expired").
    const none = passStore();
    expect(limitLines((await main(sonicDown(), none)).lines)).toEqual([]);
    expect(none.passes.sonic).toBeUndefined();
  });

  it('more than 2 days since Sonic’s last full pass and no full check now: the switch-off line, the exit code unchanged (2)', async () => {
    const store = passStore({ sonic: at(2 * DAY + 1), base: at(3 * DAY) });
    const { code, lines } = await main(sonicDown(), store);
    expect(code).toBe(2);
    expect(OUTAGE_LIMIT_MS).toBe(2 * DAY);
    expect(limitLines(lines)).toEqual([
      `SWITCH OFF NOW: Sonic has had no full check for more than 2 days (the last full pass was ${at(2 * DAY + 1)}): switch the reviewed calls off now: set \`approvalWindow.reviewedPrograms\` to \`false\` in every env's manifest and deploy the pages (docs/operations.md "Sodax upgrade watch", "The 2-day limit"); on again only after a full check passes`,
    ]);
    // The last line stays the check's own.
    expect(lines.at(-1)).toMatch(/^UNAVAILABLE: /u);
    // Base passed now: recorded, no line for it; Sonic keeps its old time.
    expect(store.passes.base).toBe(NOW().toISOString());
    expect(store.passes.sonic).toBe(at(2 * DAY + 1));
  });

  it('exactly 2 days: no line yet', async () => {
    expect(limitLines((await main(sonicDown(), passStore({ sonic: at(2 * DAY) }))).lines)).toEqual([]);
  });

  it('a partial pass on a network (a program differs, or one is unread) is never recorded as a full pass', async () => {
    const before = at(DAY);
    const differs = passStore({ sonic: before });
    await main(
      world((h) => {
        for (const x of [SONIC_A, SONIC_B]) h[x]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word('0x5555555555555555555555555555555555555555'));
      }),
      differs,
    );
    expect(differs.passes.sonic).toBe(before);
    expect(differs.passes.base).toBe(NOW().toISOString());
    const unread = passStore({ sonic: before });
    await main(world((h) => (h[SONIC_B]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? timeOut() : undefined))), unread);
    expect(unread.passes.sonic).toBe(before);
    // A failure the run can't place on a network (the record lacks one of Sodax's networks): no network is recorded.
    const { optimism: _o, ...networks } = RECORD.networks;
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...RECORD, networks, programs: RECORD.programs.filter((p) => p.network !== 'optimism') } });
    expect(r.failures).toContain(`reviewed-programs: the record has no network for Sodax's Optimism ("optimism")`);
    expect(r.at.base).toBeDefined();
    expect(r.passed).toEqual([]);
    expect((await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...RECORD, programs: [] } })).passed).toEqual([]);
  });

  it('a record that can’t be read: a NOTE, nothing written, the check as before', async () => {
    const st = { read: () => { throw new Error('bad'); }, write: vi.fn() };
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world().fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, record: RECORD, lastPass: st });
    expect(code).toBe(0);
    expect(lines.some((l) => l.startsWith("NOTE the record of each network's last full check can't be read (bad)"))).toBe(true);
    expect(st.write).not.toHaveBeenCalled();
  });

  it('a recorded time that isn’t a time, or is later than now: read as no record, with a NOTE saying so', async () => {
    const future = new Date(NOW().getTime() + DAY).toISOString();
    for (const [bad, why] of [['2026-13-45T00:00:00.000Z', "isn't a time"], [future, 'is later than now']] as const) {
      const store = passStore({ sonic: bad });
      const { code, lines } = await main(sonicDown(), store);
      expect(code).toBe(2);
      expect(limitLines(lines)).toEqual([]);
      expect(lines).toContain(`NOTE the last full pass recorded for Sonic ${why}: read as no record, so Sonic gets no 2-day line this run; fix or delete ${LAST_PASS_FILE}`);
      expect(lines.some((l) => l.includes(bad))).toBe(false);
      expect(lines.at(-1)).toMatch(/^UNAVAILABLE: /u);
      // Left as it is (Sonic didn't pass); a full pass replaces it.
      expect(store.passes.sonic).toBe(bad);
      const fixed = passStore({ sonic: bad });
      const ok = await main(world(), fixed);
      expect(ok.lines.some((l) => l.startsWith('NOTE the last full pass'))).toBe(false);
      expect(fixed.passes.sonic).toBe(NOW().toISOString());
    }
  });

  it('a record that can’t be written: a NOTE; the FAIL lines, the last line and the exit code as before', async () => {
    const st = { read: () => ({}), write: () => { throw new Error('EACCES: permission denied'); } };
    const upgraded = () => world((h) => {
      for (const x of [SONIC_A, SONIC_B]) {
        h[x]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word('0x5555555555555555555555555555555555555555'));
        h[x]!.evm!.code.set('0x5555555555555555555555555555555555555555', '0x6080604055');
      }
    });
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: upgraded().fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, record: RECORD, lastPass: st });
    expect(code).toBe(1);
    expect(lines.some((l) => l.startsWith('FAIL reviewed-programs sodax-intents: implementation is 0x5555'))).toBe(true);
    expect(lines.some((l) => l.startsWith("NOTE the record of each network's last full check can't be written (EACCES: permission denied): this run's full pass of Base, "))).toBe(true);
    expect(lines.at(-1)).toMatch(/^FAILED: /u);
    const okLines: string[] = [];
    expect(await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world().fetch, log: (l) => okLines.push(l), loadManifest: () => env, now: NOW, pause: instant, record: RECORD, lastPass: st })).toBe(0);
    expect(okLines.at(-1)).toMatch(/^OK: /u);
    // deploy-check: the failures still fail the group, the NOTE under it.
    const dc: string[] = [];
    const code2 = await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], {
      fetch: upgraded().fetch,
      loadManifest: () => env,
      log: (l) => dc.push(l),
      env: {},
      localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
      programRecord: RECORD,
      programPause: instant,
      programLastPass: st,
      now: NOW,
    });
    expect(code2).toBe(1);
    expect(dc.some((l) => l.startsWith('FAIL: reviewed-programs sodax-intents: implementation is 0x5555'))).toBe(true);
    expect(dc.some((l) => l.startsWith("  reviewed-programs  NOTE the record of each network's last full check can't be written"))).toBe(true);
  });

  it('the file store: none yet reads empty; written and read back; malformed throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wpd-limit-'));
    try {
      const store = fileLastPassStore(join(dir, 'sub', 'last.json'));
      expect(store.read()).toEqual({});
      store.write({ sonic: NOW().toISOString() });
      expect(store.read()).toEqual({ sonic: NOW().toISOString() });
      writeFileSync(join(dir, 'bad.json'), JSON.stringify({ sonic: 'yesterday' }));
      expect(() => fileLastPassStore(join(dir, 'bad.json')).read()).toThrow(/not a map/u);
      // Not JSON: the parser's own text (which can quote the file) isn't passed on.
      writeFileSync(join(dir, 'garbled.json'), '{"sonic": secret-looking text');
      expect(() => fileLastPassStore(join(dir, 'garbled.json')).read()).toThrow(/^not valid JSON$/u);
      const lines = outageLimit({ lines: [], failures: [], at: {}, affects: [], trustedNotes: [], trustedAffects: [], notices: [], verdict: 'ok', down: [], passed: ['sonic'] }, RECORD, fileLastPassStore(join(dir, 'garbled.json')), NOW());
      expect(lines).toEqual([`NOTE the record of each network's last full check can't be read (not valid JSON): the 2-day limit isn't told this run; fix or delete ${LAST_PASS_FILE}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8')).toMatch(/^\.watch\/$/mu);
  });

  it('deploy-check prints the same line under its group', async () => {
    const lines: string[] = [];
    await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], {
      fetch: sonicDown().fetch,
      loadManifest: () => env,
      log: (l) => lines.push(l),
      env: {},
      localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
      programRecord: RECORD,
      programPause: instant,
      programLastPass: passStore({ sonic: at(3 * DAY) }),
      now: NOW,
    });
    expect(lines.some((l) => l.startsWith('  reviewed-programs  SWITCH OFF NOW: Sonic has had no full check for more than 2 days'))).toBe(true);
  });

  it('outageLimit on its own: a network with no programs is never named', () => {
    const r = { lines: [], failures: ['x'], at: {}, affects: [], trustedNotes: [], trustedAffects: [], notices: [], verdict: 'failed' as const, down: [], passed: [] };
    const rec = { ...RECORD, programs: RECORD.programs.filter((p) => p.network !== 'sonic') };
    expect(outageLimit(r, rec, passStore({ sonic: at(5 * DAY) }), NOW())).toEqual([]);
  });
});


// The hub manager on Sonic (added 2026-12-21): the contract the Solana and Sui rate limits take their admin messages
// from. Its code, owner and pending owner are watched; its owner is one plain key (`hubAdmin`), a known risk accepted by
// the Tech Lead, so it is the one proxy the ownership rule lets a key own, and only it, only that key.
describe('the hub manager on Sonic: watched like any proxy, its plain-key owner a narrow exception', () => {
  const HM = proxies.find((p) => p.id === 'sodax-hub-manager')!;
  const SONIC = [SONIC_A, SONIC_B];
  const OTHER = '0x9999999999999999999999999999999999999999';
  const NEW_IMPL = '0x1212121212121212121212121212121212121212';
  const main = async (w: ReturnType<typeof world>) => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: w.fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: RECORD });
    return { code, lines };
  };
  /** The check on `tweak`'s world: its result, and the CLI's exit code on a fresh copy of that world. */
  const run = async (tweak: (h: Record<string, HostStub>) => void) => ({ r: await check(world(tweak)), ...(await main(world(tweak))) });
  const setSlot = (h: Record<string, HostStub>, hosts: string[], slot: string, value: string) => {
    for (const x of hosts) h[x]!.evm!.storage.get(HM.proxy)!.set(slotKey(slot), value);
  };
  const withPrograms = (f: (p: (typeof RECORD.programs)[number]) => (typeof RECORD.programs)[number] | null): ReviewedProgramRecord => ({ ...RECORD, programs: RECORD.programs.flatMap((p) => f(p) ?? []) });
  const hubManagerAs = (change: Partial<EvmProxyRecord>) => withPrograms((p) => (p.id === HM.id && p.kind === 'evm-proxy' ? { ...p, ...change } : p));

  it('is recorded as read on 2026-12-21: the proxy, its implementation and code, the plain-key owner, no pending owner', () => {
    const real = REVIEWED_PROGRAM_RECORD.programs.find((p): p is EvmProxyRecord => p.id === 'sodax-hub-manager')!;
    expect(real).toEqual({
      kind: 'evm-proxy',
      id: 'sodax-hub-manager',
      name: 'Sodax hub manager',
      network: 'sonic',
      proxy: '0x84173cb4dc74686fd15054edc7ade9bd3b66cb77',
      proxyCodeHash: '0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2',
      implementation: '0xd7021edbc7e6a0cbb343eb0806cc624f492e07b6',
      implementationCodeHash: '0xa5b892cefb6de80563cf053269e9f82db45f58093127d20e1d1d3c8e1bc568a3',
      owner: '0x6be3a4afbd5983604385bcba71aaa3645918e2e2',
      pendingOwner: ZERO_ADDRESS,
      eip1967Admin: ZERO_ADDRESS,
      eip1967Beacon: ZERO_ADDRESS,
      trusted: 'sodax',
    });
    expect(PLAIN_KEY_OWNER).toEqual({ id: 'sodax-hub-manager', network: 'sonic', proxy: HUB_MANAGER, owner: HUB_ADMIN });
    // The pending owner's slot, derived again: ERC-7201's formula on OpenZeppelin v5's Ownable2Step namespace.
    const erc7201 = (ns: string) => {
      const inner = BigInt(`0x${bytesToHex(keccak_256(new TextEncoder().encode(ns)))}`) - 1n;
      return `0x${(BigInt(`0x${bytesToHex(keccak_256(hexToBytes(inner.toString(16).padStart(64, '0'))))}`) & ~0xffn).toString(16).padStart(64, '0')}`;
    };
    expect(erc7201('openzeppelin.storage.Ownable2Step')).toBe(OZ_OWNABLE2STEP_SLOT);
    expect(erc7201('openzeppelin.storage.Ownable')).toBe(OZ_OWNABLE_SLOT);
    // Every entry names it: each delivers on Sui, whose rate limits it can change.
    for (const e of REVIEWED_PROGRAMS) expect(e.code, e.id).toContain('sodax-hub-manager');
  });

  it('unchanged passes; both providers read it, the pending owner only for it', async () => {
    const w = world();
    const r = await check(w);
    expect(r.failures).toEqual([]);
    for (const h of SONIC) expect(r.lines.some((l) => l.includes(`Sodax hub manager ${HM.proxy} on Sonic via ${h} `) && l.includes(`implementation ${HM.implementation}`) && l.includes(`owner ${HUB_ADMIN}, pending owner none,`)), h).toBe(true);
    const pendingReads = w.seen.filter((x) => x.method === 'eth_getStorageAt' && BigInt((x.params as string[])[1]!) === BigInt(OZ_OWNABLE2STEP_SLOT));
    // The proxy reads it for the hub manager only; the wallet router's pending owner is its own storage record's word.
    const routerSettings = stored.find((p): p is EvmStorageRecord => p.id === 'sodax-sonic-wallet-router-settings' && p.kind === 'evm-storage')!;
    const pendingOf = pendingReads.map((x) => (x.params as string[])[0]!.toLowerCase());
    expect(pendingOf.filter((a) => a !== routerSettings.contract)).toEqual([HM.proxy, HM.proxy]);
    expect(pendingOf.filter((a) => a === routerSettings.contract)).toHaveLength(SONIC.length);
    // Another proxy's line has no pending owner.
    expect(r.lines.some((l) => l.includes(`${INTENTS.name} ${INTENTS.proxy}`) && l.includes('pending owner'))).toBe(false);
  });

  it('an upgrade (another implementation): exit 1, naming it and every entry', async () => {
    const { r, code, lines } = await run((h) => {
      setSlot(h, SONIC, EIP1967_IMPLEMENTATION_SLOT, word(NEW_IMPL));
      for (const x of SONIC) h[x]!.evm!.code.set(NEW_IMPL, '0x60806040feedface');
    });
    expect(r.failures).toContain(`reviewed-programs sodax-hub-manager: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${HM.implementation}`);
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs sodax-hub-manager: implementationCodeHash is `))).toBe(true);
    expect(r.failures.every((f) => f.startsWith('reviewed-programs sodax-hub-manager: '))).toBe(true);
    expect(r.affects).toEqual([`sodax-hub-manager differs or wasn’t read: it carries ${[...ALL_IDS, SONIC_BRIDGE].join(', ')}`]);
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: .*switch the reviewed calls off/u);
  });

  it('other code at the same implementation, or other proxy code: exit 1', async () => {
    const impl = await run((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(HM.implementation, '0x6080600011');
    });
    expect(impl.r.failures.some((f) => f.startsWith(`reviewed-programs sodax-hub-manager: implementationCodeHash is 0x`) && f.endsWith(`the record says ${HM.implementationCodeHash}`))).toBe(true);
    expect(impl.code).toBe(1);
    const proxy = await run((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(HM.proxy, '0x6080600022');
    });
    expect(proxy.r.failures.some((f) => f.startsWith(`reviewed-programs sodax-hub-manager: proxyCodeHash is 0x`))).toBe(true);
    expect(proxy.code).toBe(1);
  });

  it('a new owner, or a pending owner set (a takeover started): exit 1', async () => {
    const owner = await run((h) => setSlot(h, SONIC, OZ_OWNABLE_SLOT, word(OTHER)));
    expect(owner.r.failures).toContain(`reviewed-programs sodax-hub-manager: owner is ${OTHER} on ${SONIC_A}, the record says ${HUB_ADMIN}`);
    expect(owner.code).toBe(1);
    const pending = await run((h) => setSlot(h, SONIC, OZ_OWNABLE2STEP_SLOT, word(OTHER)));
    expect(pending.r.failures).toEqual([
      `reviewed-programs sodax-hub-manager: pendingOwner is ${OTHER} on ${SONIC_A}, the record says none`,
      `reviewed-programs sodax-hub-manager: pendingOwner is ${OTHER} on ${SONIC_B}, the record says none`,
    ]);
    expect(pending.code).toBe(1);
    // The owner handing over to itself still sets the slot: a change too.
    expect((await run((h) => setSlot(h, SONIC, OZ_OWNABLE2STEP_SLOT, word(HUB_ADMIN)))).code).toBe(1);
  });

  it('a provider lying (one shows another owner or pending owner, one the record): exit 1, the two disagree', async () => {
    for (const slot of [OZ_OWNABLE_SLOT, OZ_OWNABLE2STEP_SLOT, EIP1967_IMPLEMENTATION_SLOT]) {
      const { r, code } = await run((h) => {
        setSlot(h, [SONIC_B], slot, word(OTHER));
        h[SONIC_B]!.evm!.code.set(OTHER, '0x6080600033');
      });
      expect(r.failures.some((f) => f.startsWith('reviewed-programs sodax-hub-manager: the two providers disagree (')), slot).toBe(true);
      expect(code, slot).toBe(1);
    }
  });

  it('a provider down for its reads: exit 2 when nothing differs, exit 1 when the other shows a change', async () => {
    const downOnHm = (h: Record<string, HostStub>) => {
      h[SONIC_A]!.raw = (m, p) => (m !== 'eth_chainId' && m !== 'eth_getBlockByNumber' && Array.isArray(p) && String(p[0]).toLowerCase() === HM.proxy ? timeOut() : undefined);
    };
    const down = await run(downOnHm);
    expect(down.code).toBe(2);
    expect(down.r.verdict).toBe('unavailable');
    expect(down.lines.at(-1)).toMatch(new RegExp(`^UNAVAILABLE: the check couldn’t run: no answer from ${SONIC_A.replace(/\./gu, '\\.')} \\(Sonic\\)`, 'u'));
    expect(down.lines.join('\n')).not.toMatch(/switch the reviewed calls off/u);
    const downAndChanged = await run((h) => {
      downOnHm(h);
      setSlot(h, [SONIC_B], OZ_OWNABLE_SLOT, word(OTHER));
    });
    expect(downAndChanged.r.failures).toContain(`reviewed-programs sodax-hub-manager: owner is ${OTHER} on ${SONIC_B}, the record says ${HUB_ADMIN}`);
    expect(downAndChanged.code).toBe(1);
    // Down with a pending owner set on the other: exit 1 too.
    expect((await run((h) => {
      downOnHm(h);
      setSlot(h, [SONIC_B], OZ_OWNABLE2STEP_SLOT, word(OTHER));
    })).code).toBe(1);
  });

  it('the plain-key exception: only this record, only this owner, only with no pending owner recorded', () => {
    expect(recordNetworkProblems(RECORD)).toEqual([]);
    const notOwned = (id: string, owner: string, network = 'sonic') => `reviewed-programs ${id}: its owner ${owner} is no Safe or proxy recorded on ${JSON.stringify(network)}`;
    // Another proxy owned by the same key, even with a pending owner of none recorded.
    expect(recordNetworkProblems(withPrograms((p) => (p.id === INTENTS.id && p.kind === 'evm-proxy' ? { ...p, owner: HUB_ADMIN, pendingOwner: ZERO_ADDRESS } : p)))).toEqual([notOwned(INTENTS.id, HUB_ADMIN)]);
    // A copy of the hub manager's record under another id.
    const copy = { ...HM, id: 'sodax-hub-manager-copy' };
    expect(recordNetworkProblems({ ...RECORD, programs: [...RECORD.programs, copy] })).toContain(notOwned(copy.id, HUB_ADMIN));
    // The hub manager owned by another key; with no pending owner recorded; with one; at another address; elsewhere.
    expect(recordNetworkProblems(hubManagerAs({ owner: OTHER }))).toContain(notOwned(HM.id, OTHER));
    expect(recordNetworkProblems(hubManagerAs({ pendingOwner: undefined }))).toEqual([notOwned(HM.id, HUB_ADMIN)]);
    expect(recordNetworkProblems(hubManagerAs({ pendingOwner: OTHER }))).toEqual([notOwned(HM.id, HUB_ADMIN)]);
    expect(recordNetworkProblems(hubManagerAs({ proxy: OTHER }))).toContain(notOwned(HM.id, HUB_ADMIN));
    expect(recordNetworkProblems(hubManagerAs({ network: 'base' }))).toContain(notOwned(HM.id, HUB_ADMIN, 'base'));
    // Upper case is the same address: still the exception.
    expect(recordNetworkProblems(hubManagerAs({ owner: HUB_ADMIN.toUpperCase().replace('0X', '0x'), proxy: HM.proxy.toUpperCase().replace('0X', '0x') }))).toEqual([]);
  });

  it('the plain-key exception reaches no other record: every other proxy, owned by hubAdmin, fails', () => {
    const others = RECORD.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy' && p.id !== HM.id);
    expect(others.length).toBeGreaterThan(20);
    for (const o of others) {
      const as = (change: Partial<EvmProxyRecord>) => recordNetworkProblems(withPrograms((p) => (p.id === o.id && p.kind === 'evm-proxy' ? { ...p, ...change } : p)));
      const want = `reviewed-programs ${o.id}: its owner ${HUB_ADMIN} is no Safe or proxy recorded on ${JSON.stringify(o.network)}`;
      // With every condition but the id met where it can be (Sonic proxies at their own address).
      expect(as({ owner: HUB_ADMIN, pendingOwner: ZERO_ADDRESS }), o.id).toContain(want);
      expect(as({ owner: HUB_ADMIN }), o.id).toContain(want);
    }
  });

  it('the Solana and Sui rate limits’ hubManager and hubAdmin are tied to the record, offline', () => {
    const SOL = RECORD.programs.find((p): p is SolanaAccountRecord => p.id === 'sodax-solana-rate-limit-state')!;
    const SUI = RECORD.programs.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limits-state')!;
    expect([SOL.fields.hubManager, SOL.fields.hubAdmin]).toEqual([HUB_MANAGER, HUB_ADMIN]);
    const b64 = (a: string) => Buffer.from(a.slice(2), 'hex').toString('base64');
    expect([SUI.fields.hub_manager, SUI.fields.hub_admin]).toEqual([b64(HUB_MANAGER), b64(HUB_ADMIN)]);
    const solAs = (f: Record<string, string>) => withPrograms((p) => (p.id === SOL.id && p.kind === 'solana-account' ? { ...p, fields: { ...p.fields, ...f } } : p));
    const suiAs = (f: Record<string, unknown>) => withPrograms((p) => (p.id === SUI.id && p.kind === 'sui-object' ? { ...p, fields: { ...p.fields, ...f } } : p));
    const not = (id: string, k: string, v: string, what: string, want: string) => `reviewed-programs ${id}: ${k} is ${v}, not the ${what} ${want} the record watches on Sonic (sodax-hub-manager)`;
    expect(recordNetworkProblems(solAs({ hubManager: OTHER }))).toEqual([not(SOL.id, 'hubManager', OTHER, 'hub manager', HUB_MANAGER)]);
    expect(recordNetworkProblems(solAs({ hubAdmin: OTHER }))).toEqual([not(SOL.id, 'hubAdmin', OTHER, "hub manager's owner", HUB_ADMIN)]);
    expect(recordNetworkProblems(suiAs({ hub_manager: b64(OTHER) }))).toEqual([not(SUI.id, 'hub_manager', OTHER, 'hub manager', HUB_MANAGER)]);
    expect(recordNetworkProblems(suiAs({ hub_admin: b64(OTHER) }))).toEqual([not(SUI.id, 'hub_admin', OTHER, "hub manager's owner", HUB_ADMIN)]);
    expect(recordNetworkProblems(suiAs({ hub_admin: 'not base64' }))).toEqual([not(SUI.id, 'hub_admin', '"not base64" (not 20 bytes in base64)', "hub manager's owner", HUB_ADMIN)]);
    // The hub manager's record moved to another key: its owner fails, and both rate limits' hubAdmin no longer match.
    const moved = recordNetworkProblems(hubManagerAs({ owner: OTHER }));
    expect(moved).toContain(not(SOL.id, 'hubAdmin', HUB_ADMIN, "hub manager's owner", OTHER));
    expect(moved).toContain(not(SUI.id, 'hub_admin', HUB_ADMIN, "hub manager's owner", OTHER));
    // No hub manager recorded: both states name one the watch doesn't follow (and its slot 0's record sits on nothing).
    expect(recordNetworkProblems(withPrograms((p) => (p.id === HM.id ? null : p))).sort()).toEqual([
      `reviewed-programs sodax-hub-manager-settings: ${HUB_MANAGER} is no recorded proxy on "sonic"`,
      `reviewed-programs ${SUI.id}: it names the hub manager ${HUB_MANAGER}, but the record watches no hub manager on Sonic (an evm-proxy sodax-hub-manager)`,
      `reviewed-programs ${SOL.id}: it names the hub manager ${HUB_MANAGER}, but the record watches no hub manager on Sonic (an evm-proxy sodax-hub-manager)`,
    ].sort());
  });

  it('its slot 0, pinned raw: unchanged passes; a re-point fails (exit 1); a provider down is exit 2', async () => {
    const SLOT0 = stored.find((p) => p.id === 'sodax-hub-manager-settings')!;
    expect(SLOT0).toMatchObject({ network: 'sonic', contract: HUB_MANAGER, words: [{ label: 'hub manager slot 0 (message layer)', slot: '0x0', value: word('0x4555ac13d7338d9e671584c1d118c06b2a3c88ed') }] });
    // The same message layer the hub asset manager's settings name.
    expect(SLOT0.words[0]!.value).toBe(HAM_SETTINGS.words.find((w) => w.label === 'connection')!.value);
    for (const e of REVIEWED_PROGRAMS) expect(e.code, e.id).toContain('sodax-hub-manager-settings');
    const ok = await check(world());
    expect(ok.failures).toEqual([]);
    for (const h of SONIC) expect(ok.lines.some((l) => l.includes(`Sodax hub manager slot 0 ${HUB_MANAGER} on Sonic via ${h} `)), h).toBe(true);
    const repointed = await run((h) => setSlot(h, SONIC, '0x0', word(OTHER)));
    expect(repointed.r.failures).toContain(`reviewed-programs sodax-hub-manager-settings: hub manager slot 0 (message layer) is ${word(OTHER)} on ${SONIC_A}, the record says ${SLOT0.words[0]!.value}`);
    expect(repointed.r.affects).toEqual([`sodax-hub-manager-settings differs or wasn’t read: it carries ${[...ALL_IDS, SONIC_BRIDGE].join(', ')}`]);
    expect(repointed.code).toBe(1);
    // One provider re-pointed, the other not: they disagree, exit 1.
    const split = await run((h) => setSlot(h, [SONIC_B], '0x0', word(OTHER)));
    expect(split.r.failures.some((f) => f.startsWith('reviewed-programs sodax-hub-manager-settings: the two providers disagree ('))).toBe(true);
    expect(split.code).toBe(1);
    // A provider down for slot 0 only: exit 2; with a re-point on the other: exit 1.
    const downOnSlot0 = (h: Record<string, HostStub>) => {
      h[SONIC_A]!.raw = (m, p) => (m === 'eth_getStorageAt' && Array.isArray(p) && String(p[0]).toLowerCase() === HUB_MANAGER && BigInt(String(p[1])) === 0n ? timeOut() : undefined);
    };
    const down = await run(downOnSlot0);
    expect(down.code).toBe(2);
    expect(down.r.verdict).toBe('unavailable');
    expect(down.r.failures).toContain(`reviewed-programs sodax-hub-manager-settings: ${SONIC_A} eth_getStorageAt: timed out`);
    expect(down.lines.some((l) => l.startsWith('  affected: sodax-hub-manager-settings wasn’t checked: a provider didn’t answer: '))).toBe(true);
    expect((await run((h) => {
      downOnSlot0(h);
      setSlot(h, [SONIC_B], '0x0', word(OTHER));
    })).code).toBe(1);
  });

  it('its slot 0’s record rules: recorded, on the hub manager, one word at 0x0, the hub’s message layer', () => {
    const SLOT0 = stored.find((p) => p.id === 'sodax-hub-manager-settings')!;
    const slot0As = (change: Partial<EvmStorageRecord>) => withPrograms((p) => (p.id === SLOT0.id && p.kind === 'evm-storage' ? { ...p, ...change } : p));
    const w = SLOT0.words[0]!;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === SLOT0.id ? null : p)))).toEqual([`reviewed-programs sodax-hub-manager: its slot 0 (the message layer it sends through) isn't recorded (an evm-storage sodax-hub-manager-settings)`]);
    expect(recordNetworkProblems(slot0As({ words: [{ ...w, value: word(OTHER) }] }))).toEqual([`reviewed-programs sodax-hub-manager-settings: slot 0 is recorded as ${word(OTHER)}, not the message layer the hub asset manager's settings name (${w.value})`]);
    expect(recordNetworkProblems(slot0As({ words: [{ ...w, slot: '0x1' }] }))).toEqual([`reviewed-programs sodax-hub-manager-settings: it must hold one word, "hub manager slot 0 (message layer)" at slot 0x0`]);
    expect(recordNetworkProblems(slot0As({ words: [w, { label: 'slot 1', slot: '0x1', value: ZERO_WORD }] }))).toEqual([`reviewed-programs sodax-hub-manager-settings: it must hold one word, "hub manager slot 0 (message layer)" at slot 0x0`]);
    expect(recordNetworkProblems(slot0As({ contract: INTENTS.proxy }))).toEqual([`reviewed-programs sodax-hub-manager-settings: it isn't on the hub manager ${HUB_MANAGER} on Sonic`]);
    // Labelled `connection`, it would be taken for the hub asset manager's settings: its own label is required.
    expect(recordNetworkProblems(slot0As({ words: [{ ...w, label: 'connection' }] }))).toContain(`reviewed-programs sodax-hub-manager-settings: it must hold one word, "hub manager slot 0 (message layer)" at slot 0x0`);
  });

  it('an owning proxy must be a Safe’s itself: a proxy recorded as owned by the hub manager fails', () => {
    const a = HUB_ASSETS[0]!;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === a.id && p.kind === 'evm-proxy' ? { ...p, owner: HUB_MANAGER } : p)))).toEqual([
      `reviewed-programs ${a.id}: its owner ${HUB_MANAGER} is the recorded proxy sodax-hub-manager, whose own owner ${HUB_ADMIN} is no Safe recorded on "sonic"`,
    ]);
    // Today's owning proxy, the hub asset manager, is the Safe's: every hub asset passes (the real record has no problem).
    expect(recordNetworkProblems(RECORD)).toEqual([]);
  });

  it('Sui’s tie follows the Config’s rate_limit_state_id, not the object’s type', () => {
    const SUI = RECORD.programs.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limits-state')!;
    const renamed = (f: Record<string, unknown>) => withPrograms((p) => (p.id === SUI.id && p.kind === 'sui-object' ? { ...p, type: '0x1::other::Thing', fields: { ...p.fields, ...f } } : p));
    const b64 = (x: string) => Buffer.from(x.slice(2), 'hex').toString('base64');
    expect(recordNetworkProblems(renamed({ hub_manager: b64(OTHER) }))).toContain(`reviewed-programs ${SUI.id}: hub_manager is ${OTHER}, not the hub manager ${HUB_MANAGER} the record watches on Sonic (sodax-hub-manager)`);
    expect(recordNetworkProblems(renamed({ hub_admin: b64(OTHER) }))).toContain(`reviewed-programs ${SUI.id}: hub_admin is ${OTHER}, not the hub manager's owner ${HUB_ADMIN} the record watches on Sonic (sodax-hub-manager)`);
    // Another object of the rate limits' type that the Config doesn't name isn't tied (nothing reads it).
    const stray = { ...SUI, id: 'stray-rate-limits', object: `0x${'ab'.repeat(32)}`, fields: { ...SUI.fields, hub_manager: b64(OTHER) } };
    expect(recordNetworkProblems({ ...RECORD, programs: [...RECORD.programs, stray] }).some((p) => p.includes('stray-rate-limits: hub_manager'))).toBe(false);
  });

  it('Solana’s tie follows the config’s rateLimitConfig, not the account’s layout', () => {
    const SOL = RECORD.programs.find((p): p is SolanaAccountRecord => p.id === 'sodax-solana-rate-limit-state')!;
    const CONFIG = RECORD.programs.find((p): p is SolanaAccountRecord => p.id === 'sodax-solana-asset-manager-config')!;
    expect(CONFIG.fields.rateLimitConfig).toBe(SOL.address);
    // The state relabelled with another layout is still tied (its own rules fail on the layout too).
    const relaid = (f: Record<string, unknown>) => hubManagerTieProblems(withPrograms((p) => (p.id === SOL.id && p.kind === 'solana-account' ? ({ ...p, layout: 'anchor-idl', fields: { ...p.fields, ...f } } as SolanaAccountRecord) : p)));
    expect(relaid({})).toEqual([]);
    expect(relaid({ hubManager: OTHER })).toEqual([`reviewed-programs ${SOL.id}: hubManager is ${OTHER}, not the hub manager ${HUB_MANAGER} the record watches on Sonic (sodax-hub-manager)`]);
    expect(relaid({ hubAdmin: OTHER })).toEqual([`reviewed-programs ${SOL.id}: hubAdmin is ${OTHER}, not the hub manager's owner ${HUB_ADMIN} the record watches on Sonic (sodax-hub-manager)`]);
    // Another account of the state's layout that the config doesn't name isn't tied (nothing reads it), but fails as
    // a state no config names.
    const stray = { ...SOL, id: 'stray-rate-limit-state', address: '11111111111111111111111111111111', fields: { ...SOL.fields, hubManager: OTHER } };
    expect(hubManagerTieProblems({ ...RECORD, programs: [...RECORD.programs, stray] })).toEqual([`reviewed-programs stray-rate-limit-state: it is recorded as a rate-limit state, but the asset manager config names ${SOL.address}`]);
  });

  it('the tie points at the hub manager’s record by id: a proxy under another id, or settings on another contract, aren’t used', () => {
    expect(hubManagerTieProblems(RECORD)).toEqual([]);
    const HMR = RECORD.programs.find((p): p is EvmProxyRecord => p.id === HM.id && p.kind === 'evm-proxy')!;
    // A decoy first in the list, at another address with another owner: the tie still uses sodax-hub-manager.
    const decoy: EvmProxyRecord = { ...HMR, id: 'decoy-hub-manager', proxy: OTHER, owner: OTHER };
    expect(hubManagerTieProblems({ ...RECORD, programs: [decoy, ...RECORD.programs] })).toEqual([]);
    // The hub manager's record renamed: no hub manager is watched, whatever sits at its address.
    const renamed = hubManagerTieProblems(withPrograms((p) => (p.id === HM.id && p.kind === 'evm-proxy' ? { ...p, id: 'not-the-hub-manager' } : p)));
    expect(renamed).toContain(`reviewed-programs sodax-solana-rate-limit-state: it names the hub manager ${HUB_MANAGER}, but the record watches no hub manager on Sonic (an evm-proxy sodax-hub-manager)`);
    expect(renamed).toContain(`reviewed-programs sodax-sui-rate-limits-state: it names the hub manager ${HUB_MANAGER}, but the record watches no hub manager on Sonic (an evm-proxy sodax-hub-manager)`);
    // Slot 0 is held to the hub asset manager settings' connection, found by that record's id: a storage record with a
    // `connection` word on another contract, listed first, changes nothing.
    const HAM = stored.find((p) => p.id === 'sodax-hub-asset-manager-settings')!;
    const other: EvmStorageRecord = { ...HAM, id: 'other-settings', contract: INTENTS.proxy, words: [{ ...HAM.words.find((w) => w.label === 'connection')!, value: word(OTHER) }] };
    expect(hubManagerTieProblems({ ...RECORD, programs: [other, ...RECORD.programs] })).toEqual([]);
    // And the hub asset manager settings' own connection moved: slot 0 no longer matches it.
    const moved = hubManagerTieProblems(withPrograms((p) => (p.id === HAM.id && p.kind === 'evm-storage' ? { ...p, words: p.words.map((w) => (w.label === 'connection' ? { ...w, value: word(OTHER) } : w)) } : p)));
    expect(moved).toEqual([`reviewed-programs sodax-hub-manager-settings: slot 0 is recorded as ${HAM.words.find((w) => w.label === 'connection')!.value}, not the message layer the hub asset manager's settings name (${word(OTHER)})`]);
  });

  it('the hub asset manager settings are found by id everywhere: renamed, they are missing; a decoy listed last changes nothing', () => {
    const HAM = stored.find((p) => p.id === 'sodax-hub-asset-manager-settings')!;
    // Renamed: slot 0 isn't held to anything, which fails (it is never skipped), as do the settings rule and both configs.
    const renamed = recordNetworkProblems(withPrograms((p) => (p.id === HAM.id ? { ...p, id: 'renamed-settings' } : p)));
    expect(renamed).toContain('reviewed-programs sodax-hub-manager-settings: no hub asset manager settings (sodax-hub-asset-manager-settings) with a connection word are recorded to hold slot 0 to');
    expect(renamed).toContain('reviewed-programs: the record watches no hub asset manager settings on Sonic (a storage record sodax-hub-asset-manager-settings with a "connection" word)');
    expect(renamed.some((l) => l.startsWith('reviewed-programs sodax-sui-asset-manager-config: hub_asset_manager '))).toBe(true);
    expect(renamed.some((l) => l.startsWith('reviewed-programs sodax-solana-asset-manager-config: hubAssetManager '))).toBe(true);
    // A decoy with every word of the settings (validators' message layer, relay modes, spokes, assets) on another
    // contract, listed first or last: the real record still passes, and the decoy's values are never used.
    const decoy: EvmStorageRecord = { ...HAM, id: 'decoy-settings', contract: OTHER, words: HAM.words.map((w) => (w.label === 'connection' ? { ...w, value: word(OTHER) } : w)) };
    const decoyProblems = (r: ReviewedProgramRecord) => recordNetworkProblems(r).filter((l) => !l.startsWith('reviewed-programs decoy-settings: '));
    expect(decoyProblems({ ...RECORD, programs: [decoy, ...RECORD.programs] })).toEqual([]);
    expect(decoyProblems({ ...RECORD, programs: [...RECORD.programs, decoy] })).toEqual([]);
    // With the real settings renamed, the decoy listed last isn't taken for them.
    const onlyDecoy = recordNetworkProblems({ ...RECORD, programs: [...RECORD.programs.map((p) => (p.id === HAM.id ? { ...p, id: 'renamed-settings' } : p)), decoy] });
    expect(onlyDecoy).toContain('reviewed-programs: the record watches no hub asset manager settings on Sonic (a storage record sodax-hub-asset-manager-settings with a "connection" word)');
    // The Solana and Sui hub validators come from the real settings' message layer: the decoy's points nowhere recorded.
    expect(onlyDecoy.some((l) => l.includes('validator') && l.includes(OTHER))).toBe(false);
  });

  it('the hub asset manager settings on another contract: the Solana and Sui configs fail (their hub asset manager is the settings’ contract)', () => {
    const HAM = stored.find((p) => p.id === 'sodax-hub-asset-manager-settings')!;
    const moved = recordNetworkProblems(withPrograms((p) => (p.id === HAM.id && p.kind === 'evm-storage' ? { ...p, contract: INTENTS.proxy } : p)));
    const solRow = SODAX_NETWORKS.find((n) => n.kind === 'solana') as unknown as { hub: { assetManager: string } };
    expect(moved).toContain(`reviewed-programs sodax-solana-asset-manager-config: hubAssetManager ${HAM.contract} isn't the row's ${solRow.hub.assetManager} and the hub asset manager the record watches on Sonic`);
    expect(moved).toContain(`reviewed-programs sodax-sui-asset-manager-config: hub_asset_manager ${HAM.contract} isn't the hub asset manager the record watches on Sonic`);
  });

  it('each record once: a repeated id, or a second record of a kind at one address, fails', () => {
    const SLOT0 = stored.find((p) => p.id === 'sodax-hub-manager-settings')!;
    // A second sodax-hub-manager-settings, re-pointed: the copy is named, whatever its place.
    const second = { ...SLOT0, words: [{ ...SLOT0.words[0]!, value: word(OTHER) }] };
    for (const programs of [[...RECORD.programs, second], [second, ...RECORD.programs]]) {
      expect(recordNetworkProblems({ ...RECORD, programs })).toContain('reviewed-programs sodax-hub-manager-settings: the id is recorded more than once');
    }
    // A duplicate Solana asset-manager config listed first, under another id with another rate-limit state.
    const CONFIG = RECORD.programs.find((p): p is SolanaAccountRecord => p.id === 'sodax-solana-asset-manager-config')!;
    const dupConfig: SolanaAccountRecord = { ...CONFIG, id: 'decoy-config', fields: { ...CONFIG.fields, rateLimitConfig: '11111111111111111111111111111111' } };
    expect(recordNetworkProblems({ ...RECORD, programs: [dupConfig, ...RECORD.programs] })).toContain(`reviewed-programs sodax-solana-asset-manager-config: decoy-config is already a solana-account record of ${CONFIG.address} on "solana"`);
    // A second proxy record at the hub manager's address, upper case, under another id.
    const HMR = RECORD.programs.find((p): p is EvmProxyRecord => p.id === HM.id && p.kind === 'evm-proxy')!;
    const twin: EvmProxyRecord = { ...HMR, id: 'twin-hub-manager', proxy: HUB_MANAGER.toUpperCase().replace('0X', '0x'), owner: OTHER };
    expect(recordNetworkProblems({ ...RECORD, programs: [...RECORD.programs, twin] })).toContain(`reviewed-programs twin-hub-manager: sodax-hub-manager is already a evm-proxy record of ${twin.proxy} on "sonic"`);
    // A record of another kind at the same address is no duplicate: the hub manager's proxy and its slot 0 share one.
    expect(recordNetworkProblems(RECORD)).toEqual([]);
  });

  it('hubAdmin and hubSigners: no code at either, read live; code appearing (a contract or a delegation) is exit 1', async () => {
    const SIGNERS = '0x8fef11ba874bc63f39df816369bf72ac414eea89';
    expect(RECORD.programs.filter((p) => p.kind === 'evm-key')).toEqual([
      { kind: 'evm-key', id: 'sodax-hub-admin-key', name: 'Sodax hubAdmin (the hub manager’s owner)', network: 'sonic', address: HUB_ADMIN, code: 'none' },
      { kind: 'evm-key', id: 'sodax-hub-signers-key', name: 'Sodax hubSigners', network: 'sonic', address: SIGNERS, code: 'none' },
    ]);
    for (const e of REVIEWED_PROGRAMS) for (const id of ['sodax-hub-admin-key', 'sodax-hub-signers-key']) expect(e.code, e.id).toContain(id);
    const ok = await check(world());
    expect(ok.failures).toEqual([]);
    for (const h of SONIC) for (const a of [HUB_ADMIN, SIGNERS]) expect(ok.lines.some((l) => l.includes(` ${a} on Sonic via ${h} `) && l.endsWith('code none')), `${a} ${h}`).toBe(true);
    // An EIP-7702 delegation appearing at hubSigners on both providers: exit 1, naming every entry.
    const delegated = await run((h) => {
      for (const x of SONIC) h[x]!.evm!.code.set(SIGNERS, `0xef0100${'11'.repeat(20)}`);
    });
    expect(delegated.r.failures.some((f) => f.startsWith(`reviewed-programs sodax-hub-signers-key: code is 0x`) && f.endsWith(`on ${SONIC_A}, the record says none`))).toBe(true);
    expect(delegated.r.affects).toEqual([`sodax-hub-signers-key differs or wasn’t read: it carries ${[...ALL_IDS, SONIC_BRIDGE].join(', ')}`]);
    expect(delegated.code).toBe(1);
    // Code at hubAdmin on one provider only: they disagree, exit 1.
    const split = await run((h) => h[SONIC_B]!.evm!.code.set(HUB_ADMIN, '0x6001600055'));
    expect(split.r.failures.some((f) => f.startsWith('reviewed-programs sodax-hub-admin-key: the two providers disagree (code: none on '))).toBe(true);
    expect(split.code).toBe(1);
  });

  it('every plain key the hub names has an evm-key record; a key record is a lowercase address with no code', () => {
    const SIGNERS = '0x8fef11ba874bc63f39df816369bf72ac414eea89';
    const without = (id: string) => recordNetworkProblems(withPrograms((p) => (p.id === id ? null : p)));
    expect(without('sodax-hub-admin-key')).toEqual([`reviewed-programs sodax-hub-manager: its owner ${HUB_ADMIN} has no evm-key record on Sonic (no code at it, watched)`]);
    expect(without('sodax-hub-signers-key').sort()).toEqual([
      `reviewed-programs sodax-solana-rate-limit-state: its hubSigners ${SIGNERS} has no evm-key record on Sonic (no code at it, watched)`,
      `reviewed-programs sodax-sui-rate-limits-state: its hub_signers entry ${SIGNERS} has no evm-key record on Sonic (no code at it, watched)`,
    ]);
    // On another network, it doesn't count for Sonic.
    const onBase = recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-hub-admin-key' && p.kind === 'evm-key' ? { ...p, network: 'base' } : p)));
    expect(onBase).toContain(`reviewed-programs sodax-hub-manager: its owner ${HUB_ADMIN} has no evm-key record on Sonic (no code at it, watched)`);
    const shape = `reviewed-programs sodax-hub-admin-key: a plain key is recorded as a lowercase address on an EVM network, with code 'none'`;
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-hub-admin-key' && p.kind === 'evm-key' ? ({ ...p, code: '0xabc' } as unknown as typeof p) : p)))).toEqual([shape]);
    expect(recordNetworkProblems(withPrograms((p) => (p.id === 'sodax-hub-admin-key' && p.kind === 'evm-key' ? { ...p, network: 'stellar' } : p)))).toContain(shape);
  });

  it('a Sui rate_limits::Config no asset manager Config names fails', () => {
    const SUI = RECORD.programs.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limits-state')!;
    const stray = { ...SUI, id: 'stray-rate-limits', object: `0x${'ab'.repeat(32)}` };
    const CONFIG = RECORD.programs.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-asset-manager-config')!;
    expect(hubManagerTieProblems({ ...RECORD, programs: [...RECORD.programs, stray] })).toEqual([`reviewed-programs stray-rate-limits: it is recorded as the rate limits' Config, but the asset manager's Config names ${CONFIG.fields.rate_limit_state_id}`]);
  });

  it('a record problem in the tie fails the run (exit 1), even with a provider down', async () => {
    const SOL = RECORD.programs.find((p): p is SolanaAccountRecord => p.id === 'sodax-solana-rate-limit-state')!;
    const bad = { ...RECORD, programs: RECORD.programs.map((p) => (p.id === SOL.id && p.kind === 'solana-account' ? { ...p, fields: { ...p.fields, hubManager: OTHER } } : p)) };
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => (h[SONIC_A]!.down = true)).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: passStore(), record: bad });
    expect(code).toBe(1);
    expect(lines.some((l) => l.includes(`${SOL.id}: hubManager is ${OTHER}`))).toBe(true);
  });
});

describe("a trusted partner's record (Sodax's): what differs is a note, never a failure", () => {
  // The record as it really is: each program trusted exactly when the real record trusts it (every Sodax one).
  const TRUSTED: ReviewedProgramRecord = { ...RECORD, programs: RECORD.programs.map((p) => ({ ...p, ...(REVIEWED_PROGRAM_RECORD.programs.find((x) => x.id === p.id)?.trusted ? { trusted: 'sodax' as const } : {}) })) };
  const SONIC_HOSTS = EVM_HOSTS.sonic!;
  const SONIC_SAFE_ADDRESS = safes.find((p) => p.network === 'sonic')!.address;
  // A record of someone else on Sonic, with no `trusted` field: a stand-in for Circle's USDC, Tether's USDT or Permit2.
  const FOREIGN_IMPL = '0x7a11000000000000000000000000000000000001';
  const foreign = (id: string): EvmProxyRecord => ({
    kind: 'evm-proxy',
    id,
    name: `not Sodax's: ${id}`,
    network: 'sonic',
    proxy: '0x7a11000000000000000000000000000000000002',
    proxyCodeHash: codeHash(proxyCodeOf(PROXY_BUILDS[0]!), 'proxy'),
    implementation: FOREIGN_IMPL,
    implementationCodeHash: codeHash(implCode(FOREIGN_IMPL), 'impl'),
    owner: SONIC_SAFE_ADDRESS,
    eip1967Admin: ZERO_ADDRESS,
    eip1967Beacon: ZERO_ADDRESS,
  });
  const withForeign = (id: string): ReviewedProgramRecord => ({ ...TRUSTED, programs: [...TRUSTED.programs, foreign(id)] });
  const foreignOnChain = (h: Record<string, HostStub>, p: EvmProxyRecord) => {
    for (const x of SONIC_HOSTS) {
      h[x]!.evm!.code.set(p.proxy, proxyCodeOf(PROXY_BUILDS[0]!));
      h[x]!.evm!.code.set(p.implementation, implCode(p.implementation));
      h[x]!.evm!.storage.set(p.proxy, new Map([[slotKey(EIP1967_IMPLEMENTATION_SLOT), word(p.implementation)], [slotKey(OZ_OWNABLE_SLOT), word(p.owner)]]));
    }
  };
  const upgradeOn = (h: Record<string, HostStub>, proxy: string, impl: string) => {
    for (const x of SONIC_HOSTS) {
      h[x]!.evm!.storage.get(proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(impl));
      h[x]!.evm!.code.set(impl, '0x60806040deadbeef');
    }
  };
  const NEW_IMPL = '0x8888888888888888888888888888888888888888';
  const run = async (record: ReviewedProgramRecord, tweak: (h: Record<string, HostStub>) => void) => {
    const r = await checkReviewedPrograms({ fetch: world(tweak).fetch, now: NOW, pause: instant, record });
    const lines: string[] = [];
    const store = passStore();
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world(tweak).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, pause: instant, lastPass: store, record });
    return { r, lines, code, store };
  };

  it("the test record trusts exactly the real record's Sodax programs (all but the Squads v4 program)", () => {
    expect(TRUSTED.programs.filter((p) => p.trusted !== 'sodax').map((p) => p.id)).toEqual(['squads-v4-program']);
    expect(TRUSTED.programs.every((p) => p.trusted === (p.id.startsWith('sodax-') ? 'sodax' : undefined))).toBe(true);
    expect(recordNetworkProblems(withForeign('circle-usdc-sonic'))).toEqual([]);
  });

  it('a Sodax-only change (the intents contract upgraded): exit 0, the note names the program and its readings', async () => {
    const { r, lines, code, store } = await run(TRUSTED, (h) => upgradeOn(h, INTENTS.proxy, NEW_IMPL));
    expect(r.verdict).toBe('ok');
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.trustedNotes).toEqual(expect.arrayContaining([`reviewed-programs sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${INTENTS.implementation}`]));
    expect(r.trustedNotes.every((f) => f.startsWith('reviewed-programs sodax-intents: '))).toBe(true);
    expect(r.trustedAffects).toEqual([`sodax-intents (trusted: sodax) differs: it carries ${readingsOn('sodax-intents').join(', ')}`]);
    // Sonic was read in full: it counts for the 2-day limit like a pass.
    expect(r.passed).toContain('sonic');
    expect(store.passes.sonic).toBe(NOW().toISOString());
    expect(code).toBe(0);
    expect(lines.some((l) => l.startsWith('FAIL '))).toBe(false);
    expect(lines.find((l) => l.startsWith('Note (trusted partner): '))).toMatch(/Not a failure: Sodax is trusted/u);
    expect(lines).toContain(`  NOTE reviewed-programs sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${INTENTS.implementation}`);
    expect(lines).toContain(`  noted: ${r.trustedAffects[0]}`);
    expect(lines.at(-1)).toMatch(/^OK: nothing that blocks differs, on both providers; what differs is Sodax's, a trusted partner's; \d+ trusted-partner notes above \(not failures\)$/u);
  });

  it("a Sodax Safe's new owner, a settings word and a Stellar Wasm hash: notes, exit 0", async () => {
    const safe = safes.find((p) => p.network === 'sonic')!;
    const settings = HAM_SETTINGS.words[0]!;
    const { r, code } = await run(TRUSTED, (h) => {
      for (const x of SONIC_HOSTS) h[x]!.evm!.storage.get(safe.address)!.set(slotKey('0x4'), word(1));
      for (const x of SONIC_HOSTS) h[x]!.evm!.storage.get(HAM_SETTINGS.contract)!.set(slotKey(settings.slot), word('0x1234'));
      for (const x of [XLM_A, XLM_B]) h[x]!.stellar!.wasm = 'ab'.repeat(32);
    });
    expect(r.verdict).toBe('ok');
    expect(r.trustedNotes.some((f) => f.startsWith(`reviewed-programs ${safe.id}: threshold is 1`))).toBe(true);
    expect(r.trustedNotes.some((f) => f.startsWith(`reviewed-programs ${HAM_SETTINGS.id}: `))).toBe(true);
    expect(r.trustedNotes).toContain(`reviewed-programs ${stellar.id}: wasmHash is ${'ab'.repeat(32)} on ${XLM_A}, the record says ${stellar.wasmHash}`);
    expect(r.passed).toEqual(expect.arrayContaining(['sonic', 'stellar']));
    expect(code).toBe(0);
  });

  it.each(['circle-usdc-sonic', 'tether-usdt-sonic', 'permit2-sonic'])('%s (no trusted field) upgraded still fails: exit 1', async (id) => {
    const p = foreign(id);
    const { r, lines, code } = await run(withForeign(id), (h) => {
      foreignOnChain(h, p);
      upgradeOn(h, p.proxy, NEW_IMPL);
    });
    expect(r.verdict).toBe('failed');
    expect(r.failures).toEqual(expect.arrayContaining([`reviewed-programs ${id}: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${FOREIGN_IMPL}`]));
    expect(r.trustedNotes).toEqual([]);
    expect(r.affects).toEqual([`${id} differs or wasn’t read: no reviewed reading names it`]);
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: /u);
  });

  it('the same record of someone else, unchanged: passes', async () => {
    const p = foreign('circle-usdc-sonic');
    const { r, code } = await run(withForeign(p.id), (h) => foreignOnChain(h, p));
    expect(r.failures).toEqual([]);
    expect(r.trustedNotes).toEqual([]);
    expect(code).toBe(0);
  });

  it('a mixed change (Sodax and Circle upgraded): fails, and shows both the failure and the note', async () => {
    const p = foreign('circle-usdc-sonic');
    const { r, lines, code } = await run(withForeign(p.id), (h) => {
      foreignOnChain(h, p);
      upgradeOn(h, p.proxy, NEW_IMPL);
      upgradeOn(h, INTENTS.proxy, NEW_IMPL);
    });
    expect(r.verdict).toBe('failed');
    expect(r.failures.every((f) => f.startsWith('reviewed-programs circle-usdc-sonic: '))).toBe(true);
    expect(r.trustedNotes.length).toBeGreaterThan(0);
    expect(r.trustedNotes.every((f) => f.startsWith('reviewed-programs sodax-intents: '))).toBe(true);
    expect(code).toBe(1);
    expect(lines.some((l) => l.startsWith('FAIL reviewed-programs circle-usdc-sonic: '))).toBe(true);
    expect(lines.some((l) => l.startsWith('Note (trusted partner): '))).toBe(true);
    expect(lines.some((l) => l.startsWith('  NOTE reviewed-programs sodax-intents: '))).toBe(true);
    expect(lines.at(-1)).toMatch(/^FAILED: .*; \d+ trusted-partner notes above \(not failures\)$/u);
    // Sonic isn't fully passed: a blocking record on it failed.
    expect(r.passed).not.toContain('sonic');
  });

  it('trust is exactly `sodax`: a record whose field is false, null or another name fails on a difference', async () => {
    for (const bad of [false, null, 'circle', '', 'Sodax']) {
      const record: ReviewedProgramRecord = { ...TRUSTED, programs: TRUSTED.programs.map((p) => (p.id === INTENTS.id ? ({ ...p, trusted: bad } as unknown as typeof p) : p)) };
      const r = await checkReviewedPrograms({ fetch: world((h) => upgradeOn(h, INTENTS.proxy, NEW_IMPL)).fetch, now: NOW, pause: instant, record });
      expect(r.verdict, String(bad)).toBe('failed');
      expect(r.trustedNotes, String(bad)).toEqual([]);
      expect(r.failures, String(bad)).toContain(`reviewed-programs sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_A}, the record says ${INTENTS.implementation}`);
    }
  });

  it('only a comparison is a note: providers disagreeing on a Sodax record fails (exit 1), and the network is not fully checked', async () => {
    // One provider shows an upgrade: its comparison is a note, the disagreement a failure.
    const { r, lines, code, store } = await run(TRUSTED, (h) => {
      h[SONIC_B]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW_IMPL));
      h[SONIC_B]!.evm!.code.set(NEW_IMPL, '0x60806040deadbeef');
    });
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.startsWith('reviewed-programs sodax-intents: the two providers disagree (implementation: '))).toBe(true);
    expect(r.trustedNotes).toContain(`reviewed-programs sodax-intents: implementation is ${NEW_IMPL} on ${SONIC_B}, the record says ${INTENTS.implementation}`);
    expect(r.passed).not.toContain('sonic');
    expect(store.passes.sonic).toBeUndefined();
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: /u);
    // Stellar: one provider's Wasm hash.
    const xlm = await run(TRUSTED, (h) => (h[XLM_B]!.stellar!.wasm = 'cd'.repeat(32)));
    expect(xlm.code).toBe(1);
    expect(xlm.r.failures.some((f) => f.startsWith(`reviewed-programs ${stellar.id}: the two providers disagree (wasmHash: `))).toBe(true);
    expect(xlm.r.passed).not.toContain('stellar');
  });

  it("a value that can't be read on a Sodax record (an empty answer) fails, exit 1, never \"run it again later\"", async () => {
    const emptyCode = (hosts: string[]) => (h: Record<string, HostStub>) => {
      for (const x of hosts) h[x]!.raw = (m, p) => (m === 'eth_getCode' && (p as string[])[0] === INTENTS.implementation ? Response.json({ jsonrpc: '2.0', id: 1, result: '0x' }) : undefined);
    };
    for (const hosts of [[SONIC_B], [SONIC_A, SONIC_B]]) {
      const { r, lines, code } = await run(TRUSTED, emptyCode(hosts));
      expect(r.verdict, hosts.join()).toBe('failed');
      expect(code, hosts.join()).toBe(1);
      expect(r.trustedNotes, hosts.join()).toEqual([]);
      expect(r.failures.some((f) => f.includes(`eth_getCode ${INTENTS.implementation}: no code at ${INTENTS.implementation} (an empty answer is never hashed)`)), hosts.join()).toBe(true);
      expect(r.passed, hosts.join()).not.toContain('sonic');
      expect(lines.at(-1), hosts.join()).toMatch(/^FAILED: /u);
    }
  });

  it('a network problem on Sodax records still fails: a provider behind, stuck, or on another chain; Stellar answers from ledgers apart', async () => {
    const behind = await checkReviewedPrograms({ fetch: world((h) => (h[BASE_B]!.evm!.block = h[BASE_A]!.evm!.block + RECORD.networks.base.maxHeightGap + 1)).fetch, now: NOW, pause: instant, record: TRUSTED });
    expect(behind.verdict).toBe('failed');
    expect(behind.failures.some((f) => f.startsWith("reviewed-programs Base: the providers' latest blocks are "))).toBe(true);
    const stuck = await checkReviewedPrograms({ fetch: world((h) => (h[SONIC_B]!.evm!.timestamp = NOW_S - MAX_HEAD_AGE_S - 1)).fetch, now: NOW, pause: instant, record: TRUSTED });
    expect(stuck.verdict).toBe('failed');
    expect(stuck.failures.some((f) => f.includes('the provider may be stuck'))).toBe(true);
    const chain = await checkReviewedPrograms({ fetch: world((h) => (h[BASE_A]!.evm!.chainId = 84532)).fetch, now: NOW, pause: instant, record: TRUSTED });
    expect(chain.verdict).toBe('failed');
    expect(chain.failures).toContain(`reviewed-programs Base: ${BASE_A} is on chain 84532, the record says Base (8453)`);
    for (const r of [behind, stuck, chain]) expect(r.trustedNotes).toEqual([]);
    // The Stellar contract's own "answered from ledgers apart" line names the contract, and still fails.
    const gap = RECORD.networks.stellar.maxHeightGap;
    let calls = 0;
    const apart = await checkReviewedPrograms({
      fetch: world((h) => {
        const base = h[XLM_B]!.stellar!;
        h[XLM_B]!.raw = (m, p) => {
          if (m !== 'getLedgerEntries' || xdr.LedgerKey.fromXDR((p as { keys: string[] }).keys[0]!, 'base64').switch().name !== 'contractData' || calls++ > 0) return undefined;
          return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [{ key: (p as { keys: string[] }).keys[0], xdr: instanceXdr(base), lastModifiedLedgerSeq: base.lastModified }], latestLedger: base.ledger + gap + 1 } });
        };
      }).fetch,
      now: NOW,
      pause: instant,
      record: TRUSTED,
    });
    expect(apart.verdict).toBe('failed');
    expect(apart.failures.some((f) => f.startsWith(`reviewed-programs ${stellar.id}: the providers answered from ledgers ${gap + 1} apart`))).toBe(true);
    expect(apart.trustedNotes).toEqual([]);
  });

  it('one provider down while the other shows a Sodax upgrade: exit 2, and the last line no longer says nothing differs', async () => {
    const { r, lines, code } = await run(TRUSTED, (h) => {
      h[SONIC_A]!.raw = () => timeOut();
      h[SONIC_B]!.evm!.storage.get(INTENTS.proxy)!.set(slotKey(EIP1967_IMPLEMENTATION_SLOT), word(NEW_IMPL));
      h[SONIC_B]!.evm!.code.set(NEW_IMPL, '0x60806040deadbeef');
    });
    expect(r.verdict).toBe('unavailable');
    expect(code).toBe(2);
    expect(r.trustedNotes.length).toBeGreaterThan(0);
    expect(lines.at(-1)).toMatch(/^UNAVAILABLE: .*Nothing read differs but the trusted partner’s notes above\. /u);
    expect(unavailableSummary([], 0)).toContain('Nothing read differs. ');
  });

  it("a provider that doesn't answer, or a record problem, still fails even on a trusted partner's records", async () => {
    const down = await checkReviewedPrograms({ fetch: world((h) => (h[SONIC_A]!.raw = () => timeOut())).fetch, now: NOW, pause: instant, record: TRUSTED });
    expect(down.verdict).toBe('unavailable');
    expect(down.trustedNotes).toEqual([]);
    const twice = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, pause: instant, record: { ...TRUSTED, programs: [...TRUSTED.programs, TRUSTED.programs[0]!] } });
    expect(twice.verdict).toBe('failed');
    expect(twice.failures).toContain(`reviewed-programs ${TRUSTED.programs[0]!.id}: the id is recorded more than once`);
  });

  it('deploy-check passes with only a Sodax note, and warns', async () => {
    const lines: string[] = [];
    const code = await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], {
      fetch: world((h) => upgradeOn(h, INTENTS.proxy, NEW_IMPL)).fetch,
      loadManifest: () => env,
      log: (l) => lines.push(l),
      env: {},
      localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
      programRecord: TRUSTED,
      programPause: instant,
      programLastPass: passStore(),
      now: NOW,
    });
    expect(code).toBe(0);
    expect(lines.some((l) => l.startsWith('  reviewed-programs  Note (trusted partner): '))).toBe(true);
    expect(lines.some((l) => l.startsWith('  reviewed-programs    NOTE reviewed-programs sodax-intents: '))).toBe(true);
    expect(lines.some((l) => l.includes('trusted-partner note') && l.includes('not failures'))).toBe(true);
    // A Circle change in the same run blocks it.
    const p = foreign('circle-usdc-sonic');
    const mixed = await deployCheck(['sandbox-dev', '--only', 'reviewed-programs'], {
      fetch: world((h) => {
        foreignOnChain(h, p);
        upgradeOn(h, p.proxy, NEW_IMPL);
        upgradeOn(h, INTENTS.proxy, NEW_IMPL);
      }).fetch,
      loadManifest: () => env,
      log: () => undefined,
      env: {},
      localBuild: () => ({ id: 'aaaaaaaaaaaa', head: 'a'.repeat(40), dirty: false }) as never,
      programRecord: withForeign(p.id),
      programPause: instant,
      programLastPass: passStore(),
      now: NOW,
    });
    expect(mixed).toBe(1);
  });
});
