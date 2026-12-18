// The token-send check's rule (Solana phase 3b, D1113): every row of the exact-change table off by one unit or one
// lamport in both directions, a new account with a delegate or a close authority, a Rent threshold that isn't 1 or 2,
// preTokenBalances missing or naming another mint, the recipient's kind, and the two providers' agreement (a busy mint,
// a busy recipient, one failing, one unavailable, the slot gap, the one retry).
import { describe, expect, it } from 'vitest';
import { agreeTokenReads, recipientKind, tokenKeyIndex, tokenVerdict, W } from '../../src/solana-preview/token-check.ts';
import { sameTokenCheck, solanaTokenCheckHolds, solanaTokenSetupOverMax } from '../../src/solana-preview/token-view.ts';
import type { SolanaAccountRead, SolanaTokenCheck, SolanaTokenProviderRead } from '../../src/solana-preview/types.ts';
import {
  AMOUNT,
  DEST,
  FEE,
  KEYS,
  MINT,
  SEND,
  SETUP_FEE,
  SOURCE,
  SYSTEM,
  THEIR_TOKENS,
  TO,
  TOKEN,
  TOKEN_2022,
  TOKEN_RENT,
  USER_SOL,
  USER_TOKENS,
  acct,
  afterAccounts,
  beforeAccounts,
  mintData,
  preOf,
  preTokenOf,
  rentData,
  tokenData,
  tokenRead,
} from './token-fixtures.ts';

const keys = KEYS();
const verdict = (r: Extract<SolanaTokenProviderRead, { kind: 'read' }>) => tokenVerdict(SEND, keys, r);
const ok = (r: Extract<SolanaTokenProviderRead, { kind: 'read' }>) => (r.simulation.ok ? r.simulation : (null as never));
/** A reading whose accounts after are the exact ones with `i` replaced. */
const withAfter = (existing: boolean, i: number, a: SolanaAccountRead) => {
  const before = beforeAccounts({ existing });
  const after = afterAccounts(before);
  after[i] = a;
  return tokenRead({ before, after });
};

describe('the keys', () => {
  it('every watched account is found among the message’s keys, the user first', () => {
    const i = tokenKeyIndex(SEND, keys);
    expect(i).not.toBeNull();
    expect(keys[i!.source]).toBe(SOURCE);
    expect(keys[i!.destination]).toBe(DEST);
    expect(i!.user).toBe(0);
  });
  it('a send naming an account the message lacks: none', () => {
    expect(tokenKeyIndex({ ...SEND, destination: SOURCE.replace(/.$/u, '1') }, keys)).toBeNull();
    expect(tokenVerdict({ ...SEND, mint: TO.replace(/.$/u, '1') }, keys, tokenRead())).toEqual({ kind: 'cannot', why: 'unsupported' });
  });
});

describe('exact: a new account (the setup fee) and an existing one (none)', () => {
  it('new: the Rent sysvar’s minimum for 165 bytes, to the lamport', () => {
    expect(verdict(tokenRead())).toEqual({ kind: 'exact', setupFee: SETUP_FEE, opened: true });
  });
  it('existing: no setup fee', () => {
    expect(verdict(tokenRead({ existing: true }))).toEqual({ kind: 'exact', setupFee: 0n, opened: false });
  });
  it('new, at an address already holding some lamports: only the shortfall', () => {
    const before = beforeAccounts({ dest: acct(100_000n) });
    expect(verdict(tokenRead({ before }))).toEqual({ kind: 'exact', setupFee: SETUP_FEE - 100_000n, opened: true });
    const rich = beforeAccounts({ dest: acct(SETUP_FEE + 5n) });
    expect(verdict(tokenRead({ before: rich }))).toEqual({ kind: 'exact', setupFee: 0n, opened: true });
  });
  it('threshold 2 doubles the minimum (mainnet’s old rule)', () => {
    const before = beforeAccounts({ rent: acct(1n, 'Sysvar1111111111111111111111111111111111111', rentData(3480n, 2)) });
    const v = verdict(tokenRead({ before, after: afterAccounts(before, { setupFee: 2_039_280n }) }));
    expect(v).toEqual({ kind: 'exact', setupFee: 2_039_280n, opened: true });
  });
  it('the fee absent from the answer: still measured from the user’s balance', () => {
    expect(verdict(tokenRead({ fee: null }))).toMatchObject({ kind: 'exact' });
  });
  it('a stale delegate key behind a "none" tag (spl-token writes only the tag) is read as no delegate', () => {
    const src = acct(TOKEN_RENT, TOKEN, tokenData({ amount: USER_TOKENS, stale: true }));
    const before = beforeAccounts({ source: src });
    const after = afterAccounts(before);
    after[W.source] = acct(TOKEN_RENT, TOKEN, tokenData({ amount: USER_TOKENS - AMOUNT, stale: true }));
    expect(verdict(tokenRead({ before, after }))).toMatchObject({ kind: 'exact' });
  });
});

