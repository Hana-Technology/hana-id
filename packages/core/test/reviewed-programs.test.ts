// Journear's reviewed program calls (src/reviewed-programs.ts; simpler approvals piece 6, piece C; D1078) and the
// summary's reading of them (src/decode/summary.ts, behind the window's switch `reviewedPrograms`):
// - the four entries as pinned, all unsigned and the swaps waiting on S1, so every one is absent: nothing changes;
// - the review gate (signed by the Tech Lead alone, no second person named, an agent's re-check never a signature, the
//   entry's own identity, its note in the checked-in table with a non-zero hash, a decision; no open question);
// - with the entries signed (a test list only), the SDK's own requests for all 18 pairs and both bridges read as the
//   card, and every other shape (a fee, a wrong network, someone else's money) reads red;
// - P6's wrong-network test: the four payloads on test networks, OP, BNB, Polygon, Arbitrum, Ethereum and an unnamed
//   chain, all red in today's words;
// - one-byte mutation of a Base and a Stellar swap: every change reads as the same card, red, or today's reading.
// - the review records against the real files (the notes table is exactly docs/program-reviews/; each signed entry's
//   note, decision and signer);
// - what the vault sends decides what can show: no ownAddresses for someone else's receiver (so today's red there),
//   W8 for another hub wallet and W7 from the bytes alone, and the hour that counts is the vault's;
// - the sample partner's own unsigned requests (its buildSwap and buildBridge), and the bridge one field at a time;
// - Arbitrum (piece F2): the SDK's own requests from and to Arbitrum, unsigned (today's window), signed (the card, only
//   with both ends' entries live), on the wrong network, through the demo's listing (not read), and one byte at a time;
// - Optimism, Polygon, BNB Chain, Avalanche and Ethereum (piece F4): the same, per network, from the SDK's own requests.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StrKey, xdr } from '@stellar/stellar-base';
import { type Hex, decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type ApprovalSummary, PAYS_SOMEONE_ELSE_TEXT, RECEIVER_UNCHECKED_TEXT, type SummaryContext, feePercent, highFeeText, summarizeApproval, summaryString, summaryTitle } from '../src/decode/summary.ts';
import type { ApprovalSubject } from '../src/approval.ts';
import { KNOWN_TOKENS, knownToken } from '../src/known-tokens.ts';
import { MAINNET_DEMO, sodaxOwnAddresses } from '../src/mainnet-demo.ts';
import { BASE_AND_STELLAR_DEMO } from './demo-base-stellar.ts';
import { STELLAR_MAINNET_PASSPHRASE, evmChainInfo } from '../src/networks.ts';
import { PROGRAM_REVIEW_NOTES, PROGRAM_SIGNER, type ProgramReview, REVIEWED_PROGRAMS, type ReviewedProgramCall, SODAX_FEE_READING, cardTitle, isLiveReviewedCall, isSignedReview, liveReviewedCalls, reviewCoversFees, reviewNotePath, sodaxReviewedReading } from '../src/reviewed-programs.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS, SODAX_HUB_ASSET_NETWORKS } from '../src/sodax-hub-assets.ts';
import { SOLANA_MAINNET_GENESIS_HASH } from '../src/solana/codec.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER } from '../src/sui/codec.ts';
import { readSodaxDeposit } from '../src/sodax-deposit.ts';
import { SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { STELLAR_TESTNET_PASSPHRASE, verifiedContract } from '../src/verified-contracts.ts';
import {
  AM_STELLAR,
  ARBITRUM_HUB_WALLET,
  BASE_HUB_WALLET,
  CAPTURED_CHAIN_IDS,
  F4_HUB_WALLETS,
  STELLAR_HUB_WALLET,
  type Captured,
  type HubCall,
  HUB_APPROVE_ABI,
  HUB_TRANSFER_ABI,
  HUB_VAULT_ABI,
  SAMPLE_FIXTURES,
  baseCallsWith,
  baseOuterWith,
  stellarCallsWith,
  EVM_USER,
  type EvmTx,
  FEE_SWAPS,
  FIXTURE_FEE_RECEIVER,
  NOW,
  NO_FEE_SWAPS,
  OTHER_EVM,
  SDK_FIXTURES,
  type StellarCall,
  WALLETS,
  baseDepositTo,
  baseSwapWith,
  bridgeFixture,
  depositOp,
  evmSubject,
  feeEntry,
  scArgs,
  stellarSubject,
  subjectOf,
  stellarSwapWith,
  swapFixture,
} from './sodax-subjects.ts';
import { OTHER, USER } from './stellar-fixtures.ts';
import { flat } from './helpers.ts';
import SONIC_PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };

const REPO = new URL('../../../', import.meta.url);
/** A review record of the right shape, for tests only: no entry of the build carries it. */
const TEST_DATE = '2026-12-15';
/** A test-only note hash (the hash of no note) and the test notes table that holds it for each entry's path. */
const TEST_HASH = 'ab'.repeat(32);
const reviewOf = (e: ReviewedProgramCall): ProgramReview => Object.freeze({ signer: 'Ting Tze Chuen', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code });
const TEST_NOTES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH])));
const signed = (e: ReviewedProgramCall): ReviewedProgramCall => ({ ...e, review: reviewOf(e), waitsOn: [] });
/** Every entry signed and waiting on nothing: what the build would be once the Tech Lead has signed and S1 is answered. */
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map(signed);
const E0 = REVIEWED_PROGRAMS[0]!;
const TEST_REVIEW = reviewOf(E0);

const decode = (s: ApprovalSubject) => decodeApprovalRequest(s);
const reading = (s: ApprovalSubject, own: typeof WALLETS | { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED) => sodaxReviewedReading(decode(s), s.address, { own, nowMs: NOW, list, notes: TEST_NOTES });
const ctx = (s: ApprovalSubject, extra: Partial<SummaryContext> = {}): SummaryContext => ({ address: s.address, nowMs: NOW, ...extra });
const summary = (s: ApprovalSubject, own: { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED): ApprovalSummary => summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own, list, notes: TEST_NOTES } }));
const today = (s: ApprovalSubject): ApprovalSummary => summarizeApproval(decode(s), ctx(s));
const title = (s: ApprovalSummary) => summaryString(summaryTitle(s.headline), 'App');
const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  'Base ETH': { symbol: 'ETH', decimals: 18 },
  'Base USDC': { symbol: 'USDC', decimals: 6 },
  'Base EURC': { symbol: 'EURC', decimals: 6 },
  'Stellar XLM': { symbol: 'XLM', decimals: 7 },
  'Stellar USDC': { symbol: 'USDC', decimals: 7 },
  'Stellar EURC': { symbol: 'EURC', decimals: 7 },
};
const BASE_SWAP = swapFixture('Base USDC → Stellar XLM');
const STELLAR_SWAP = swapFixture('Stellar XLM → Base USDC');
const BASE_BRIDGE = bridgeFixture('Base USDC → Stellar USDC');
const STELLAR_BRIDGE = bridgeFixture('Stellar USDC → Base USDC');
const FOUR: readonly (readonly [string, Captured])[] = [
  ['the Base swap', BASE_SWAP],
  ['the Base bridge', BASE_BRIDGE],
  ['the Stellar swap', STELLAR_SWAP],
  ['the Stellar bridge', STELLAR_BRIDGE],
];

