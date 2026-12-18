// The mainnet demo's balance line (auth/demo-balance.ts) on Solana and Sui mainnet: read only from the providers given
// (the build's pinned mainnet ones), each first proving it is on mainnet, every one agreeing; anything off is unknown,
// never zero and never one provider's word when two are given. The page's side: solsui-mainnet-window.test.ts.
import { SOLANA_GENESIS_HASH_OF, SUI_CHAIN_IDENTIFIER_OF, solanaTokenAccount } from '@hana-id/core';
import { freshTokenAccount } from '@hana-id/core/solana-preview';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { SOLANA_BALANCE_MAX_BYTES, SUI_BALANCE_COIN_TYPE, readDemoBalance } from '../../src/auth/demo-balance.ts';

const SOLANA = { chain: 'solana', network: 'mainnet' } as const;
const SUI = { chain: 'sui', network: 'mainnet' } as const;
const ME = base58.encode(new Uint8Array(32).fill(5));
const OTHER = base58.encode(new Uint8Array(32).fill(9));
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const A = 'https://solana-a.example';
const B = 'https://solana-b.example.net';
const SUI_ME = `0x${'05'.repeat(32)}`;
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const GA = 'https://sui-a.example';
const GB = 'https://sui-b.example.net';

const json = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });

interface SolanaSide {
  genesis?: string;
  lamports?: bigint;
  /** The token account's bytes: null for none. */
  token?: { mint?: string; owner?: string; amount: bigint; program?: string } | null;
  fail?: boolean;
}

/** Each provider's answers by its URL; records the calls. */
function solanaFetch(sides: Record<string, SolanaSide>) {
  const calls: { url: string; method: string; params: unknown }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { method: string; params: unknown };
    calls.push({ url, method: body.method, params: body.params });
    const s = sides[url];
    if (!s || s.fail) return new Response('busy', { status: 503 });
    if (body.method === 'getGenesisHash') return json(s.genesis ?? SOLANA_GENESIS_HASH_OF.mainnet);
    const t = s.token ?? null;
    const token = t === null ? null : { lamports: 2_039_280, owner: t.program ?? TOKEN_PROGRAM, data: [freshTokenAccount(t.mint ?? USDC, t.owner ?? ME, t.amount), 'base64'], executable: false };
    return json({ context: { slot: 9 }, value: [{ lamports: Number(s.lamports ?? 0n), owner: '11111111111111111111111111111111', data: ['', 'base64'], executable: false }, token] });
  };
  return { calls, fetchFn };
}