describe('not exact: every row off by one, in both directions', () => {
  for (const by of [1n, -1n]) {
    it(`the user’s SOL ${by > 0n ? '+' : '−'}1 lamport (new and existing)`, () => {
      for (const existing of [false, true]) {
        const s = existing ? 0n : SETUP_FEE;
        expect(verdict(withAfter(existing, W.user, acct(USER_SOL - FEE - s + by)))).toEqual({ kind: 'not_exact' });
      }
    });
    it(`the user’s tokens ${by > 0n ? '+' : '−'}1 unit`, () => {
      expect(verdict(withAfter(false, W.source, acct(TOKEN_RENT, TOKEN, tokenData({ amount: USER_TOKENS - AMOUNT + by }))))).toEqual({ kind: 'not_exact' });
    });
    it(`the user’s token account’s lamports ${by > 0n ? '+' : '−'}1`, () => {
      expect(verdict(withAfter(false, W.source, acct(TOKEN_RENT + by, TOKEN, tokenData({ amount: USER_TOKENS - AMOUNT }))))).toEqual({ kind: 'not_exact' });
    });
    it(`the recipient’s existing token account ${by > 0n ? '+' : '−'}1 unit, or its lamports`, () => {
      expect(verdict(withAfter(true, W.destination, acct(TOKEN_RENT, TOKEN, tokenData({ owner: TO, amount: THEIR_TOKENS + AMOUNT + by }))))).toEqual({ kind: 'not_exact' });
      expect(verdict(withAfter(true, W.destination, acct(TOKEN_RENT + by, TOKEN, tokenData({ owner: TO, amount: THEIR_TOKENS + AMOUNT }))))).toEqual({ kind: 'not_exact' });
    });
    it(`the new token account ${by > 0n ? '+' : '−'}1 unit, or its lamports`, () => {
      expect(verdict(withAfter(false, W.destination, acct(SETUP_FEE, TOKEN, tokenData({ owner: TO, amount: AMOUNT + by }))))).toEqual({ kind: 'not_exact' });
      // A different setup fee on both sides (the user paid it too): still not the Rent sysvar's minimum.
      const before = beforeAccounts();
      expect(verdict(tokenRead({ before, after: afterAccounts(before, { setupFee: SETUP_FEE + by }) }))).toEqual({ kind: 'not_exact' });
    });
    it(`the recipient’s SOL ${by > 0n ? '+' : '−'}1 lamport`, () => {
      expect(verdict(withAfter(false, W.recipient, acct(500_000_000n + by)))).toEqual({ kind: 'not_exact' });
    });
    it(`the mint’s lamports ${by > 0n ? '+' : '−'}1`, () => {
      expect(verdict(withAfter(false, W.mint, acct(1_461_600n + by, TOKEN, mintData())))).toEqual({ kind: 'not_exact' });
    });
    it(`the run’s fee ${by > 0n ? '+' : '−'}1`, () => {
      expect(verdict(tokenRead({ fee: FEE + by }))).toEqual({ kind: 'not_exact' });
    });
  }

  it('a new account with a delegate, a close authority, native, frozen, or another owner or mint', () => {
    for (const data of [
      tokenData({ owner: TO, amount: AMOUNT, delegate: TO }),
      tokenData({ owner: TO, amount: AMOUNT, close: TO }),
      tokenData({ owner: TO, amount: AMOUNT, native: 1n }),
      tokenData({ owner: TO, amount: AMOUNT, state: 2 }),
      tokenData({ owner: SEND.from, amount: AMOUNT }),
      tokenData({ owner: TO, amount: AMOUNT, mint: TO }),
      tokenData({ owner: TO, amount: AMOUNT, delegated: 1n }),
    ]) {
      expect(verdict(withAfter(false, W.destination, acct(SETUP_FEE, TOKEN, data)))).toEqual({ kind: 'not_exact' });
    }
  });
  it('the new account owned by another program, or missing after', () => {
    expect(verdict(withAfter(false, W.destination, acct(SETUP_FEE, TOKEN_2022, tokenData({ owner: TO, amount: AMOUNT }))))).toEqual({ kind: 'not_exact' });
    expect(verdict(withAfter(false, W.destination, null))).toEqual({ kind: 'not_exact' });
  });
  it('the user’s token account: a delegate, a close authority or a frozen state appears', () => {
    for (const data of [tokenData({ amount: USER_TOKENS - AMOUNT, delegate: TO }), tokenData({ amount: USER_TOKENS - AMOUNT, close: TO }), tokenData({ amount: USER_TOKENS - AMOUNT, state: 2 })]) {
      expect(verdict(withAfter(false, W.source, acct(TOKEN_RENT, TOKEN, data)))).toEqual({ kind: 'not_exact' });
    }
  });
  it('the existing account: its delegate changes', () => {
    expect(verdict(withAfter(true, W.destination, acct(TOKEN_RENT, TOKEN, tokenData({ owner: TO, amount: THEIR_TOKENS + AMOUNT, delegate: SEND.from }))))).toEqual({ kind: 'not_exact' });
  });
  it('the user’s account stops being a plain System account', () => {
    expect(verdict(withAfter(false, W.user, acct(USER_SOL - FEE - SETUP_FEE, TOKEN)))).toEqual({ kind: 'not_exact' });
    const before = beforeAccounts();
    before[W.user] = acct(USER_SOL, SYSTEM, 'AA==');
    expect(verdict(tokenRead({ before }))).toEqual({ kind: 'not_exact' });
  });
  it('the mint changes owner or decimals', () => {
    expect(verdict(withAfter(false, W.mint, acct(1_461_600n, TOKEN_2022, mintData())))).toEqual({ kind: 'not_exact' });
    expect(verdict(withAfter(false, W.mint, acct(1_461_600n, TOKEN, mintData({ decimals: 7 }))))).toEqual({ kind: 'not_exact' });
  });
});

