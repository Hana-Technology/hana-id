// Solana's reviewed entries (piece M6d of the Solana and Sui mainnet plan):
// - the two entries, unsigned (the swap waiting on S1): on Solana mainnet's genesis hash, the asset
//   manager program (on the verified list), the `transfer` with its eleven seats, nothing live by any lookup;
// - their upgrade-watch records: every Solana record the watch keeps, in every entry that delivers on Solana;
// - nothing signed on Solana is read yet: a real Sodax deposit signed on Solana matches no entry and gets no ownAddresses;
// - the payout switch (REVIEWED_SODAX_SOLANA_PAYOUTS), as built and flipped: which entries name Solana's records, and
//   whether a payout on Solana can ever be a card;
// - a card paying out on Solana only with Solana's own entry of that reading live and the user's own Solana address.
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import {
  type ProgramReview,
  REVIEWED_PROGRAMS,
  type ReviewedProgramCall,
  type SodaxReviewedOwn,
  destinationCovered,
  isLiveReviewedCall,
  liveReviewedCalls,
  reviewNotePath,
  sodaxEntries,
  sodaxReviewedReading,
} from '../src/reviewed-programs.ts';
import { SODAX_NETWORKS, sodaxNetworkById } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING, REVIEWED_SODAX_SOLANA_PAYOUTS } from '../src/sodax-hub-assets.ts';
import { sodaxOwnAddresses } from '../src/sodax-own-addresses.ts';
import type { SodaxNetwork } from '../src/sodax-networks.ts';
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { verifiedContract } from '../src/verified-contracts.ts';
import REAL from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import { type Captured, NOW, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';

const AM = 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH';
const CONNECTION = 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB';
/** Circle's USDC mint on Solana (public). */
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_CHAIN = { kind: 'solana', genesisHash: SOLANA_MAINNET_GENESIS_HASH } as const;
const SOLANA_USER = SDK_FIXTURES.solanaUser;
const SUI_USER = SDK_FIXTURES.suiUser;
/** Every Solana record of the upgrade watch (scripts/lib/reviewed-programs-record.ts, piece M6c), in the record's order. */
const SOLANA_RECORDS = [
  'sodax-solana-asset-manager',
  'sodax-solana-connection',
  'sodax-solana-rate-limit',
  'sodax-solana-asset-manager-config',
  'sodax-solana-connection-config',
  'sodax-solana-rate-limit-state',
  'sodax-solana-rate-limit-sol',
  'sodax-solana-rate-limit-usdc',
  'sodax-solana-vault-sol',
  'sodax-solana-vault-usdc',
  'sodax-solana-usdc-account-fee',
  'sodax-solana-multisig',
  'squads-v4-program',
  'sodax-solana-asset-manager-interface',
  'sodax-solana-connection-interface',
  'sodax-solana-rate-limit-interface',
];
const SOLANA_HUB_ASSETS = ['sodax-hub-asset-solana-sol', 'sodax-hub-asset-solana-usdc'];
// Solana's records by the list, not the id: the Squads v4 program's (`squads-v4-program`) has no `sodax-solana-` prefix.
const isSolanaRecord = (id: string) => (SOLANA_RECORDS as readonly string[]).includes(id);

const TEST_DATE = '2026-12-15';
const TEST_HASH = 'ab'.repeat(32);
const reviewOf = (e: ReviewedProgramCall): ProgramReview => Object.freeze({ signer: 'Ting Tze Chuen', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code });
const TEST_NOTES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH])));
/** `list` with the entries named signed and waiting on nothing (a test list only). */
const liveIn = (list: readonly ReviewedProgramCall[], ...ids: string[]): readonly ReviewedProgramCall[] => list.map((e) => (ids.includes(e.id) ? { ...e, review: reviewOf(e), waitsOn: [] } : e));
const live = (...ids: string[]) => liveIn(REVIEWED_PROGRAMS, ...ids);
const EVERY = live(...REVIEWED_PROGRAMS.map((e) => e.id));
const ALL_BUT_SOLANA = live(...REVIEWED_PROGRAMS.filter((e) => e.network !== 'solana').map((e) => e.id));