describe('the entries as the build pins them', () => {
  it('holds exactly the reviewed calls of the Sodax approvals plan and pieces F2 and F4 (BNB Chain a swap only)', () => {
    expect(REVIEWED_PROGRAMS.map((e) => [e.id, e.network, e.reading])).toEqual([
      ['sodax-base-swap', 'base', 'swap'],
      ['sodax-base-bridge', 'base', 'bridge'],
      ['sodax-stellar-swap', 'stellar', 'swap'],
      ['sodax-stellar-bridge', 'stellar', 'bridge'],
      ['sodax-arbitrum-swap', 'arbitrum', 'swap'],
      ['sodax-arbitrum-bridge', 'arbitrum', 'bridge'],
      ['sodax-optimism-swap', 'optimism', 'swap'],
      ['sodax-optimism-bridge', 'optimism', 'bridge'],
      ['sodax-polygon-swap', 'polygon', 'swap'],
      ['sodax-polygon-bridge', 'polygon', 'bridge'],
      ['sodax-bnb-swap', 'bnb', 'swap'],
      ['sodax-avalanche-swap', 'avalanche', 'swap'],
      ['sodax-avalanche-bridge', 'avalanche', 'bridge'],
      ['sodax-ethereum-swap', 'ethereum', 'swap'],
      ['sodax-ethereum-bridge', 'ethereum', 'bridge'],
      ['sodax-sui-swap', 'sui', 'swap'],
      ['sodax-sui-bridge', 'sui', 'bridge'],
      ['sodax-solana-swap', 'solana', 'swap'],
      ['sodax-solana-bridge', 'solana', 'bridge'],
    ]);
    // A bridge entry exactly for each network with a sodaUSDC vault member (Sui's since piece M5d, Solana's since M6d).
    expect(REVIEWED_PROGRAMS.filter((e) => e.reading === 'bridge').map((e) => e.network)).toEqual(SODAX_USDC_VAULT_MEMBERS.map((m) => m.network));
    // Each entry's id, chain, program and function are its network's own (sodax-networks.ts).
    for (const e of REVIEWED_PROGRAMS) {
      const n = SODAX_NETWORKS.find((x) => x.id === e.network)!;
      expect(e.id, e.id).toBe(`sodax-${n.id}-${e.reading}`);
      expect(e.chain, e.id).toEqual(
        n.kind === 'evm'
          ? { kind: 'evm', chainId: n.chainId }
          : n.kind === 'stellar'
            ? { kind: 'stellar', networkPassphrase: n.networkPassphrase }
            : n.kind === 'sui'
              ? { kind: 'sui', chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER }
              : { kind: 'solana', genesisHash: SOLANA_MAINNET_GENESIS_HASH },
      );
      expect(e.program, e.id).toBe(n.kind === 'sui' ? n.assetManager.package : n.kind === 'solana' ? n.assetManager.program : n.assetManager);
      expect(e.function, e.id).toBe(
        n.kind === 'evm'
          ? 'transfer(address,bytes,uint256,bytes)'
          : n.kind === 'stellar'
            ? 'transfer(from: address, token: address, amount: u128, to: bytes, data: bytes)'
            : n.kind === 'sui'
              ? 'asset_manager::transfer<T>(&mut Config, &mut connectionv3::State, Coin<T>, vector<u8>, vector<u8>)'
              : 'transfer(amount: u64, to: bytes, data: bytes) [signer, system_program, config, native_vault, token_vault, signer_token_account, authority, mint, connection, token_program, connection_config]',
      );
    }
    // Sui's (piece M5d): the one reviewed package, the version the reader pins, and its own sources beside the shared ones.
    const suiEntries = REVIEWED_PROGRAMS.filter((e) => e.network === 'sui');
    for (const e of suiEntries) {
      expect(e.program).toBe('0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72');
      expect(e.sources).toContain('https://suivision.xyz/package/0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72');
      expect(e.sources).toContain('https://unpkg.com/@sodax/sdk@2.4.0/dist');
    }
    expect(Object.isFrozen(REVIEWED_PROGRAMS) && REVIEWED_PROGRAMS.every((e) => Object.isFrozen(e) && Object.isFrozen(e.sources) && Object.isFrozen(e.code) && Object.isFrozen(e.waitsOn))).toBe(true);
  });

  it('is unsigned: no entry has its signed review yet, so every one is absent', () => {
    for (const e of REVIEWED_PROGRAMS) {
      expect(e.review, e.id).toBeNull();
      expect(isLiveReviewedCall(e), e.id).toBe(false);
    }
    expect(liveReviewedCalls({ kind: 'evm', chainId: 8453 }, REVIEWED_PROGRAMS[0]!.program)).toEqual([]);
    expect(liveReviewedCalls({ kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE }, AM_STELLAR)).toEqual([]);
  });

  it('keeps every swap entry waiting on S1 (what happens to a swap that expires unfilled), Ethereum’s two on S5 too (its delivery hook), Sui’s two on M5f (the vault and window part), the other bridges (Solana’s among them) on nothing', () => {
    expect(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [e.id, e.waitsOn]))).toEqual(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [e.id, [...(e.reading === 'swap' ? ['S1'] : []), ...(e.network === 'ethereum' ? ['S5'] : []), ...(e.network === 'sui' ? ['M5f'] : [])]])));
    expect(REVIEWED_PROGRAMS.find((e) => e.id === 'sodax-ethereum-bridge')!.waitsOn).toEqual(['S5']);
    // Signed, Ethereum's bridge is still absent, and so is every route to Ethereum: its entry is the destination's.
    const eth = REVIEWED_PROGRAMS.find((e) => e.id === 'sodax-ethereum-bridge')!;
    expect(isLiveReviewedCall({ ...eth, review: reviewOf(eth) }, TEST_NOTES)).toBe(false);
    expect(isLiveReviewedCall({ ...eth, review: reviewOf(eth), waitsOn: [] }, TEST_NOTES)).toBe(true);
    // Every entry signed, waits kept: a bridge from Base to Ethereum is no card (Ethereum's entry waits on S5); with
    // Ethereum's wait cleared it is.
    const kept = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e), waitsOn: e.waitsOn.filter((w) => w !== 'S1') }));
    const toEth = subjectOf(SDK_FIXTURES.f4Bridges.find((c) => c.name === 'Base USDC → Ethereum USDC')!);
    const fromEth = subjectOf(SDK_FIXTURES.f4Bridges.find((c) => c.name === 'Ethereum USDC → Base USDC')!);
    for (const s of [toEth, fromEth]) {
      expect(reading(s, WALLETS, kept)).toBeNull();
      expect(reading(s, WALLETS, kept.map((e) => ({ ...e, waitsOn: [] })))?.kind).toBe('card');
    }
    expect(REVIEWED_PROGRAMS.filter((e) => e.reading === 'swap')).toHaveLength(10);
    // Signed but still waiting: still absent.
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.reading === 'swap')) expect(isLiveReviewedCall({ ...e, review: reviewOf(e) }, TEST_NOTES)).toBe(false);
  });

  it('names a program on Journear’s verified list for that exact network, with https sources at the SDK version the entries were drafted against (2.2.0; the Tech Lead re-reads them at the pinned one)', () => {
    for (const e of REVIEWED_PROGRAMS) {
      expect(verifiedContract(e.chain, e.program)?.name, e.id).toBe('Sodax Asset Manager');
      expect(e.sources.length).toBeGreaterThanOrEqual(2);
      for (const s of e.sources) expect(s, e.id).toMatch(/^https:\/\//u);
      expect(e.sources.some((s) => s.includes('@sodax/types@2.2.0/'))).toBe(true);
    }
  });

  it('points at the upgrade watch’s records of every program its reading names (scripts/lib/reviewed-programs-record.ts)', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const ids = new Set(REVIEWED_PROGRAM_RECORD.programs.map((p) => p.id));
    for (const e of REVIEWED_PROGRAMS) {
      for (const id of e.code) expect(ids.has(id), `${e.id}: ${id}`).toBe(true);
      expect(new Set(e.code).size, e.id).toBe(e.code.length);
    }
  });

  // The upgrade watch's gaps of 2026-12-16 (a draft review): every contract an entry relies on is in its `code`, so a
  // change to any of them names the entry as affected.
  it('names every contract it relies on: every asset manager (the one it goes to and each that delivers), the hub and its settings, the hub wallet’s code, the message layer and its validators and the owner Safe on each EVM network, its hub assets, the vault for a bridge', () => {
    const ASSETS: Record<string, string[]> = {
      base: ['sodax-hub-asset-base-eth', 'sodax-hub-asset-base-usdc', 'sodax-hub-asset-base-eurc'],
      stellar: ['sodax-hub-asset-stellar-xlm', 'sodax-hub-asset-stellar-usdc', 'sodax-hub-asset-stellar-eurc'],
      arbitrum: ['sodax-hub-asset-arbitrum-eth', 'sodax-hub-asset-arbitrum-usdc'],
      optimism: ['sodax-hub-asset-optimism-eth', 'sodax-hub-asset-optimism-usdc'],
      polygon: ['sodax-hub-asset-polygon-pol', 'sodax-hub-asset-polygon-usdc'],
      bnb: ['sodax-hub-asset-bnb-bnb'],
      avalanche: ['sodax-hub-asset-avalanche-avax', 'sodax-hub-asset-avalanche-usdc'],
      ethereum: ['sodax-hub-asset-ethereum-eth', 'sodax-hub-asset-ethereum-usdc'],
      sui: ['sodax-hub-asset-sui-sui', 'sodax-hub-asset-sui-usdc'],
      solana: ['sodax-hub-asset-solana-sol', 'sodax-hub-asset-solana-usdc'],
    };
    const BRIDGED = ['base', 'stellar', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'ethereum', 'sui', 'solana'];
    const USDC = BRIDGED.map((n) => `sodax-hub-asset-${n}-usdc`);
    const evmSpoke = (n: string) => [`sodax-asset-manager-${n}`, `sodax-asset-manager-settings-${n}`, `sodax-rate-limit-${n}`, `sodax-owner-safe-${n}`, `sodax-message-layer-${n}`, `sodax-message-validators-${n}`];
    // Sui's: every record the upgrade watch keeps on Sui (piece M5c), held equal to the record in the next test.
    const suiSpoke = [
      'sodax-sui-asset-manager-package',
      'sodax-sui-asset-manager-upgrade-cap',
      'sodax-sui-asset-manager-admin-cap',
      'sodax-sui-asset-manager-config',
      'sodax-sui-asset-manager-executor',
      'sodax-sui-connection-state',
      'sodax-sui-connection-admin-cap',
      'sodax-sui-connection-upgrade-cap',
      'sodax-sui-rate-limits-state',
      'sodax-sui-rate-limit-sui',
      'sodax-sui-rate-limit-usdc',
      'sodax-sui-rate-limit-balanced-dollar-0391',
      'sodax-sui-rate-limit-wal-356a',
      'sodax-sui-rate-limit-wbtc-0041',
      'sodax-sui-rate-limit-soda-0a03',
      'sodax-sui-rate-limit-soda-1713',
      'sodax-sui-rate-limit-usdt-375f',
      'sodax-sui-rate-limit-cert-549e',
      'sodax-sui-rate-limit-msui-922d',
      'sodax-sui-rate-limit-usdy-960b',
      'sodax-sui-rate-limit-navx-a99b',
      'sodax-sui-rate-limit-deep-deeb',
      'sodax-sui-rate-limit-hasui-bde4',
      'sodax-sui-rate-limit-afsui-f325',
      'sodax-sui-rate-limit-bnusd-ff4d',
      'sodax-sui-rate-limit-usdsui-44f8',
      'sodax-sui-rate-limit-yap-sui-83f1',
      'sodax-sui-rate-limit-trevin-sui-5028',
      'sodax-sui-rate-limits-admin-cap',
      'sodax-sui-rate-limits-upgrade-cap',
      'sodax-sui-dependency-upgrade-cap',
      'sodax-sui-admin',
    ];
    // Solana's: every record the upgrade watch keeps on Solana (piece M6c), held equal to the record in the next test.
    const solanaSpoke = [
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
    const SPOKE: Record<string, string[]> = Object.fromEntries(Object.keys(ASSETS).map((n) => [n, n === 'stellar' ? ['sodax-asset-manager-stellar'] : n === 'sui' ? suiSpoke : n === 'solana' ? solanaSpoke : evmSpoke(n)]));
    const hub = ['sodax-hub-asset-manager', 'sodax-hub-asset-manager-settings', 'sodax-hub-wallet-factory', 'sodax-hub-wallet', 'sodax-message-layer-sonic', 'sodax-message-validators-sonic', 'sodax-owner-safe-sonic', 'sodax-hub-manager', 'sodax-hub-manager-settings', 'sodax-hub-admin-key', 'sodax-hub-signers-key'];
    for (const e of REVIEWED_PROGRAMS) {
      // One entry per source network, delivering on every other network: for a swap each network with tokens, for a
      // bridge each network with a vault member (BNB Chain has none, so no bridge reaches it).
      const networks = e.reading === 'swap' ? Object.keys(ASSETS) : BRIDGED;
      expect(networks).toContain(e.network);
      // A bridge also rests on the rate-limit contract the vault calls on every deposit and withdrawal, and on the
      // vault's word naming it.
      const want = [...networks.flatMap((n) => SPOKE[n]), ...hub, ...(e.reading === 'swap' ? ['sodax-intents', ...networks.flatMap((n) => ASSETS[n])] : ['sodax-usdc-vault', 'sodax-usdc-vault-settings', 'sodax-vault-rate-limits', ...USDC])];
      expect([...e.code].sort(), e.id).toEqual([...want].sort());
      // Its own network's records first.
      expect(e.code[0], e.id).toBe(e.network === 'sui' ? 'sodax-sui-asset-manager-package' : e.network === 'solana' ? 'sodax-solana-asset-manager' : `sodax-asset-manager-${e.network}`);
    }
  });

  it('builds each entry’s records per destination from the tables: a network added to them is in every entry that delivers to it', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    // Every network, Sui's since piece M5d and Solana's since M6d: exactly its records are what its entries and every
    // entry delivering there name.
    for (const n of SODAX_NETWORKS) {
      // Every record on the network itself (its asset manager, and on EVM its message layer, validators and Safe), and
      // its hub asset tokens on Sonic, are in every entry of every other network that may deliver there.
      const own = REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.network === n.id).map((p) => p.id);
      expect(own.length, n.id).toBeGreaterThan(0);
      const assets = SODAX_HUB_ASSETS.filter((h) => h.network === n.id).map((h) => `sodax-hub-asset-${n.id}-${h.symbol.toLowerCase()}`);
      for (const e of REVIEWED_PROGRAMS) {
        // A bridge delivers only where the vault has a member.
        if (e.reading === 'bridge' && !SODAX_USDC_VAULT_MEMBERS.some((m) => m.network === n.id)) {
          for (const id of own) expect(e.code, `${e.id} → ${n.id}: ${id}`).not.toContain(id);
          continue;
        }
        for (const id of own) expect(e.code, `${e.id} → ${n.id}: ${id}`).toContain(id);
        if (e.reading === 'swap') for (const id of assets) expect(e.code, `${e.id} → ${n.id}: ${id}`).toContain(id);
      }
    }
  });

});

// The real files: the notes table is exactly the notes on disk, and every signed entry's record matches its note, its
// decision and the procedure's named signer. None is signed yet, so the per-entry part checks nothing today;
// `reviewFileProblems` is shown working on a note written to a temporary folder below.
const PROCEDURE = readFileSync(new URL('docs/program-review.md', REPO), 'utf8');
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
function notesOnDisk(root: URL): Record<string, string> {
  const dir = new URL('docs/program-reviews/', root);
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const partner of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const f of readdirSync(new URL(`${partner.name}/`, dir)).filter((x) => x.endsWith('.md'))) out[`docs/program-reviews/${partner.name}/${f}`] = sha256(readFileSync(new URL(`${partner.name}/${f}`, dir)));
  }
  return out;
}
/** Why `e`'s review doesn't hold against the files under `root`: [] when it does. */
function reviewFileProblems(e: ReviewedProgramCall, root: URL, notes: Readonly<Record<string, string>>): string[] {
  const r = e.review;
  if (r === null) return ['unsigned'];
  const problems: string[] = [];
  if (!isSignedReview(r, e, notes)) problems.push('the record fails the gate');
  const note = new URL(r.note, root);
  if (!existsSync(note)) problems.push(`no note at ${r.note}`);
  else if (sha256(readFileSync(note)) !== r.noteSha256) problems.push('the note’s sha256 differs');
  const decisions = readdirSync(new URL('docs/decisions/', root));
  if (!decisions.some((f) => f.startsWith(`${r.decision}-`))) problems.push(`no decision file ${r.decision}`);
  if (!PROCEDURE.includes(r.signer)) problems.push(`${r.signer} isn’t named in the procedure`);
  return problems;
}