describe('unsettled: the provider’s two reads don’t line up', () => {
  it('the account was a token account before but not at the run’s start, and the other way round', () => {
    const before = beforeAccounts({ existing: true });
    expect(verdict(tokenRead({ before, preToken: preTokenOf(beforeAccounts()) }))).toEqual({ kind: 'unsettled' });
    const none = beforeAccounts();
    const r = tokenRead({ before: none, preToken: preTokenOf(beforeAccounts({ existing: true })), after: afterAccounts(beforeAccounts({ existing: true })), pre: preOf(beforeAccounts({ existing: true })) });
    expect(verdict(r)).toEqual({ kind: 'unsettled' });
  });
  it('the user’s token account missing before (the run found it)', () => {
    const before = beforeAccounts({ source: null });
    expect(verdict(tokenRead({ before, after: afterAccounts(beforeAccounts()), pre: preOf(beforeAccounts()) }))).toEqual({ kind: 'unsettled' });
  });
  it('the recipient’s or the mint’s bytes changed between the reads (the mint’s supply aside)', () => {
    expect(verdict(withAfter(false, W.recipient, acct(500_000_000n, SYSTEM, 'AAAA')))).toEqual({ kind: 'unsettled' });
    expect(verdict(withAfter(false, W.mint, acct(1_461_600n, TOKEN, mintData({ authority: null }))))).toEqual({ kind: 'unsettled' });
    expect(verdict(withAfter(false, W.mint, acct(1_461_600n, TOKEN, mintData({ supply: 5n }))))).toMatchObject({ kind: 'exact' });
  });
});