const fixture = (list: readonly Captured[], name: string): Captured => {
  const c = list.find((x) => x.name === name && (x.fee === undefined || x.fee === 'none'));
  if (!c) throw new Error(`no fixture ${name}`);
  return c;
};
const TO_SOLANA_SWAPS = ['Base USDC → Solana USDC', 'Base ETH → Solana SOL', 'Arbitrum USDC → Solana SOL', 'Stellar XLM → Solana USDC'].map((n) => fixture(SDK_FIXTURES.solsuiSwaps, n));
const TO_SOLANA_BRIDGES = ['Base USDC → Solana USDC', 'Arbitrum USDC → Solana USDC', 'Stellar USDC → Solana USDC'].map((n) => fixture(SDK_FIXTURES.solsuiBridges, n));
const TO_SUI_SWAP = fixture(SDK_FIXTURES.solsuiSwaps, 'Base USDC → Sui USDC');
const WITH_ALL: SodaxReviewedOwn = { ...WALLETS, sui: SUI_USER, solana: SOLANA_USER };

const read = (s: ApprovalSubject, own: SodaxReviewedOwn | null, list: readonly ReviewedProgramCall[], solanaPayouts?: boolean) =>
  sodaxReviewedReading(decodeApprovalRequest(s), s.address, { own, nowMs: NOW, list, notes: TEST_NOTES, ...(solanaPayouts === undefined ? {} : { solanaPayouts }) });

