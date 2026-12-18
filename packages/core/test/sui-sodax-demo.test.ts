// Offline only. Feed the real review predicate test records, never an override on the signing API.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode, fromHex, toHex } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { summarizeApproval } from '../src/decode/summary.ts';
import { MAINNET_DEMO, assessMainnetDemo, assessMainnetDemoDecoded, assessSui, fixedMainnetDemoPrices, parseMainnetDemoPrices } from '../src/mainnet-demo.ts';
import * as reviews from '../src/reviewed-programs.ts';
import { readSodaxDeposit, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_TESTNET_CHAIN_IDENTIFIER, SUI_REFUSALS, decodeSuiTransactionData, suiPlainSend, suiTransactionDigest } from '../src/sui/codec.ts';
import { signSuiTransfer } from '../src/sui/sign.ts';
import { SUI_TRANSACTION_REFUSALS, suiTokenSend, suiTransaction } from '../src/sui/token.ts';
import REAL from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { OTHER_ADDRESS, PLAIN_BYTES, USER_ADDRESS, USER_SEED } from './sui-fixtures.ts';
import { COIN_A, COIN_B, TESTNET_USDC, UNLISTED, edited, tokenSend } from './sui-token-fixtures.ts';

// Stop at the signing primitive even in a test that reaches it.
vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const original = await importOriginal<typeof import('@noble/curves/ed25519')>();
  return { ...original, ed25519: { ...original.ed25519, sign: () => { throw new Error('reached signing primitive'); } } };
});

const nowMs = (Number(BUILT.deadline) - 600) * 1000;
const wallets = { sui: BUILT.user, evm: BUILT.evmUser, stellar: BUILT.stellarUser };
const receivers = { wallets };
const sodax = { listing: MAINNET_DEMO, chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, receivers, nowMs };
const decode = (s: ApprovalSubject) => decodeApprovalRequest(s, { sodaxSui: sodax });
const subject = (bytes: Uint8Array, address = BUILT.user): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address, context: { suiNetwork: 'mainnet' }, bytes });
const built = (name: string) => subject(base64Decode(BUILT.transactions.find((t) => t.name === name)!.transactionData));
const swap = built('Sui SUI → Base USDC');
const bridge = built('Sui USDC → Base USDC (split)');
const fixed = fixedMainnetDemoPrices();
const assess = (s: ApprovalSubject) => assessMainnetDemo(s, nowMs, fixed, receivers);
const refused = { ok: false, reason: 'mainnet_demo_unknown_call' };
const noEntry = { ...refused, detail: 'no live review for this Sui deposit' };
const gate = reviews.liveReviewedCalls;
const date = '2026-12-17';
const noteSha256 = 'ab'.repeat(32);
const notes = Object.fromEntries(reviews.REVIEWED_PROGRAMS.map((e) => [reviews.reviewNotePath(e, date), noteSha256]));
function reviewed(ids: string[], waiting = false) {
  return reviews.REVIEWED_PROGRAMS.map((e) => ids.includes(e.id) ? {
    ...e, waitsOn: waiting ? e.waitsOn : [],
    review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256, decision: 'D1', entry: e.id, program: e.program, code: e.code },
  } : e);
}
function enable(ids: string[], waiting = false) {
  const list = reviewed(ids, waiting);
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => gate(chain, program, list, notes));
}
afterEach(() => vi.restoreAllMocks());

