// The core half of the vault's Solana Sodax deposit (piece M6g of the Solana and Sui mainnet plan, section 2.9):
// - both ends of a route reviewed (sodax-entry.ts liveSolanaRoute): the demo and the signer require the source entry
//   and the payout network's own entry of the same reading, as the window's reviewed card does;
// - the window message: `hana:approve-request`'s `sodaxData` only on a Solana transaction beside the wide
//   `ownAddresses`, whose `solana` is the request's address; the port's one hex form;
// - sodaxOwnAddresses: a Solana deposit with its details gets the wide form with the session's Solana address, never
//   without the details, with other details, or for another address.
// Offline only: the review predicate gets test records, and the signing primitive throws if reached.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { MAINNET_DEMO, assessMainnetDemo, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import { SODAX_DATA_MAX_BYTES, isOwnAddresses, parseWindowMessage } from '../src/protocol.ts';
import * as reviews from '../src/reviewed-programs.ts';
import { SOLANA_REFUSALS } from '../src/solana/codec.ts';
import { signSolanaTransfer } from '../src/solana/sign.ts';
import { liveSolanaDeposit, liveSolanaRoute } from '../src/solana/sodax-entry.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { sodaxOwnAddresses } from '../src/sodax-own-addresses.ts';
import { BUILT_DEPOSITS, NOW_MS, SOLANA_WALLETS, SOL_SWAP, USDC_BRIDGE, USDC_SWAP, encodeMessage, remade } from './solana-sodax-fixtures.ts';
import { type Hex, encodeAbiParameters, encodeFunctionData, parseAbiParameters } from 'viem';
import { SODAX } from '../src/sodax-deposit.ts';
import { SODAX_USDC_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI } from './sodax-subjects.ts';
import { USER_ADDRESS, USER_SEED } from './solana-fixtures.ts';

vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const original = await importOriginal<typeof import('@noble/curves/ed25519')>();
  return { ...original, ed25519: { ...original.ed25519, sign: () => { throw new Error('reached signing primitive'); } } };
});

const date = '2026-12-18';
const sha = 'ab'.repeat(32);
const real = reviews.liveReviewedCalls;
/** Forces exactly `ids` live (signed, and waiting on nothing unless `waiting`), through the one live lookup. */
function live(ids: readonly string[], waiting = false): void {
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: waiting ? e.waitsOn : [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}
afterEach(() => vi.restoreAllMocks());

const receivers = { wallets: SOLANA_WALLETS };
const sodax = (data: Uint8Array) => ({ listing: MAINNET_DEMO, receivers, nowMs: NOW_MS, data });
const subject = (bytes: Uint8Array, address = USER_ADDRESS): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address, context: { solanaNetwork: 'mainnet' }, bytes });
const assess = (d: { bytes: Uint8Array; data: Uint8Array }) => assessMainnetDemo(subject(d.bytes), NOW_MS, fixedMainnetDemoPrices(), receivers, undefined, d.data);
const sign = (d: { bytes: Uint8Array; data: Uint8Array }) => () => signSolanaTransfer(USER_SEED, d.bytes, 'mainnet', { sodax: sodax(d.data) });