describe('the review records against the real files', () => {
  it('the build’s notes table is exactly the notes under docs/program-reviews/, by sha256 (none yet)', () => {
    expect(PROGRAM_REVIEW_NOTES).toEqual(notesOnDisk(REPO));
    for (const h of Object.values(PROGRAM_REVIEW_NOTES)) expect(h).not.toBe('0'.repeat(64));
  });

  it('the procedure names the Tech Lead as the only signer, and no other person', () => {
    expect(flat(PROCEDURE)).toContain(`**${PROGRAM_SIGNER}** (the Tech Lead) is the only signer`);
    expect(flat(PROCEDURE)).not.toMatch(/second person|two people|two-person|four eyes/iu);
  });

  it('every signed entry’s record holds against its note, its decision and the procedure (none signed yet)', () => {
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.review !== null)) expect(reviewFileProblems(e, REPO, PROGRAM_REVIEW_NOTES), e.id).toEqual([]);
  });

  it('the check works: a note written to a folder, then changed, missing, or with a decision that doesn’t exist', () => {
    const root = pathToFileURL(`${mkdtempSync(join(tmpdir(), 'program-review-'))}/`);
    try {
      mkdirSync(new URL('docs/decisions/', root), { recursive: true });
      writeFileSync(new URL('docs/decisions/D7-test.md', root), 'x');
      const note = reviewNotePath(E0, TEST_DATE);
      mkdirSync(new URL('docs/program-reviews/sodax/', root), { recursive: true });
      writeFileSync(new URL(note, root), '# A test note\n');
      const review = { ...reviewOf(E0), noteSha256: sha256('# A test note\n'), decision: 'D7' };
      const e = { ...E0, review };
      const notes = notesOnDisk(root);
      expect(notes).toEqual({ [note]: review.noteSha256 });
      expect(reviewFileProblems(e, root, notes)).toEqual([]);
      expect(reviewFileProblems({ ...e, review: { ...review, decision: 'D8' } }, root, notes)).toEqual(['no decision file D8']);
      writeFileSync(new URL(note, root), '# A changed note\n');
      expect(reviewFileProblems(e, root, notesOnDisk(root))).toEqual(['the record fails the gate', 'the note’s sha256 differs']);
      rmSync(new URL(note, root));
      expect(reviewFileProblems(e, root, notesOnDisk(root))).toEqual(['the record fails the gate', `no note at ${note}`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the review gate', () => {
  it('takes only a whole record of the entry itself, signed by the Tech Lead, with its note in the checked-in table', () => {
    expect(PROGRAM_SIGNER).toBe('Ting Tze Chuen');
    expect(isSignedReview(TEST_REVIEW, E0, TEST_NOTES)).toBe(true);
    const broken: readonly Partial<Record<keyof ProgramReview | 'second' | 'reviewer' | 'approvedBy', unknown>>[] = [
      { signer: 'Another person' }, // anyone but the Tech Lead
      { signer: 'An agent' },
      { signer: 'ting tze chuen' },
      { signer: undefined },
      { second: 'Another person' }, // a record naming a second person (the old two-person shape)
      { second: 'Ting Tze Chuen' },
      { signer: undefined, reviewer: 'Ting Tze Chuen', second: 'Another person' }, // the old shape whole
      { reviewer: 'Someone' }, // any key a review doesn't have, beside a whole signed record
      { approvedBy: 'Another person' },
      { second: undefined }, // present, even empty
      { agentRecheck: '' }, // a re-check, when given, says what it re-read
      { agentRecheck: '   ' },
      { agentRecheck: 1 },
      { date: '15 Dec 2026' },
      { date: '2026-12-16' }, // the note's path names another date
      { note: 'notes/review.md' },
      { note: 'docs/program-reviews/sodax/review.md' },
      { note: reviewNotePath(REVIEWED_PROGRAMS[1]!, TEST_DATE) }, // another entry's note
      { noteSha256: 'ABC' },
      { noteSha256: '0'.repeat(63) },
      { noteSha256: '0'.repeat(64) }, // the zero hash
      { noteSha256: 'cd'.repeat(32) }, // not the table's hash for that note
      { decision: 'none' },
      { entry: 'sodax-base-bridge' }, // another entry's record
      { program: AM_STELLAR },
      { code: [] },
      { code: [...E0.code].reverse() },
    ];
    for (const b of broken) expect(isSignedReview({ ...TEST_REVIEW, ...b } as ProgramReview, E0, TEST_NOTES), JSON.stringify(b)).toBe(false);
    // Only ProgramReview's own keys: a hidden or symbol key is refused too; `fees` and `agentRecheck` are allowed.
    expect(isSignedReview(Object.defineProperty({ ...TEST_REVIEW }, 'second', { value: 'Another person', enumerable: false }), E0, TEST_NOTES)).toBe(false);
    expect(isSignedReview({ ...TEST_REVIEW, [Symbol('second')]: 'Another person' } as ProgramReview, E0, TEST_NOTES)).toBe(false);
    expect(isSignedReview({ ...TEST_REVIEW, agentRecheck: 'Re-read every source.', fees: { implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash } }, E0, TEST_NOTES)).toBe(true);
    expect(isSignedReview(null, E0)).toBe(false);
    expect(isSignedReview(undefined, E0)).toBe(false);
  });

  it('a record whose note isn’t in the build’s table (empty today) is no review, whatever it says', () => {
    expect(isSignedReview(TEST_REVIEW, E0)).toBe(false);
    expect(isSignedReview(TEST_REVIEW, E0, PROGRAM_REVIEW_NOTES)).toBe(false);
    expect(isLiveReviewedCall({ ...E0, review: TEST_REVIEW, waitsOn: [] })).toBe(false);
    for (const [, c] of FOUR) expect(sodaxReviewedReading(decode(subjectOf(c)), subjectOf(c).address, { own: WALLETS, nowMs: NOW, list: SIGNED })).toBeNull();
  });

  it('an agent’s re-check is an extra note, never a signature: optional with the signer, nothing without', () => {
    const rechecked: ProgramReview = { ...TEST_REVIEW, agentRecheck: 'An independent agent re-read every source from its link on 2026-12-15; its report is in the note.' };
    expect(isSignedReview(rechecked, E0, TEST_NOTES)).toBe(true);
    // The re-check alone signs nothing, nor does an agent named as the signer beside it.
    const { signer: _signer, ...unsigned } = rechecked;
    expect(isSignedReview(unsigned as ProgramReview, E0, TEST_NOTES)).toBe(false);
    expect(isSignedReview({ ...rechecked, signer: 'An agent' } as unknown as ProgramReview, E0, TEST_NOTES)).toBe(false);
    for (const [, c] of FOUR) expect(reading(subjectOf(c), WALLETS, REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: unsigned as ProgramReview })))).toBeNull();
  });

  it('an entry not signed by the Tech Lead, naming a second person, or waiting on anything, matches nothing', () => {
    const half = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { ...reviewOf(e), signer: 'Another person' } as unknown as ProgramReview }));
    const twoPerson = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { ...reviewOf(e), second: 'Another person' } as unknown as ProgramReview }));
    const waiting = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e), waitsOn: ['S1' as const] }));
    // One entry's record on another entry: none counts.
    const swapped = REVIEWED_PROGRAMS.map((e, i) => ({ ...e, waitsOn: [], review: reviewOf(REVIEWED_PROGRAMS[(i + 1) % 4]!) }));
    for (const [, c] of FOUR) {
      expect(reading(subjectOf(c), WALLETS, half)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, twoPerson)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, waiting)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, swapped)).toBeNull();
    }
  });
});

describe('as built: every entry unsigned, so the window reads exactly as today', () => {
  it.each([...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges].map((c) => [`${c.name} (${c.fee ?? 'bridge'})`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    expect(reading(s, WALLETS, REVIEWED_PROGRAMS)).toBeNull();
    // The switch on, with the build's own list (the default), and off: the same summary.
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    expect(today(s).warnings[0]?.code).toBe('cannot_explain');
    expect(today(s).warnings[0]?.level).toBe('danger');
  });
});

describe('with the entries signed (a test list): the SDK’s own requests', () => {
  it.each(NO_FEE_SWAPS.map((c) => [c.name, c] as const))('%s reads as the card', (name, c) => {
    const [fromName, toName] = name.split(' → ') as [string, string];
    const from = TOKENS[fromName]!;
    const to = TOKENS[toName]!;
    const s = subjectOf(c);
    const r = reading(s);
    expect(r).toMatchObject({ kind: 'card', entry: { reading: 'swap' }, send: { symbol: from.symbol, decimals: from.decimals, amount: BigInt(c.amount) }, get: { symbol: to.symbol, decimals: to.decimals, amount: 900_000n, atLeast: true }, receiver: c.chain === 'base' ? USER : EVM_USER });
    const sum = summary(s);
    expect(title(sum)).toBe('Swap on Sodax');
    expect(sum.warnings).toEqual([]);
    expect(sum.explainable).toBe(true);
    expect(sum.reviewed).toBe(true);
    expect(sum.lines).toEqual([]);
    expect(sum.programRow).toBeUndefined();
    expect(sum.movements).toHaveLength(2);
    const [send, get] = sum.movements!;
    expect(send).toMatchObject({ direction: 'out', unit: from.symbol, counterparty: c.chain === 'base' ? c.tx.to : AM_STELLAR, program: true, counterpartyName: 'Sodax Asset Manager', basis: 'exact' });
    expect(get).toMatchObject({ direction: 'in', bound: 'at_least', unit: to.symbol, counterparty: c.chain === 'base' ? USER : EVM_USER, network: c.chain === 'base' ? 'Stellar' : 'Base', basis: 'exact' });
    // The network, the fee and the account stay the generic reading's.
    expect(sum.network).toEqual(today(s).network);
    expect(sum.fee).toEqual(today(s).fee);
  });

  it('shows "−10 USDC" and "+ at least 9.87 XLM" for the plan’s example amounts (the rows’ own numbers)', () => {
    const c = swapFixture('Base USDC → Stellar XLM');
    const tx = baseSwapWith(c, (i) => ({ ...i, minOutputAmount: 98_700_000n }));
    const sum = summary(evmSubject(tx));
    expect(sum.movements!.map((m) => [m.amount, m.unit, m.bound])).toEqual([
      ['1', 'USDC', undefined],
      ['9.87', 'XLM', 'at_least'],
    ]);
  });

  it.each([
    ['Base USDC → Stellar USDC', 'Move USDC to Stellar', '1', 'Stellar', USER],
    ['Stellar USDC → Base USDC', 'Move USDC to Base', '1', 'Base', EVM_USER],
  ] as const)('the bridge %s reads as the card: exactly the deposit arrives', (name, t, amount, network, receiver) => {
    const s = subjectOf(bridgeFixture(name));
    const sum = summary(s);
    expect(title(sum)).toBe(t);
    expect(sum.warnings).toEqual([]);
    expect(sum.movements!.map((m) => [m.direction, m.amount, m.unit, m.bound, m.network, m.counterparty])).toEqual([
      ['out', amount, 'USDC', undefined, undefined, name.startsWith('Base') ? bridgeFixture(name).tx.to : AM_STELLAR],
      ['in', amount, 'USDC', undefined, network, receiver],
    ]);
  });

  it.each(FEE_SWAPS.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('%s: signed without a review of the fee (no `fees`), today’s red', (_n, c) => {
    const s = subjectOf(c);
    expect(reading(s)).toBeNull();
    expect(summary(s)).toEqual(today(s));
  });

  it('without the vault’s ownAddresses: no card (today’s reading)', () => {
    for (const [, c] of FOUR) {
      const s = subjectOf(c);
      expect(reading(s, null)).toBeNull();
      expect(summary(s, null)).toEqual(today(s));
    }
  });

  it('ownAddresses whose signing chain’s address isn’t the request’s are not taken: no card', () => {
    expect(reading(subjectOf(BASE_SWAP), { evm: OTHER_EVM, stellar: USER })).toBeNull();
    expect(reading(subjectOf(STELLAR_SWAP), { evm: EVM_USER, stellar: OTHER })).toBeNull();
  });
});

describe('with the entries signed: someone else’s money is red', () => {
  it('W8, the receiver isn’t the user’s: "This pays someone else, not you." with the receiver whole', () => {
    const s = subjectOf(BASE_SWAP);
    const r = reading(s, { evm: EVM_USER, stellar: OTHER });
    expect(r).toMatchObject({ kind: 'red', line: 'someone_else', address: USER });
    const sum = summary(s, { evm: EVM_USER, stellar: OTHER });
    expect(sum.warnings[0]).toMatchObject({ level: 'danger', code: 'pays_someone_else', short: [PAYS_SOMEONE_ELSE_TEXT] });
    expect(summaryString(sum.warnings[0]!.text, 'App')).toBe(`${PAYS_SOMEONE_ELSE_TEXT} It goes to ${USER}.`);
    expect(sum.warnings.some((w) => w.code === 'cannot_explain')).toBe(false);
    expect(sum.explainable).toBe(false);
    expect(sum.movements).toBeUndefined();
    expect(sum.headline).toEqual(today(s).headline);
    // The bridge the same way.
    expect(reading(subjectOf(STELLAR_BRIDGE), { evm: OTHER_EVM, stellar: USER })).toMatchObject({ kind: 'red', line: 'someone_else', address: EVM_USER });
    expect(reading(subjectOf(BASE_BRIDGE), { evm: EVM_USER, stellar: OTHER })).toMatchObject({ kind: 'red', line: 'someone_else', address: USER });
  });

  it('W8, the deposit goes to another hub wallet: red, with or without ownAddresses', () => {
    const s = evmSubject(baseDepositTo(BASE_SWAP, '0xe72338645575223efA8c6063246e07D952F2514C'));
    for (const own of [WALLETS, null]) {
      expect(reading(s, own)).toEqual({ kind: 'red', entry: SIGNED[0], line: 'someone_else' });
      expect(summary(s, own).warnings[0]).toMatchObject({ code: 'pays_someone_else', text: [PAYS_SOMEONE_ELSE_TEXT] });
    }
  });

  it('W8, the intent’s creator or source isn’t the user’s', () => {
    for (const change of [(i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, creator: '0xe72338645575223efA8c6063246e07D952F2514C' as Hex }), (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcAddress: OTHER_EVM.toLowerCase() as Hex }), (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcChain: 23n })]) {
      expect(reading(evmSubject(baseSwapWith(BASE_SWAP, change)))).toMatchObject({ kind: 'red', line: 'someone_else' });
    }
  });

  it('W7, it pays out on a chain Journear has no reading for: "Journear can’t check who gets paid."', () => {
    // Relay 146 is Sonic, Sodax's hub: never a spoke network.
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 146n, dstAddress: EVM_USER.toLowerCase() as Hex })));
    expect(reading(s)).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    expect(summary(s).warnings[0]).toMatchObject({ level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT] });
  });

  // The six chains new in @sodax/types 2.4.0, none supported: Sodax's relay id and a hub asset of one of its tokens.
  it.each([
    ['Monad', 48n, '0xc2C1a0D7814194545020cfef6cE6BE1Eb741ee38'],
    ['Tron', 728_126_428n, '0x61cd7FFcf33E3F5EB8280b94bc5180bc617b1da9'],
    ['XRP Ledger', 66n, '0x0895948Cda333E33e5aF401c595a477b3769005c'],
    ['TON', 607n, '0x40ccbaf7FeE4Af5d15E2356c9Cc8fE0d93b3D76e'],
    ['Zcash', 133n, '0x24312b2Cc7A56ADdD3a849Db5e9B81704D6B20af'],
    ['Cardano', 1_815n, '0xB1eE2A6920E335F5544Ec6a8070a1D92dcF25fa6'],
  ] as const)('W7 too for a payout on %s (new in @sodax/types 2.4.0, not supported): exactly as on Sonic (the hub) or a chain nobody lists', (_name, relay, hubAsset) => {
    const to = (dstChain: bigint) => (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, dstChain, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: hubAsset as Hex });
    const swap = evmSubject(baseSwapWith(BASE_SWAP, to(relay)));
    for (const own of [WALLETS, null]) {
      expect(reading(swap, own)).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
      for (const other of [146n, 987_654_321n]) {
        const s = evmSubject(baseSwapWith(BASE_SWAP, to(other)));
        expect(reading(swap, own)).toEqual(reading(s, own));
        expect(summary(swap, own)).toEqual(summary(s, own));
      }
    }
    expect(summary(swap).warnings[0]).toMatchObject({ level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT] });
    expect(sodaxOwnAddresses(swap, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toBeNull();
    const stellar = (dstChain: bigint) => stellarSubject([stellarSwapWith(STELLAR_SWAP, to(dstChain))]);
    expect(reading(stellar(relay))).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    expect(reading(stellar(relay))).toEqual(reading(stellar(146n)));
    expect(summary(stellar(relay))).toEqual(summary(stellar(146n)));
  });

  it('a USDC bridge to Monad (@sodax/sdk 2.4.0’s own bytes) is not an entry’s reading: today’s window, not the destination red line', () => {
    const bridges = (SDK_FIXTURES as unknown as { otherChainBridges: Parameters<typeof subjectOf>[0][] }).otherChainBridges;
    expect(bridges).toHaveLength(2);
    for (const b of bridges) {
      const s = subjectOf(b);
      for (const own of [WALLETS, null]) expect(reading(s, own), b.name).toBeNull();
      expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW }), b.name).toBeNull();
      // The generic red line: Journear can't check what this does.
      for (const own of [WALLETS, null]) expect(summary(s, own).warnings.map((w) => w.code), b.name).toEqual(['cannot_explain']);
    }
  });

  it('a swap back to the chain it came from is not an entry’s direction: today’s reading', () => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 30n, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: SODAX_HUB_ASSETS[0]!.hubAsset as Hex })));
    expect(reading(s)).toBeNull();
  });

  it.each([
    ['a named solver', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, solver: OTHER_EVM as Hex })],
    ['a partly fillable intent', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, allowPartialFill: true })],
    ['no deadline', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: 0n })],
    ['a deadline more than an hour away', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW / 1000 + 3601) })],
    ['an unlisted output', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, outputToken: OTHER_EVM as Hex })],
    ['intent data (a hook)', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, data: '0x02' as Hex })],
    ['an intent spending less than the deposit', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, inputAmount: i.inputAmount - 1n })],
  ] as const)('anything else is today’s red: %s', (_n, change) => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, change));
    expect(reading(s)).toBeNull();
    expect(summary(s)).toEqual(today(s));
  });

  it('a Stellar deposit in a fee bump, or beside another operation, is today’s reading', () => {
    const op = depositOp(scArgs(STELLAR_SWAP.tx as StellarCall));
    expect(reading(stellarSubject([op], { feeBump: true }))).toBeNull();
    expect(reading(stellarSubject([op, op]))).toBeNull();
  });
});

