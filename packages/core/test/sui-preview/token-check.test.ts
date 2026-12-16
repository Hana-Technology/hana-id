// The Sui token send's check (phase 3b): the exact-change rule, row by row, off by one unit or one MIST in both
// directions; types compared parsed; what can't be held to the rule ("can't check"); and how two providers' readings
// combine (the recipient first, then phase 2's agreement). Runs are read from the official encoder's bytes.
import { describe, expect, it } from 'vitest';
import { SUI_MAX_CHECKPOINT_GAP } from '../../src/sui-preview/agree.ts';
import { parseSimulation } from '../../src/sui-preview/messages.ts';
import { agreeSuiTokenReads, canonicalSuiType, suiCoinObjectType, suiTokenVerdict } from '../../src/sui-preview/token-check.ts';
import { sameSuiTokenCheck, suiTokenCheckHolds } from '../../src/sui-preview/token-view.ts';
import type { SuiTokenCheck, SuiTokenProviderRead } from '../../src/sui-preview/types.ts';
import {
  AMOUNT,
  BALANCE_SEND,
  COIN_A,
  COIN_B,
  COIN_OF_T,
  GAS_COIN,
  RECIPIENT,
  TESTNET_USDC,
  TOKEN_FEE,
  TOKEN_SEND,
  type TokenExecuted,
  USER_ADDRESS,
  accumulator,
  addressOwner,
  c0Written,
  c1Merged,
  gasCoinKept,
  newCoin,
  runOf,
  tokenAnswer,
  tokenExecuted,
} from './token-fixtures.ts';

const FRAMEWORK = `0x${'0'.repeat(63)}2`;
const SUI = `${FRAMEWORK}::sui::SUI`;
const OTHER = `0x${'09'.repeat(32)}`;
const COPY = `0x${'de'.repeat(32)}::usdc::USDC`;
const MERGE = 1;

const edit = (f: (t: TokenExecuted) => void): TokenExecuted => {
  const t = tokenExecuted();
  f(t);
  return t;
};
const verdict = (f: (t: TokenExecuted) => void = () => undefined, send = TOKEN_SEND) => suiTokenVerdict(send, runOf(edit(f)));
const changed = (t: TokenExecuted) => t.effects.changedObjects;
/** A fixture object's id: the generated type leaves it optional, so a fixture without one fails here, not later. */
function idOf(o: { readonly objectId?: string }): string {
  const id = o.objectId;
  if (id === undefined) throw new Error('token-check.test: a fixture object without its id');
  return id;
}
const NEW_COIN_ID = idOf(newCoin());
const at = (t: TokenExecuted, id: string) => changed(t).find((o) => o.objectId === id) as NonNullable<ReturnType<typeof changed>[number]>;
const balance = (t: TokenExecuted, i: number) => t.balanceChanges[i] as { address?: string; coinType?: string; amount?: string };

describe('canonicalSuiType: a provider’s type, in Sui’s one spelling', () => {
  it.each([
    ['0x2::sui::SUI', SUI],
    [SUI, SUI],
    ['0x0000000000000000000000000000000000000000000000000000000000000002::SUI::SUI', `${FRAMEWORK}::SUI::SUI`],
    [TESTNET_USDC.toUpperCase().replace('0XA1EC', '0xA1EC').replace('::USDC::USDC', '::usdc::USDC'), TESTNET_USDC],
    [`0x2::coin::Coin<${TESTNET_USDC}>`, COIN_OF_T],
    ['0x2::table::Table<u64,vector<0x2::sui::SUI>>', `${FRAMEWORK}::table::Table<u64, vector<${SUI}>>`],
    ['0x2::table::Table<u64, address>', `${FRAMEWORK}::table::Table<u64, address>`],
    ['u8', 'u8'],
    ['vector<u8>', 'vector<u8>'],
    ['0x2::m::_x', `${FRAMEWORK}::m::_x`],
  ])('%s', (text, canonical) => {
    expect(canonicalSuiType(text)).toBe(canonical);
  });

  it.each([
    [''],
    ['SUI'],
    ['0x2::sui'],
    ['0x2::sui::SUI '],
    [' 0x2::sui::SUI'],
    ['0x2::sui::SUI<>'],
    ['0x2::coin::Coin<0x2::sui::SUI'],
    ['0x2::coin::Coin<0x2::sui::SUI>>'],
    ['0x2::sui::SU-I'],
    ['0x2::sui::1SUI'],
    ['0x2::_::SUI'],
    ['0xg::sui::SUI'],
    [`0x${'1'.repeat(65)}::sui::SUI`],
    ['u7'],
    ['vector<>'],
    ['0x2::coin::Coin<u8,,u8>'],
    [`${'vector<'.repeat(18)}u8${'>'.repeat(18)}`],
  ])('not a type: %j', (text) => {
    expect(canonicalSuiType(text)).toBeNull();
  });

  it('the coin object’s type', () => {
    expect(suiCoinObjectType(TESTNET_USDC)).toBe(COIN_OF_T);
  });
});

