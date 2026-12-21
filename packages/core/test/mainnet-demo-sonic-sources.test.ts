// Sonic in the staff mainnet demo (piece C1): the first switch-on keeps the Solana and Sui legs out. Once a listing has
// the `hub` member the shared reader reads Sui → Sonic and Solana → Sonic swaps, so the demo's own gate refuses both
// even with the Sonic config, and even if their routes were live (the route check forced true here); Base, Arbitrum and
// Stellar → Sonic are not touched by this rule.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode } from '../src/bytes.ts';
import { MAINNET_DEMO, assessMainnetDemo, fixedMainnetDemoPrices, mainnetDemoSonicListing, mainnetDemoWithSonic } from '../src/mainnet-demo.ts';
import { decodeSolanaTransaction } from '../src/solana/codec.ts';
import * as solanaEntry from '../src/solana/sodax-entry.ts';
import * as suiSodax from '../src/sui/sodax.ts';
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { encodeMessage } from './solana-sodax-fixtures.ts';
import { type Captured, subjectOf } from './sodax-subjects.ts';

vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const original = await importOriginal<typeof import('@noble/curves/ed25519')>();
  return { ...original, ed25519: { ...original.ed25519, sign: () => { throw new Error('reached signing primitive'); } } };
});
afterEach(() => vi.restoreAllMocks());

const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}));
const fixed = fixedMainnetDemoPrices();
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
      const r = assessMainnetDemo(subjectOf(c), Number(PAYOUTS.nowSeconds.evm) * 1000, fixed, { wallets: WALLETS }, undefined, undefined, FULL);
      expect(r.ok ? r.swap?.toChain : r, name).toBe('Sonic');
    }
    const c = stellar.find((x) => x.name === 'Stellar XLM → Sonic S' && x.fee === 'none')!;
    const r = assessMainnetDemo(subjectOf(c), Number(PAYOUTS.nowSeconds.evm) * 1000, fixed, { wallets: WALLETS }, undefined, undefined, FULL);
    expect(r.ok ? r.swap?.toChain : r).toBe('Sonic');
  });

  it('without the Sonic config the same Sui and Solana payouts are refused as before', () => {
    for (const t of SUI.slice(0, 3)) expect(assessSui(t, MAINNET_DEMO).ok, t.name).toBe(false);
    for (const t of SOLANA.slice(0, 3)) expect(assessSolana(t, MAINNET_DEMO).ok, t.name).toBe(false);
  });

  // Piece D4: once D1 is in, its Sui → Sonic and Solana → Sonic bridges (USDC paid out on Sonic) go through this gate too.
  it.todo('D4: D1’s Sui → Sonic and Solana → Sonic bridges are refused with the Sonic config, routes forced live');
});