// Piece D (D1089): the partner fee row. The swap entries signed with a review that covers the fee (a test list only).
const FEES_READ = Object.freeze({ implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash });
const withFeeReview = (e: ReviewedProgramCall, fees: ProgramReview['fees'] = FEES_READ): ReviewedProgramCall => ({ ...e, review: { ...reviewOf(e), ...(fees ? { fees } : {}) }, waitsOn: [] });
const SIGNED_FEES: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map((e) => withFeeReview(e));
const feeReading = (s: ApprovalSubject, own: { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED_FEES) => reading(s, own, list);
const feeSummary = (s: ApprovalSubject, own: { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED_FEES) => summary(s, own, list);
/** A fee swap capture with its fee replaced by `fee`, the input made the rest of the approval so the sums hold. */
const withFee = (c: Captured, fee: bigint, receiver = FIXTURE_FEE_RECEIVER): ApprovalSubject => {
  const change = (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, inputAmount: BigInt(c.amount) - fee, data: feeEntry(fee, receiver) });
  return c.chain === 'base' ? evmSubject(baseSwapWith(c, change)) : stellarSubject([stellarSwapWith(c, change)]);
};
const BASE_FEE = swapFixture('Base USDC → Stellar XLM', 'percentage');
const STELLAR_FEE = swapFixture('Stellar XLM → Base USDC', 'amount');

describe('the partner fee (piece D): what Journear read, pinned to the upgrade watch’s record', () => {
  it('pins the intents implementation and code hash the fee was read from, the same as the upgrade watch’s record', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const intents = REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === SODAX_FEE_READING.code);
    expect(intents).toMatchObject({ kind: 'evm-proxy', network: 'sonic', proxy: SODAX_FEE_READING.proxy, implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash });
    // The proxy is Sodax's intents contract, the one the swap's hub calls approve and call.
    expect(SODAX_FEE_READING.proxy).toBe('0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef');
    expect(Object.isFrozen(SODAX_FEE_READING) && Object.isFrozen(SODAX_FEE_READING.sourceSha256)).toBe(true);
    // Both swap entries name that record, so the check names them when it changes.
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.reading === 'swap')) expect(e.code, e.id).toContain(SODAX_FEE_READING.code);
  });

  it('covers a fee only for a swap entry whose review names exactly that pin', () => {
    const swap = REVIEWED_PROGRAMS.find((e) => e.reading === 'swap')!;
    const bridge = REVIEWED_PROGRAMS.find((e) => e.reading === 'bridge')!;
    expect(reviewCoversFees(withFeeReview(swap))).toBe(true);
    // Upper-case hex is the same pin.
    expect(reviewCoversFees(withFeeReview(swap, { implementation: SODAX_FEE_READING.implementation.toUpperCase().replace('0X', '0x'), implementationCodeHash: SODAX_FEE_READING.implementationCodeHash.toUpperCase().replace('0X', '0x') }))).toBe(true);
    expect(reviewCoversFees(swap)).toBe(false); // unsigned
    expect(reviewCoversFees(signed(swap))).toBe(false); // signed, no fee review
    expect(reviewCoversFees(withFeeReview(bridge))).toBe(false);
    // An upgrade: another implementation, or the same one with other code, is not what was read.
    expect(reviewCoversFees(withFeeReview(swap, { ...FEES_READ, implementation: '0x79f9b344bb64af1e89b0c3d20ded4f299f4ff262' }))).toBe(false);
    expect(reviewCoversFees(withFeeReview(swap, { ...FEES_READ, implementationCodeHash: `0x${'11'.repeat(32)}` }))).toBe(false);
    expect(reviewCoversFees({ ...withFeeReview(swap), code: swap.code.filter((c) => c !== SODAX_FEE_READING.code) })).toBe(false);
    expect(reviewCoversFees(withFeeReview(swap, { implementation: 1, implementationCodeHash: null } as never))).toBe(false);
  });

  it('as built: every entry unsigned, so a fee swap reads exactly as today, the switch on or off', () => {
    for (const c of FEE_SWAPS) {
      const s = subjectOf(c);
      expect(reading(s, WALLETS, REVIEWED_PROGRAMS)).toBeNull();
      expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    }
  });

  it('W9’s percentage: rounded up to two decimals, never less than it is', () => {
    expect([feePercent(12n, 100n), feePercent(1n, 100n), feePercent(101n, 10_000n), feePercent(1n, 3n), feePercent(10_001n, 1_000_000n), feePercent(15n, 1_000n)]).toEqual(['12', '1', '1.01', '33.34', '1.01', '1.5']);
    expect(highFeeText('12')).toBe('The fee is 12% of what you send.');
  });
});