describe('can’t check', () => {
  it('a Rent threshold that isn’t exactly 1 or 2', () => {
    for (const t of [1.5, 0, 2.0000001, Number.NaN]) {
      const before = beforeAccounts({ rent: acct(1n, 'Sysvar1111111111111111111111111111111111111', rentData(2575n, t)) });
      expect(verdict(tokenRead({ before }))).toEqual({ kind: 'cannot', why: 'unsupported' });
    }
  });
  it('a Rent sysvar out of shape, or not the sysvar program’s', () => {
    for (const rent of [null, acct(1n, SYSTEM, rentData()), acct(1n, 'Sysvar1111111111111111111111111111111111111', 'AAAA')]) {
      expect(verdict(tokenRead({ before: beforeAccounts({ rent }) }))).toEqual({ kind: 'cannot', why: 'malformed' });
    }
  });
  it('preTokenBalances without the user’s token account, or naming another mint or owner', () => {
    const before = beforeAccounts();
    const [src] = preTokenOf(before);
    for (const preToken of [[], [{ ...src!, mint: TO }], [{ ...src!, owner: TO }]]) {
      expect(verdict(tokenRead({ preToken }))).toEqual({ kind: 'cannot', why: 'malformed' });
    }
    // The recipient's entry naming another owner, and an entry for an account that isn't one of the two.
    const ex = beforeAccounts({ existing: true });
    const [s, d] = preTokenOf(ex);
    expect(verdict(tokenRead({ before: ex, preToken: [s!, { ...d!, owner: SEND.from }] }))).toEqual({ kind: 'cannot', why: 'malformed' });
    expect(verdict(tokenRead({ preToken: [s!, { ...s!, accountIndex: keys.indexOf(MINT) }] }))).toEqual({ kind: 'cannot', why: 'malformed' });
  });
  it('a mint whose bytes are out of shape', () => {
    expect(verdict(withAfter(false, W.mint, acct(1_461_600n, TOKEN, 'AAAA')))).toEqual({ kind: 'cannot', why: 'malformed' });
  });
});

describe('would fail', () => {
  it('the run’s error, as its canonical text', () => {
    expect(verdict(tokenRead({ simulation: { ok: false, err: '{"InstructionError":[1,{"Custom":1}]}' } }))).toEqual({ kind: 'would_fail', err: '{"InstructionError":[1,{"Custom":1}]}' });
  });
});