describe('readDemoBalance on Solana mainnet', () => {
  it('SOL plus the user’s USDC token account, both providers agreeing, at the table’s prices', async () => {
    // 0.01 SOL ($3.00) and 2 USDC ($2.10).
    const side = { lamports: 10_000_000n, token: { amount: 2_000_000n } };
    const { calls, fetchFn } = solanaFetch({ [A]: side, [B]: side });
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, undefined, { solana: [A, B] })).toEqual({ kind: 'known', usdMicros: 5_100_000n });
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set([A, B]));
    // One read of exactly the user and the user's USDC account, after the genesis hash.
    const reads = calls.filter((c) => c.method === 'getMultipleAccounts');
    expect(reads).toHaveLength(2);
    expect((reads[0]?.params as [string[]])[0]).toEqual([ME, solanaTokenAccount(ME, USDC)]);
  });

  it('no USDC account yet: SOL alone', async () => {
    const side = { lamports: 10_000_000n, token: null };
    const { fetchFn } = solanaFetch({ [A]: side, [B]: side });
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, undefined, { solana: [A, B] })).toEqual({ kind: 'known', usdMicros: 3_000_000n });
  });

  it('the staff demo’s one-provider build: that one provider alone', async () => {
    const { fetchFn } = solanaFetch({ [A]: { lamports: 10_000_000n } });
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, undefined, { solana: [A] })).toEqual({ kind: 'known', usdMicros: 3_000_000n });
  });

  it.each<[string, Record<string, SolanaSide>, string[]]>([
    ['the two disagree', { [A]: { lamports: 10_000_000n }, [B]: { lamports: 10_000_001n } }, [A, B]],
    ['one provider fails', { [A]: { lamports: 10_000_000n }, [B]: { fail: true } }, [A, B]],
    ['both fail', { [A]: { fail: true }, [B]: { fail: true } }, [A, B]],
    ['a provider on devnet (its genesis hash)', { [A]: { lamports: 1n }, [B]: { lamports: 1n, genesis: SOLANA_GENESIS_HASH_OF.devnet } }, [A, B]],
    ['the token account names another owner', { [A]: { token: { amount: 1n, owner: OTHER } }, [B]: { token: { amount: 1n, owner: OTHER } } }, [A, B]],
    ['the token account names another mint', { [A]: { token: { amount: 1n, mint: OTHER } }, [B]: { token: { amount: 1n, mint: OTHER } } }, [A, B]],
    ['the token account is not the Token program’s', { [A]: { token: { amount: 1n, program: OTHER } }, [B]: { token: { amount: 1n, program: OTHER } } }, [A, B]],
    ['the same provider twice', { [A]: { lamports: 1n } }, [A, A]],
    ['three providers', { [A]: {}, [B]: {}, 'https://c.example': {} }, [A, B, 'https://c.example']],
  ])('unknown, never zero: %s', async (_name, sides, urls) => {
    const { fetchFn } = solanaFetch(sides);
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, undefined, { solana: urls })).toEqual({ kind: 'unknown' });
  });

  it('no providers given, or an address that is not Solana’s: unknown, nothing asked', async () => {
    const { calls, fetchFn } = solanaFetch({ [A]: {}, [B]: {} });
    expect(await readDemoBalance(SOLANA, ME, fetchFn)).toEqual({ kind: 'unknown' });
    expect(await readDemoBalance(SOLANA, SUI_ME, fetchFn, undefined, undefined, { solana: [A, B] })).toEqual({ kind: 'unknown' });
    expect(calls).toEqual([]);
  });

  it('an oversized answer (past the shared reader’s cap): unknown, the body never read whole', async () => {
    const huge = `{"jsonrpc":"2.0","id":1,"result":"${'x'.repeat(SOLANA_BALANCE_MAX_BYTES)}"}`;
    const fetchFn = async () => new Response(huge, { status: 200 });
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, undefined, { solana: [A, B] })).toEqual({ kind: 'unknown' });
  });

  it('a read that ignores the abort: still unknown at the limit (the timer races it)', { retry: 0 }, async () => {
    const fetchFn = () => new Promise<Response>(() => undefined);
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, 20, { solana: [A, B] })).toEqual({ kind: 'unknown' });
  });

  it('a provider that never answers: unknown at the limit', async () => {
    const fetchFn = (_url: string, init: RequestInit) => new Promise<Response>((_r, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await readDemoBalance(SOLANA, ME, fetchFn, undefined, 20, { solana: [A, B] })).toEqual({ kind: 'unknown' });
  });
});

// ---- Sui ----

const field = (no: number, bytes: number[]) => [(no << 3) | 2, bytes.length, ...bytes];
const str = (no: number, s: string) => field(no, [...new TextEncoder().encode(s)]);
const varint = (no: number, v: bigint) => {
  const out = [no << 3];
  let x = v;
  while (x >= 0x80n) {
    out.push(Number(x & 0x7fn) | 0x80);
    x >>= 7n;
  }
  out.push(Number(x));
  return out;
};
const grpc = (message: number[]) => {
  const trailer = [...new TextEncoder().encode('grpc-status:0\r\n')];
  const frame = (flag: number, m: number[]) => [flag, 0, 0, (m.length >> 8) & 0xff, m.length & 0xff, ...m];
  return new Response(Uint8Array.from([...frame(0, message), ...frame(0x80, trailer)]), { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } });
};