describe('with the swap entries signed and their review covering the fee: the "Fee" row', () => {
  it.each(FEE_SWAPS.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('%s reads as the card with its fee', (name, c) => {
    const [fromName] = name.split(' → ') as [string, string];
    const from = TOKENS[fromName]!;
    const s = subjectOf(c);
    const fee = BigInt(c.feeAmount!);
    expect(feeReading(s)).toMatchObject({ kind: 'card', send: { amount: BigInt(c.amount) }, fee: { amount: fee, receiver: FIXTURE_FEE_RECEIVER, high: false } });
    const sum = feeSummary(s);
    expect(title(sum)).toBe('Swap on Sodax');
    // The SDK's percentage fee is 1% of what is sent: not above it, so no amber line.
    expect(sum.warnings).toEqual([]);
    expect(sum.explainable).toBe(true);
    expect(sum.movements!.map((m) => m.direction)).toEqual(['out', 'in', 'fee']);
    const [send, , row] = sum.movements!;
    expect(row).toEqual({ direction: 'fee', chain: send!.chain, token: send!.token, amount: expect.any(String), unit: from.symbol, counterparty: FIXTURE_FEE_RECEIVER, basis: 'exact', partOf: `${send!.amount} ${from.symbol}` });
  });

  it('the plan’s example: "0.05 USDC", "Part of the 10 USDC", to the receiver whole', () => {
    const c = swapFixture('Base USDC → Stellar XLM', 'amount');
    const tx = baseSwapWith(c, (i) => ({ ...i, inputAmount: 9_950_000n, data: feeEntry(50_000n, FIXTURE_FEE_RECEIVER) }));
    // 10 USDC deposited and approved: 9.95 for the swap, 0.05 for the fee.
    const approved = baseCallsWith({ ...c, tx } as Captured, (calls) => [
      [calls[0]![0], calls[0]![1], encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [decodeFunctionData({ abi: HUB_APPROVE_ABI, data: calls[0]![2] }).args[0], 10_000_000n] })],
      calls[1]!,
    ]);
    const ten = evmSubject(baseOuterWith({ ...c, tx: approved } as Captured, (o) => ({ ...o, amount: 10_000_000n })));
    const sum = feeSummary(ten);
    expect(sum.movements!.map((m) => [m.direction, m.amount, m.unit, m.partOf])).toEqual([
      ['out', '10', 'USDC', undefined],
      ['in', '0.09', 'XLM', undefined],
      ['fee', '0.05', 'USDC', '10 USDC'],
    ]);
    expect(sum.warnings).toEqual([]);
  });

  it('W9, amber: a fee above 1% of what is sent; exactly 1% is not above it', () => {
    for (const c of [BASE_FEE, STELLAR_FEE]) {
      const sent = BigInt(c.amount);
      const at = feeSummary(withFee(c, sent / 100n));
      expect(at.movements?.map((m) => m.direction), c.name).toEqual(['out', 'in', 'fee']);
      expect(at.warnings, c.name).toEqual([]);
      const above = feeSummary(withFee(c, sent / 100n + 1n));
      expect(above.explainable).toBe(true);
      expect(above.movements?.map((m) => m.direction)).toEqual(['out', 'in', 'fee']);
      expect(above.warnings).toEqual([{ level: 'warning', code: 'high_fee', text: [highFeeText(feePercent(sent / 100n + 1n, sent))] }]);
      const twelve = feeSummary(withFee(c, (sent * 12n) / 100n));
      expect(twelve.warnings.map((w) => summaryString(w.text, 'App'))).toEqual(['The fee is 12% of what you send.']);
      expect(feeReading(withFee(c, (sent * 12n) / 100n))).toMatchObject({ kind: 'card', fee: { high: true } });
    }
  });

  it('a fee that is almost everything still reads, with the amber line saying so; the input must be something', () => {
    const sent = BigInt(BASE_FEE.amount);
    expect(feeSummary(withFee(BASE_FEE, sent - 1n)).warnings.map((w) => w.code)).toEqual(['high_fee']);
    // All of it as the fee, nothing as the input: the contract would divide by zero; today's red.
    const s = withFee(BASE_FEE, sent);
    expect(feeReading(s)).toBeNull();
    expect(feeSummary(s)).toEqual(today(s));
  });

  it('amounts that don’t add up exactly: today’s red', () => {
    for (const c of [BASE_FEE, STELLAR_FEE]) {
      const sent = BigInt(c.amount);
      const change = (inputAmount: bigint, fee: bigint) => (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, inputAmount, data: feeEntry(fee, FIXTURE_FEE_RECEIVER) });
      // Less than the approval in all (the rest would stay in the hub wallet unsaid), and more (the contract couldn't pull it).
      for (const [input, fee] of [[sent - 1001n, 1000n], [sent - 1000n, 1001n]] as const) {
        const s = c.chain === 'base' ? evmSubject(baseSwapWith(c, change(input, fee))) : stellarSubject([stellarSwapWith(c, change(input, fee))]);
        expect(feeReading(s), `${c.name} ${input} + ${fee}`).toBeNull();
        expect(feeSummary(s)).toEqual(today(s));
      }
    }
  });

  it('a review that doesn’t cover the fee, or covers other code: today’s red; the no-fee swap keeps its card', () => {
    const lists: readonly (readonly ReviewedProgramCall[])[] = [
      SIGNED,
      REVIEWED_PROGRAMS.map((e) => withFeeReview(e, { ...FEES_READ, implementationCodeHash: `0x${'22'.repeat(32)}` })),
      REVIEWED_PROGRAMS.map((e) => withFeeReview(e, { ...FEES_READ, implementation: '0x0000000000000000000000000000000000000001' })),
    ];
    for (const list of lists) {
      for (const c of [BASE_FEE, STELLAR_FEE]) {
        const s = subjectOf(c);
        expect(feeReading(s, WALLETS, list)).toBeNull();
        expect(feeSummary(s, WALLETS, list)).toEqual(today(s));
      }
      expect(feeReading(subjectOf(BASE_SWAP), WALLETS, list)?.kind).toBe('card');
    }
  });

  it('intent data that isn’t exactly one fee entry: today’s red, under a review that covers fees', () => {
    const fee = feeEntry(1000n, FIXTURE_FEE_RECEIVER);
    const c = swapFixture('Base USDC → Stellar XLM', 'amount');
    // An array of an all-zero fee entry and then a real one: the chain pays the second (IntentDataLib.sol 93).
    const zeroThenReal = `0x00${encodeAbiParameters(parseAbiParameters('((uint8 dataType, bytes data)[] data)'), [{ data: [feeEntry(0n, '0x0000000000000000000000000000000000000000'), fee].map((e) => ({ dataType: 1, data: `0x${e.slice(4)}` as Hex })) }]).slice(2)}`;
    for (const data of [zeroThenReal, `0x00${fee.slice(4)}`, `0x02${fee.slice(4)}`, `0x03${fee.slice(4)}`, `${fee}00`, feeEntry(0n, FIXTURE_FEE_RECEIVER), feeEntry(1000n, '0x0000000000000000000000000000000000000000')] as Hex[]) {
      const s = evmSubject(baseSwapWith(c, (i) => ({ ...i, data })));
      expect(feeReading(s), data).toBeNull();
      expect(feeSummary(s)).toEqual(today(s));
    }
  });

  it('a fee in another token can’t be written: the fee is the intent’s input token, which must be the deposit’s hub asset', () => {
    const c = swapFixture('Base USDC → Stellar XLM', 'amount');
    const eurc = SODAX_HUB_ASSETS.find((h) => h.network === 'base' && h.symbol === 'EURC')!;
    const s = evmSubject(baseSwapWith(c, (i) => ({ ...i, inputToken: eurc.hubAsset as Hex })));
    expect(feeReading(s)).toBeNull();
    expect(feeSummary(s)).toEqual(today(s));
  });

  it('someone else’s money is still red with a fee: W8 from the bytes, and the vault sends nothing for another receiver', () => {
    const hub = evmSubject(baseDepositTo(BASE_FEE, '0xe72338645575223efA8c6063246e07D952F2514C'));
    expect(feeReading(hub)).toMatchObject({ kind: 'red', line: 'someone_else' });
    expect(sodaxOwnAddresses(subjectOf(BASE_FEE), { evm: EVM_USER, stellar: OTHER }, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toBeNull();
    expect(feeReading(subjectOf(BASE_FEE), { evm: EVM_USER, stellar: OTHER })).toMatchObject({ kind: 'red', line: 'someone_else', address: USER });
  });

  it('the vault sends ownAddresses beside a fee swap, and the window then shows the card with the fee', () => {
    for (const c of FEE_SWAPS) {
      const s = subjectOf(c);
      const own = sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW });
      expect(own, c.name).toEqual(WALLETS);
      expect(feeReading(s, own)?.kind).toBe('card');
      expect(feeReading(s, null)).toBeNull();
    }
  });

  it('the fee doesn’t change the approval digest’s inputs or the generic reading: only the switch’s summary differs', () => {
    const s = subjectOf(BASE_FEE);
    expect(summarizeApproval(decode(s), ctx(s))).toEqual(today(s));
    expect(today(s).warnings[0]?.code).toBe('cannot_explain');
  });

  it('one-byte mutation of a fee swap: every card keeps its receiver, what is sent and the fee; a changed fee receiver is shown as changed', () => {
    const tx = BASE_FEE.tx as EvmTx;
    type Card = Extract<NonNullable<ReturnType<typeof reading>>, { kind: 'card' }>;
    const good = feeReading(subjectOf(BASE_FEE)) as Card;
    expect(good.kind).toBe('card');
    const bytes = Buffer.from(tx.data.slice(2), 'hex');
    let cards = 0;
    let receivers = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = Buffer.from(bytes);
      b[i] = b[i]! ^ 0x01;
      const r = feeReading(evmSubject({ ...tx, data: `0x${b.toString('hex')}` }));
      if (r?.kind !== 'card') continue;
      cards++;
      expect([r.receiver, r.send.amount, r.send.symbol, r.fee?.amount, r.hubWallet], `byte ${i}`).toEqual([good.receiver, good.send.amount, good.send.symbol, good.fee!.amount, good.hubWallet]);
      // The receiver is the partner's to choose and nothing checks it: the row shows whatever the bytes say, whole.
      if (r.fee!.receiver !== good.fee!.receiver) {
        receivers++;
        expect(r.fee!.receiver, `byte ${i}`).toMatch(/^0x[0-9a-fA-F]{40}$/u);
      }
    }
    expect(cards).toBeGreaterThan(0);
    expect(receivers).toBe(20);
  });
});

describe('what the vault sends decides what can show (the vault’s sodaxOwnAddresses, then the window)', () => {
  const vaultSends = (s: ApprovalSubject, wallets: { evm: string; stellar: string }, nowMs = NOW) => sodaxOwnAddresses(s, wallets, { listing: REVIEWED_SODAX_LISTING, nowMs });

  it('a swap paying another account: the vault sends no ownAddresses, so the window shows today’s red, not W8', () => {
    // The session's wallets are EVM_USER and OTHER; the swap pays USER, someone else's account for this session.
    const s = subjectOf(BASE_SWAP);
    const session = { evm: EVM_USER, stellar: OTHER };
    expect(vaultSends(s, session)).toBeNull();
    expect(reading(s, vaultSends(s, session))).toBeNull();
    expect(summary(s, vaultSends(s, session))).toEqual(today(s));
    // W8 for a receiver shows only if ownAddresses came with it, which the vault never sends for such a swap.
    expect(reading(s, session)).toMatchObject({ kind: 'red', line: 'someone_else' });
  });

  it('W8 for another hub wallet and W7 come from the bytes alone: they show although the vault sends nothing', () => {
    const hub = evmSubject(baseDepositTo(BASE_SWAP, '0xe72338645575223efA8c6063246e07D952F2514C'));
    expect(vaultSends(hub, WALLETS)).toBeNull();
    expect(reading(hub, vaultSends(hub, WALLETS))).toMatchObject({ kind: 'red', line: 'someone_else' });
    const w7 = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 146n, dstAddress: EVM_USER.toLowerCase() as Hex })));
    expect(vaultSends(w7, WALLETS)).toBeNull();
    expect(reading(w7, vaultSends(w7, WALLETS))).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
  });

  it('the hour that counts is the vault’s: a deadline over an hour away by its clock gets no ownAddresses, so no card, whatever the device’s clock says', () => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, deadline: BigInt(NOW / 1000 + 3601) })));
    expect(vaultSends(s, WALLETS)).toBeNull();
    const deviceFast = NOW + 3_600_000;
    const r = sodaxReviewedReading(decode(s), s.address, { own: vaultSends(s, WALLETS), nowMs: deviceFast, list: SIGNED, notes: TEST_NOTES });
    expect(r).toBeNull();
    // Had ownAddresses come with it, a device clock an hour fast would pass the window's own check: the vault's is
    // the one that holds.
    expect(sodaxReviewedReading(decode(s), s.address, { own: WALLETS, nowMs: deviceFast, list: SIGNED, notes: TEST_NOTES })?.kind).toBe('card');
    // Within the hour, the vault sends them and the card shows.
    const ok = subjectOf(BASE_SWAP);
    expect(vaultSends(ok, WALLETS)).toEqual(WALLETS);
    expect(reading(ok, vaultSends(ok, WALLETS))?.kind).toBe('card');
  });
});

describe('the sample partner’s own unsigned requests (its buildSwap and buildBridge, fixtures/sodax-sample-requests.json)', () => {
  const all = [...SAMPLE_FIXTURES.swaps, ...SAMPLE_FIXTURES.bridges];

  it('holds all 18 swaps and both bridges, built by the sample at the pinned SDK', () => {
    expect(SAMPLE_FIXTURES.swaps).toHaveLength(18);
    expect(SAMPLE_FIXTURES.bridges.map((b) => b.name)).toEqual(['Base USDC → Stellar USDC', 'Stellar USDC → Base USDC']);
    expect(SAMPLE_FIXTURES.source).toMatch(/^the sample partner @ [0-9a-f]{8} \(its buildSwap and buildBridge\), @sodax\/sdk 2\.4\.0/u);
    expect([SAMPLE_FIXTURES.user, SAMPLE_FIXTURES.evmUser]).toEqual([USER, EVM_USER]);
  });

  it.each(all.map((c) => [c.name, c] as const))('%s: the vault sends ownAddresses; unsigned, today’s window; signed, the card', (name, c) => {
    const s = subjectOf(c);
    expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toEqual(WALLETS);
    expect(reading(s, WALLETS, REVIEWED_PROGRAMS)).toBeNull();
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    const r = reading(s);
    expect(r?.kind, name).toBe('card');
    if (r?.kind !== 'card') return;
    const [fromName, toName] = name.split(' → ') as [string, string];
    expect([r.send.symbol, r.send.amount]).toEqual([TOKENS[fromName]!.symbol, BigInt(c.amount)]);
    expect(r.get.symbol).toBe(TOKENS[toName]!.symbol);
    expect(r.receiver).toBe(c.chain === 'base' ? USER : EVM_USER);
    if ('minOutput' in c) expect([r.get.amount, r.get.atLeast]).toEqual([BigInt(c.minOutput as string), true]);
    if ('delivered' in c) expect([r.get.amount, r.get.atLeast]).toEqual([BigInt(c.delivered as string), false]);
  });

  it('the plan’s example: 10 USDC from Base to XLM reads "−10 USDC" and "at least 9.8703 XLM"', () => {
    const c = SAMPLE_FIXTURES.swaps.find((x) => x.name === 'Base USDC → Stellar XLM')!;
    const r = reading(subjectOf(c));
    expect(r).toMatchObject({ kind: 'card', send: { symbol: 'USDC', amount: 10_000_000n }, get: { symbol: 'XLM', amount: 98_703_000n, atLeast: true, network: 'stellar' } });
  });
});

