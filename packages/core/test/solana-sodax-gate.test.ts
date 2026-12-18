// The upgrade check's rule for Sodax deposits on Solana (the first gate; solana/sodax-gate.ts; no caller yet). The
// pins are tied to what two providers answered (sodax-solana-gate-runs.json, recorded read-only through this code),
// re-derived field by field, and then the M6 plan's hostile cases for gate 1, each with its exact verdict: every
// mutation of a passing answer is `changed`, and every answer that can't be held to the pins is `unavailable`.
import { base58 } from '@scure/base';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2';
import { describe, expect, it } from 'vitest';
import { toHex } from '../src/bytes.ts';
import { solanaProgramDataAddress } from '../src/solana/sodax.ts';
import {
  SODAX_SOLANA_UPGRADE_SLICE,
  SOLANA_PROGRAM_DATA_HEAD_BYTES,
  type SodaxSolanaGateAccount,
  type SodaxSolanaUpgradeRead,
  parseSodaxSolanaUpgradeAnswer,
  sodaxSolanaUpgradeAccounts,
  sodaxSolanaUpgradeCheck,
  sodaxSolanaUpgradeCheckAnswer,
  sodaxSolanaUpgradeParams,
} from '../src/solana/sodax-gate.ts';
import { sodaxNetworkById } from '../src/sodax-deposit.ts';
import { SODAX_SOLANA_UPGRADE_PINS, type SodaxSolanaNetwork } from '../src/sodax-networks.ts';
import RUNS from './fixtures/sodax-solana-gate-runs.json' with { type: 'json' };

const SOLANA = sodaxNetworkById('solana') as SodaxSolanaNetwork;
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
/** Sodax's Squads vault: the upgrade authority of both programs and the config's owner (the M6 plan's reading). */
const SQUADS_VAULT = '5eJYXYhqxsTgBZmp7CJkoBQpRe2bEWnQZdT3iwaqh715';
const OTHER = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';

/** Each provider's recorded `result`. */
const RESULTS = RUNS.upgradeCheck.map((r) => ({ provider: r.provider, result: (JSON.parse(r.answer) as { result: unknown }).result }));
const RESULT = RESULTS[0]!.result as { context: unknown; value: Record<string, unknown>[] };
const readOf = (result: unknown): Extract<SodaxSolanaUpgradeRead, { kind: 'read' }> => {
  const r = parseSodaxSolanaUpgradeAnswer(result);
  if (r.kind !== 'read') throw new Error('the recording does not parse');
  return r;
};
const GOOD = readOf(RESULT);
const acc = (i: number): SodaxSolanaGateAccount => GOOD.accounts[i] as SodaxSolanaGateAccount;
/** The good reading with account `i` changed by `f`. */
const withAccount = (i: number, f: (a: SodaxSolanaGateAccount) => SodaxSolanaGateAccount | null): SodaxSolanaUpgradeRead => ({ kind: 'read', accounts: GOOD.accounts.map((a, j) => (j === i ? f(a as SodaxSolanaGateAccount) : a)) });
const withByte = (i: number, at: number, v: number) => withAccount(i, (a) => ({ ...a, data: Uint8Array.from(a.data, (b, k) => (k === at ? v : b)) }));
const withBytes = (i: number, at: number, bytes: Uint8Array) => withAccount(i, (a) => { const d = Uint8Array.from(a.data); d.set(bytes, at); return { ...a, data: d }; });
const check = sodaxSolanaUpgradeCheck;
const AM = 0, AM_DATA = 1, CONN = 2, CONN_DATA = 3, CONFIG = 4;
const PROGRAM_DATAS = [AM_DATA, CONN_DATA] as const;
const PROGRAMS = [AM, CONN] as const;
/** A copy of the recorded answer with value `i` changed by `f` (the wire form). */
const wire = (i: number, f: (v: Record<string, unknown>) => unknown) => ({ ...RESULT, value: RESULT.value.map((v, j) => (j === i ? f(structuredClone(v)) : v)) });