describe('the opt-in Sui rule', () => {
  it('without the option agrees with the previous dispatch on both networks for sends, refusals and every recorded and built deposit', async () => {
    const sends = [PLAIN_BYTES(), await tokenSend(), await tokenSend({ coins: [COIN_A, COIN_B], coinType: UNLISTED }),
      await tokenSend({ coinType: Object.keys(MAINNET_DEMO.sui.tokens)[0] }), edited(() => {}, { amount: 0n, coinType: TESTNET_USDC })];
    const deposits = [...BUILT.transactions, ...REAL.transactions].map((t) => base64Decode(t.transactionData));
    for (const bytes of [...sends, ...deposits]) {
      const tx = decodeSuiTransactionData(bytes);
      for (const network of ['mainnet', 'testnet'] as const) {
        const tokenish = tx.commands.some((c) => c.kind === 'MoveCall') || tx.inputs.some((i) => i.kind === 'ImmOrOwnedObject' || i.kind === 'FundsWithdrawal');
        const r = tokenish ? suiTokenSend(tx, tx.sender, network) : suiPlainSend(tx, tx.sender, network);
        const before = !r.ok ? r : tokenish ? { ok: true, send: 'token', tokenSend: r.send } : { ok: true, send: 'sui', transfer: r.send };
        expect(suiTransaction(tx, tx.sender, network)).toStrictEqual(before);
        expect(suiTransaction(tx, tx.sender, network, {})).toStrictEqual(before);
        if (network === 'testnet' || sends.includes(bytes)) expect(suiTransaction(tx, tx.sender, network, { sodax })).toStrictEqual(before);
      }
    }
  });

  it('needs both mainnet and its chain identifier, even with an entry', () => {
    enable(['sodax-sui-bridge']);
    expect(() => decodeApprovalRequest(bridge)).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => decodeApprovalRequest(bridge, Object.create({ sodaxSui: sodax }))).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => decode({ ...bridge, context: { suiNetwork: 'testnet' } })).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => decodeApprovalRequest(bridge, { sodaxSui: { ...sodax, chainIdentifier: SUI_TESTNET_CHAIN_IDENTIFIER } })).toThrow(SUI_REFUSALS.sui_move_call);
    expect(decode(bridge)).toMatchObject({ send: 'sodax', network: 'mainnet', deposit: { kind: 'bridge' }, digest: suiTransactionDigest(bridge.bytes) });
    expect(SUI_TRANSACTION_REFUSALS.sui_sodax_changed).toBe('Sodax changed this program since Journear checked it.');
    expect(SUI_TRANSACTION_REFUSALS.sui_reload).toBe('Reload this page and try again.');
  });

  it('rechecks the signer’s own address, opt-in, receivers and live entry independently of the demo', () => {
    // Rebind the SDK-built bridge's sender, gas owner and hub wallet to a public test vector.
    const bytes = fromHex(toHex(bridge.bytes).replaceAll(BUILT.user.slice(2), USER_ADDRESS.slice(2))
      .replaceAll(BUILT.hubWallet.slice(2).toLowerCase(), sodaxHubWalletOf('sui', USER_ADDRESS).slice(2).toLowerCase()));
    const own = { ...sodax, receivers: { wallets: { ...wallets, sui: USER_ADDRESS } } };
    expect(() => signSuiTransfer(USER_SEED, bytes, 'mainnet', { sodax: own })).toThrow(SUI_REFUSALS.sui_move_call);
    enable(['sodax-sui-bridge']);
    expect(assessMainnetDemo(subject(bytes, USER_ADDRESS), nowMs, fixed, own.receivers).ok).toBe(true);
    expect(() => signSuiTransfer(USER_SEED, bytes, 'mainnet')).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => signSuiTransfer(USER_SEED, bytes, 'mainnet', Object.create({ sodax: own }))).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => signSuiTransfer(USER_SEED, bridge.bytes, 'mainnet', { sodax })).toThrow(SUI_REFUSALS.sui_other_sender);
    expect(() => signSuiTransfer(USER_SEED, bytes, 'testnet', { sodax: own })).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => signSuiTransfer(USER_SEED, bytes, 'mainnet', { sodax: { ...own, receivers: 'shown' } })).toThrow(SUI_REFUSALS.sui_move_call);
    expect(() => signSuiTransfer(USER_SEED, bytes, 'mainnet', { sodax: own })).toThrow('reached signing primitive');
  });

  it.each(BUILT.transactions.filter((t) => t.name.includes('whole coin')))('$name needs an independently supplied amount, then the full binding', ({ name }) => {
    enable(['sodax-sui-bridge']);
    const s = built(name);
    const tx = decodeSuiTransactionData(s.bytes);
    expect(assess(s)).toMatchObject(refused);
    const coins = tx.inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
    for (const amount of [0n, -1n, 1n, 1n << 64n]) {
      expect(suiTransaction(tx, BUILT.user, 'mainnet', { sodax: { ...sodax, wholeCoin: { coins, amount } } })).toMatchObject({ ok: false, reason: 'sui_move_call' });
    }
    expect(suiTransaction(tx, BUILT.user, 'mainnet', { sodax })).toMatchObject({ ok: false, reason: 'sui_move_call' });
    const d = decodeApprovalRequest(s, { sodaxSui: { ...sodax, wholeCoin: { coins, amount: 1_000_000n } } });
    expect(d).toMatchObject({ send: 'sodax', deposit: { kind: 'bridge', amount: 1_000_000n } });
    // The demo never reuses the decoded amount: it reads the deposit again, and only with the amount passed to it.
    expect(assessMainnetDemoDecoded(d, s.address, nowMs, fixed, receivers)).toMatchObject(refused);
    // The whole-request reader reads it alike, with the amount the decoder was given (bound to its coins), never a
    // caller's own: without the decoder's, it is unread.
    expect(readSodaxDeposit(d, s.address, sodax)).toMatchObject({ kind: 'bridge', amount: 1_000_000n });
    const { wholeCoin: _w, ...bare } = d as typeof d & { wholeCoin?: unknown };
    expect(readSodaxDeposit(bare as typeof d, s.address, { ...sodax, wholeCoin: { coins, amount: 1_000_000n } } as typeof sodax)).toMatchObject({ kind: 'unread' });
  });
});