describe('the bridge, one field at a time: each change reads red or today’s, never a card', () => {
  type Out = 'today' | 'someone_else';
  const decodeAny = decodeFunctionData as unknown as (o: { abi: readonly unknown[]; data: Hex }) => { args: readonly unknown[] };
  const encodeAny = encodeFunctionData as unknown as (o: { abi: readonly unknown[]; functionName: string; args: readonly unknown[] }) => Hex;
  const recode = (call: HubCall, abi: readonly unknown[], name: string, f: (args: unknown[]) => unknown[]): HubCall => [call[0], call[1], encodeAny({ abi, functionName: name, args: f([...decodeAny({ abi, data: call[2] }).args]) })];
  const at = (i: number, f: (c: HubCall) => HubCall) => (calls: HubCall[]) => calls.map((c, j) => (j === i ? f(c) : c));
  const plusOne = (k: number) => (a: unknown[]) => a.map((v, i) => (i === k ? (v as bigint) + 1n : v));
  const set = (k: number, x: unknown) => (a: unknown[]) => a.map((v, i) => (i === k ? x : v));
  const EURC_HUB = SODAX_HUB_ASSETS.find((h) => h.network === 'base' && h.symbol === 'EURC')!.hubAsset as Hex;
  /** Another account in the recipient's own form: for Stellar, the same prefix and OTHER's key; for Base, OTHER_EVM. */
  const anotherAccount = (v: unknown): Hex => {
    const hex = (v as Hex).toLowerCase();
    return (hex.length === 2 + 40 ? OTHER_EVM.toLowerCase() : `${hex.slice(0, hex.length - 64)}${Buffer.from(StrKey.decodeEd25519PublicKey(OTHER)).toString('hex')}`) as Hex;
  };
  const withRecipient = (f: (v: unknown) => unknown) => at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', (a) => a.map((v, i) => (i === 1 ? f(v) : v))));
  const callCases: readonly (readonly [string, (calls: HubCall[]) => HubCall[], Out])[] = [
    ['the approval’s amount', at(0, (c) => recode(c, HUB_APPROVE_ABI, 'approve', plusOne(1))), 'today'],
    ['the approval’s spender', at(0, (c) => recode(c, HUB_APPROVE_ABI, 'approve', set(0, OTHER_EVM))), 'today'],
    ['the vault deposit’s amount', at(1, (c) => recode(c, HUB_VAULT_ABI, 'deposit', plusOne(1))), 'today'],
    ['the withdrawal’s amount', at(2, (c) => recode(c, HUB_VAULT_ABI, 'withdraw', plusOne(1))), 'today'],
    ['the withdrawal’s asset', at(2, (c) => recode(c, HUB_VAULT_ABI, 'withdraw', set(0, EURC_HUB))), 'today'],
    ['the delivered asset', at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', set(0, EURC_HUB))), 'today'],
    ['the delivered amount', at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', plusOne(2))), 'today'],
    ['the recipient, another account', withRecipient(anotherAccount), 'someone_else'],
    ['the recipient, in another form', withRecipient((v) => (v as Hex).slice(0, -2) as Hex), 'someone_else'],
    ['a call with value', at(1, (c) => [c[0], 1n, c[2]]), 'today'],
    ['a call on another contract', at(1, (c) => [OTHER_EVM as Hex, c[1], c[2]]), 'today'],
    ['a fifth call', (calls) => [...calls, calls[3]!], 'today'],
    ['a call missing', (calls) => calls.slice(0, 3), 'today'],
  ];
  const cases: readonly (readonly [string, () => ApprovalSubject, Out])[] = [
    ...callCases.map(([n, f, out]) => [`Base: ${n}`, () => evmSubject(baseCallsWith(BASE_BRIDGE, f)), out] as const),
    ...callCases.map(([n, f, out]) => [`Stellar: ${n}`, () => stellarSubject([depositOp(stellarCallsWith(STELLAR_BRIDGE, f))]), out] as const),
    ['Base: the deposit’s amount', () => evmSubject(baseOuterWith(BASE_BRIDGE, (o) => ({ ...o, amount: o.amount + 1n }))), 'today'],
    ['Base: the deposit’s token (EURC)', () => evmSubject(baseOuterWith(BASE_BRIDGE, (o) => ({ ...o, token: SODAX_HUB_ASSETS.find((h) => h.network === 'base' && h.symbol === 'EURC')!.spoke as Hex }))), 'today'],
    ['Base: another hub wallet', () => evmSubject(baseDepositTo(BASE_BRIDGE, '0xe72338645575223efA8c6063246e07D952F2514C')), 'someone_else'],
    ['Base: native value beside it', () => evmSubject({ ...(BASE_BRIDGE.tx as EvmTx), value: '1' }), 'today'],
    ['Base: another program', () => subjectOf(BASE_BRIDGE, { to: OTHER_EVM as Hex }), 'today'],
    ['Base: Base Sepolia', () => subjectOf(BASE_BRIDGE, { chainId: 84532 }), 'today'],
    ['Stellar: the testnet', () => subjectOf(STELLAR_BRIDGE, { passphrase: STELLAR_TESTNET_PASSPHRASE }), 'today'],
  ];

  it.each(cases)('%s', (_n, make, out) => {
    const s = make();
    const r = reading(s);
    if (out === 'today') {
      expect(r).toBeNull();
      expect(summary(s)).toEqual(today(s));
    } else {
      expect(r).toMatchObject({ kind: 'red', line: 'someone_else' });
      // The vault sends no ownAddresses for these. The hub wallet's W8 comes from the bytes alone, so it still shows;
      // the recipient's needs them, so in the real flow that one is today's red.
      const sent = sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW });
      expect(sent).toBeNull();
      expect(reading(s, sent)?.kind ?? 'today').toBe(_n.includes('another account') ? 'today' : 'red');
    }
  });
});

describe('P6’s wrong-network test: a listed program on another network is not trusted', () => {
  const evmPayloads = FOUR.filter(([, c]) => c.chain === 'base');
  const stellarPayloads = FOUR.filter(([, c]) => c.chain === 'stellar');
  const ETH_AM = '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' as Hex;
  const cases: readonly (readonly [string, number, Hex | undefined])[] = [
    ['Base Sepolia (a test network)', 84532, undefined],
    ['OP (the same address is Sodax’s asset manager there)', 10, undefined],
    ['BNB Chain (the same)', 56, undefined],
    ['Polygon (the same)', 137, undefined],
    ['Arbitrum (the same)', 42161, undefined],
    ['Ethereum, to its own asset manager', 1, ETH_AM],
    ['Polygon, to Ethereum’s asset manager address (bnUSD there)', 137, ETH_AM],
    ['an unnamed chain', 987_654_321, undefined],
  ];
  for (const [name, c] of evmPayloads) {
    it.each(cases)(`${name} on %s: red, in today’s words`, (_n, chainId, to) => {
      const s = subjectOf(c, { chainId, ...(to ? { to } : {}) });
      expect(reading(s)).toBeNull();
      const sum = summary(s);
      expect(sum).toEqual(today(s));
      expect(sum.warnings.some((w) => w.level === 'danger')).toBe(true);
      expect(sum.reviewed).toBeUndefined();
    });
  }
  for (const [name, c] of stellarPayloads) {
    it(`${name} on Stellar’s test network: red, in today’s words`, () => {
      const s = subjectOf(c, { passphrase: STELLAR_TESTNET_PASSPHRASE });
      expect(reading(s)).toBeNull();
      const sum = summary(s);
      expect(sum).toEqual(today(s));
      expect(sum.warnings.some((w) => w.level === 'danger')).toBe(true);
    });
  }
});

describe('one-byte mutation: every change reads as a card with the same receiver and amounts sent, red, or today’s reading', () => {
  // A card after a change may differ only where the bytes changed what it shows: the minimum (the intent's own
  // number, shown as it is), never the receiver, what is sent, or the token and chain of what comes out.
  type Card = Extract<NonNullable<ReturnType<typeof reading>>, { kind: 'card' }>;
  const steady = (r: Card, good: Card) => r.entry.id === good.entry.id && r.receiver === good.receiver && r.program === good.program && r.send.amount === good.send.amount && r.send.symbol === good.send.symbol && r.get.symbol === good.get.symbol && r.get.network === good.get.network && r.hubWallet === good.hubWallet;
  // Every byte, MUTATION_SPAN bytes per test (D985): one test decoding all 1,184 bytes of the Stellar swap's hub calls
  // took 0.54 s idle and ran past vitest's 5 s on a loaded machine (2026-12-16, load 130 on 16 cores). A span takes
  // under 0.07 s idle; the spans together still cover every byte, and the last test checks that they do.
  const MUTATION_SPAN = 128;
  const spans = (length: number): [number, number][] => Array.from({ length: Math.ceil(length / MUTATION_SPAN) }, (_, k) => [k * MUTATION_SPAN, Math.min(length, (k + 1) * MUTATION_SPAN)]);
  const covered = { base: new Set<number>(), stellar: new Set<number>() };

  const baseTx = BASE_SWAP.tx as EvmTx;
  const baseBytes = Buffer.from(baseTx.data.slice(2), 'hex');
  it.each(spans(baseBytes.length))('the Base swap’s calldata, bytes %i to %i', (from, to) => {
    const good = reading(subjectOf(BASE_SWAP)) as Card;
    expect(good.kind).toBe('card');
    for (let i = from; i < to; i++) {
      const b = Buffer.from(baseBytes);
      b[i] = b[i]! ^ 0x01;
      const r = reading(evmSubject({ ...baseTx, data: `0x${b.toString('hex')}` }));
      if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
      covered.base.add(i);
    }
  });

  const stellarArgs = scArgs(STELLAR_SWAP.tx as StellarCall);
  const stellarData = Buffer.from(stellarArgs[4]!.bytes());
  it.each(spans(stellarData.length))('the Stellar swap’s hub calls, bytes %i to %i', (from, to) => {
    const good = reading(subjectOf(STELLAR_SWAP)) as Card;
    expect(good.kind).toBe('card');
    for (let i = from; i < to; i++) {
      const b = Buffer.from(stellarData);
      b[i] = b[i]! ^ 0x01;
      const r = reading(stellarSubject([depositOp([...stellarArgs.slice(0, 4), xdr.ScVal.scvBytes(b)])]));
      if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
      covered.stellar.add(i);
    }
  });

  it('the spans covered every byte of both', () => {
    expect([...covered.base].sort((a, b) => a - b)).toEqual(Array.from({ length: baseBytes.length }, (_, i) => i));
    expect([...covered.stellar].sort((a, b) => a - b)).toEqual(Array.from({ length: stellarData.length }, (_, i) => i));
    expect(stellarData.length).toBeGreaterThan(MUTATION_SPAN);
  });
});