describe('both ends of the route (liveSolanaRoute): the demo and the signer', () => {
  // liveSolanaRoute takes the first row for the source and for the destination: that is only safe while no two rows
  // share a partner, network and reading (two listings for one network would make the first one win).
  it('the rows it reads are unique: one per partner, network and reading, and one per id', () => {
    const keys = reviews.REVIEWED_PROGRAMS.map((e) => `${e.partner} ${e.network} ${e.reading}`);
    expect(new Set(keys).size).toBe(keys.length);
    const ids = reviews.REVIEWED_PROGRAMS.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Both lists the entries are built from, the payout switch on and off.
    for (const solanaPayouts of [true, false]) {
      const list = reviews.sodaxEntries({ solanaPayouts }).map((e) => `${e.partner} ${e.network} ${e.reading}`);
      expect(new Set(list).size, String(solanaPayouts)).toBe(list.length);
    }
  });

  it('unsigned at merge: no route is live, whatever its destination', () => {
    for (const reading of ['swap', 'bridge'] as const) for (const to of ['Base', 'Arbitrum', 'Stellar', 'Sui', 'Solana']) expect(liveSolanaRoute(reading, to), `${reading} ${to}`).toBe(false);
  });

  it('the source entry alone is not enough: the demo and the signer refuse, the Base end missing', () => {
    live(['sodax-solana-swap', 'sodax-solana-bridge']);
    expect(liveSolanaDeposit('swap')).toBe(true);
    expect(liveSolanaRoute('swap', 'Base')).toBe(false);
    for (const d of BUILT_DEPOSITS) {
      expect(assess(d), d.name).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', detail: 'no live review for this Solana deposit' });
      expect(sign(d), d.name).toThrow(SOLANA_REFUSALS.solana_other_program);
    }
  });

  it('the destination entry alone is not enough', () => {
    live(['sodax-base-swap', 'sodax-base-bridge']);
    for (const d of BUILT_DEPOSITS) {
      expect(assess(d).ok, d.name).toBe(false);
      expect(sign(d), d.name).toThrow(SOLANA_REFUSALS.solana_other_program);
    }
  });

  it('both ends of the same reading: valued, and the signer reaches the key; the other reading’s end is not enough', () => {
    live(['sodax-solana-swap', 'sodax-base-swap']);
    expect(assess(SOL_SWAP).ok).toBe(true);
    expect(sign(SOL_SWAP)).toThrow('reached signing primitive');
    expect(assess(USDC_SWAP).ok).toBe(true);
    // The bridge's source is not live, and a swap's Base end doesn't cover a bridge.
    expect(assess(USDC_BRIDGE).ok).toBe(false);
    expect(sign(USDC_BRIDGE)).toThrow(SOLANA_REFUSALS.solana_other_program);
    live(['sodax-solana-bridge', 'sodax-base-swap']);
    expect(assess(USDC_BRIDGE).ok).toBe(false);
    expect(sign(USDC_BRIDGE)).toThrow(SOLANA_REFUSALS.solana_other_program);
    live(['sodax-solana-bridge', 'sodax-base-bridge']);
    expect(assess(USDC_BRIDGE).ok).toBe(true);
    expect(sign(USDC_BRIDGE)).toThrow('reached signing primitive');
  });

  it('a destination end still waiting (a signed swap waiting on S1) is not live', () => {
    live(['sodax-solana-swap']);
    live(['sodax-solana-swap', 'sodax-base-swap'], true);
    expect(liveSolanaRoute('swap', 'Base')).toBe(false);
    expect(sign(SOL_SWAP)).toThrow(SOLANA_REFUSALS.solana_other_program);
  });

  it('only a network Sodax lists, never the source’s own: an unknown name and Solana itself are never covered', () => {
    live(reviews.REVIEWED_PROGRAMS.map((e) => e.id));
    expect(liveSolanaRoute('swap', 'Base')).toBe(true);
    expect(liveSolanaRoute('bridge', 'Arbitrum')).toBe(true);
    expect(liveSolanaRoute('swap', 'Solana')).toBe(false);
    expect(liveSolanaRoute('bridge', 'Solana')).toBe(false);
    // BNB Chain has a swap entry but no bridge entry: a bridge there has no destination end at all.
    expect(liveSolanaRoute('swap', 'BNB Chain')).toBe(true);
    expect(liveSolanaRoute('bridge', 'BNB Chain')).toBe(false);
    expect(liveSolanaRoute('swap', 'Sonic')).toBe(false);
    expect(liveSolanaRoute('swap', 'base')).toBe(false);
    expect(liveSolanaRoute('swap', '')).toBe(false);
  });
});