describe('the recipient’s kind', () => {
  it('unused or a plain wallet; a Token program’s account (lost); anything else (other)', () => {
    expect(recipientKind(null)).toBe('wallet');
    expect(recipientKind(acct(5n))).toBe('wallet');
    expect(recipientKind(acct(5n, TOKEN, mintData()))).toBe('lost');
    expect(recipientKind(acct(5n, TOKEN, tokenData()))).toBe('lost');
    expect(recipientKind(acct(5n, TOKEN_2022, mintData()))).toBe('lost');
    expect(recipientKind(acct(5n, TOKEN_2022, tokenData()))).toBe('lost');
    // Token-2022 with extensions: longer than 165 bytes, its type at byte 165 (1 a mint, 2 a token account).
    const ext = (type: number, size = 200) => Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i === 165 ? type : 0))).toString('base64');
    expect(recipientKind(acct(5n, TOKEN_2022, ext(1)))).toBe('lost');
    expect(recipientKind(acct(5n, TOKEN_2022, ext(2)))).toBe('lost');
    expect(recipientKind(acct(5n, TOKEN_2022, ext(0)))).toBe('other');
    // A multisig (355 bytes, both programs: devnet USDC's mint authority is one, and rightly owns a USDC account): amber.
    expect(recipientKind(acct(5n, TOKEN, ext(0, 355)))).toBe('other');
    expect(recipientKind(acct(5n, TOKEN_2022, ext(2, 355)))).toBe('other');
    expect(recipientKind(acct(5n, SYSTEM, 'AAAA'))).toBe('other');
    expect(recipientKind(acct(5n, 'BPFLoaderUpgradeab1e11111111111111111111111', ''))).toBe('other');
    expect(recipientKind(acct(5n, SYSTEM, '', true))).toBe('other');
  });
  it('an address off the curve (no private key: a token account, a program’s address) is never a normal wallet', () => {
    // SOURCE and DEST are program-derived (off the curve) by construction; TO is a key pair's (on it).
    expect(recipientKind(null, DEST)).toBe('other');
    expect(recipientKind(acct(5n), SOURCE)).toBe('other');
    expect(recipientKind(null, TO)).toBe('wallet');
    // Off the curve and a token account: lost, red.
    expect(recipientKind(acct(5n, TOKEN, tokenData()), DEST)).toBe('lost');
  });
  it('PR 470’s review: a recipient that is a token account not in the request (it passes the bytes rule) is lost, red, Approve off', () => {
    const offCurve = SOURCE.replace(/.$/u, '2');
    const before = beforeAccounts({ recipient: acct(TOKEN_RENT, TOKEN, tokenData({ owner: offCurve })) });
    // As a real node answers: every token account among the keys has a preTokenBalances entry, the recipient's too.
    const preToken = [...preTokenOf(before), { accountIndex: keys.indexOf(TO), mint: MINT, owner: offCurve, amount: 0n }];
    const r = tokenRead({ before, preToken });
    expect(tokenVerdict(SEND, keys, r).kind).not.toBe('cannot');
    const check = agreeTokenReads(SEND, keys, r, r, false);
    expect(check).toEqual({ kind: 'lost' });
    expect(solanaTokenCheckHolds(check as SolanaTokenCheck)).toBe(true);
    // Lost comes before "can't check": a reading the rule can't hold (an out-of-shape Rent sysvar) is still red.
    const odd = tokenRead({ before: beforeAccounts({ recipient: before[W.recipient] ?? null, rent: null }), preToken });
    expect(tokenVerdict(SEND, keys, odd).kind).toBe('cannot');
    expect(agreeTokenReads(SEND, keys, odd, odd, false)).toEqual({ kind: 'lost' });
    // Only one provider says lost: never red on one answer; asked again, then disagree.
    expect(agreeTokenReads(SEND, keys, r, tokenRead(), true)).toEqual({ kind: 'disagree' });
  });
  it('an unused off-curve recipient through the agreement: exact, but amber (other)', () => {
    const send = { ...SEND, to: DEST };
    const r = tokenRead();
    expect(agreeTokenReads(send, keys, r, r, false)).toMatchObject({ recipient: 'other' });
  });
});