describe('demo gate and value', () => {
  it('both actual entries unsigned', () => {
    for (const s of [bridge, swap]) expect(assess(s)).toMatchObject(noEntry);
  });
  it('a signed swap still waiting for S1 and M5f', () => {
    enable(['sodax-sui-swap'], true);
    expect(assess(swap)).toMatchObject(noEntry);
  });
  it('a signed bridge still waiting for M5f', () => {
    enable(['sodax-sui-bridge'], true);
    expect(assess(bridge)).toMatchObject(noEntry);
  });
  it('refuses a deposit off mainnet, both at the network gate and inside the deposit assessment', () => {
    enable(['sodax-sui-swap', 'sodax-sui-bridge']);
    const d = decode(bridge);
    if (d.kind !== 'sui_tx' || d.send !== 'sodax') throw new Error('missing bridge');
    expect(assessMainnetDemoDecoded(d, BUILT.user, nowMs, fixed, receivers).ok).toBe(true);
    expect(assessMainnetDemoDecoded({ ...d, network: 'testnet' } as unknown as typeof d, BUILT.user, nowMs, fixed, receivers)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
    // Past the gate: a request that reads as mainnet once and testnet after is refused by the deposit assessment itself.
    let reads = 0;
    const shifting = Object.defineProperty({ ...d }, 'network', { get: () => (reads++ === 0 ? 'mainnet' : 'testnet') }) as typeof d;
    expect(assessMainnetDemoDecoded(shifting, BUILT.user, nowMs, fixed, receivers)).toMatchObject({ ...refused, detail: 'a Sui deposit for another network' });
    expect(reads).toBe(2);
  });
  it('a live bridge cannot authorize a swap or vice versa', () => {
    enable(['sodax-sui-bridge']);
    expect(assess(bridge).ok).toBe(true);
    expect(assess(swap)).toMatchObject(noEntry);
    enable(['sodax-sui-swap']);
    expect(assess(bridge)).toMatchObject(noEntry);
    expect(assess(swap).ok).toBe(true);
  });
  it.each(BUILT.transactions.filter((t) => !t.name.includes('whole coin')))('$name under its own live source entry', ({ name, amount, reading }) => {
    enable(['sodax-sui-' + reading]);
    const s = built(name);
    const native = name.startsWith('Sui SUI');
    const usdMicros = native ? 3_000_000n : 1_050_000n;
    expect(assess(s)).toMatchObject({
      ok: true, usdMicros: usdMicros + 150_000n, network: { chain: 'sui', network: 'mainnet' },
      movements: [{ what: 'fee', symbol: 'SUI', amount: 50_000_000n, usdMicros: 150_000n }, { what: 'deposit', symbol: native ? 'SUI' : 'USDC', amount: BigInt(amount), usdMicros }],
      [reading]: { toChain: name.split('→ ')[1]!.split(' ')[0] },
    });
    expect(assessMainnetDemo(s, nowMs, fixed, 'shown')).toEqual(assess(s));
    expect(assessMainnetDemo(s, nowMs)).toMatchObject(refused);
  });
  it('a bare deposit has no matching reading, and a supplied amount cannot replace a split', () => {
    enable(['sodax-sui-swap', 'sodax-sui-bridge']);
    const tx = decodeSuiTransactionData(bridge.bytes);
    const coins = tx.inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
    expect(suiTransaction(tx, BUILT.user, 'mainnet', { sodax: { ...sodax, wholeCoin: { coins, amount: 1n } } })).toMatchObject({ ok: true, deposit: { amount: 1_000_000n } });
    const inputs = tx.inputs.map((i) => i.kind === 'Pure' && i.bytes.length > 21 ? { ...i, bytes: Uint8Array.of(0) } : i);
    expect(suiTransaction({ ...tx, inputs }, BUILT.user, 'mainnet', { sodax })).toMatchObject({ ok: false, reason: 'sui_move_call' });
  });

  it('rechecks the sender, destination, gas payment and route even with a passing cached deposit', () => {
    enable(['sodax-sui-bridge']);
    const d = decode(bridge);
    if (d.kind !== 'sui_tx' || d.send !== 'sodax') throw new Error('missing bridge');
    expect(() => assessSui(d, BUILT.user, () => 0n)).toThrow();
    expect(assessMainnetDemoDecoded(d, OTHER_ADDRESS, nowMs, fixed, receivers)).toMatchObject(refused);
    const other = { wallets: { ...wallets, evm: '0x' + '12'.repeat(20) } };
    expect(assessMainnetDemo(bridge, nowMs, fixed, other)).toMatchObject({ reason: 'mainnet_demo_wrong_destination' });
    expect(assessMainnetDemoDecoded(d, BUILT.user, nowMs, fixed, other)).toMatchObject({ reason: 'mainnet_demo_wrong_destination' });
    const check = (tx: typeof d.tx) => assessMainnetDemoDecoded({ ...d, tx }, BUILT.user, nowMs, fixed, receivers);
    expect(check(decodeSuiTransactionData(swap.bytes))).toMatchObject(noEntry);
    expect(check({ ...d.tx, gas: { ...d.tx.gas, payment: [] } })).toMatchObject(refused);
    expect(check({ ...d.tx, gas: { ...d.tx.gas, owner: OTHER_ADDRESS } })).toMatchObject(refused);
    expect(check({ ...d.tx, commands: [] })).toMatchObject(refused);
  });
  it('maps unlisted and wrong destination refusals from real calls', () => {
    for (const t of REAL.transactions.slice(0, 4)) {
      const bytes = base64Decode(t.transactionData);
      const s = subject(bytes, decodeSuiTransactionData(bytes).sender);
      expect(assess(s)).toMatchObject({ reason: t.digest.startsWith('9xc') ? 'mainnet_demo_unpriced' : 'mainnet_demo_wrong_destination' });
    }
  });
  it('at the cap, one more MIST, and a stale fixed SUI fee price', () => {
    enable(['sodax-sui-bridge']);
    const d = decode(bridge);
    if (d.kind !== 'sui_tx' || d.send !== 'sodax') throw new Error('missing bridge');
    const withBudget = (budget: bigint) => assessMainnetDemoDecoded({ ...d, tx: { ...d.tx, gas: { ...d.tx.gas, budget } } }, BUILT.user, nowMs, fixed, receivers);
    expect(withBudget(2_980_000_000n)).toMatchObject({ ok: true, usdMicros: 9_990_000n });
    expect(withBudget(2_980_000_001n)).toMatchObject({ reason: 'mainnet_demo_over_cap', usdMicros: 9_990_001n });
    expect(assessMainnetDemo(bridge, MAINNET_DEMO.validUntilMs, fixed, receivers)).toMatchObject({ reason: 'mainnet_demo_prices_stale' });
  });
  it('runs the 80% floor only with live prices on both sides', () => {
    enable(['sodax-sui-swap']);
    const assets = { ...fixed.assets, SUI: { source: 'live', usdMicros: '2000000' } };
    const book = (a: unknown) => {
      const b = parseMainnetDemoPrices({ atMs: nowMs, assets: a }, nowMs);
      if (!b) throw new Error('bad book');
      return b;
    };
    expect(assessMainnetDemo(swap, nowMs, book(assets), receivers).ok).toBe(true);
    const live = book({ ...assets, USDC: { source: 'live', usdMicros: '1000000' } });
    const mixed = book({ ...assets, SUI: fixed.assets.SUI, USDC: { source: 'live', usdMicros: '1000000' } });
    enable(['sodax-sui-swap', 'sodax-sui-bridge']);
    expect(assessMainnetDemo(bridge, MAINNET_DEMO.validUntilMs, mixed, receivers)).toMatchObject({ reason: 'mainnet_demo_prices_stale' });
    expect(assessMainnetDemo(swap, nowMs, live, receivers)).toMatchObject({ reason: 'mainnet_demo_low_minimum', swapFloor: { inputUsdMicros: 2_000_000n, minimumUsdMicros: 900_000n } });
  });
  it('shows a Sui card only with both ends live and the signing address bound', () => {
    const d = decode(bridge);
    const summary = (ids: string[], own = wallets) => summarizeApproval(d, { address: BUILT.user, nowMs, reviewedPrograms: { own, list: reviewed(ids), notes } });
    const both = ['sodax-sui-bridge', 'sodax-base-bridge'];
    expect(summary([]).explainable).toBe(false);
    expect(summary([both[0]!]).reviewed).toBeUndefined();
    expect(summary(both, { ...wallets, sui: OTHER_ADDRESS }).reviewed).toBeUndefined();
    expect(summary(both)).toMatchObject({ reviewed: true, warnings: [], movements: [{ chain: 'sui', direction: 'out' }, { chain: 'evm', direction: 'in' }] });
  });
});