describe('the pins', () => {
  it('read the five accounts the M6 plan names, in one call with the config’s whole size as the slice', () => {
    expect(sodaxSolanaUpgradeAccounts()).toEqual([SOLANA.assetManager.program, SOLANA.assetManager.programData, SOLANA.connection.program, SOLANA.connection.programData, SOLANA.config]);
    expect(sodaxSolanaUpgradeParams()).toEqual([[...sodaxSolanaUpgradeAccounts()], { commitment: 'confirmed', encoding: 'base64', dataSlice: { offset: 0, length: 219 } }]);
    expect(SODAX_SOLANA_UPGRADE_SLICE).toBe(SODAX_SOLANA_UPGRADE_PINS.config.size);
    // The recordings asked exactly this.
    for (const r of RUNS.upgradeCheck) expect(r.request.params).toEqual(sodaxSolanaUpgradeParams());
  });
  it('a minimum context slot (the provider’s finalized slot) is asked beside them, and only a safe non-negative integer', () => {
    expect(sodaxSolanaUpgradeParams(482_964_384)).toEqual([[...sodaxSolanaUpgradeAccounts()], { commitment: 'confirmed', encoding: 'base64', dataSlice: { offset: 0, length: 219 }, minContextSlot: 482_964_384 }]);
    expect(sodaxSolanaUpgradeParams(0)[1]).toMatchObject({ minContextSlot: 0 });
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '68' as unknown as number]) expect(() => sodaxSolanaUpgradeParams(bad)).toThrow(TypeError);
  });

  it('the program-data heads say kind 3, the slots and sizes the M6 plan read, and the Squads vault as upgrade authority', () => {
    const head = (hex: string) => {
      const b = Buffer.from(hex, 'hex');
      return { kind: b.readUInt32LE(0), slot: b.readBigUInt64LE(4), hasAuthority: b[12], authority: base58.encode(b.subarray(13, 45)), length: b.length };
    };
    expect(head(SODAX_SOLANA_UPGRADE_PINS.assetManager.head)).toEqual({ kind: 3, slot: 423_546_071n, hasAuthority: 1, authority: SQUADS_VAULT, length: SOLANA_PROGRAM_DATA_HEAD_BYTES });
    expect(head(SODAX_SOLANA_UPGRADE_PINS.connection.head)).toEqual({ kind: 3, slot: 462_390_283n, hasAuthority: 1, authority: SQUADS_VAULT, length: SOLANA_PROGRAM_DATA_HEAD_BYTES });
    // The size is the 45 bytes and the code (the plan's 531,720 and 288,680 bytes of code).
    expect(SODAX_SOLANA_UPGRADE_PINS.assetManager.size).toBe(45 + 531_720);
    expect(SODAX_SOLANA_UPGRADE_PINS.connection.size).toBe(45 + 288_680);
  });

  it('the config pin is the hash of the recorded 219 bytes, and every field of them is what the row and the plan say', () => {
    const c = acc(CONFIG).data;
    expect(c.length).toBe(219);
    expect(toHex(nobleSha256(c))).toBe(SODAX_SOLANA_UPGRADE_PINS.config.sha256);
    const b = Buffer.from(c);
    expect(b.subarray(0, 8).toString('hex')).toBe('ef507117793c1776');
    expect(base58.encode(b.subarray(8, 40))).toBe(SQUADS_VAULT);
    expect(b.readBigUInt64LE(40) + (b.readBigUInt64LE(48) << 64n)).toBe(146n);
    expect(b.readUInt32LE(56)).toBe(20);
    expect(`0x${b.subarray(60, 80).toString('hex')}`).toBe(SOLANA.hub.assetManager.toLowerCase());
    expect(base58.encode(b.subarray(80, 112))).toBe(SOLANA.connection.program);
    expect(base58.encode(b.subarray(112, 144))).toBe('Dv2eWUQmZ5vqqLvvPMq7Z54tW3eAwJ5chAeXYWYnmCPk');
    expect(base58.encode(b.subarray(144, 176))).toBe('DhbJQ5MR47go6B9NVemCeePqtA28DC5EHJGLMt97jeQ6');
    expect(b[176]).toBe(255);
    expect(b[177]).toBe(1);
    expect(base58.encode(b.subarray(178, 210))).toBe(SQUADS_VAULT);
    expect(b[210]).toBe(1);
    expect(b.readBigUInt64LE(211)).toBe(1_000_000n);
  });

  it('both providers answered the same, and the check holds each to the pins: unchanged', () => {
    expect(RESULTS.map((r) => r.provider)).toEqual(['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']);
    const strip = (r: unknown) => (r as { value: unknown }).value;
    expect(strip(RESULTS[1]!.result)).toEqual(strip(RESULTS[0]!.result));
    for (const r of RESULTS) expect(sodaxSolanaUpgradeCheckAnswer(r.result), r.provider).toBe('unchanged');
    expect(check(GOOD)).toBe('unchanged');
  });

  it('each program points at the program data the loader derives for it, and the row names', () => {
    for (const [i, p] of [[AM, SOLANA.assetManager], [CONN, SOLANA.connection]] as const) {
      expect(solanaProgramDataAddress(p.program)).toBe(p.programData);
      expect(base58.encode(acc(i).data.subarray(4))).toBe(p.programData);
    }
  });
});