describe('two providers', () => {
  const a = tokenRead();
  it('both exact: the result, with the setup fee and the recipient’s kind', () => {
    expect(agreeTokenReads(SEND, keys, a, tokenRead({ beforeSlot: 1001, slot: 1003 }), false)).toEqual({ kind: 'exact', setupFee: SETUP_FEE, opened: true, recipient: 'wallet' });
  });
  it('a busy mint (its supply differs between the two) and a busy recipient (its SOL differs): still exact', () => {
    const b1 = beforeAccounts({ mint: acct(1_461_600n, TOKEN, mintData({ supply: 77n })), recipient: acct(900_000_000n) });
    expect(agreeTokenReads(SEND, keys, a, tokenRead({ before: b1 }), false)).toMatchObject({ kind: 'exact', setupFee: SETUP_FEE });
  });
  it('the recipient isn’t a plain wallet: exact, its kind carried', () => {
    const before = beforeAccounts({ recipient: acct(5n, 'BPFLoaderUpgradeab1e11111111111111111111111', 'AAAA') });
    const r = tokenRead({ before });
    expect(agreeTokenReads(SEND, keys, r, r, false)).toMatchObject({ kind: 'exact', recipient: 'other' });
  });
  it('both say the recipient is a mint or token account: lost, whatever the run says', () => {
    const before = beforeAccounts({ recipient: acct(5n, TOKEN, mintData()) });
    const r = tokenRead({ before });
    expect(agreeTokenReads(SEND, keys, r, r, false)).toEqual({ kind: 'lost' });
    const failing = tokenRead({ before, simulation: { ok: false, err: '"X"' } });
    expect(agreeTokenReads(SEND, keys, failing, failing, false)).toEqual({ kind: 'lost' });
  });
  it('one says lost and the other doesn’t: retry, then disagree', () => {
    const r = tokenRead({ before: beforeAccounts({ recipient: acct(5n, TOKEN, mintData()) }) });
    expect(agreeTokenReads(SEND, keys, a, r, false)).toEqual({ kind: 'retry', minContextSlot: 1002 });
    expect(agreeTokenReads(SEND, keys, a, r, true)).toEqual({ kind: 'disagree' });
  });
  it('both not exact: not exact', () => {
    const r = tokenRead({ fee: FEE + 1n });
    expect(agreeTokenReads(SEND, keys, r, r, false)).toEqual({ kind: 'not_exact', recipient: 'wallet' });
  });
  it('both would fail: the error kept only when the same', () => {
    const f = (err: string) => tokenRead({ simulation: { ok: false, err } });
    expect(agreeTokenReads(SEND, keys, f('"A"'), f('"A"'), false)).toEqual({ kind: 'would_fail', recipient: 'wallet', err: '"A"' });
    expect(agreeTokenReads(SEND, keys, f('"A"'), f('"B"'), false)).toEqual({ kind: 'would_fail', recipient: 'wallet' });
  });
  it('one fails and one doesn’t; exact with different setup fees; one unsettled: retry, then disagree', () => {
    const fails = tokenRead({ simulation: { ok: false, err: '"A"' } });
    const funded = tokenRead({ before: beforeAccounts({ dest: acct(10n) }) });
    const unsettled = tokenRead({ before: beforeAccounts({ existing: true }), preToken: preTokenOf(beforeAccounts()) });
    for (const b of [fails, funded, unsettled, tokenRead({ fee: FEE + 1n })]) {
      expect(agreeTokenReads(SEND, keys, a, b, false)).toMatchObject({ kind: 'retry' });
      expect(agreeTokenReads(SEND, keys, a, b, true)).toEqual({ kind: 'disagree' });
    }
  });
  it('the user’s own two accounts read differently, before or after: retry', () => {
    const b1 = beforeAccounts();
    b1[W.user] = acct(USER_SOL + 1n);
    const b = tokenRead({ before: b1, pre: ok(a).pre as bigint[], after: ok(a).after as SolanaAccountRead[] });
    expect(agreeTokenReads(SEND, keys, a, b, false)).toMatchObject({ kind: 'retry' });
    const b2 = beforeAccounts();
    b2[W.source] = acct(TOKEN_RENT, TOKEN, tokenData({ amount: USER_TOKENS + 1n }));
    expect(agreeTokenReads(SEND, keys, a, tokenRead({ before: b2, preToken: preTokenOf(beforeAccounts()) }), false)).toMatchObject({ kind: 'retry' });
  });
  it('either unavailable or can’t check: unavailable, with its reason; one answer alone is never used', () => {
    for (const why of ['refused', 'timeout', 'too_large', 'malformed', 'network', 'chain'] as const) {
      expect(agreeTokenReads(SEND, keys, a, { kind: 'unavailable', why }, false)).toEqual({ kind: 'unavailable', why });
      expect(agreeTokenReads(SEND, keys, { kind: 'unavailable', why }, a, false)).toEqual({ kind: 'unavailable', why });
    }
    const odd = tokenRead({ before: beforeAccounts({ rent: acct(1n, 'Sysvar1111111111111111111111111111111111111', rentData(2575n, 1.5)) }) });
    expect(agreeTokenReads(SEND, keys, a, odd, false)).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });
  it('more than 32 slots apart: stale', () => {
    expect(agreeTokenReads(SEND, keys, a, tokenRead({ beforeSlot: 1100, slot: 1102 }), false)).toEqual({ kind: 'unavailable', why: 'stale' });
  });
});