describe('the exact-change rule', () => {
  it('the send exactly: exact (the reader’s own run of the official encoder’s bytes)', () => {
    expect(verdict()).toBe('exact');
    // object_type is kept on every changed object.
    const sim = parseSimulation(tokenAnswer());
    expect(sim.ok && sim.changed.map((o) => o.objectType)).toEqual([`${FRAMEWORK}::coin::Coin<${SUI}>`, COIN_OF_T, COIN_OF_T, COIN_OF_T]);
  });

  describe('the fee', () => {
    it('at the gas budget: exact; one MIST over: not exact', () => {
      const atBudget = (extra: bigint) => (t: TokenExecuted) => {
        t.effects.gasUsed = { ...t.effects.gasUsed, computationCost: 1_000_000n + 3_000_000n + extra };
        balance(t, 2).amount = String(-(5_000_000n + extra));
      };
      expect(verdict(atBudget(0n))).toBe('exact');
      expect(verdict(atBudget(1n))).toBe('not_exact');
    });

    it('more rebate than cost (many coins merged): the user’s SUI up by exactly that, exact', () => {
      expect(
        verdict((t) => {
          t.effects.gasUsed = { ...t.effects.gasUsed, storageRebate: 4_000_000n };
          balance(t, 2).amount = '500000';
        }),
      ).toBe('exact');
    });

    it('a fee of 0: no SUI entry, exact; a SUI entry of 0 or any amount then: not exact', () => {
      const zero = (t: TokenExecuted) => {
        t.effects.gasUsed = { ...t.effects.gasUsed, storageRebate: 3_500_000n };
      };
      expect(
        verdict((t) => {
          zero(t);
          t.balanceChanges.splice(2, 1);
        }),
      ).toBe('exact');
      expect(
        verdict((t) => {
          zero(t);
          balance(t, 2).amount = '0';
        }),
      ).toBe('not_exact');
    });
  });

  describe('the balance changes: exactly three, each to the unit', () => {
    it.each([
      ['the user’s token, one unit more out', 0, -AMOUNT - 1n],
      ['the user’s token, one unit less out', 0, -AMOUNT + 1n],
      ['the recipient’s token, one unit more in', 1, AMOUNT + 1n],
      ['the recipient’s token, one unit less in', 1, AMOUNT - 1n],
      ['the user’s SUI, one MIST more out', 2, -TOKEN_FEE - 1n],
      ['the user’s SUI, one MIST less out', 2, -TOKEN_FEE + 1n],
    ])('%s: not exact', (_, i, amount) => {
      expect(verdict((t) => (balance(t, i).amount = String(amount)))).toBe('not_exact');
    });

    it.each([
      ['a fourth change (someone else gains SUI)', (t: TokenExecuted) => t.balanceChanges.push({ address: OTHER, coinType: SUI, amount: '1' })],
      ['a fourth change (the user loses another token)', (t: TokenExecuted) => t.balanceChanges.push({ address: USER_ADDRESS, coinType: COPY, amount: '-1' })],
      ['the recipient’s change missing', (t: TokenExecuted) => t.balanceChanges.splice(1, 1)],
      ['the user’s token change missing', (t: TokenExecuted) => t.balanceChanges.splice(0, 1)],
      ['the user’s SUI change missing', (t: TokenExecuted) => t.balanceChanges.splice(2, 1)],
      ['the same change twice instead of the SUI one', (t: TokenExecuted) => t.balanceChanges.splice(2, 1, { ...t.balanceChanges[0]! })],
      ['the token changes in another token (a copy of USDC)', (t: TokenExecuted) => [0, 1].forEach((i) => (balance(t, i).coinType = COPY))],
      ['the recipient gets SUI instead', (t: TokenExecuted) => (balance(t, 1).coinType = SUI)],
      ['the tokens go to another address', (t: TokenExecuted) => (balance(t, 1).address = OTHER)],
      ['the fee paid by another address', (t: TokenExecuted) => (balance(t, 2).address = OTHER)],
      ['a coin type that isn’t a type', (t: TokenExecuted) => (balance(t, 0).coinType = `${TESTNET_USDC}>`)],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });

    it('types compared parsed, not as text: SUI written short, the token’s package in upper case', () => {
      expect(
        verdict((t) => {
          balance(t, 0).coinType = TESTNET_USDC.replace('0xa1ec7fc0', '0xA1EC7FC0');
          balance(t, 2).coinType = SUI;
        }),
      ).toBe('exact');
    });
  });

  describe('c0 (split from)', () => {
    it.each([
      ['of another type (a copy of USDC)', (t: TokenExecuted) => (at(t, COIN_A.objectId).objectType = `${FRAMEWORK}::coin::Coin<${COPY}>`)],
      ['of SUI', (t: TokenExecuted) => (at(t, COIN_A.objectId).objectType = `${FRAMEWORK}::coin::Coin<${SUI}>`)],
      ['not a coin', (t: TokenExecuted) => (at(t, COIN_A.objectId).objectType = TESTNET_USDC)],
      ['ending with another owner', (t: TokenExecuted) => (at(t, COIN_A.objectId).outputOwner = addressOwner(OTHER))],
      ['ending with the recipient', (t: TokenExecuted) => (at(t, COIN_A.objectId).outputOwner = addressOwner(RECIPIENT))],
      ['not the user’s before', (t: TokenExecuted) => (at(t, COIN_A.objectId).inputOwner = addressOwner(OTHER))],
      ['deleted', (t: TokenExecuted) => Object.assign(at(t, COIN_A.objectId), { outputState: 1, idOperation: 3, outputOwner: undefined })],
      ['missing', (t: TokenExecuted) => changed(t).splice(1, 1)],
      ['listed twice', (t: TokenExecuted) => changed(t).push(c0Written())],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });

    it('its type left out: can’t check (never a guess)', () => {
      expect(verdict((t) => delete at(t, COIN_A.objectId).objectType)).toBe('cannot');
    });
  });

  describe('c1…ck (merged)', () => {
    it.each([
      ['not deleted (kept by the user)', (t: TokenExecuted) => Object.assign(at(t, COIN_B.objectId), { outputState: 2, idOperation: 1, outputOwner: addressOwner(USER_ADDRESS) })],
      ['given to the recipient', (t: TokenExecuted) => Object.assign(at(t, COIN_B.objectId), { outputState: 2, idOperation: 1, outputOwner: addressOwner(RECIPIENT) })],
      ['missing', (t: TokenExecuted) => changed(t).splice(2, 1)],
      ['listed twice', (t: TokenExecuted) => changed(t).push(c1Merged())],
      ['gone but not deleted', (t: TokenExecuted) => Object.assign(at(t, COIN_B.objectId), { idOperation: 1 })],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });
  });

  describe('the gas coins', () => {
    it('merged away (deleted): exact', () => {
      expect(verdict((t) => Object.assign(at(t, GAS_COIN.objectId), { outputState: 1, idOperation: 3, outputOwner: undefined }))).toBe('exact');
    });

    it.each([
      ['ending with another owner', (t: TokenExecuted) => (at(t, GAS_COIN.objectId).outputOwner = addressOwner(OTHER))],
      ['not the user’s before', (t: TokenExecuted) => (at(t, GAS_COIN.objectId).inputOwner = addressOwner(OTHER))],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });
  });

  describe('created objects: exactly one Coin<T>, the recipient’s', () => {
    it.each([
      ['of another type', (t: TokenExecuted) => (at(t, NEW_COIN_ID).objectType = `${FRAMEWORK}::coin::Coin<${COPY}>`)],
      ['owned by another address', (t: TokenExecuted) => (at(t, NEW_COIN_ID).outputOwner = addressOwner(OTHER))],
      ['owned by the user', (t: TokenExecuted) => (at(t, NEW_COIN_ID).outputOwner = addressOwner(USER_ADDRESS))],
      ['shared', (t: TokenExecuted) => (at(t, NEW_COIN_ID).outputOwner = { kind: 3 })],
      ['none', (t: TokenExecuted) => changed(t).splice(3, 1)],
      ['a second one', (t: TokenExecuted) => changed(t).push({ ...newCoin(), objectId: `0x${'cf'.repeat(32)}` })],
      ['a second one of the user’s', (t: TokenExecuted) => changed(t).push({ ...newCoin(), objectId: `0x${'cf'.repeat(32)}`, outputOwner: addressOwner(USER_ADDRESS) })],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });

    it('its type left out: can’t check', () => {
      expect(verdict((t) => delete at(t, NEW_COIN_ID).objectType)).toBe('cannot');
    });

    it('a mismatch elsewhere wins over a type left out (red, not "can’t check")', () => {
      expect(
        verdict((t) => {
          delete at(t, NEW_COIN_ID).objectType;
          balance(t, 1).amount = String(AMOUNT - 1n);
        }),
      ).toBe('not_exact');
    });
  });

  describe('any other object', () => {
    it.each([
      ['another of the user’s objects changed', (t: TokenExecuted) => changed(t).push({ ...c0Written(), objectId: `0x${'77'.repeat(32)}` })],
      ['another of the user’s objects deleted', (t: TokenExecuted) => changed(t).push({ ...c1Merged(), objectId: `0x${'77'.repeat(32)}` })],
      ['an object ending with an address as owner', (t: TokenExecuted) => changed(t).push({ ...newCoin(), objectId: `0x${'78'.repeat(32)}`, idOperation: 1, inputState: 2, inputOwner: { kind: 3 } })],
      ['an object handed to the user', (t: TokenExecuted) => changed(t).push({ ...newCoin(), objectId: `0x${'78'.repeat(32)}`, idOperation: 1, inputState: 2, inputOwner: addressOwner(OTHER), outputOwner: addressOwner(USER_ADDRESS) })],
      ['a shared object written', (t: TokenExecuted) => changed(t).push({ objectId: `0x${'79'.repeat(32)}`, inputState: 2, inputOwner: { kind: 3 }, outputState: 2, outputOwner: { kind: 3 }, idOperation: 1 })],
    ])('%s: not exact', (_, f) => {
      expect(verdict(f)).toBe('not_exact');
    });

    it('an accumulator write on a send that pays its fee with a gas coin: not exact, even one that is the fee’s own shape', () => {
      expect(verdict((t) => changed(t).push(accumulator()))).toBe('not_exact');
    });

    it('the review’s forgery: a coin-form send whose run also credits another address 1,000,000,000 USDC through an accumulator write: not exact', () => {
      const credit = { ...accumulator(), objectId: `0x${'ad'.repeat(32)}`, accumulatorWrite: { address: OTHER, accumulatorType: `${FRAMEWORK}::balance::Balance<${TESTNET_USDC}>`, operation: MERGE, integerValue: 1_000_000_000n, integerTuple: [] } };
      expect(verdict((t) => changed(t).push(credit))).toBe('not_exact');
      expect(verdict((t) => changed(t).splice(0, 1, accumulator(), credit), BALANCE_SEND)).toBe('not_exact');
    });
  });

  describe('the fee from the SUI address balance: one accumulator write, read', () => {
    const draw = (w: Partial<NonNullable<ReturnType<typeof accumulator>['accumulatorWrite']>> = {}, o: Partial<ReturnType<typeof accumulator>> = {}) => {
      const a = accumulator();
      return { ...a, accumulatorWrite: { ...(a.accumulatorWrite as object), ...w }, ...o };
    };
    const balanceForm = (...objects: ReturnType<typeof accumulator>[]) => verdict((t) => changed(t).splice(0, 1, ...objects), BALANCE_SEND);

    it('no gas coin: the fee’s split from the user’s SUI balance and the SUI change, exact', () => {
      expect(balanceForm(draw())).toBe('exact');
      // Short addresses in the type are the same type.
      expect(balanceForm(draw({ accumulatorType: '0x2::balance::Balance<0x2::sui::SUI>' }))).toBe('exact');
      // No write at all is exact too (the SUI change alone says what left).
      expect(balanceForm()).toBe('exact');
      // A gas coin listed then is any other of the user's objects.
      expect(verdict(() => undefined, BALANCE_SEND)).toBe('not_exact');
    });

    it('a coin reservation pays the fee: the same one write allowed', () => {
      const reserved = { ...TOKEN_SEND, reservation: { amount: TOKEN_FEE, epoch: 1315 } };
      expect(verdict((t) => changed(t).push(accumulator()), reserved)).toBe('exact');
    });

    it.each([
      ['another address’s balance', draw({ address: OTHER })],
      ['the recipient’s balance', draw({ address: RECIPIENT })],
      ['another type (the token’s balance)', draw({ accumulatorType: `${FRAMEWORK}::balance::Balance<${TESTNET_USDC}>` })],
      ['another type (a copy of SUI)', draw({ accumulatorType: `0x${'de'.repeat(32)}::sui::SUI` })],
      ['a type that doesn’t parse', draw({ accumulatorType: 'Balance<SUI>' })],
      ['a merge, not a split', draw({ operation: MERGE })],
      ['an unknown operation', draw({ operation: 0 })],
      ['the fee + 1', draw({ integerValue: TOKEN_FEE + 1n })],
      ['the fee − 1', draw({ integerValue: TOKEN_FEE - 1n })],
      ['no value', draw({ integerValue: undefined })],
      ['an integer tuple instead', draw({ integerValue: undefined, integerTuple: [TOKEN_FEE, 0n] })],
      ['a value of another kind', draw({ valueKind: 2 })],
      ['no write bytes', draw({}, { accumulatorWrite: undefined })],
      ['a shared owner', draw({}, { inputOwner: { kind: 3 }, outputOwner: { kind: 3 } })],
      ['an object owner', draw({}, { outputOwner: { kind: 2, address: OTHER } })],
      ['created', draw({}, { idOperation: 2, outputOwner: addressOwner(RECIPIENT) })],
      ['deleted', draw({}, { idOperation: 3 })],
    ])('a write to %s: not exact', (_, o) => {
      expect(balanceForm(o)).toBe('not_exact');
    });

    it('two writes, even two of the fee’s own shape: not exact', () => {
      expect(balanceForm(draw(), draw({}, { objectId: `0x${'ae'.repeat(32)}` }))).toBe('not_exact');
      expect(balanceForm(draw({ integerValue: TOKEN_FEE / 2n }), draw({ integerValue: TOKEN_FEE / 2n }, { objectId: `0x${'ae'.repeat(32)}` }))).toBe('not_exact');
    });

    it('a write when the fee is 0: not exact', () => {
      const free = (t: TokenExecuted, withDraw = true) => {
        changed(t).splice(0, 1, ...(withDraw ? [draw({ integerValue: 0n })] : []));
        t.effects.gasUsed = { computationCost: 1_000_000n, storageCost: 1_000_000n, storageRebate: 2_000_000n, nonRefundableStorageFee: 0n };
        t.balanceChanges.splice(2, 1);
      };
      expect(verdict(free, BALANCE_SEND)).toBe('not_exact');
      expect(verdict((t) => free(t, false), BALANCE_SEND)).toBe('exact');
    });
  });

  it('one coin, no merge: exact; a coin the send doesn’t name deleted: not exact', () => {
    const one = { ...TOKEN_SEND, coins: TOKEN_SEND.coins.slice(0, 1) };
    expect(verdict((t) => changed(t).splice(2, 1), one)).toBe('exact');
    expect(verdict(() => undefined, one)).toBe('not_exact');
  });
});

