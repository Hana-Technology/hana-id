// The token-send check's strict readers (Solana phase 3b): a mint, a token account and the Rent sysvar from their raw
// bytes; the rent minimum, exact only for thresholds 1 and 2; preTokenBalances and a token send's simulation, with the
// run's start required.
import { describe, expect, it } from 'vitest';
import { SolanaReadError } from '../../src/solana-preview/parse.ts';
import { freshTokenAccount, parseMint, parseRent, parseTokenAccount, parseTokenBalances, parseTokenSimulation, rentMinimum, withoutAmount, withoutSupply } from '../../src/solana-preview/token-parse.ts';
import { DECIMALS, FROM, MINT, TO, acct, mintData, rentData, tokenData } from './token-fixtures.ts';

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
const SYSVAR = 'Sysvar1111111111111111111111111111111111111';
const malformed = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(SolanaReadError);
    return (e as SolanaReadError).why;
  }
  throw new Error('did not throw');
};

describe('a mint', () => {
  it('82 bytes: supply, decimals, initialized', () => {
    expect(parseMint(b64(mintData({ supply: 42n, decimals: 6 })))).toEqual({ supply: 42n, decimals: 6, initialized: true });
  });
  it('any other size, a COption tag that isn’t 0 or 1, an initialized flag that isn’t 0 or 1: out of shape', () => {
    expect(malformed(() => parseMint(new Uint8Array(81)))).toBe('malformed');
    const d = b64(mintData());
    d[0] = 2;
    expect(malformed(() => parseMint(d))).toBe('malformed');
    const e = b64(mintData());
    e[45] = 3;
    expect(malformed(() => parseMint(e))).toBe('malformed');
  });
});

describe('a token account', () => {
  it('165 bytes: mint, owner, amount, delegate, state, native, delegated amount, close authority', () => {
    expect(parseTokenAccount(b64(tokenData({ amount: 9n, delegate: TO, delegated: 3n, close: TO, state: 2 })))).toEqual({
      mint: MINT,
      owner: FROM,
      amount: 9n,
      delegate: TO,
      state: 'frozen',
      native: null,
      delegatedAmount: 3n,
      closeAuthority: TO,
    });
    expect(parseTokenAccount(b64(tokenData({ native: 2_039_280n }))).native).toBe(2_039_280n);
  });
  it('a "none" tag ignores the bytes after it (spl-token writes only the tag)', () => {
    expect(parseTokenAccount(b64(tokenData({ stale: true }))).delegate).toBeNull();
  });
  it('another size, a state past 2, a bad tag: out of shape', () => {
    expect(malformed(() => parseTokenAccount(new Uint8Array(166)))).toBe('malformed');
    const d = b64(tokenData());
    d[108] = 3;
    expect(malformed(() => parseTokenAccount(d))).toBe('malformed');
    const e = b64(tokenData());
    e[129] = 7;
    expect(malformed(() => parseTokenAccount(e))).toBe('malformed');
  });
  it('a just-opened account: exactly the bytes InitializeAccount writes', () => {
    expect(b64(freshTokenAccount(MINT, TO, 25n))).toEqual(b64(tokenData({ owner: TO, amount: 25n })));
    expect(parseTokenAccount(b64(freshTokenAccount(MINT, TO, 25n)))).toMatchObject({ mint: MINT, owner: TO, amount: 25n, state: 'initialized', delegate: null, closeAuthority: null, native: null, delegatedAmount: 0n });
  });
  it('without its amount, and a mint without its supply: only those bytes zeroed', () => {
    const a = b64(tokenData({ amount: 5n }));
    const z = withoutAmount(a);
    expect(z.subarray(64, 72).every((x) => x === 0)).toBe(true);
    expect([...z.subarray(0, 64)]).toEqual([...a.subarray(0, 64)]);
    expect([...a.subarray(64, 72)]).not.toEqual([...z.subarray(64, 72)]);
    const m = withoutSupply(b64(mintData({ supply: 9n })));
    expect(m.subarray(36, 44).every((x) => x === 0)).toBe(true);
    expect(m[44]).toBe(DECIMALS);
  });
});