describe('gate 1: every change is `changed`', () => {
  it('the last-deploy slot up by one (either program)', () => {
    for (const i of PROGRAM_DATAS) expect(check(withByte(i, 4, acc(i).data[4]! + 1)), String(i)).toBe('changed');
  });

  it('another upgrade authority; no authority (frozen: still a change)', () => {
    for (const i of PROGRAM_DATAS) {
      expect(check(withBytes(i, 13, base58.decode(OTHER))), String(i)).toBe('changed');
      expect(check(withByte(i, 12, 0)), String(i)).toBe('changed');
      expect(check(withBytes(i, 12, new Uint8Array(33))), String(i)).toBe('changed');
    }
  });

  it('another kind in the head; any byte of the 45 changed', () => {
    for (const i of PROGRAM_DATAS) for (let at = 0; at < SOLANA_PROGRAM_DATA_HEAD_BYTES; at++) expect(check(withByte(i, at, acc(i).data[at]! ^ 1)), `${i}@${at}`).toBe('changed');
  });

  it('the size changed (the code grew or shrank)', () => {
    for (const i of PROGRAM_DATAS) for (const d of [-1, 1, 1000]) expect(check(withAccount(i, (a) => ({ ...a, size: a.size + d }))), `${i} ${d}`).toBe('changed');
  });

  it('the program data owned by another program, or executable', () => {
    for (const i of PROGRAM_DATAS) {
      expect(check(withAccount(i, (a) => ({ ...a, owner: OTHER }))), String(i)).toBe('changed');
      expect(check(withAccount(i, (a) => ({ ...a, owner: SOLANA.assetManager.program }))), String(i)).toBe('changed');
      expect(check(withAccount(i, (a) => ({ ...a, executable: true }))), String(i)).toBe('changed');
    }
  });

  it('the program account itself: owned by another loader or program, not executable, another size, another tag, or pointing at other program data', () => {
    for (const i of PROGRAMS) {
      expect(check(withAccount(i, (a) => ({ ...a, owner: OTHER }))), String(i)).toBe('changed');
      expect(check(withAccount(i, (a) => ({ ...a, owner: 'BPFLoader2111111111111111111111111111111111' }))), String(i)).toBe('changed');
      expect(check(withAccount(i, (a) => ({ ...a, executable: false }))), String(i)).toBe('changed');
      expect(check(withAccount(i, (a) => ({ ...a, size: 37 }))), String(i)).toBe('changed');
      expect(check(withByte(i, 0, 3)), String(i)).toBe('changed');
      expect(check(withBytes(i, 4, base58.decode(OTHER))), String(i)).toBe('changed');
    }
    // Each program pointing at the other's program data.
    expect(check(withBytes(AM, 4, acc(CONN).data.subarray(4)))).toBe('changed');
    expect(check(withBytes(CONN, 4, acc(AM).data.subarray(4)))).toBe('changed');
  });

  it('the config: every byte of it changed, one at a time; another owner; another size; executable', () => {
    for (let at = 0; at < 219; at++) expect(check(withByte(CONFIG, at, acc(CONFIG).data[at]! ^ 0x01)), String(at)).toBe('changed');
    expect(check(withAccount(CONFIG, (a) => ({ ...a, owner: OTHER })))).toBe('changed');
    expect(check(withAccount(CONFIG, (a) => ({ ...a, owner: SOLANA.connection.program })))).toBe('changed');
    expect(check(withAccount(CONFIG, (a) => ({ ...a, size: 220 })))).toBe('changed');
    expect(check(withAccount(CONFIG, (a) => ({ ...a, executable: true })))).toBe('changed');
  });

  it('the config’s fields named by the plan, each changed: owner, hub chain, hub asset manager, connection, rate limit, proposed owner, minimum rent', () => {
    const fields: [string, number, Uint8Array][] = [
      ['owner', 8, base58.decode(OTHER)],
      ['hub chain 147', 40, Uint8Array.of(147)],
      ['hub asset manager', 60, new Uint8Array(20).fill(0x11)],
      ['connection program', 80, base58.decode(OTHER)],
      ['rate-limit program', 112, base58.decode(OTHER)],
      ['rate-limit config', 144, base58.decode(OTHER)],
      ['proposed owner none', 177, Uint8Array.of(0)],
      ['proposed owner', 178, base58.decode(OTHER)],
      ['minimum rent', 211, Uint8Array.of(0x41)],
    ];
    for (const [name, at, bytes] of fields) expect(check(withBytes(CONFIG, at, bytes)), name).toBe('changed');
  });

  it('a missing account (a closed program, its data or the config)', () => {
    for (let i = 0; i < 5; i++) expect(check(withAccount(i, () => null)), String(i)).toBe('changed');
  });

  it('the answer for another address: answers in another order, or one account’s answer in another’s place', () => {
    const a = GOOD.accounts;
    expect(check({ kind: 'read', accounts: [a[2]!, a[3]!, a[0]!, a[1]!, a[4]!] })).toBe('changed');
    expect(check({ kind: 'read', accounts: [a[0]!, a[3]!, a[2]!, a[1]!, a[4]!] })).toBe('changed');
    expect(check({ kind: 'read', accounts: [a[0]!, a[1]!, a[0]!, a[1]!, a[4]!] })).toBe('changed');
    expect(check({ kind: 'read', accounts: [a[0]!, a[4]!, a[2]!, a[3]!, a[1]!] })).toBe('changed');
  });

  it('changed between the popup and the key: the second ask reads again and refuses (nothing is kept from the first)', () => {
    expect(sodaxSolanaUpgradeCheckAnswer(RESULT)).toBe('unchanged');
    const later = wire(AM_DATA, (v) => {
      const d = Buffer.from((v.data as [string, string])[0], 'base64');
      d[4] = d[4]! + 1;
      return { ...v, data: [d.toString('base64'), 'base64'] };
    });
    expect(sodaxSolanaUpgradeCheckAnswer(later)).toBe('changed');
    expect(sodaxSolanaUpgradeCheckAnswer(RESULT)).toBe('unchanged');
  });
});