describe('the agreement', () => {
  const read = (o: { checkpoint?: bigint; t?: TokenExecuted; sim?: ReturnType<typeof parseSimulation>; recipient?: 'none' | 'object' } = {}): SuiTokenProviderRead => ({
    kind: 'read',
    checkpoint: o.checkpoint ?? 300_000_000n,
    simulation: o.sim ?? parseSimulation(tokenAnswer(o.t ?? tokenExecuted())),
    recipient: o.recipient ?? 'none',
  });
  const fails = (err: string) => ({ ok: false as const, err });
  const agree = (a: SuiTokenProviderRead, b: SuiTokenProviderRead, retried = false) => agreeSuiTokenReads(TOKEN_SEND, a, b, retried);

  it('both exact: exact', () => {
    expect(agree(read(), read())).toEqual({ kind: 'exact' });
  });

  it('both the same mismatch: not exact (red)', () => {
    const t = edit((x) => (balance(x, 0).amount = String(-AMOUNT - 1n)));
    expect(agree(read({ t }), read({ t }))).toEqual({ kind: 'not_exact' });
  });

  it('either unavailable: that; checkpoints too far apart: stale', () => {
    expect(agree({ kind: 'unavailable', why: 'refused' }, read())).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(agree(read(), { kind: 'unavailable', why: 'timeout' })).toEqual({ kind: 'unavailable', why: 'timeout' });
    expect(agree(read(), read({ checkpoint: 300_000_000n + SUI_MAX_CHECKPOINT_GAP }))).toEqual({ kind: 'exact' });
    expect(agree(read(), read({ checkpoint: 300_000_000n + SUI_MAX_CHECKPOINT_GAP + 1n }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('both find an object at the recipient’s address: lost, whatever the runs say (before any "can’t check" or retry)', () => {
    expect(agree(read({ recipient: 'object' }), read({ recipient: 'object' }))).toEqual({ kind: 'lost' });
    const noType = edit((x) => delete at(x, COIN_A.objectId).objectType);
    expect(agree(read({ recipient: 'object', t: noType }), read({ recipient: 'object', t: noType }))).toEqual({ kind: 'lost' });
    expect(agree(read({ recipient: 'object', sim: fails('effects:8:1') }), read({ recipient: 'object' }))).toEqual({ kind: 'lost' });
  });

  it('they differ on the recipient: once more, then disagree', () => {
    expect(agree(read({ recipient: 'object' }), read())).toEqual({ kind: 'retry' });
    expect(agree(read(), read({ recipient: 'object' }), true)).toEqual({ kind: 'disagree' });
  });

  it('their runs differ (phase 2’s rule): once more, then disagree', () => {
    const t = edit((x) => (x.effects.gasUsed = { ...x.effects.gasUsed, computationCost: 1_000_001n }));
    expect(agree(read(), read({ t }))).toEqual({ kind: 'retry' });
    expect(agree(read(), read({ t }), true)).toEqual({ kind: 'disagree' });
    expect(agree(read({ sim: fails('effects:8:1') }), read())).toEqual({ kind: 'retry' });
  });

  it('both say it fails: would fail (the error kept only when both gave the same)', () => {
    expect(agree(read({ sim: fails('effects:29:1') }), read({ sim: fails('effects:29:1') }))).toEqual({ kind: 'would_fail', err: 'effects:29:1' });
    expect(agree(read({ sim: fails('rejected') }), read({ sim: fails('effects:8:1') }))).toEqual({ kind: 'would_fail' });
  });

  it('a run both gave that leaves out a type: unavailable (malformed)', () => {
    const t = edit((x) => delete at(x, COIN_A.objectId).objectType);
    expect(agree(read({ t }), read({ t }))).toEqual({ kind: 'unavailable', why: 'malformed' });
  });
});

describe('what Approve may do', () => {
  const all: SuiTokenCheck[] = [{ kind: 'exact' }, { kind: 'would_fail' }, { kind: 'would_fail', err: 'x' }, { kind: 'not_exact' }, { kind: 'lost' }, { kind: 'disagree' }, { kind: 'unavailable', why: 'refused' }];

  it('held while running and on every result but exact and would fail', () => {
    expect(suiTokenCheckHolds(null)).toBe(true);
    expect(all.map((c) => [c.kind, suiTokenCheckHolds(c)])).toEqual([
      ['exact', false],
      ['would_fail', false],
      ['would_fail', false],
      ['not_exact', true],
      ['lost', true],
      ['disagree', true],
      ['unavailable', true],
    ]);
  });

  it('the same: the same kind (nothing else of a result is shown)', () => {
    for (const a of all) for (const b of all) expect(sameSuiTokenCheck(a, b)).toBe(a.kind === b.kind);
  });
});
