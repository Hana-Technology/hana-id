// check-reviewed-programs (simpler approvals piece 6, piece E), against stub JSON-RPC answers: every recorded Sodax
// program passes when both providers of its network answer the record; anything else fails, naming the program and
// the provider: another implementation, owner, code, Safe signer set, module, Wasm hash or Stellar admin; the two
// providers disagreeing; a provider down, on another chain, refusing; an empty answer of any kind (never hashed, never
// read as zero). Plus the record's own rules, and deploy-check's `reviewed-programs` group.
import { Address, Keypair, StrKey, xdr } from '@stellar/stellar-base';
import { type Manifest, loadEnv } from '@hana-id/env';
import { STELLAR_MAINNET_PASSPHRASE, VERIFIED_CONTRACTS } from '@hana-id/core';
import { MAINNET_DEMO } from '@hana-id/core/mainnet-demo';
import { SODAX_FEE_READING, SODAX_NETWORKS, type SodaxNetwork } from '@hana-id/core/decode';
import { describe, expect, it } from 'vitest';
import { deployCheck } from '../lib/deploy-check.ts';
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  MAX_HEAD_AGE_S,
  OZ_OWNABLE_SLOT,
  SAFE_FALLBACK_HANDLER_SLOT,
  SAFE_GUARD_SLOT,
  checkReviewedPrograms,
  recordNetworkProblems,
  checkReviewedProgramsMain,
  codeHash,
  mappingSlot,
  readingsOn,
} from '../lib/reviewed-programs-check.ts';
import {
  type EvmProxyRecord,
  type ReviewedProgramRecord,
  type SafeRecord,
  type StellarContractRecord,
  REVIEWED_PROGRAM_RECORD,
  ZERO_ADDRESS,
} from '../lib/reviewed-programs-record.ts';

const env = loadEnv('sandbox-dev');
const NOW = () => new Date('2026-12-15T12:00:00.000Z');
const NOW_S = Math.floor(NOW().getTime() / 1000);
const SENTINEL = '0x0000000000000000000000000000000000000001';
const ZERO_WORD = `0x${'0'.repeat(64)}`;

// The stub's code: made-up bytes (a hash can't be run backwards), and a record whose code hashes are theirs. Every
// other value is the real record's.
const PROXY_CODE = '0x60806040523661001357610011610017565b005b';
const SAFE_CODE = '0x608060405273ffffffffffffffffffffffffffffffffffffffff600054';
const implCode = (impl: string) => `0x6080${impl.slice(2, 10)}`;
const RECORD: ReviewedProgramRecord<typeof REVIEWED_PROGRAM_RECORD.networks> = {
  ...REVIEWED_PROGRAM_RECORD,
  programs: REVIEWED_PROGRAM_RECORD.programs.map((p) =>
    p.kind === 'evm-proxy' ? { ...p, proxyCodeHash: codeHash(PROXY_CODE, 'proxy'), implementationCodeHash: codeHash(implCode(p.implementation), 'impl') } : p.kind === 'evm-safe' ? { ...p, codeHash: codeHash(SAFE_CODE, 'safe') } : p,
  ),
};
const proxies = RECORD.programs.filter((p): p is EvmProxyRecord => p.kind === 'evm-proxy');
const safes = RECORD.programs.filter((p): p is SafeRecord => p.kind === 'evm-safe');
const stellar = RECORD.programs.find((p): p is StellarContractRecord => p.kind === 'stellar-contract')!;
const INTENTS = proxies.find((p) => p.id === 'sodax-intents')!;
const BASE_AM = proxies.find((p) => p.id === 'sodax-asset-manager-base')!;

