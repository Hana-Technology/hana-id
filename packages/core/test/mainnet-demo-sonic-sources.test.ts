// Sonic in the staff mainnet demo (piece C1): the first switch-on keeps the Solana and Sui legs out. Once a listing has
// the `hub` member the shared reader reads Sui → Sonic and Solana → Sonic swaps, so the demo's own gate refuses both
// even with the Sonic config, and even if their routes were live (the route check forced true here); Base, Arbitrum and
// Stellar → Sonic are not touched by this rule.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode } from '../src/bytes.ts';
import { MAINNET_DEMO, type MainnetDemoPriceBook, assessMainnetDemo, fixedMainnetDemoPrices, mainnetDemoSonicListing, mainnetDemoWithSonic } from '../src/mainnet-demo.ts';
import { KNOWN_TOKENS } from '../src/known-tokens.ts';
import { decodeSolanaTransaction } from '../src/solana/codec.ts';
import * as solanaEntry from '../src/solana/sodax-entry.ts';
import * as suiSodax from '../src/sui/sodax.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import * as suiCodec from '../src/sui/codec.ts';
import SUI_BUILT from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { BUILT_DEPOSITS, NOW_MS as SOLANA_NOW, SOLANA_WALLETS, encodeMessage } from './solana-sodax-fixtures.ts';
import { USER_ADDRESS as SOLANA_USER } from './solana-fixtures.ts';
import { type Captured, fairSubjectOf } from './sodax-subjects.ts';

vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const original = await importOriginal<typeof import('@noble/curves/ed25519')>();
  return { ...original, ed25519: { ...original.ed25519, sign: () => { throw new Error('reached signing primitive'); } } };
});
afterEach(() => vi.restoreAllMocks());

const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, KNOWN_TOKENS.evm[146]));
const fixed = fixedMainnetDemoPrices();
/** Every price live, at the table's: a swap paid out on Sonic is refused while a price it needs is fixed (mainnet-demo-sonic-fixed-s.test.ts). */
const live = { ...fixed, assets: Object.fromEntries(Object.entries(fixed.assets).map(([k, v]) => [k, { ...v, source: 'live' as const }])) } as MainnetDemoPriceBook;
const WALLETS = { evm: PAYOUTS.evmUser, stellar: PAYOUTS.stellarUser, sui: PAYOUTS.suiUser, solana: PAYOUTS.solanaUser };
type SuiPayout = { name: string; fee: string; transactionData: string };
type SolanaPayout = { name: string; fee: string; tx: { from: string; data: string }; relayData: { payload: string } };
const SUI = (PAYOUTS.sui as unknown as SuiPayout[]).filter((t) => t.fee === 'none');
const SOLANA = (PAYOUTS.solana as unknown as SolanaPayout[]).filter((t) => t.fee === 'none');
const suiSubject = (t: SuiPayout): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address: PAYOUTS.suiUser, context: { suiNetwork: 'mainnet' }, bytes: base64Decode(t.transactionData) });
const solanaSubject = (t: SolanaPayout): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address: t.tx.from, context: { solanaNetwork: 'mainnet' }, bytes: encodeMessage(decodeSolanaTransaction(base64Decode(t.tx.data)).message) });
const hex = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
const assessSui = (t: SuiPayout, demo = FULL) => assessMainnetDemo(suiSubject(t), Number(PAYOUTS.nowSeconds.sui) * 1000, fixed, { wallets: WALLETS }, undefined, undefined, demo);
const assessSolana = (t: SolanaPayout, demo = FULL) => assessMainnetDemo(solanaSubject(t), Number(PAYOUTS.nowSeconds.solana) * 1000, fixed, { wallets: WALLETS }, undefined, hex(t.relayData.payload), demo);
const NO_SUI = { ok: false, reason: 'mainnet_demo_unknown_call', detail: 'no live review for this Sui deposit' };
const NO_SOLANA = { ok: false, reason: 'mainnet_demo_unknown_call', detail: 'no live review for this Solana deposit' };