interface SuiSide {
  chain?: string;
  mist?: bigint;
  usdc?: bigint;
  /** The coin type the answer names for SUI (the type asked by default). */
  suiType?: string;
  fail?: boolean;
}

function suiFetch(sides: Record<string, SuiSide>) {
  const calls: { origin: string; method: string; body: string }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = new TextDecoder().decode(init.body as Uint8Array);
    calls.push({ origin: u.origin, method: u.pathname.slice(1), body });
    const s = sides[u.origin];
    if (!s || s.fail) return new Response('busy', { status: 503 });
    if (u.pathname.endsWith('/GetServiceInfo')) return grpc([...str(1, s.chain ?? SUI_CHAIN_IDENTIFIER_OF.mainnet), ...varint(4, 100n)]);
    const usdc = body.includes('::usdc::USDC');
    const inner = [...str(1, usdc ? SUI_USDC : (s.suiType ?? SUI_BALANCE_COIN_TYPE)), ...varint(3, usdc ? (s.usdc ?? 0n) : (s.mist ?? 0n))];
    return grpc(field(1, inner));
  };
  return { calls, fetchFn };
}

describe('readDemoBalance on Sui mainnet', () => {
  it('SUI plus USDC (GetBalance: address balance and coins), both providers proving mainnet and agreeing', async () => {
    // 1 SUI ($3.00) and 2 USDC ($2.10).
    const side = { mist: 1_000_000_000n, usdc: 2_000_000n };
    const { calls, fetchFn } = suiFetch({ [GA]: side, [GB]: side });
    expect(await readDemoBalance(SUI, SUI_ME, fetchFn, undefined, undefined, { sui: [GA, GB] })).toEqual({ kind: 'known', usdMicros: 5_100_000n });
    expect(new Set(calls.map((c) => c.origin))).toEqual(new Set([GA, GB]));
    expect(calls.filter((c) => c.origin === GA).map((c) => c.method)).toEqual(['sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.StateService/GetBalance', 'sui.rpc.v2.StateService/GetBalance']);
    // Each GetBalance names the user and the coin type.
    expect(calls.filter((c) => c.method.endsWith('GetBalance')).every((c) => c.body.includes(SUI_ME))).toBe(true);
  });

  it.each<[string, Record<string, SuiSide>, string[]]>([
    ['the two disagree', { [GA]: { mist: 1n }, [GB]: { mist: 2n } }, [GA, GB]],
    ['one provider fails', { [GA]: { mist: 1n }, [GB]: { fail: true } }, [GA, GB]],
    ['a provider on testnet (its chain identifier)', { [GA]: {}, [GB]: { chain: SUI_CHAIN_IDENTIFIER_OF.testnet } }, [GA, GB]],
    ['an answer naming another coin type', { [GA]: { suiType: SUI_USDC }, [GB]: { suiType: SUI_USDC } }, [GA, GB]],
    ['one provider only', { [GA]: { mist: 1n } }, [GA]],
    ['the same provider twice', { [GA]: { mist: 1n } }, [GA, GA]],
  ])('unknown, never zero: %s', async (_name, sides, urls) => {
    const { fetchFn } = suiFetch(sides);
    expect(await readDemoBalance(SUI, SUI_ME, fetchFn, undefined, undefined, { sui: urls })).toEqual({ kind: 'unknown' });
  });

  it('no providers given, or an address that is not Sui’s: unknown, nothing asked', async () => {
    const { calls, fetchFn } = suiFetch({ [GA]: {}, [GB]: {} });
    expect(await readDemoBalance(SUI, SUI_ME, fetchFn)).toEqual({ kind: 'unknown' });
    expect(await readDemoBalance(SUI, ME, fetchFn, undefined, undefined, { sui: [GA, GB] })).toEqual({ kind: 'unknown' });
    expect(calls).toEqual([]);
  });
});