const host = (url: string) => new URL(url).host;
const [SONIC_A, SONIC_B] = RECORD.networks.sonic.providers.map((p) => host(p.url)) as [string, string];
const [BASE_A, BASE_B] = RECORD.networks.base.providers.map((p) => host(p.url)) as [string, string];
const [XLM_A, XLM_B] = RECORD.networks.stellar.providers.map((p) => host(p.url)) as [string, string];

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
  const s: EvmState = { chainId: net.chainId, block: network === 'sonic' ? 84_106_936 : 70_631_196, timestamp: NOW_S - 10, fork: '', storage: new Map(), code: new Map() };
  const put = (a: string, slot: string, v: string) => {
    if (!s.storage.has(a)) s.storage.set(a, new Map());
    s.storage.get(a)!.set(slotKey(slot), v);
  };
  for (const p of proxies.filter((x) => x.network === network)) {
    s.code.set(p.proxy, PROXY_CODE);
    s.code.set(p.implementation, implCode(p.implementation));
    put(p.proxy, EIP1967_IMPLEMENTATION_SLOT, word(p.implementation));
    put(p.proxy, OZ_OWNABLE_SLOT, word(p.owner));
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
});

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
          storage: [
            new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Admin')]), val: new Address(s.admin).toScVal() }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('HubChainId')]), val: xdr.ScVal.scvU32(146) }),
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
  const hosts: Record<string, HostStub> = {
    [SONIC_A]: { evm: evmState('sonic') },
    [SONIC_B]: { evm: evmState('sonic') },
    [BASE_A]: { evm: evmState('base') },
    [BASE_B]: { evm: evmState('base') },
    [XLM_A]: { stellar: stellarState() },
    [XLM_B]: { stellar: stellarState() },
  };
  // The second provider of each EVM network is a few blocks ahead: every read must be at the lower one.
  hosts[SONIC_B]!.evm!.block += 3;
  hosts[BASE_B]!.evm!.block += 2;
  tweak(hosts);
  const seen: { host: string; method: string; params: unknown }[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const h = host(String(url));
    const stub = hosts[h];
    if (init?.method !== 'POST') throw new Error('only POST');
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
        return ok({ entries: [{ key, xdr: instanceXdr(s), lastModifiedLedgerSeq: 64_329_098, liveUntilLedgerSeq: 67_605_379 }], latestLedger: s.ledger });
      }
      const account = StrKey.encodeEd25519PublicKey(k.account().accountId().ed25519());
      return ok({ entries: [{ key, xdr: accountXdr(s, account), lastModifiedLedgerSeq: 66_002_180 }], latestLedger: s.ledger });
    }
    return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found' } });
  }) as typeof fetch;
  return { fetch: fetchFn, seen, hosts };
}

const check = (w: ReturnType<typeof world>) => checkReviewedPrograms({ fetch: w.fetch, now: NOW, record: RECORD });

describe('checkReviewedPrograms: the record on both providers', () => {
  it('passes when both providers of every network answer the record, reading only, every EVM read at the lower block', async () => {
    const w = world();
    const r = await check(w);
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.at).toEqual({ sonic: 84_106_936, base: 70_631_196, stellar: 66_005_064 });
    // Each program read from both providers.
    for (const p of proxies) for (const h of p.network === 'sonic' ? [SONIC_A, SONIC_B] : [BASE_A, BASE_B]) expect(r.lines.some((l) => l.includes(p.proxy) && l.includes(`via ${h} `))).toBe(true);
    for (const h of [XLM_A, XLM_B]) expect(r.lines.some((l) => l.includes(stellar.contract) && l.includes(`via ${h} `))).toBe(true);
    expect(r.lines.join('\n')).toContain('3 of 4');
    // Only reads: nothing signs, nothing is sent.
    expect(new Set(w.seen.map((s) => s.method))).toEqual(new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getStorageAt', 'eth_getCode', 'getNetwork', 'getHealth', 'getLedgerEntries']));
    // Every EVM read names the block, the lower of the two providers' latest, never "latest".
    for (const s of w.seen.filter((x) => x.method === 'eth_getStorageAt' || x.method === 'eth_getCode')) {
      const at = (s.params as string[]).at(-1);
      expect(at).toBe([SONIC_A, SONIC_B].includes(s.host) ? '0x' + (84_106_936).toString(16) : '0x' + (70_631_196).toString(16));
    }
  });

  it('the CLI prints the checks and exits 0; it needs exactly one env', async () => {
    const lines: string[] = [];
    const code = await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world().fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, record: RECORD });
    expect(code).toBe(0);
    expect(lines[0]).toBe("sandbox-dev: Sodax's programs are on mainnet; the record is the same for every env");
    expect(lines.at(-1)).toMatch(/^OK: /u);
    await expect(checkReviewedProgramsMain([], { loadManifest: () => env })).rejects.toThrow(/Name one env/u);
    await expect(checkReviewedProgramsMain(['a', 'b'], { loadManifest: () => env })).rejects.toThrow(/Name one env/u);
  });
});