describe('the hub-asset table', () => {
  it('has the six assets the mainnet demo pins, each with its hub asset (from @sodax/sdk 2.2.0’s packaged config), then Arbitrum’s two and piece F4’s nine', () => {
    const demo = [
      ['base', 'native', MAINNET_DEMO.evm[8453]!.native.sodaxHubAsset],
      ...Object.entries(MAINNET_DEMO.evm[8453]!.tokens).map(([t, a]) => ['base', t, a.sodaxHubAsset]),
      ['stellar', 'native', MAINNET_DEMO.stellar.native.sodaxHubAsset],
      ...Object.entries(MAINNET_DEMO.stellar.assets).map(([t, a]) => ['stellar', t, a.sodaxHubAsset]),
    ].map(([c, t, h]) => [c, t, (h as string).toLowerCase()]);
    // Arbitrum's, read 2026-12-16 UTC on both Sonic providers (`assetInfo` gives relay 23 and the token).
    const arbitrum = [
      ['arbitrum', 'native', '0xdcd9578b51ef55239b6e68629d822a8d97c95b86'],
      ['arbitrum', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', '0xdb7bda65c3a1c51d64dc4444e418684677334109'],
    ];
    // Piece F4's, read 2026-12-16 about 20:40 UTC on both Sonic providers the same way: each network's coin and Circle's
    // USDC, BNB Chain its coin only.
    const f4 = [
      ['optimism', 'native', '0xad332860dd3b6f0e63f4f66e9457900917ac78cd'],
      ['optimism', '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', '0xb7c213cbd24967de9838fa014668fddb338f724b'],
      ['polygon', 'native', '0x9ee17486571917837210824b0d4cadfe3b324d12'],
      ['polygon', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', '0xa36893ba308b332fdebfa95916d1df3a2e3cf8b3'],
      ['bnb', 'native', '0x13b70564b1ec12876b20fab5d1bb630311312f4f'],
      ['avalanche', 'native', '0xc9e4f0b6195f389d9d2b639f2878b7674eb9d8cd'],
      ['avalanche', '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', '0x41abf4b1559ff709ef8150079bcb26db1fffd117'],
      ['ethereum', 'native', '0xaeafa26e43f46cd83efe89b1e57c858eb5685a24'],
      ['ethereum', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', '0x46bd0ce9b2b455ac4377cd142ecb8b719715197d'],
    ];
    // Piece M5b's: SUI and Circle's USDC on Sui, as @sodax/types 2.4.0 lists them and the hub's `assetInfo` names them.
    const sui = [
      ['sui', 'native', '0x4676b2a551b25c04e235553c1c81019337384673'],
      ['sui', '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC', '0x5635369c8a29a081d26c2e9e28012fca548ba0cb'],
    ];
    // Piece M6b's: SOL and Circle's USDC on Solana, the mainnet demo's payout listing (same hub assets).
    const solana = [
      ['solana', 'native', '0x0c09e69a4528945de6d16c7e469dea6996fdf636'],
      ['solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '0xc3f020057510ffe10ceb882e1b48238b43d78a5e'],
    ];
    expect(SODAX_HUB_ASSETS.map((h) => [h.network, h.spoke, h.hubAsset.toLowerCase()])).toEqual([...demo, ...arbitrum, ...f4, ...sui, ...solana]);
    // No USDT anywhere (D1131 point 6), and BNB Chain's Binance-Peg USDC isn't listed (point 3).
    expect(SODAX_HUB_ASSETS.some((h) => h.symbol === 'USDT')).toBe(false);
    expect(SODAX_HUB_ASSETS.filter((h) => h.network === 'bnb').map((h) => h.symbol)).toEqual(['BNB']);
  });

  it('holds every asset the mainnet demo can ever read, Arbitrum’s included, with the same hub asset, symbol and decimals (the vault reads ownAddresses with it, a superset of the demo’s)', () => {
    const same = (a: { symbol: string; decimals: number; sodaxHubAsset?: string }, b: { symbol: string; decimals: number; sodaxHubAsset?: string } | undefined, what: string) => {
      expect(b, what).toBeDefined();
      expect([b!.symbol, b!.decimals, b!.sodaxHubAsset?.toLowerCase()], what).toEqual([a.symbol, a.decimals, a.sodaxHubAsset?.toLowerCase()]);
    };
    expect(Object.keys(MAINNET_DEMO.evm)).toEqual(['8453', '42161']);
    for (const [chainId, chain] of Object.entries(MAINNET_DEMO.evm)) {
      const listed = REVIEWED_SODAX_LISTING.evm[Number(chainId)];
      expect(listed, chainId).toBeDefined();
      same(chain.native, listed!.native, `${chainId} native`);
      for (const [token, a] of Object.entries(chain.tokens)) same(a, listed!.tokens[token], `${chainId} ${token}`);
    }
    same(MAINNET_DEMO.stellar.native, REVIEWED_SODAX_LISTING.stellar.native, 'stellar native');
    expect(REVIEWED_SODAX_LISTING.stellar.native.assetContract).toBe(MAINNET_DEMO.stellar.native.assetContract);
    for (const [code, a] of Object.entries(MAINNET_DEMO.stellar.assets)) {
      same(a, REVIEWED_SODAX_LISTING.stellar.assets[code], code);
      expect(REVIEWED_SODAX_LISTING.stellar.assets[code]!.assetContract).toBe(a.assetContract);
    }
  });

  it('takes every symbol and decimals from Journear’s token list (or the chain’s coin), never its own', () => {
    for (const h of SODAX_HUB_ASSETS) {
      const net = SODAX_HUB_ASSET_NETWORKS[h.network];
      if (h.spoke === 'native') {
        expect([h.symbol, h.decimals]).toEqual(net.kind === 'evm' ? [evmChainInfo(net.chainId)!.nativeSymbol, 18] : net.kind === 'sui' ? ['SUI', 9] : net.kind === 'solana' ? ['SOL', 9] : ['XLM', 7]);
        if (h.assetContract) expect(knownToken(net, h.assetContract, KNOWN_TOKENS)?.symbol).toBe('XLM');
        continue;
      }
      const listed = knownToken(net, h.spoke, KNOWN_TOKENS);
      expect(listed, h.spoke).not.toBeNull();
      expect([listed!.symbol, listed!.decimals]).toEqual([h.symbol, h.decimals]);
      if (h.assetContract) expect(knownToken(net, h.assetContract, KNOWN_TOKENS)?.symbol).toBe(h.symbol);
    }
  });

  it('is the reviewed reading’s listing: Base 8453, Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56, Avalanche 43114, Ethereum 1 and Stellar’s public network only', () => {
    expect(Object.keys(REVIEWED_SODAX_LISTING.evm)).toEqual(['1', '10', '56', '137', '8453', '42161', '43114']);
    for (const n of SODAX_NETWORKS) if (n.kind === 'evm') expect(REVIEWED_SODAX_LISTING.evm[n.chainId]!.native, n.id).toMatchObject({ network: n.id, decimals: 18, symbol: evmChainInfo(n.chainId)!.nativeSymbol });
    expect(REVIEWED_SODAX_LISTING.evm[56]!.tokens).toEqual({});
    expect(Object.keys(REVIEWED_SODAX_LISTING.evm[43114]!.tokens)).toEqual(['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E']);
    expect(REVIEWED_SODAX_LISTING.evm[42161]!.native).toMatchObject({ symbol: 'ETH', decimals: 18, network: 'arbitrum' });
    expect(Object.keys(REVIEWED_SODAX_LISTING.evm[42161]!.tokens)).toEqual(['0xaf88d065e77c8cC2239327C5EDb3A432268e5831']);
    expect(REVIEWED_SODAX_LISTING.stellar.native.assetContract).toBe('CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA');
    expect(Object.keys(REVIEWED_SODAX_LISTING.stellar.assets).sort()).toEqual(Object.keys(MAINNET_DEMO.stellar.assets).sort());
  });
});

describe('Arbitrum (piece F2): the SDK’s own requests from and to Arbitrum', () => {
  const ARB_SWAPS = SDK_FIXTURES.arbitrumSwaps;
  const ARB_BRIDGES = SDK_FIXTURES.arbitrumBridges;
  const ARB_NO_FEE = ARB_SWAPS.filter((c) => c.fee === 'none');
  const ARB_FEE = ARB_SWAPS.filter((c) => c.fee !== 'none');
  const ALL = [...ARB_SWAPS, ...ARB_BRIDGES];
  const chainOf = (c: Captured) => c.chain as 'base' | 'stellar' | 'arbitrum';
  const destOf = (c: Captured): 'base' | 'stellar' | 'arbitrum' => {
    const to = c.name.split(' → ')[1]!;
    return to.startsWith('Base') ? 'base' : to.startsWith('Stellar') ? 'stellar' : 'arbitrum';
  };
  const NAME = { base: 'Base', stellar: 'Stellar', arbitrum: 'Arbitrum' } as const;
  const HUB_WALLET = { base: BASE_HUB_WALLET, stellar: STELLAR_HUB_WALLET, arbitrum: ARBITRUM_HUB_WALLET } as const;
  const ownOn = (n: 'base' | 'stellar' | 'arbitrum') => (n === 'stellar' ? USER : EVM_USER);
  const signedOnly = (ids: readonly string[]) => REVIEWED_PROGRAMS.map((e) => (ids.includes(e.id) ? signed(e) : e));
  const TOK: Record<string, { symbol: string; decimals: number }> = { ...TOKENS, 'Arbitrum ETH': { symbol: 'ETH', decimals: 18 }, 'Arbitrum USDC': { symbol: 'USDC', decimals: 6 } };

  it('holds 24 swaps per fee mode (Arbitrum on one side) and the four bridges that touch Arbitrum, built by the SDK at the pinned version', () => {
    expect(SDK_FIXTURES.source).toBe('@sodax/sdk 2.4.0, offline (capture-sodax-requests.mjs)');
    expect(ARB_NO_FEE).toHaveLength(24);
    expect(ARB_FEE).toHaveLength(48);
    expect(ARB_SWAPS.every((c) => c.chain === 'arbitrum' || destOf(c) === 'arbitrum')).toBe(true);
    expect(ARB_BRIDGES.map((c) => c.name)).toEqual(['Arbitrum USDC → Base USDC', 'Arbitrum USDC → Stellar USDC', 'Base USDC → Arbitrum USDC', 'Stellar USDC → Arbitrum USDC']);
    // From Arbitrum, the deposit goes to the shared asset manager address, on chain 42161.
    for (const c of ALL.filter((x) => x.chain === 'arbitrum')) expect((c.tx as EvmTx).to).toBe(SODAX_NETWORKS.find((n) => n.id === 'arbitrum')!.assetManager);
  });

  it.each(ALL.map((c) => [`${c.name} (${c.fee ?? 'bridge'})`, c] as const))('%s: unsigned, today’s window; the vault sends ownAddresses (the reviewed listing; the demo’s reads Arbitrum too)', (_n, c) => {
    const s = subjectOf(c);
    expect(sodaxReviewedReading(decode(s), s.address, { own: WALLETS, nowMs: NOW })).toBeNull();
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toEqual(WALLETS);
    // The mainnet demo signs on Arbitrum as on Base (F3, D1143): its listing reads every Arbitrum route too.
    expect(sodaxOwnAddresses(s, WALLETS, { listing: MAINNET_DEMO, nowMs: NOW })).toEqual(WALLETS);
  });

  it('the demo’s listing before Arbitrum (Base and Stellar) reads neither direction: from Arbitrum not listed; to Arbitrum a chain or a vault member it doesn’t list', () => {
    const read = (c: Captured) => {
      const s = subjectOf(c);
      return readSodaxDeposit(decode(s), s.address, { listing: BASE_AND_STELLAR_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW });
    };
    for (const c of ALL.filter((x) => x.chain === 'arbitrum')) expect(read(c), c.name).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit on a chain Journear doesn’t list' });
    for (const c of ARB_NO_FEE.filter((x) => x.chain !== 'arbitrum')) expect(read(c), c.name).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
    for (const c of ARB_BRIDGES.filter((x) => x.chain !== 'arbitrum')) expect(read(c), c.name).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a bridge withdrawal that differs from the deposit' });
  });

  it.each(ARB_NO_FEE.map((c) => [c.name, c] as const))('%s, every entry signed: the card, from the source’s entry, delivered on the destination', (name, c) => {
    const [fromName, toName] = name.split(' → ') as [string, string];
    const s = subjectOf(c);
    const to = destOf(c);
    const r = reading(s);
    expect(r).toMatchObject({ kind: 'card', entry: { id: `sodax-${chainOf(c)}-swap` }, title: 'Swap on Sodax', hubWallet: HUB_WALLET[chainOf(c)], send: { network: chainOf(c), symbol: TOK[fromName]!.symbol, amount: BigInt(c.amount) }, get: { network: to, symbol: TOK[toName]!.symbol, decimals: TOK[toName]!.decimals, atLeast: true }, receiver: ownOn(to) });
    const sum = summary(s);
    expect(title(sum)).toBe('Swap on Sodax');
    expect(sum.warnings).toEqual([]);
    expect(sum.reviewed).toBe(true);
    expect(sum.movements![1]).toMatchObject({ direction: 'in', bound: 'at_least', unit: TOK[toName]!.symbol, counterparty: ownOn(to), network: NAME[to] });
  });

  it.each(ARB_BRIDGES.map((c) => [c.name, c] as const))('the bridge %s, every entry signed: "Move USDC to {network}", exactly the deposit arrives', (_n, c) => {
    const s = subjectOf(c);
    const to = destOf(c);
    expect(reading(s)).toMatchObject({ kind: 'card', entry: { id: `sodax-${chainOf(c)}-bridge` }, hubWallet: HUB_WALLET[chainOf(c)], receiver: ownOn(to), get: { network: to, symbol: 'USDC', atLeast: false } });
    const sum = summary(s);
    expect(title(sum)).toBe(`Move USDC to ${NAME[to]}`);
    expect(sum.warnings).toEqual([]);
    expect(sum.movements!.map((m) => [m.direction, m.amount, m.unit, m.network, m.counterparty])).toEqual([
      ['out', '1', 'USDC', undefined, c.chain === 'stellar' ? AM_STELLAR : (c.tx as EvmTx).to],
      ['in', '1', 'USDC', NAME[to], ownOn(to)],
    ]);
  });

  it('a card only with both ends’ entries live: Base and Stellar signed alone leave every Arbitrum route today’s; Arbitrum signed alone the same', () => {
    const baseStellar = signedOnly(['sodax-base-swap', 'sodax-base-bridge', 'sodax-stellar-swap', 'sodax-stellar-bridge']);
    const arbitrumOnly = signedOnly(['sodax-arbitrum-swap', 'sodax-arbitrum-bridge']);
    for (const c of [...ARB_NO_FEE, ...ARB_BRIDGES]) {
      const s = subjectOf(c);
      for (const list of [baseStellar, arbitrumOnly]) {
        expect(reading(s, WALLETS, list), c.name).toBeNull();
        expect(summary(s, WALLETS, list), c.name).toEqual(today(s));
      }
      // The two ends of this route signed, and only the reading's own entries: the card.
      const kind = ARB_BRIDGES.includes(c) ? 'bridge' : 'swap';
      expect(reading(s, WALLETS, signedOnly([`sodax-${c.chain}-${kind}`, `sodax-${destOf(c)}-${kind}`]))?.kind, c.name).toBe('card');
      // The other reading's entries don't count.
      const other = kind === 'swap' ? 'bridge' : 'swap';
      expect(reading(s, WALLETS, signedOnly([`sodax-${c.chain}-${other}`, `sodax-${destOf(c)}-${other}`, `sodax-${c.chain}-${kind}`])), c.name).toBeNull();
    }
  });

  it.each(ARB_FEE.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('%s: signed without the fee review, today’s red; with it, the card with its fee', (_n, c) => {
    const s = subjectOf(c);
    expect(reading(s)).toBeNull();
    expect(feeReading(s)).toMatchObject({ kind: 'card', fee: { amount: BigInt(c.feeAmount!), receiver: FIXTURE_FEE_RECEIVER, high: false } });
  });

  it('on any other network the same bytes are never a card: on Base the hub wallet is Arbitrum’s (W8) or the token isn’t Base’s; elsewhere not Sodax’s', () => {
    const ETH_AM = '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' as Hex;
    for (const c of ALL.filter((x) => x.chain === 'arbitrum')) {
      for (const [chainId, to] of [[8453, undefined], [421614, undefined], [10, undefined], [56, undefined], [137, undefined], [1, ETH_AM], [987_654_321, undefined]] as const) {
        const s = subjectOf(c, { chainId, ...(to ? { to } : {}) });
        const r = reading(s);
        expect(r === null || (r.kind === 'red' && r.line === 'someone_else'), `${c.name} on ${chainId}`).toBe(true);
        expect(summary(s).reviewed, `${c.name} on ${chainId}`).toBeUndefined();
        expect(summary(s).warnings.some((w) => w.level === 'danger'), `${c.name} on ${chainId}`).toBe(true);
      }
    }
    // An Arbitrum ETH swap on Base: the native deposit's hub wallet is Arbitrum's, not the user's on Base: W8.
    const eth = ARB_NO_FEE.find((c) => c.name === 'Arbitrum ETH → Base USDC')!;
    expect(reading(subjectOf(eth, { chainId: 8453 }))).toMatchObject({ kind: 'red', line: 'someone_else' });
    // A Base request on Arbitrum: Base's hub wallet isn't the user's on Arbitrum.
    expect(reading(subjectOf(swapFixture('Base ETH → Stellar XLM'), { chainId: 42161 }))).toMatchObject({ kind: 'red', line: 'someone_else' });
  });

  describe('one-byte mutation of the Arbitrum swap and bridge: every change reads as the same card, red, or today’s reading', () => {
    type Card = Extract<NonNullable<ReturnType<typeof reading>>, { kind: 'card' }>;
    const steady = (r: Card, good: Card) => r.entry.id === good.entry.id && r.receiver === good.receiver && r.program === good.program && r.send.amount === good.send.amount && r.send.symbol === good.send.symbol && r.get.symbol === good.get.symbol && r.get.network === good.get.network && r.hubWallet === good.hubWallet && (good.get.atLeast || r.get.amount === good.get.amount);
    const SPAN = 128;
    const cases = [ARB_NO_FEE.find((c) => c.name === 'Arbitrum USDC → Stellar XLM')!, ARB_BRIDGES.find((c) => c.name === 'Arbitrum USDC → Base USDC')!];
    for (const c of cases) {
      const tx = c.tx as EvmTx;
      const bytes = Buffer.from(tx.data.slice(2), 'hex');
      const spans = Array.from({ length: Math.ceil(bytes.length / SPAN) }, (_, k) => [k * SPAN, Math.min(bytes.length, (k + 1) * SPAN)] as const);
      it.each(spans)(`${c.name}’s calldata, bytes %i to %i`, (from, to) => {
        const good = reading(subjectOf(c)) as Card;
        expect(good.kind).toBe('card');
        for (let i = from; i < to; i++) {
          const b = Buffer.from(bytes);
          b[i] = b[i]! ^ 0x01;
          const r = reading(evmSubject({ ...tx, data: `0x${b.toString('hex')}` }, 42161));
          if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
        }
      });
    }
  });
});

describe.each([
  ['optimism', 'Optimism'],
  ['polygon', 'Polygon'],
  ['bnb', 'BNB Chain'],
  ['avalanche', 'Avalanche'],
  ['ethereum', 'Ethereum'],
] as const)('piece F4, %s: the SDK’s own requests from and to it', (net, name) => {
  type Net = (typeof SODAX_NETWORKS)[number]['id'];
  const NETWORK = SODAX_NETWORKS.find((n) => n.id === net)! as Extract<(typeof SODAX_NETWORKS)[number], { kind: 'evm' }>;
  /** A token's network by its name's prefix ("BNB Chain BNB", "Stellar USDC"). */
  const networkOf = (token: string): Net => SODAX_NETWORKS.find((n) => token.startsWith(`${n.name} `))!.id;
  const fromOf = (c: Captured) => c.name.split(' → ')[0]!;
  const toOf = (c: Captured) => c.name.split(' → ')[1]!;
  const touches = (c: Captured) => networkOf(fromOf(c)) === net || networkOf(toOf(c)) === net;
  const SWAPS = SDK_FIXTURES.f4Swaps.filter(touches);
  const BRIDGES = SDK_FIXTURES.f4Bridges.filter(touches);
  const NO_FEE = SWAPS.filter((c) => c.fee === 'none');
  const FEE = SWAPS.filter((c) => c.fee !== 'none');
  const ALL = [...SWAPS, ...BRIDGES];
  const HUB_WALLET: Record<string, string> = { base: BASE_HUB_WALLET, stellar: STELLAR_HUB_WALLET, arbitrum: ARBITRUM_HUB_WALLET, ...F4_HUB_WALLETS };
  const ownOn = (n: Net) => (n === 'stellar' ? USER : EVM_USER);
  const nameOf = (n: Net) => SODAX_NETWORKS.find((x) => x.id === n)!.name;
  const symbolOf = (token: string) => token.split(' ').at(-1)!;
  const decimalsOf = (token: string) => (networkOf(token) === 'stellar' ? 7 : symbolOf(token) === 'USDC' || symbolOf(token) === 'EURC' ? 6 : 18);
  const signedOnly = (ids: readonly string[]) => REVIEWED_PROGRAMS.map((e) => (ids.includes(e.id) ? signed(e) : e));
  const bridged = SODAX_USDC_VAULT_MEMBERS.some((m) => m.network === net);

  it('the fixtures: built by the SDK at the pinned version, every deposit from this network to its own asset manager on its own chain', () => {
    expect(SDK_FIXTURES.source).toBe('@sodax/sdk 2.4.0, offline (capture-sodax-requests.mjs)');
    expect(NO_FEE.length).toBeGreaterThanOrEqual(10);
    expect(FEE).toHaveLength(4);
    // A bridge both ways with each other vault member (6), or none for BNB Chain.
    expect(BRIDGES).toHaveLength(bridged ? 12 : 0);
    for (const c of ALL.filter((x) => x.chain === net)) {
      expect((c.tx as EvmTx).to, c.name).toBe(NETWORK.assetManager);
      expect(CAPTURED_CHAIN_IDS[net]).toBe(NETWORK.chainId);
    }
  });

  it('unsigned: today’s window for every one; the vault sends ownAddresses only with the reviewed listing, never the demo’s', () => {
    for (const c of ALL) {
      const s = subjectOf(c);
      expect(sodaxReviewedReading(decode(s), s.address, { own: WALLETS, nowMs: NOW }), c.name).toBeNull();
      expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } })), c.name).toEqual(today(s));
      expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW }), c.name).toEqual(WALLETS);
      expect(sodaxOwnAddresses(s, WALLETS, { listing: MAINNET_DEMO, nowMs: NOW }), c.name).toBeNull();
    }
  });

  it('every entry signed: each swap is the card, from the source’s entry, delivered on the destination (“On {network}”)', () => {
    for (const c of NO_FEE) {
      const s = subjectOf(c);
      const from = networkOf(fromOf(c));
      const to = networkOf(toOf(c));
      expect(reading(s), c.name).toMatchObject({ kind: 'card', entry: { id: `sodax-${from}-swap` }, title: 'Swap on Sodax', hubWallet: HUB_WALLET[from], send: { network: from, symbol: symbolOf(fromOf(c)), amount: BigInt(c.amount) }, get: { network: to, symbol: symbolOf(toOf(c)), decimals: decimalsOf(toOf(c)), atLeast: true }, receiver: ownOn(to) });
      const sum = summary(s);
      expect(title(sum), c.name).toBe('Swap on Sodax');
      expect(sum.warnings, c.name).toEqual([]);
      expect(sum.reviewed, c.name).toBe(true);
      expect(sum.movements![1], c.name).toMatchObject({ direction: 'in', bound: 'at_least', unit: symbolOf(toOf(c)), counterparty: ownOn(to), network: nameOf(to) });
    }
  });

  it.runIf(bridged)('every entry signed: each bridge is “Move USDC to {network}”, exactly the deposit arriving', () => {
    for (const c of BRIDGES) {
      const s = subjectOf(c);
      const from = networkOf(fromOf(c));
      const to = networkOf(toOf(c));
      expect(reading(s), c.name).toMatchObject({ kind: 'card', entry: { id: `sodax-${from}-bridge` }, hubWallet: HUB_WALLET[from], receiver: ownOn(to), get: { network: to, symbol: 'USDC', atLeast: false } });
      const sum = summary(s);
      expect(title(sum), c.name).toBe(`Move USDC to ${nameOf(to)}`);
      expect(sum.warnings, c.name).toEqual([]);
      expect(sum.movements!.map((m) => [m.direction, m.amount, m.unit, m.network, m.counterparty]), c.name).toEqual([
        ['out', '1', 'USDC', undefined, c.chain === 'stellar' ? AM_STELLAR : (c.tx as EvmTx).to],
        ['in', '1', 'USDC', nameOf(to), ownOn(to)],
      ]);
    }
  });

  it('a card only with both ends’ entries live, of the same reading', () => {
    const others = signedOnly(REVIEWED_PROGRAMS.filter((e) => e.network !== net).map((e) => e.id));
    const alone = signedOnly(REVIEWED_PROGRAMS.filter((e) => e.network === net).map((e) => e.id));
    for (const c of [...NO_FEE, ...BRIDGES]) {
      const s = subjectOf(c);
      for (const list of [others, alone]) {
        expect(reading(s, WALLETS, list), c.name).toBeNull();
        expect(summary(s, WALLETS, list), c.name).toEqual(today(s));
      }
      const kind = BRIDGES.includes(c) ? 'bridge' : 'swap';
      const ends = [`sodax-${networkOf(fromOf(c))}-${kind}`, `sodax-${networkOf(toOf(c))}-${kind}`];
      expect(reading(s, WALLETS, signedOnly(ends))?.kind, c.name).toBe('card');
      const other = kind === 'swap' ? 'bridge' : 'swap';
      expect(reading(s, WALLETS, signedOnly([`sodax-${networkOf(fromOf(c))}-${other}`, `sodax-${networkOf(toOf(c))}-${other}`, ends[0]!])), c.name).toBeNull();
    }
  });

  it('with a fee: signed without the fee review, today’s red; with it, the card with its fee', () => {
    for (const c of FEE) {
      const s = subjectOf(c);
      expect(reading(s), c.name).toBeNull();
      expect(feeReading(s), c.name).toMatchObject({ kind: 'card', fee: { amount: BigInt(c.feeAmount!), receiver: FIXTURE_FEE_RECEIVER, high: false } });
    }
  });

  it('on any other network the same bytes are never a card', () => {
    const chains = [8453, 42161, 10, 137, 56, 43114, 1, 84532, 987_654_321].filter((x) => x !== NETWORK.chainId);
    for (const c of ALL.filter((x) => x.chain === net)) {
      for (const chainId of chains) {
        const s = subjectOf(c, { chainId });
        const r = reading(s);
        expect(r === null || (r.kind === 'red' && r.line === 'someone_else'), `${c.name} on ${chainId}`).toBe(true);
        expect(summary(s).reviewed, `${c.name} on ${chainId}`).toBeUndefined();
        expect(summary(s).warnings.some((w) => w.level === 'danger'), `${c.name} on ${chainId}`).toBe(true);
      }
    }
    // A Base request on this network to its asset manager: Base's hub wallet isn't the user's here (W8), or the token isn't this network's.
    const base = subjectOf(swapFixture('Base ETH → Stellar XLM'), { chainId: NETWORK.chainId, to: NETWORK.assetManager as Hex });
    const r = reading(base);
    expect(r === null || (r.kind === 'red' && r.line === 'someone_else')).toBe(true);
  });

  describe('one-byte mutation of a swap and a bridge: every change reads as the same card, red, or today’s reading', () => {
    type Card = Extract<NonNullable<ReturnType<typeof reading>>, { kind: 'card' }>;
    const steady = (r: Card, good: Card) => r.entry.id === good.entry.id && r.receiver === good.receiver && r.program === good.program && r.send.amount === good.send.amount && r.send.symbol === good.send.symbol && r.get.symbol === good.get.symbol && r.get.network === good.get.network && r.hubWallet === good.hubWallet && (good.get.atLeast || r.get.amount === good.get.amount);
    const SPAN = 128;
    const cases = [NO_FEE.find((c) => c.chain === net && toOf(c) === 'Stellar XLM')!, ...(bridged ? [BRIDGES.find((c) => c.chain === net && toOf(c) === 'Base USDC')!] : [])];
    for (const c of cases) {
      const tx = c.tx as EvmTx;
      const bytes = Buffer.from(tx.data.slice(2), 'hex');
      const spans = Array.from({ length: Math.ceil(bytes.length / SPAN) }, (_, k) => [k * SPAN, Math.min(bytes.length, (k + 1) * SPAN)] as const);
      it.each(spans)(`${c.name}’s calldata, bytes %i to %i`, (from, to) => {
        const good = reading(subjectOf(c)) as Card;
        expect(good.kind).toBe('card');
        for (let i = from; i < to; i++) {
          const b = Buffer.from(bytes);
          b[i] = b[i]! ^ 0x01;
          const r = reading(evmSubject({ ...tx, data: `0x${b.toString('hex')}` }, NETWORK.chainId));
          if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
        }
      });
    }
  });
});