describe('what Approve may do (D1113 points 5 and 7)', () => {
  const all: SolanaTokenCheck[] = [
    { kind: 'exact', setupFee: 0n, opened: false, recipient: 'wallet' },
    { kind: 'would_fail', recipient: 'wallet' },
    { kind: 'not_exact', recipient: 'wallet' },
    { kind: 'lost' },
    { kind: 'disagree' },
    { kind: 'unavailable', why: 'refused' },
  ];
  it('on only for exact and would-fail; off while running and for everything else', () => {
    expect(solanaTokenCheckHolds(null)).toBe(true);
    expect(all.map((c) => solanaTokenCheckHolds(c))).toEqual([false, false, true, true, true, true]);
  });
  it('the re-check goes through only on the same result', () => {
    const e = { kind: 'exact', setupFee: 0n, opened: false, recipient: 'wallet' } as const;
    expect(sameTokenCheck(e, { ...e })).toBe(true);
    expect(sameTokenCheck(e, { ...e, setupFee: 1n })).toBe(false);
    expect(sameTokenCheck(e, { ...e, opened: true })).toBe(false);
    expect(sameTokenCheck(e, { ...e, recipient: 'other' })).toBe(false);
    expect(sameTokenCheck({ kind: 'would_fail', recipient: 'wallet', err: 'a' }, { kind: 'would_fail', recipient: 'wallet' })).toBe(true);
    expect(sameTokenCheck(e, { kind: 'would_fail', recipient: 'wallet' })).toBe(false);
    expect(sameTokenCheck({ kind: 'disagree' }, { kind: 'disagree' })).toBe(true);
    expect(sameTokenCheck({ kind: 'unavailable', why: 'refused' }, { kind: 'disagree' })).toBe(false);
  });
});

describe('fixture sanity', () => {
  it('the setup fee is (128 + 165) × 2,575', () => {
    expect(SETUP_FEE).toBe(293n * 2575n);
  });
  it('the exact fixture moves the amount', () => {
    const r = tokenRead({ existing: true });
    expect(ok(r).after[W.destination]).toEqual(acct(TOKEN_RENT, TOKEN, tokenData({ owner: TO, amount: THEIR_TOKENS + AMOUNT })));
  });
});

describe('solanaTokenSetupOverMax (the mainnet demo counts 2,039,280 lamports for every setup fee)', () => {
  const exact = (setupFee: bigint): SolanaTokenCheck => ({ kind: 'exact', setupFee, opened: setupFee > 0n, recipient: 'wallet' });
  it('true only for an exact send whose agreed fee is above the count', () => {
    expect(solanaTokenSetupOverMax(exact(2_039_281n))).toBe(true);
    expect(solanaTokenSetupOverMax(exact(2_039_280n))).toBe(false);
    expect(solanaTokenSetupOverMax(exact(754_475n))).toBe(false);
    expect(solanaTokenSetupOverMax(exact(0n))).toBe(false);
    expect(solanaTokenSetupOverMax(null)).toBe(false);
    expect(solanaTokenSetupOverMax({ kind: 'would_fail', recipient: 'wallet' })).toBe(false);
    expect(solanaTokenSetupOverMax({ kind: 'not_exact', recipient: 'wallet' })).toBe(false);
  });
});