describe('gate 1: no answer to hold to the pins is `unavailable`', () => {
  it('a provider error, a timeout or an answer over the transport’s cap (the caller has no result)', () => {
    expect(check({ kind: 'unavailable' })).toBe('unavailable');
  });

  it('an answer out of shape: not five accounts, no `space`, data not the slice of the size, not base64, an owner that isn’t an address, not an object', () => {
    const cases: [string, unknown][] = [
      ['null', null],
      ['no value', { context: RESULT.context }],
      ['four accounts', { ...RESULT, value: RESULT.value.slice(0, 4) }],
      ['six accounts', { ...RESULT, value: [...RESULT.value, RESULT.value[0]] }],
      ['no space', wire(AM_DATA, (v) => { delete v.space; return v; })],
      ['space not a number', wire(CONFIG, (v) => ({ ...v, space: '219' }))],
      ['negative space', wire(CONFIG, (v) => ({ ...v, space: -1 }))],
      ['data longer than the slice', wire(CONFIG, (v) => ({ ...v, data: [Buffer.alloc(220).toString('base64'), 'base64'], space: 220 }))],
      ['data shorter than the size', wire(AM, (v) => ({ ...v, space: 40 }))],
      ['program data with all its bytes (no slice)', wire(AM_DATA, (v) => ({ ...v, data: [Buffer.alloc(300).toString('base64'), 'base64'] }))],
      ['not base64', wire(CONFIG, (v) => ({ ...v, data: ['***', 'base64'] }))],
      ['another encoding', wire(CONFIG, (v) => ({ ...v, data: [(v.data as string[])[0], 'base58'] }))],
      ['owner not an address', wire(CONFIG, (v) => ({ ...v, owner: 'not-an-address' }))],
      ['owner not canonical', wire(CONFIG, (v) => ({ ...v, owner: `1${v.owner as string}` }))],
      ['executable not a flag', wire(AM, (v) => ({ ...v, executable: 'true' }))],
      ['an account not an object', wire(AM, () => 'x')],
    ];
    for (const [name, r] of cases) {
      expect(parseSodaxSolanaUpgradeAnswer(r), name).toEqual({ kind: 'unavailable' });
      expect(sodaxSolanaUpgradeCheckAnswer(r), name).toBe('unavailable');
    }
  });

  it('a reading with other than five accounts (a caller’s bug) is unavailable, never unchanged', () => {
    expect(check({ kind: 'read', accounts: GOOD.accounts.slice(0, 4) })).toBe('unavailable');
    expect(check({ kind: 'read', accounts: [...GOOD.accounts, GOOD.accounts[0]!] })).toBe('unavailable');
  });
});