describe('hana:approve-request’s `sodaxData` (the window message)', () => {
  const own = { evm: SOLANA_WALLETS.evm, stellar: SOLANA_WALLETS.stellar, solana: USER_ADDRESS };
  const msg = (extra: Record<string, unknown>, kind = 'solana_tx', chain = 'solana', address = USER_ADDRESS) => ({
    v: 1,
    t: 'hana:approve-request',
    id: 'ab'.repeat(16),
    appName: 'App',
    parentOrigin: 'https://app.example',
    kind,
    chain,
    address,
    bytes: SOL_SWAP.bytes,
    context: { solanaNetwork: 'mainnet' },
    position: 1,
    queued: 1,
    ...extra,
  });
  const hex = `0x${Buffer.from(SOL_SWAP.data).toString('hex')}`;
  const parse = (m: unknown) => parseWindowMessage(m, ['hana:approve-request']);

  it('is taken only on a Solana transaction, beside the wide ownAddresses naming the request’s own Solana address', () => {
    expect(parse(msg({ ownAddresses: own, sodaxData: hex }))).not.toBeNull();
    expect(parse(msg({ ownAddresses: own, sodaxData: '0x' })), 'empty details are present').not.toBeNull();
    expect(parse(msg({ ownAddresses: own })), 'the wide form alone').not.toBeNull();
    expect(parse(msg({ sodaxData: hex })), 'no ownAddresses').toBeNull();
    expect(parse(msg({ ownAddresses: { ...own, solana: 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2' }, sodaxData: hex })), 'another Solana address').toBeNull();
    const { solana: _s, ...narrow } = own;
    expect(parse(msg({ ownAddresses: narrow, sodaxData: hex })), 'no Solana address').toBeNull();
    expect(parse(msg({ ownAddresses: { ...own, sui: `0x${'1'.repeat(64)}` }, sodaxData: hex }, 'sui_tx', 'sui', `0x${'1'.repeat(64)}`)), 'a Sui transaction').toBeNull();
    expect(parse(msg({ ownAddresses: own, sodaxData: hex }, 'evm_tx', 'evm', own.evm)), 'an EVM transaction').toBeNull();
  });

  it('only in the port’s one hex form, at most 8 KiB', () => {
    const at = (h: unknown) => parse(msg({ ownAddresses: own, sodaxData: h }));
    expect(at(`0x${'ab'.repeat(SODAX_DATA_MAX_BYTES)}`)).not.toBeNull();
    for (const bad of [hex.toUpperCase().replace('0X', '0x'), `0x${'ab'.repeat(SODAX_DATA_MAX_BYTES + 1)}`, '0xabc', 'ab', '0x0g', '', 7, null, Array.from(SOL_SWAP.data), SOL_SWAP.data]) {
      expect(at(bad), String(bad).slice(0, 20)).toBeNull();
    }
  });

  it('isOwnAddresses: a Solana transaction only with `solana` equal to its address', () => {
    expect(isOwnAddresses(own, 'solana_tx', 'solana', USER_ADDRESS)).toBe(true);
    expect(isOwnAddresses(own, 'solana_tx', 'solana', 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2')).toBe(false);
    const { solana: _s, ...narrow } = own;
    expect(isOwnAddresses(narrow, 'solana_tx', 'solana', USER_ADDRESS)).toBe(false);
    expect(isOwnAddresses(own, 'solana_tx', 'sui', USER_ADDRESS)).toBe(false);
    expect(isOwnAddresses(own, 'solana_msg', 'solana', USER_ADDRESS)).toBe(false);
  });
});

describe('sodaxOwnAddresses for a Solana deposit', () => {
  const opts = (data?: Uint8Array) => ({ listing: REVIEWED_SODAX_LISTING, nowMs: NOW_MS, ...(data !== undefined ? { solanaSodaxData: data } : {}) });

  it('the wide form with the session’s Solana address, only with the deposit’s own details', () => {
    for (const d of BUILT_DEPOSITS) {
      expect(sodaxOwnAddresses(subject(d.bytes), SOLANA_WALLETS, opts(d.data)), d.name).toEqual({ evm: SOLANA_WALLETS.evm, stellar: SOLANA_WALLETS.stellar, solana: USER_ADDRESS });
      expect(sodaxOwnAddresses(subject(d.bytes), SOLANA_WALLETS, opts()), `${d.name}: no details`).toBeNull();
    }
    expect(sodaxOwnAddresses(subject(SOL_SWAP.bytes), SOLANA_WALLETS, opts(USDC_SWAP.data)), 'another deposit’s details').toBeNull();
    expect(sodaxOwnAddresses(subject(SOL_SWAP.bytes), SOLANA_WALLETS, opts(SOL_SWAP.data.subarray(1))), 'one byte short').toBeNull();
  });

  it('never for another address, nor for wallets without the Solana one', () => {
    expect(sodaxOwnAddresses(subject(SOL_SWAP.bytes, 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2'), SOLANA_WALLETS, opts(SOL_SWAP.data))).toBeNull();
    const { solana: _s, ...narrow } = SOLANA_WALLETS;
    expect(sodaxOwnAddresses(subject(SOL_SWAP.bytes), narrow, opts(SOL_SWAP.data))).toBeNull();
  });
});

// The SDK-built Solana USDC → Sui USDC bridge (M6g's fix round found it refused with every entry forced live): the
// bridge pays out on Sui only to a session that has a Sui address (the reader's payout rule, as for every network that
// isn't EVM or Stellar), so a session without one reads its withdrawal as one to no listed network and refuses it. With
// the session's own Sui address and both ends live, it reads, is valued and reaches the key.
describe('a bridge from Solana to Sui', () => {
  const hub = (network: string): Hex => SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset as Hex;
  const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
  const amount = 1_000_000n;
  const v = SODAX.bridge.vault as Hex;
  const details = encodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'), [
    [
      [hub('solana'), 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [v, amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [hub('solana'), amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [hub('sui'), amount * 10n ** 12n] })],
      [SODAX.bridge.hubAssetManager as Hex, 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [hub('sui'), SUI_USER, amount, '0x'] })],
    ],
  ]);
  const message = remade('usdc', { amount, details });
  const d = { bytes: encodeMessage(message), data: Uint8Array.from(Buffer.from(details.slice(2), 'hex')) };
  const withSui = { wallets: { ...SOLANA_WALLETS, sui: SUI_USER } };
  const assessFor = (r: typeof receivers) => assessMainnetDemo(subject(d.bytes), NOW_MS, fixedMainnetDemoPrices(), r, undefined, d.data);

  it('the session’s own Sui address, both ends live: read as the bridge, valued, and the signer reaches the key', () => {
    live(['sodax-solana-bridge', 'sodax-sui-bridge']);
    const a = assessFor(withSui);
    expect(a).toMatchObject({ ok: true, bridge: { symbol: 'USDC', amount: '1', fromChain: 'Solana', toChain: 'Sui', recipient: SUI_USER } });
    expect(() => signSolanaTransfer(USER_SEED, d.bytes, 'mainnet', { sodax: { listing: MAINNET_DEMO, receivers: withSui, nowMs: NOW_MS, data: d.data } })).toThrow('reached signing primitive');
  });

  it('a session without a Sui address: refused (no listed network to withdraw to), never signed', () => {
    live(['sodax-solana-bridge', 'sodax-sui-bridge']);
    const a = assessFor(receivers);
    expect(a).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
    expect(a.ok ? '' : a.message).toContain('a bridge withdrawal that differs from the deposit');
    expect(sign(d)).toThrow(SOLANA_REFUSALS.solana_other_program);
  });

  it('another user’s Sui address: refused, never signed', () => {
    live(['sodax-solana-bridge', 'sodax-sui-bridge']);
    const other = { wallets: { ...SOLANA_WALLETS, sui: `0x${'20'.repeat(32)}` } };
    expect(assessFor(other).ok).toBe(false);
  });

  it('the Sui end unsigned: refused even with the Sui address', () => {
    live(['sodax-solana-bridge']);
    expect(assessFor(withSui)).toMatchObject({ ok: false, detail: 'no live review for this Solana deposit' });
  });
});