describe('Solana’s two entries (piece M6d), unsigned', () => {
  const solana = REVIEWED_PROGRAMS.filter((e) => e.network === 'solana');

  it('are on Solana mainnet’s genesis hash, call the asset manager program (on the verified list), and are absent', () => {
    expect(solana.map((e) => e.id)).toEqual(['sodax-solana-swap', 'sodax-solana-bridge']);
    const row = sodaxNetworkById('solana');
    expect(row?.kind === 'solana' && row.assetManager.program).toBe(AM);
    for (const e of solana) {
      expect(e.chain).toEqual(SOLANA_CHAIN);
      expect(e.program).toBe(AM);
      expect(verifiedContract(e.chain, e.program)?.name).toBe('Sodax Asset Manager');
      expect(e.function).toBe('transfer(amount: u64, to: bytes, data: bytes) [signer, system_program, config, native_vault, token_vault, signer_token_account, authority, mint, connection, token_program, connection_config]');
      expect(e.review).toBeNull();
      expect(isLiveReviewedCall(e)).toBe(false);
      expect(Object.isFrozen(e) && Object.isFrozen(e.chain) && Object.isFrozen(e.code) && Object.isFrozen(e.sources) && Object.isFrozen(e.waitsOn)).toBe(true);
      // Its own sources beside the shared ones: the SDK version the reader follows, and the chain's pages.
      for (const s of ['https://unpkg.com/@sodax/sdk@2.4.0/dist', 'https://unpkg.com/@sodax/types@2.4.0/dist', `https://solscan.io/account/${AM}`]) expect(e.sources, e.id).toContain(s);
    }
  });

  it('wait on nothing but S1 (the swap) since the window piece: signed, the bridge is live and the swap absent; a signed entry still waiting is absent', () => {
    expect(solana.find((e) => e.reading === 'swap')!.waitsOn).toEqual(['S1']);
    expect(solana.find((e) => e.reading === 'bridge')!.waitsOn).toEqual([]);
    for (const e of solana) {
      expect(isLiveReviewedCall({ ...e, review: reviewOf(e) }, TEST_NOTES), e.id).toBe(e.reading === 'bridge');
      // Any wait keeps a signed entry absent.
      expect(isLiveReviewedCall({ ...e, review: reviewOf(e), waitsOn: ['S1'] }, TEST_NOTES), e.id).toBe(false);
      expect(isLiveReviewedCall({ ...e, review: reviewOf(e), waitsOn: [] }, TEST_NOTES), e.id).toBe(true);
    }
    // As built: unsigned, nothing live.
    expect(liveReviewedCalls(SOLANA_CHAIN, AM)).toEqual([]);
    expect(liveReviewedCalls(SOLANA_CHAIN, AM, REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e) })), TEST_NOTES).map((e) => e.id)).toEqual(['sodax-solana-bridge']);
  });

  it('match only Solana mainnet’s genesis hash and the program’s one spelling', () => {
    expect(liveReviewedCalls(SOLANA_CHAIN, AM, EVERY, TEST_NOTES).map((e) => e.id)).toEqual(['sodax-solana-swap', 'sodax-solana-bridge']);
    // Devnet, the same text as another kind of chain's key, another spelling, the connection program, the SDK's closed
    // rate-limit id, the config account: nothing.
    expect(liveReviewedCalls({ kind: 'solana', genesisHash: SOLANA_DEVNET_GENESIS_HASH }, AM, EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls({ kind: 'sui', chainIdentifier: SOLANA_MAINNET_GENESIS_HASH }, AM, EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls({ kind: 'stellar', networkPassphrase: SOLANA_MAINNET_GENESIS_HASH }, AM, EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls(SOLANA_CHAIN, AM.toLowerCase(), EVERY, TEST_NOTES)).toEqual([]);
    for (const other of [CONNECTION, '2Vyy3A3Teju2EMCkdnappEeWqBXyAaF5V2WsrU4hDtsk', '5FnNTHFrcZGmbNtzVCBexxY5LEFYJY93C2xrLRsRyBkL']) expect(liveReviewedCalls(SOLANA_CHAIN, other, EVERY, TEST_NOTES)).toEqual([]);
    // And no other network's entry matches on Solana's chain.
    expect(liveReviewedCalls(SOLANA_CHAIN, REVIEWED_PROGRAMS[0]!.program, EVERY, TEST_NOTES)).toEqual([]);
  });

  it('a review of another entry, program or record list is no review of a Solana entry', () => {
    for (const e of solana) {
      const good = reviewOf(e);
      expect(isLiveReviewedCall({ ...e, review: good, waitsOn: [] }, TEST_NOTES)).toBe(true);
      const other = solana.find((x) => x !== e)!;
      for (const review of [{ ...good, entry: other.id }, { ...good, program: AM.toLowerCase() }, { ...good, program: CONNECTION }, { ...good, code: e.code.slice(1) }, { ...good, code: e.code.filter((c) => c !== 'sodax-solana-rate-limit-state') }]) {
        expect(isLiveReviewedCall({ ...e, review, waitsOn: [] }, TEST_NOTES), e.id).toBe(false);
      }
    }
  });

  it('name every Solana record of the upgrade watch, their own first, then the hub’s and what they may deliver to', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    expect(REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.network === 'solana').map((p) => p.id)).toEqual(SOLANA_RECORDS);
    for (const e of solana) {
      expect(e.code.slice(0, SOLANA_RECORDS.length), e.id).toEqual(SOLANA_RECORDS);
      expect(e.code, e.id).toContain('sodax-hub-asset-manager-settings');
      expect(e.code, e.id).toContain(e.reading === 'swap' ? 'sodax-intents' : 'sodax-usdc-vault');
      // Its own hub assets: both for a swap, the USDC member's for the bridge.
      for (const h of e.reading === 'swap' ? SOLANA_HUB_ASSETS : ['sodax-hub-asset-solana-usdc']) expect(e.code, e.id).toContain(h);
      // It delivers on every other network (a bridge, every other vault member): Sui's and Base's records are in it.
      expect(e.code, e.id).toContain('sodax-sui-asset-manager-package');
      expect(e.code, e.id).toContain('sodax-asset-manager-base');
      expect(new Set(e.code).size, e.id).toBe(e.code.length);
    }
    // The bridge has no BNB Chain records (no vault member there); the swap has.
    expect(solana.find((e) => e.reading === 'bridge')!.code).not.toContain('sodax-asset-manager-bnb');
    expect(solana.find((e) => e.reading === 'swap')!.code).toContain('sodax-asset-manager-bnb');
  });
});

