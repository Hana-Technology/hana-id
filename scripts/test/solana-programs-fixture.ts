// The upgrade watch's recorded Solana answers (fixtures/solana-programs.json, by fixtures/capture-solana-programs.ts) as
// a replaying JSON-RPC provider, for the tests: never the network. Each provider's state (its head and accounts) can be
// changed per test to make hostile answers, and any call can be answered raw.
//
// A program-data account was recorded as its head, size and code hash only (the code is over a megabyte): the replay
// writes stand-in code of the recorded size, and `solanaTestRecord` gives the record copy the stand-in's hash. Every
// other byte served is the recorded chain's.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { ReviewedProgramRecord } from '../lib/reviewed-programs-record.ts';
import { SOLANA_ACCOUNTS_PER_CALL, SOLANA_PROGRAM_DATA_HEAD_BYTES } from '../lib/solana-program-read.ts';

interface RecordedAccount {
  owner: string;
  executable: boolean;
  data?: string;
  head?: string;
  size?: number;
  codeSha256?: string;
}
interface RecordedProvider {
  genesisHash: string;
  slot: number;
  blockTime: number;
  accounts: Record<string, RecordedAccount>;
}

export const SOLANA_FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'solana-programs.json'), 'utf8')) as { recordedAt: string; providers: Record<string, RecordedProvider> };

/** Stand-in code for a program-data account of `size` bytes (its head excluded): the same bytes every time. */
export function standInCode(address: string, size: number): Uint8Array {
  const seed = sha256(new TextEncoder().encode(address));
  const out = new Uint8Array(size - SOLANA_PROGRAM_DATA_HEAD_BYTES);
  for (let i = 0; i < out.length; i++) out[i] = seed[i % 32]! ^ (i & 0xff);
  return out;
}

/** The record with each Solana program's code hash replaced by its stand-in code's (what the replay serves). */
export function solanaTestRecord<R extends ReviewedProgramRecord>(record: R): R {
  return { ...record, programs: record.programs.map((p) => (p.kind === 'solana-program' ? { ...p, codeSha256: bytesToHex(sha256(standInCode(p.programData, p.size))) } : p)) };
}

/** One account as the replay serves it. */
export interface SolanaStubAccount {
  owner: string;
  executable: boolean;
  data: Uint8Array;
}

/** One provider's state: its chain, latest finalized slot and its time, the slot its answers are of, and its accounts (null: none). */
export interface SolanaStubState {
  genesisHash: string;
  slot: number;
  blockTime: number;
  answerSlot: number;
  accounts: Map<string, SolanaStubAccount | null>;
  down?: boolean;
}

/**
 * Each recorded account's bytes, built once per provider and shared by every state made from it: the three programs'
 * code is 2.7 MB a provider, and building it anew for each of a test's checks (hundreds in a run) was most of what those
 * tests cost, enough to pass their time limits on a slow, busy machine. So a test that changes an account's bytes sets
 * a changed copy in its state's map and never writes into these.
 */
const recordedBytes = new Map<string, ReadonlyMap<string, Uint8Array>>();
function bytesOf(origin: string, p: RecordedProvider): ReadonlyMap<string, Uint8Array> {
  let m = recordedBytes.get(origin);
  if (!m) {
    m = new Map(
      Object.entries(p.accounts).map(([a, r]) => {
        if (r.data !== undefined) return [a, Uint8Array.from(Buffer.from(r.data, 'base64'))];
        const head = Buffer.from(r.head!, 'base64');
        const data = new Uint8Array(r.size!);
        data.set(head);
        data.set(standInCode(a, r.size!), head.length);
        return [a, data];
      }),
    );
    recordedBytes.set(origin, m);
  }
  return m;
}

/** The base64 of an account's bytes, once per array (a program's code is over a megabyte; every check reads it). */
const b64 = new WeakMap<Uint8Array, string>();
const base64 = (d: Uint8Array): string => b64.get(d) ?? (b64.set(d, Buffer.from(d).toString('base64')), b64.get(d)!);

/** The recorded state of `origin`, with its latest block `age` seconds before `nowS`. Its accounts' bytes are shared: never write into them. */
export function solanaState(origin: string, nowS: number, age = 10): SolanaStubState {
  const p = SOLANA_FIXTURE.providers[origin];
  if (!p) throw new Error(`no recorded Solana provider ${origin}`);
  const bytes = bytesOf(origin, p);
  const accounts = new Map<string, SolanaStubAccount | null>();
  for (const [a, r] of Object.entries(p.accounts)) accounts.set(a, { owner: r.owner, executable: r.executable, data: bytes.get(a)! });
  return { genesisHash: p.genesisHash, slot: p.slot, blockTime: nowS - age, answerSlot: p.slot, accounts };
}

/** A hook that answers a call raw: a Response, or a JSON-RPC `result` value, or undefined for the normal answer. */
export type SolanaRaw = (origin: string, method: string, params: unknown[]) => Response | { result: unknown } | undefined;

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** A fetch serving the Solana providers' states (keyed by origin): getGenesisHash, getSlot, getBlockTime, getMultipleAccounts, getAccountInfo. */
export function solanaReplay(nowS: number, tweak: (states: Record<string, SolanaStubState>) => void = () => undefined, raw?: SolanaRaw) {
  const states: Record<string, SolanaStubState> = Object.fromEntries(Object.keys(SOLANA_FIXTURE.providers).map((o) => [o, solanaState(o, nowS)]));
  tweak(states);
  const seen: { origin: string; method: string; params: unknown[] }[] = [];
  const serve = (a: SolanaStubAccount | null) => (a === null ? null : { data: [base64(a.data), 'base64'], executable: a.executable, lamports: 1_000_000, owner: a.owner, rentEpoch: 0, space: a.data.length });
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const origin = new URL(String(url)).origin;
    const s = states[origin];
    if (init?.method !== 'POST') throw new Error('only POST');
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
    seen.push({ origin, method, params });
    if (!s || s.down) throw new TypeError('fetch failed');
    const r = raw?.(origin, method, params);
    if (r instanceof Response) return r;
    if (r !== undefined) return json({ jsonrpc: '2.0', id: 1, result: r.result });
    const context = { apiVersion: '4.5.1', slot: s.answerSlot };
    switch (method) {
      case 'getGenesisHash':
        return json({ jsonrpc: '2.0', id: 1, result: s.genesisHash });
      case 'getSlot':
        return json({ jsonrpc: '2.0', id: 1, result: s.slot });
      case 'getBlockTime':
        return json({ jsonrpc: '2.0', id: 1, result: params[0] === s.slot ? s.blockTime : null });
      case 'getMultipleAccounts': {
        const asked = params[0] as string[];
        if (asked.length > SOLANA_ACCOUNTS_PER_CALL) return json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'A maximum of 10 accounts is allowed.' } });
        return json({ jsonrpc: '2.0', id: 1, result: { context, value: asked.map((a) => serve(s.accounts.get(a) ?? null)) } });
      }
      case 'getAccountInfo':
        return json({ jsonrpc: '2.0', id: 1, result: { context, value: serve(s.accounts.get(params[0] as string) ?? null) } });
      default:
        return json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } });
    }
  }) as typeof fetch;
  return { fetch: fetchFn, states, seen };
}