describe('a difference from the record fails, on every provider that shows it', () => {
  const failsWith = async (tweak: (h: Record<string, HostStub>) => void, ...want: RegExp[]) => {
    const r = await check(world(tweak));
    for (const re of want) expect(r.failures.some((f) => re.test(f)), `${re} in\n${r.failures.join('\n')}`).toBe(true);
    const lines: string[] = [];
    expect(await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world(tweak).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, record: RECORD })).toBe(1);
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
});

describe('what a failing program carries (piece D: the partner fee row rests on the intents contract)', () => {
  it('names the reviewed calls whose records include it, and the fee row for the intents contract the fee was read from', () => {
    expect(readingsOn('sodax-intents')).toEqual(['sodax-base-swap', 'sodax-stellar-swap', 'the partner fee row (SODAX_FEE_READING)']);
    expect(readingsOn('sodax-asset-manager-base')).toEqual(['sodax-base-swap', 'sodax-base-bridge']);
    expect(readingsOn('sodax-owner-safe-sonic')).toEqual([]);
    // The fee reading's program is in this record, with the very implementation and code the fee was read from.
    expect(REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === SODAX_FEE_READING.code)).toMatchObject({ implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash });
  });
});

describe('the two providers must agree', () => {
  it('fails when they disagree, naming both answers, even when one matches the record', async () => {
    const r = await check(world((h) => h[SONIC_B]!.evm!.code.set(INTENTS.implementation, '0x60806040cafe')));
    // Piece D: the intents contract carries both swap entries and the partner fee row: the check names them.
    expect(r.affects).toEqual(['sodax-intents differs or wasn’t read: it carries sodax-base-swap, sodax-stellar-swap, the partner fee row (SODAX_FEE_READING)']);
    const lines: string[] = [];
    await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => h[SONIC_B]!.evm!.code.set(INTENTS.implementation, '0x60806040cafe')).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, record: RECORD });
    expect(lines).toContain('  affected: sodax-intents differs or wasn’t read: it carries sodax-base-swap, sodax-stellar-swap, the partner fee row (SODAX_FEE_READING)');
    expect(r.failures.some((f) => new RegExp(`sodax-intents: the two providers disagree \\(implementationCodeHash: 0x[0-9a-f]{64} on ${SONIC_A}, 0x[0-9a-f]{64} on ${SONIC_B}\\)`, 'u').test(f))).toBe(true);
    expect(r.failures.some((f) => f.includes(`implementationCodeHash is`) && f.includes(`on ${SONIC_B}`))).toBe(true);
    expect(r.failures.every((f) => !f.includes(`on ${SONIC_A}, the record`))).toBe(true);
  });

  it('Stellar too', async () => {
    const r = await check(world((h) => (h[XLM_B]!.stellar!.wasm = 'cd'.repeat(32))));
    expect(r.failures.some((f) => /sodax-asset-manager-stellar: the two providers disagree \(wasmHash/u.test(f))).toBe(true);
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
  const FEE_AFFECTED = 'sodax-intents differs or wasn’t read: it carries sodax-base-swap, sodax-stellar-swap, the partner fee row (SODAX_FEE_READING)';
  it('a Sonic block mismatch names every Sonic program as affected, the partner fee row with the intents contract', async () => {
    const r = await check(world((h) => (h[SONIC_A]!.evm!.fork = 'other')));
    // No failure names a program: the network's alone.
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${INTENTS.id}:`))).toBe(false);
    expect(r.affects).toContain(FEE_AFFECTED);
    for (const p of RECORD.programs) expect(r.affects.some((a) => a.startsWith(`${p.id} `))).toBe(p.network === 'sonic');
    const lines: string[] = [];
    await checkReviewedProgramsMain(['sandbox-dev'], { fetch: world((h) => (h[SONIC_A]!.evm!.fork = 'other')).fetch, log: (l) => lines.push(l), loadManifest: () => env, now: NOW, record: RECORD });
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
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, record: { ...RECORD, networks: { ...RECORD.networks, sonic: { ...RECORD.networks.sonic, providers: [a!, a!] } } } });
    expect(r.failures).toContain('reviewed-programs: the record must name two providers of Sonic, on different hosts and run by different operators');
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
    expect(word0x.failures.filter((f) => /only 0 of the 2 providers answered/u.test(f)).length).toBe(4);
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
    const swapped: ReviewedProgramRecord = { ...RECORD, networks: { sonic, base: { ...base, name: 'BNB Chain', chainId: 56 }, stellar: xlm } };
    expect(recordNetworkProblems(swapped)).toEqual(['reviewed-programs BNB Chain: keyed "base" on chain 56, but Sodax\'s "base" is Base on chain 8453']);
    const testnet: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, stellar: { ...xlm, networkPassphrase: 'Test SDF Network ; September 2015' } } };
    expect(recordNetworkProblems(testnet)).toEqual(['reviewed-programs Stellar: keyed "stellar" on network "Test SDF Network ; September 2015", but Sodax\'s "stellar" is Stellar on network "Public Global Stellar Network ; September 2015"']);
    const kind: ReviewedProgramRecord = { ...RECORD, networks: { ...RECORD.networks, stellar: base } };
    expect(recordNetworkProblems(kind)).toEqual(['reviewed-programs Base: keyed "stellar" on chain 8453, but Sodax\'s "stellar" is Stellar on network "Public Global Stellar Network ; September 2015"']);
    const noHub: ReviewedProgramRecord = { ...RECORD, networks: { hub: { ...sonic, chainId: 1 }, base, stellar: xlm } };
    expect(recordNetworkProblems(noHub)).toEqual(['reviewed-programs: the record has no hub network "sonic" on chain 146', 'reviewed-programs Sonic: the record keys it "hub", which is no Sodax network']);
  });

  it('a wrongly keyed spoke fails the whole check, and its programs are affected', async () => {
    const { base, stellar: xlm, sonic } = RECORD.networks;
    const r = await checkReviewedPrograms({ fetch: world().fetch, now: NOW, record: { ...RECORD, networks: { sonic, base: { ...base, name: 'BNB Chain', chainId: 56 }, stellar: xlm } } });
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
  const R3: ReviewedProgramRecord = { ...RECORD, networks: { ...evm, testchain: TESTCHAIN, stellar: xlm }, programs: [...RECORD.programs, testProxy, testSafe] };
  const [T_A, T_B] = TESTCHAIN.providers.map((p) => host(p.url)) as [string, string];
  const world3 = (tweak: (hosts: Record<string, HostStub>) => void = () => undefined) =>
    world((h) => {
      h[T_A] = { evm: evmState('testchain', R3) };
      h[T_B] = { evm: evmState('testchain', R3) };
      tweak(h);
    });
  // Sodax's network table with Testchain in it, as a table with a third network would be.
  const TABLE3: readonly SodaxNetwork[] = [...SODAX_NETWORKS, { id: 'testchain' as never, name: 'Testchain' as never, kind: 'evm', chainId: 990_001, relayChainId: 91, assetManager: testProxy.proxy }];
  const check3 = (w: ReturnType<typeof world>, record: ReviewedProgramRecord = R3, networks: readonly SodaxNetwork[] = TABLE3) => checkReviewedPrograms({ fetch: w.fetch, now: NOW, record, networks });

  it('passes on both of its providers, read in the record’s order, its own Safe singleton recorded', async () => {
    const w = world3();
    const r = await check3(w);
    expect(r.failures).toEqual([]);
    expect(r.at).toEqual({ sonic: 84_106_936, base: 70_631_196, testchain: 70_631_196, stellar: 66_005_064 });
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
    expect(r.affects.map((a) => a.split(' ')[0])).toEqual(['sodax-asset-manager-testchain', 'sodax-owner-safe-testchain']);
  });

  it('a network keyed wrongly (another chain’s values under a Sodax id), or one Sodax doesn’t have, fails and its programs are affected', async () => {
    // BNB's values (chain 56) keyed as Testchain: the same proxy and code as Base's would pass every read.
    const bnb: ReviewedProgramRecord = { ...R3, networks: { ...R3.networks, testchain: { ...TESTCHAIN, name: 'BNB Chain', chainId: 56 } } };
    const wrong = await check3(world3((h) => {
      for (const x of [T_A, T_B]) h[x]!.evm!.chainId = 56;
    }), bnb);
    expect(wrong.failures).toEqual(['reviewed-programs BNB Chain: keyed "testchain" on chain 56, but Sodax\'s "testchain" is Testchain on chain 990001']);
    expect(wrong.affects.map((a) => a.split(' ')[0])).toEqual(['sodax-asset-manager-testchain', 'sodax-owner-safe-testchain']);
    // Under its own name but the wrong chain id, or its name changed: the same.
    const named = await check3(world3(), { ...R3, networks: { ...R3.networks, testchain: { ...TESTCHAIN, name: 'Testnet' } } });
    expect(named.failures).toContain('reviewed-programs Testnet: keyed "testchain" on chain 990001, but Sodax\'s "testchain" is Testchain on chain 990001');
    // Testchain in the record but not in Sodax's table: no Sodax network.
    const unknown = await check3(world3(), R3, SODAX_NETWORKS);
    expect(unknown.failures).toEqual(['reviewed-programs Testchain: the record keys it "testchain", which is no Sodax network']);
    expect(unknown.affects.map((a) => a.split(' ')[0])).toEqual(['sodax-asset-manager-testchain', 'sodax-owner-safe-testchain']);
    // A Sodax network with no record: nothing of it is watched.
    const missing = await check3(world3(), RECORD, TABLE3);
    expect(missing.failures).toEqual(['reviewed-programs: the record has no network for Sodax\'s Testchain ("testchain")']);
    // The network's asset manager not among its programs (another proxy recorded on it).
    const other = await check3(world3(), R3, TABLE3.map((n) => (n.id === ('testchain' as never) ? { ...n, assetManager: '0x0000000000000000000000000000000000000abc' } : n)));
    expect(other.failures).toEqual(['reviewed-programs Testchain: no program on it is Sodax\'s asset manager 0x0000000000000000000000000000000000000abc']);
    expect(other.affects.map((a) => a.split(' ')[0])).toEqual(['sodax-asset-manager-testchain', 'sodax-owner-safe-testchain']);
  });

  it('a program on a network the record doesn’t have, or of the other kind, fails and is affected', async () => {
    const nowhere = await check3(world3(), { ...R3, programs: [...R3.programs, { ...testProxy, id: 'sodax-asset-manager-nowhere', network: 'nowhere' }] });
    expect(nowhere.failures).toEqual(['reviewed-programs sodax-asset-manager-nowhere: the record has no EVM network "nowhere"']);
    expect(nowhere.affects).toEqual(['sodax-asset-manager-nowhere differs or wasn’t read: no reviewed reading names it']);
    const wrongKind = await check3(world3(), { ...R3, programs: [...R3.programs, { ...stellar, id: 'sodax-asset-manager-stellar-on-base', network: 'base' }] });
    expect(wrongKind.failures).toEqual(['reviewed-programs sodax-asset-manager-stellar-on-base: the record has no Stellar network "base"']);
  });
});

describe('the record', () => {
  const R = REVIEWED_PROGRAM_RECORD;

  it('names two https providers per network, on different hosts and run by different operators, with no key in the URL', () => {
    for (const n of Object.values(R.networks)) {
      expect(n.providers).toHaveLength(2);
      expect(new Set(n.providers.map((p) => host(p.url))).size).toBe(2);
      expect(new Set(n.providers.map((p) => p.operator)).size).toBe(2);
      for (const p of n.providers) {
        const u = new URL(p.url);
        expect(u.protocol).toBe('https:');
        expect(u.search + u.hash + u.username + u.password).toBe('');
        expect(u.pathname).toBe('/');
      }
    }
    expect(R.networks.stellar.networkPassphrase).toBe(STELLAR_MAINNET_PASSPHRASE);
    for (const n of Object.values(R.networks)) expect(n.maxHeightGap).toBeGreaterThan(0);
  });

  it('every program is on the verified list for that exact chain, and is what the mainnet demo reads', () => {
    const chainId = { sonic: 146, base: 8453 } as const;
    for (const p of R.programs) {
      if (p.kind === 'evm-safe') continue;
      const on = VERIFIED_CONTRACTS.find((v) =>
        p.kind === 'evm-proxy' ? v.chain.kind === 'evm' && v.chain.chainId === chainId[p.network as keyof typeof chainId] && v.address.toLowerCase() === p.proxy : v.chain.kind === 'stellar' && v.chain.networkPassphrase === STELLAR_MAINNET_PASSPHRASE && v.address === p.contract,
      );
      expect(on?.name, p.id).toBe(p.name);
    }
    const ids = (p: (typeof R.programs)[number]) => (p.kind === 'evm-proxy' ? p.proxy : p.kind === 'stellar-contract' ? p.contract : p.address);
    const all = R.programs.map(ids);
    expect(all).toContain(MAINNET_DEMO.sodaxIntents.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.sodaxBridge.hubAssetManager.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.sodaxBridge.hubWalletFactory.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.evm[8453]!.sodaxAssetManager.toLowerCase());
    expect(all).toContain(MAINNET_DEMO.stellar.sodaxAssetManager);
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
        expect(R.programs.some((s) => s.kind === 'evm-safe' && s.network === p.network && s.address === p.owner), `${p.id}'s owner Safe`).toBe(true);
      } else if (p.kind === 'evm-safe') {
        for (const a of [p.address, p.singleton, p.guard, p.fallbackHandler, ...p.owners, ...p.modules]) expect(a).toMatch(addr);
        expect(p.codeHash).toMatch(hash);
        expect([...p.owners].sort()).toEqual(p.owners);
        expect(p.threshold).toBeGreaterThan(0);
        expect(p.threshold).toBeLessThanOrEqual(p.owners.length);
      } else {
        expect(StrKey.isValidContract(p.contract)).toBe(true);
        expect(p.wasmHash).toMatch(/^[0-9a-f]{64}$/u);
        expect(StrKey.isValidEd25519PublicKey(p.admin) || StrKey.isValidContract(p.admin)).toBe(true);
        for (const s of p.adminAccount?.signers ?? []) expect(StrKey.isValidEd25519PublicKey(s.signer)).toBe(true);
      }
    }
    expect(R.read.date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    for (const n of ['sonic', 'base', 'stellar'] as const) expect(R.read.at[n]).toBeGreaterThan(0);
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
    expect(w.seen.every((s) => [SONIC_A, SONIC_B, BASE_A, BASE_B, XLM_A, XLM_B].includes(s.host))).toBe(true);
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