describe('Sui → Sonic and Solana → Sonic: refused by the demo, with the Sonic config on', () => {
  it('every Sui payout on Sonic, with or without its route live', () => {
    expect(SUI.length).toBeGreaterThanOrEqual(10);
    for (const t of SUI) expect(assessSui(t), t.name).toMatchObject(NO_SUI);
    vi.spyOn(suiSodax, 'liveSuiRoute').mockReturnValue(true);
    for (const t of SUI) expect(assessSui(t), t.name).toMatchObject(NO_SUI);
  });

  it('every Solana payout on Sonic, with or without its route live', () => {
    expect(SOLANA.length).toBeGreaterThanOrEqual(10);
    for (const t of SOLANA) expect(assessSolana(t), t.name).toMatchObject(NO_SOLANA);
    vi.spyOn(solanaEntry, 'liveSolanaRoute').mockReturnValue(true);
    for (const t of SOLANA) expect(assessSolana(t), t.name).toMatchObject(NO_SOLANA);
  });

  it('the forced-live route is what these subjects would otherwise reach: the reader reads each as a swap to Sonic', async () => {
    const { readSodaxSuiDeposit } = await import('../src/sodax-deposit.ts');
    const { decodeSuiTransactionData, SUI_MAINNET_CHAIN_IDENTIFIER } = await import('../src/sui/codec.ts');
    const t = SUI[0]!;
    const tx = decodeSuiTransactionData(base64Decode(t.transactionData));
    const r = readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, { listing: FULL, nowMs: Number(PAYOUTS.nowSeconds.sui) * 1000, receivers: { wallets: WALLETS } });
    expect(r.kind === 'swap' && r.swap.toChain).toBe('Sonic');
  });

  it('Base, Arbitrum and Stellar → Sonic are not touched by this rule', () => {
    vi.spyOn(suiSodax, 'liveSuiRoute').mockReturnValue(true);
    vi.spyOn(solanaEntry, 'liveSolanaRoute').mockReturnValue(true);
    const evm = PAYOUTS.evm as unknown as Captured[];
    const stellar = PAYOUTS.stellar as unknown as Captured[];
    for (const name of ['Base ETH → Sonic S', 'Arbitrum ETH → Sonic S', 'Base USDC → Sonic USDC', 'Arbitrum USDC → Sonic WETH']) {
      const c = evm.find((x) => x.name === name && x.fee === 'none')!;
      const r = assessMainnetDemo(fairSubjectOf(c), Number(PAYOUTS.nowSeconds.evm) * 1000, live, { wallets: WALLETS }, undefined, undefined, FULL);
      expect(r.ok ? r.swap?.toChain : r, name).toBe('Sonic');
    }
    const c = stellar.find((x) => x.name === 'Stellar XLM → Sonic S' && x.fee === 'none')!;
    const r = assessMainnetDemo(fairSubjectOf(c), Number(PAYOUTS.nowSeconds.evm) * 1000, live, { wallets: WALLETS }, undefined, undefined, FULL);
    expect(r.ok ? r.swap?.toChain : r).toBe('Sonic');
  });

  it('without the Sonic config the same Sui and Solana payouts are refused as before', () => {
    for (const t of SUI.slice(0, 3)) expect(assessSui(t, MAINNET_DEMO).ok, t.name).toBe(false);
    for (const t of SOLANA.slice(0, 3)) expect(assessSolana(t, MAINNET_DEMO).ok, t.name).toBe(false);
  });

  it('every Solana and Sui demo fixture (not paying out on Sonic) reads the same with or without the Sonic config, routes live or not', () => {
    const suiNow = (Number(SUI_BUILT.deadline) - 600) * 1000;
    const suiWallets = { sui: SUI_BUILT.user, evm: SUI_BUILT.evmUser, stellar: SUI_BUILT.stellarUser };
    const sui = (SUI_BUILT.transactions as { name: string; transactionData: string }[]).map((t) => [t.name, (demo: typeof FULL) => assessMainnetDemo({ kind: 'sui_tx', chain: 'sui', address: SUI_BUILT.user, context: { suiNetwork: 'mainnet' }, bytes: base64Decode(t.transactionData) }, suiNow, fixed, { wallets: suiWallets }, undefined, undefined, demo)] as const);
    const solana = BUILT_DEPOSITS.map((d) => [d.name, (demo: typeof FULL) => assessMainnetDemo({ kind: 'solana_tx', chain: 'solana', address: SOLANA_USER, context: { solanaNetwork: 'mainnet' }, bytes: d.bytes }, SOLANA_NOW, fixed, { wallets: SOLANA_WALLETS }, undefined, d.data, demo)] as const);
    const all = [...sui, ...solana];
    expect(all.length).toBe(SUI_BUILT.transactions.length + BUILT_DEPOSITS.length);
    for (const routesLive of [false, true]) {
      if (routesLive) {
        vi.spyOn(suiSodax, 'liveSuiRoute').mockReturnValue(true);
        vi.spyOn(solanaEntry, 'liveSolanaRoute').mockReturnValue(true);
      }
      let read = 0;
      for (const [name, run] of all) {
        const off = run(MAINNET_DEMO);
        expect(run(FULL), `${name} (routes live: ${routesLive})`).toEqual(off);
        if (off.ok) read++;
      }
      // With the routes live some are read, so the comparison covers signed ones too.
      if (routesLive) expect(read).toBeGreaterThan(0);
    }
  });

  it('the SDK’s Sui → Sonic and Solana → Sonic bridges (USDC paid out on Sonic): refused with the full Sonic listing, routes forced live', () => {
    vi.spyOn(suiSodax, 'liveSuiRoute').mockReturnValue(true);
    vi.spyOn(solanaEntry, 'liveSolanaRoute').mockReturnValue(true);
    const b = BRIDGES as unknown as { evmUser: string; stellarUser: string; suiUser: string; solanaUser: string; nowSeconds: { sui: string; solana: string }; sui: SuiPayout[]; solana: SolanaPayout[] };
    const wallets = { evm: b.evmUser, stellar: b.stellarUser, sui: b.suiUser, solana: b.solanaUser };
    expect([b.sui.length, b.solana.length]).toEqual([2, 2]);
    for (const t of b.sui) {
      const s: ApprovalSubject = { kind: 'sui_tx', chain: 'sui', address: b.suiUser, context: { suiNetwork: 'mainnet' }, bytes: base64Decode(t.transactionData) };
      expect(assessMainnetDemo(s, Number(b.nowSeconds.sui) * 1000, fixed, { wallets }, undefined, undefined, FULL), t.name).toMatchObject(NO_SUI);
    }
    for (const t of b.solana) {
      const r = assessMainnetDemo(solanaSubject(t), Number(b.nowSeconds.solana) * 1000, fixed, { wallets }, undefined, hex(t.relayData.payload), FULL);
      expect(r, t.name).toMatchObject(NO_SOLANA);
    }
    // The reader does read them as bridges to Sonic: the demo's own rule is what refuses them.
    const { decodeSuiTransactionData, SUI_MAINNET_CHAIN_IDENTIFIER } = suiCodec;
    const tx = decodeSuiTransactionData(base64Decode(b.sui[0]!.transactionData));
    const read = readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, { listing: FULL, nowMs: Number(b.nowSeconds.sui) * 1000, receivers: { wallets } });
    expect(read.kind === 'bridge' && read.bridge.toChain).toBe('Sonic');
  });
});