describe('nothing signed on Solana is read yet (until piece M6f)', () => {
  // A real Sodax deposit signed on Solana (5 SOL, the SDK's shape), as the vault would hand it to the window.
  const t = REAL.transactions.find((x) => x.signature.startsWith('fFCGe4g5'))!;
  const tx = decodeSolanaTransaction(base64Decode(t.transaction));
  const signer = base58.encode(tx.message.accountKeys[0]!);
  const subject: ApprovalSubject = { kind: 'solana_tx', chain: 'solana', address: signer, context: { solanaNetwork: 'mainnet' }, bytes: tx.messageBytes } as ApprovalSubject;

  it('the reviewed reading takes no Solana transaction as a program call, every entry live or not', () => {
    const decoded = { kind: 'solana_tx', message: tx.message } as unknown as Parameters<typeof sodaxReviewedReading>[0];
    for (const list of [REVIEWED_PROGRAMS, EVERY]) {
      for (const own of [WITH_ALL, { ...WITH_ALL, solana: signer }, null]) {
        expect(sodaxReviewedReading(decoded, signer, { own, nowMs: NOW, list, notes: TEST_NOTES })).toBeNull();
      }
    }
    // And the request decoder refuses it before any reading (a plain send only, until piece M6f).
    expect(() => decodeApprovalRequest(subject)).toThrow(expect.objectContaining({ code: 'unsupported' }));
  });

  it('the vault sends no ownAddresses beside it', () => {
    expect(sodaxOwnAddresses(subject, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toBeNull();
  });
});

describe('the payout switch (REVIEWED_SODAX_SOLANA_PAYOUTS)', () => {
  const held = sodaxEntries({ solanaPayouts: false });
  const taken = sodaxEntries({ solanaPayouts: true });

  it('is on as built: the reviewed list takes payouts on Solana, as the listing did before Solana’s entries', () => {
    expect(REVIEWED_SODAX_SOLANA_PAYOUTS).toBe(true);
    expect(taken).toStrictEqual(REVIEWED_PROGRAMS);
    // The listing still pays out on Solana where the receivers can receive there (unchanged by this piece).
    expect(Object.hasOwn(REVIEWED_SODAX_LISTING, 'solana')).toBe(true);
  });

  it('on: every other network’s entry names every Solana record (a swap Solana’s two hub assets too)', () => {
    for (const e of taken.filter((x) => x.network !== 'solana')) {
      for (const id of SOLANA_RECORDS) expect(e.code, `${e.id}: ${id}`).toContain(id);
      for (const h of e.reading === 'swap' ? SOLANA_HUB_ASSETS : ['sodax-hub-asset-solana-usdc']) expect(e.code, `${e.id}: ${h}`).toContain(h);
    }
  });

  it('off: no other network’s entry names a Solana record; a swap names no Solana hub asset; the vault’s Solana member stays in every bridge; Solana’s own two are unchanged', () => {
    expect(held.map((e) => e.id)).toEqual(taken.map((e) => e.id));
    for (const [i, e] of held.entries()) {
      const on = taken[i]!;
      if (e.network === 'solana') {
        expect(e, e.id).toStrictEqual(on);
        continue;
      }
      expect(e.code.filter(isSolanaRecord), e.id).toEqual([]);
      if (e.reading === 'swap') expect(e.code.filter((c) => SOLANA_HUB_ASSETS.includes(c)), e.id).toEqual([]);
      else expect(e.code, e.id).toContain('sodax-hub-asset-solana-usdc');
      // Nothing else changes: the same records but Solana's, in the same order; the same waits, sources and program.
      expect(e.code, e.id).toEqual(on.code.filter((c) => !isSolanaRecord(c) && (e.reading === 'bridge' || !SOLANA_HUB_ASSETS.includes(c))));
      expect({ ...e, code: [] }, e.id).toStrictEqual({ ...on, code: [] });
    }
  });

  it('destinationCovered: Solana only while on; every other network the same either way', () => {
    const base = EVERY.find((e) => e.id === 'sodax-base-swap')!;
    const liveList = EVERY.filter((e) => isLiveReviewedCall(e, TEST_NOTES));
    const net = (id: string) => SODAX_NETWORKS.find((n) => n.id === id) as SodaxNetwork;
    expect(destinationCovered(base, net('solana'), liveList)).toBe(true);
    expect(destinationCovered(base, net('solana'), liveList, true)).toBe(true);
    expect(destinationCovered(base, net('solana'), liveList, false)).toBe(false);
    for (const n of SODAX_NETWORKS.filter((x) => x.kind !== 'solana' && x.id !== 'base')) {
      expect(destinationCovered(base, n, liveList, false), n.id).toBe(destinationCovered(base, n, liveList, true));
    }
    // Solana's own entry, as the deposit's network: a payout elsewhere is covered either way.
    const fromSolana = EVERY.find((e) => e.id === 'sodax-solana-swap')!;
    expect(destinationCovered(fromSolana, net('base'), liveList, false)).toBe(true);
    expect(destinationCovered(fromSolana, net('solana'), liveList, true)).toBe(false);
  });
});

describe('a payout on Solana (piece M6d): a card only with Solana’s own entry of that reading live', () => {
  it('as built (nothing live): every swap and bridge to Solana reads as today', () => {
    for (const c of [...TO_SOLANA_SWAPS, ...TO_SOLANA_BRIDGES]) for (const own of [WITH_ALL, WALLETS, null]) expect(read(subjectOf(c), own, REVIEWED_PROGRAMS), c.name).toBeNull();
  });

  it('every other entry live, Solana’s not (or signed but still waiting): no card', () => {
    const waiting = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e), waitsOn: e.network === 'solana' ? (['S1'] as const) : [] }));
    for (const c of [...TO_SOLANA_SWAPS, ...TO_SOLANA_BRIDGES]) {
      for (const list of [ALL_BUT_SOLANA, waiting]) expect(read(subjectOf(c), WITH_ALL, list), c.name).toBeNull();
    }
  });

  it('both ends live and the user’s own Solana address: the card, paying the user on Solana', () => {
    for (const c of TO_SOLANA_SWAPS) {
      const r = read(subjectOf(c), WITH_ALL, EVERY);
      expect(r, c.name).toMatchObject({ kind: 'card', title: 'Swap on Sodax', receiver: SOLANA_USER, get: { network: 'solana', atLeast: true } });
    }
    for (const c of TO_SOLANA_BRIDGES) {
      const r = read(subjectOf(c), WITH_ALL, EVERY);
      expect(r, c.name).toMatchObject({ kind: 'card', title: 'Move USDC to Solana', receiver: SOLANA_USER, get: { network: 'solana', symbol: 'USDC', decimals: 6, token: USDC_MINT, atLeast: false } });
    }
  });

  it('only the reading whose Solana entry is live: a live Solana bridge entry is no card for a swap, and the reverse', () => {
    const others = REVIEWED_PROGRAMS.filter((e) => e.network !== 'solana').map((e) => e.id);
    const bridgeOnly = live(...others, 'sodax-solana-bridge');
    const swapOnly = live(...others, 'sodax-solana-swap');
    for (const c of TO_SOLANA_SWAPS) {
      expect(read(subjectOf(c), WITH_ALL, bridgeOnly), c.name).toBeNull();
      expect(read(subjectOf(c), WITH_ALL, swapOnly)?.kind, c.name).toBe('card');
    }
    for (const c of TO_SOLANA_BRIDGES) {
      expect(read(subjectOf(c), WITH_ALL, swapOnly), c.name).toBeNull();
      expect(read(subjectOf(c), WITH_ALL, bridgeOnly)?.kind, c.name).toBe('card');
    }
  });

  it('the switch off: never a card on Solana, whatever is live; a card on Sui unchanged', () => {
    const heldEvery = liveIn(sodaxEntries({ solanaPayouts: false }), ...REVIEWED_PROGRAMS.map((e) => e.id));
    const heldNotes = Object.fromEntries(heldEvery.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH]));
    for (const c of [...TO_SOLANA_SWAPS, ...TO_SOLANA_BRIDGES]) {
      expect(read(subjectOf(c), WITH_ALL, EVERY, false), c.name).toBeNull();
      expect(sodaxReviewedReading(decodeApprovalRequest(subjectOf(c)), subjectOf(c).address, { own: WITH_ALL, nowMs: NOW, list: heldEvery, notes: heldNotes, solanaPayouts: false }), c.name).toBeNull();
    }
    expect(read(subjectOf(TO_SUI_SWAP), WITH_ALL, EVERY, false)).toMatchObject({ kind: 'card', get: { network: 'sui' } });
  });

  it('another user’s Solana address is red `someone_else`, with the address whole, the switch on or off', () => {
    const OTHER_SOLANA = '5Z6Ay5NEcbg3xhopc522sBCRXQujkTiuDRnHGfQdcnSf';
    for (const c of [...TO_SOLANA_SWAPS, ...TO_SOLANA_BRIDGES]) {
      for (const payouts of [true, false]) expect(read(subjectOf(c), { ...WALLETS, solana: OTHER_SOLANA }, EVERY, payouts), c.name).toMatchObject({ kind: 'red', line: 'someone_else', address: SOLANA_USER });
    }
  });
});