// Piece B2 of the Sonic swaps plan: a payout on Sonic itself is read only for a listing with a `hub` member, which the
// partner cards' listing doesn't have. So the SDK's own payouts on Sonic read as before here: not read by the reviewed
// listing ("a swap to a chain the demo doesn't list"), red W7 with every entry signed, today's window unsigned.
describe('the SDK’s own payouts on Sonic itself (piece B2), through the partner cards', () => {
  const PAYOUTS = [...SONIC_PAYOUTS.evm, ...SONIC_PAYOUTS.stellar] as unknown as readonly Captured[];

  it.each(PAYOUTS.map((c) => [`${c.name} (${c.fee})`, c] as const))('%s: not read, red W7 when signed, today’s window when not', (_n, c) => {
    const s = subjectOf(c);
    for (const fees of [undefined, 'read'] as const) {
      expect(readSodaxDeposit(decode(s), s.address, { listing: REVIEWED_SODAX_LISTING, receivers: { wallets: WALLETS }, nowMs: NOW, ...(fees ? { fees } : {}) })).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
    }
    expect(reading(s)).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    expect(reading(s, null)).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    expect(summary(s).warnings[0]).toMatchObject({ level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT] });
    expect(sodaxReviewedReading(decode(s), s.address, { own: WALLETS, nowMs: NOW })).toBeNull();
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW })).toBeNull();
  });
});

describe('the card’s title', () => {
  it('names the bridged token and where it arrives: USDC by default, USDT as approved; a swap is "Swap on Sodax"', () => {
    expect(cardTitle('bridge', { name: 'Base' })).toBe('Move USDC to Base');
    expect(cardTitle('bridge', { name: 'Sonic' }, 'USDT')).toBe('Move USDT to Sonic');
    expect(cardTitle('bridge', { name: 'Arbitrum' }, 'USDT')).toBe('Move USDT to Arbitrum');
    expect(cardTitle('swap', { name: 'Base' }, 'USDT')).toBe('Swap on Sodax');
  });
});