describe('the Rent sysvar and the minimum', () => {
  it('17 bytes owned by the sysvar program', () => {
    expect(parseRent(acct(1n, SYSVAR, rentData(2575n, 1)))).toEqual({ lamportsPerByteYear: 2575n, threshold: 1 });
    for (const a of [null, acct(1n, 'BPFLoaderUpgradeab1e11111111111111111111111', rentData()), acct(1n, SYSVAR, 'AAAA'), acct(1n, SYSVAR, rentData(), true)]) expect(malformed(() => parseRent(a))).toBe('malformed');
  });
  it('(128 + size) × per byte × threshold, only for 1 or 2; at least 1 lamport', () => {
    expect(rentMinimum({ lamportsPerByteYear: 2575n, threshold: 1 }, 165)).toBe(754_475n);
    expect(rentMinimum({ lamportsPerByteYear: 3480n, threshold: 2 }, 165)).toBe(2_039_280n);
    expect(rentMinimum({ lamportsPerByteYear: 0n, threshold: 1 }, 165)).toBe(1n);
    for (const t of [0, 1.5, 3, 0.9999999999, Number.NaN, Number.POSITIVE_INFINITY]) expect(rentMinimum({ lamportsPerByteYear: 2575n, threshold: t }, 165)).toBeNull();
  });
});

describe('preTokenBalances', () => {
  const entry = (o: Record<string, unknown> = {}) => ({ accountIndex: 1, mint: MINT, owner: FROM, programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', uiTokenAmount: { amount: '25000000', decimals: 6, uiAmount: 25, uiAmountString: '25' }, ...o });
  it('index, mint, owner and the exact amount (the decimal string; uiAmount never read)', () => {
    expect(parseTokenBalances([entry({ uiTokenAmount: { amount: '18446744073709551615', decimals: 6, uiAmount: 1 } })], 8)).toEqual([{ accountIndex: 1, mint: MINT, owner: FROM, amount: 18446744073709551615n }]);
    expect(parseTokenBalances([], 8)).toEqual([]);
  });
  it('out of shape: not a list, an index out of range or twice, an owner missing, an amount not a whole number or past u64', () => {
    for (const v of [
      null,
      {},
      [entry({ accountIndex: 8 })],
      [entry({ accountIndex: -1 })],
      [entry(), entry()],
      [entry({ owner: undefined })],
      [entry({ mint: 'x' })],
      [entry({ uiTokenAmount: { amount: 25 } })],
      [entry({ uiTokenAmount: { amount: '01' } })],
      [entry({ uiTokenAmount: { amount: '-1' } })],
      [entry({ uiTokenAmount: { amount: '1.5' } })],
      [entry({ uiTokenAmount: { amount: '18446744073709551616' } })],
    ]) {
      expect(malformed(() => parseTokenBalances(v, 8))).toBe('malformed');
    }
  });
  it('a token send’s run: the start state required on success (unsupported without it); a failure needs none', () => {
    const value = (o: Record<string, unknown>) => ({ context: { slot: 5 }, value: { err: null, accounts: [null], preBalances: [1, 2], preTokenBalances: [], fee: 5000, ...o } });
    expect(parseTokenSimulation(value({}), 1, 2)).toEqual({ slot: 5, simulation: { ok: true, after: [null], pre: [1n, 2n], fee: 5000n, preToken: [] } });
    expect(malformed(() => parseTokenSimulation(value({ preTokenBalances: undefined }), 1, 2))).toBe('unsupported');
    expect(malformed(() => parseTokenSimulation(value({ preBalances: null }), 1, 2))).toBe('unsupported');
    expect(parseTokenSimulation({ context: { slot: 5 }, value: { err: { InstructionError: [1, { Custom: 1 }] }, accounts: null } }, 1, 2)).toEqual({ slot: 5, simulation: { ok: false, err: '{"InstructionError":[1,{"Custom":1}]}' } });
  });
});
