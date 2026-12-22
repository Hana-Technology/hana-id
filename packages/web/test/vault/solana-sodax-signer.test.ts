// The vault's signing rule and signer for a Sodax deposit from Solana (piece M6g), called directly:
// - solanaSodaxRules: the option only in the staff demo's build with every switch, for a Solana mainnet request;
// - approvalSubject: with the option, the session's own deposit read whole with the request's details; the demo's
//   refusals in its own words; without it, as before;
// - signRequest: the guard replaced, not removed. Details, or the option, reach the key only for a mainnet request with
//   the option built from the session's own wallets (never `'shown'`), and only after the demo's whole assessment on
//   these same bytes and details says ok (the signer itself has no cap). Every refusal comes before the key is derived.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PortRequest, type SignMethod, base64Encode, chainAddress, extractPrk, parsePortRequest, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import * as derivation from '@hana-id/core/derivation';
import { MAINNET_DEMO, fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import { NOW_MS, changed, encodeMessage, solSwapFor, usdcBridgeFor, withPrice } from '../../../core/test/solana-sodax-fixtures.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { type SignRequest, type SolanaSodaxBuild, type SubjectRules, approvalSubject, requestSodaxData, signRequest, solanaSodaxDeposit, solanaSodaxOptions, solanaSodaxRules } from '../../src/vault/signing.ts';

vi.mock('@hana-id/core/derivation', async (importOriginal) => {
  const original = await importOriginal<typeof import('@hana-id/core/derivation')>();
  return { ...original, withChainKey: vi.fn(original.withChainKey) };
});
afterEach(() => vi.restoreAllMocks());

function live(ids: readonly string[] = ['sodax-solana-swap', 'sodax-base-swap']): void {
  const date = '2026-12-18';
  const sha = 'ab'.repeat(32);
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  const real = reviews.liveReviewedCalls;
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}

const prk = () => extractPrk(Uint8Array.from([...sha256(utf8('m6g-1')), ...sha256(utf8('m6g-2')).slice(0, 16)]));
const SOLANA = chainAddress(prk(), 'solana');
const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const ADDRESSES = { stellar: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', evm: EVM, near: chainAddress(prk(), 'near'), solana: SOLANA };
const WALLETS = { evm: EVM, stellar: ADDRESSES.stellar, solana: SOLANA };
const MAINNET_HASH = sha256(utf8('a mainnet blockhash'));
const PRICES = fixedMainnetDemoPrices();
const RULES: SubjectRules = { rawSign: 'off', testApp: true, solanaTokenSends: true, solanaMainnet: true, mainnetDemo: { nowMs: NOW_MS, prices: PRICES }, sodaxSolana: { nowMs: NOW_MS } };
const BUILD: SolanaSodaxBuild = { demoBuild: true, solana: true, solanaMainnetView: true, solanaMainnetRule: true, solanaMainnetPreview: true };
const SIGNING = { receivers: { wallets: WALLETS }, nowMs: NOW_MS, prices: PRICES };

const hex = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString('hex')}`;
function deposit(o: { evm?: string; price?: bigint } = {}): { bytes: Uint8Array; data: Uint8Array } {
  const d = solSwapFor(SOLANA, o.evm ?? EVM);
  let m = changed(d.message, (t) => (t.recentBlockhash = MAINNET_HASH));
  if (o.price !== undefined) m = withPrice(m, o.price);
  return { bytes: encodeMessage(m), data: d.data };
}
const wire = (msg: Uint8Array): string => base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...msg]));
const req = (bytes: Uint8Array, sodaxData?: string, network: 'mainnet' | 'devnet' = 'mainnet'): SignRequest => {
  const r = parsePortRequest({ v: 1, id: 'r1', method: 'solana_signTransaction' satisfies SignMethod, params: { network, transaction: wire(bytes), ...(sodaxData !== undefined ? { sodaxData } : {}) } });
  if (!r) throw new Error('the port refused the request');
  return r as Extract<PortRequest, { method: SignMethod }>;
};
const refusal = (f: () => unknown): unknown => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof VaultError ? { code: e.code, message: e.message, reason: (e.data as { reason?: string } | undefined)?.reason } : `other: ${(e as Error).message}`;
  }
};
const derived = () => vi.mocked(derivation.withChainKey);

describe('solanaSodaxRules', () => {
  const request = req(deposit().bytes);
  it('the option only with every switch, a Solana mainnet request and the time', () => {
    expect(solanaSodaxRules(BUILD, request, NOW_MS)).toEqual({ sodaxSolana: { nowMs: NOW_MS } });
    for (const k of Object.keys(BUILD) as (keyof SolanaSodaxBuild)[]) expect(solanaSodaxRules({ ...BUILD, [k]: false }, request, NOW_MS), k).toEqual({});
    // Exactly true: a truthy non-boolean never stands for a switch.
    expect(solanaSodaxRules({ ...BUILD, demoBuild: 1 as never }, request, NOW_MS)).toEqual({});
    expect(solanaSodaxRules(BUILD, request, null)).toEqual({});
    expect(solanaSodaxRules(BUILD, req(deposit().bytes, undefined, 'devnet'), NOW_MS)).toEqual({});
    const sui = parsePortRequest({ v: 1, id: 'r2', method: 'sui_signTransaction', params: { network: 'mainnet', transaction: base64Encode(new Uint8Array(8)) } }) as SignRequest;
    expect(solanaSodaxRules(BUILD, sui, NOW_MS)).toEqual({});
  });

  it('solanaSodaxOptions: the session’s own wallets and the demo’s listing, never without the demo’s Solana rule', () => {
    const data = deposit().data;
    expect(solanaSodaxOptions(RULES, ADDRESSES, data)).toEqual({ listing: MAINNET_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW_MS, data });
    expect(solanaSodaxOptions({ ...RULES, sodaxSolana: undefined }, ADDRESSES, data)).toBeUndefined();
    expect(solanaSodaxOptions({ ...RULES, solanaMainnet: undefined }, ADDRESSES, data)).toBeUndefined();
    expect(solanaSodaxOptions({ ...RULES, mainnetDemo: null }, ADDRESSES, data)).toBeUndefined();
    const { solana: _s, ...noSolana } = ADDRESSES;
    expect(solanaSodaxOptions(RULES, noSolana, data)).toBeUndefined();
  });

  it('requestSodaxData: the port’s hex, once; `0x` is present (empty), absence is undefined', () => {
    expect(requestSodaxData(req(deposit().bytes, '0x'))).toEqual(new Uint8Array(0));
    expect(requestSodaxData(req(deposit().bytes))).toBeUndefined();
    expect(requestSodaxData(req(deposit().bytes, '0x0102'))).toEqual(Uint8Array.from([1, 2]));
  });
});

describe('approvalSubject with the option', () => {
  it('unsigned entries: refused by the demo before any popup; forced live: the subject is the bytes, and it reads as a deposit', () => {
    const d = deposit();
    expect(refusal(() => approvalSubject(req(d.bytes, hex(d.data)), ADDRESSES, RULES))).toMatchObject({ code: 4100, reason: 'mainnet_demo_unknown_call' });
    live();
    const subject = approvalSubject(req(d.bytes, hex(d.data)), ADDRESSES, RULES);
    expect(subject.bytes).toEqual(d.bytes);
    expect(solanaSodaxDeposit(req(d.bytes, hex(d.data)), subject, RULES, ADDRESSES)).toMatchObject({ receivers: { wallets: WALLETS } });
    expect(solanaSodaxDeposit(req(d.bytes, hex(d.data)), subject, { ...RULES, sodaxSolana: undefined }, ADDRESSES)).toBeNull();
    expect(solanaSodaxDeposit(req(d.bytes, hex(d.data)), { ...subject, address: 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2' }, RULES, ADDRESSES)).toBeNull();
  });

  it('the early check (the demo decision deferred to sign()) lets the deposit on, and refuses it without its details', () => {
    live();
    const d = deposit();
    const early: SubjectRules = { rawSign: 'off', testApp: false, solanaMainnet: true, mainnetDeferred: true, sodaxSolana: { nowMs: NOW_MS } };
    expect(approvalSubject(req(d.bytes, hex(d.data)), ADDRESSES, early).bytes).toEqual(d.bytes);
    expect(refusal(() => approvalSubject(req(d.bytes), ADDRESSES, early))).toMatchObject({ code: 4100, reason: 'solana_sodax_needs_data' });
    expect(refusal(() => approvalSubject(req(deposit({ evm: '0x00000000000000000000000000000000000000aa' }).bytes, hex(deposit({ evm: '0x00000000000000000000000000000000000000aa' }).data)), ADDRESSES, early))).toMatchObject({ code: 4100, reason: 'mainnet_demo_wrong_destination' });
  });
});

describe('signRequest (the guard replaced, not removed)', () => {
  it('the exact, capped, own-wallet deposit with the option: signed, by the session’s key', () => {
    live();
    const d = deposit();
    const request = req(d.bytes, hex(d.data));
    const subject = approvalSubject(request, ADDRESSES, RULES);
    const r = signRequest(prk(), request, subject, undefined, null, SIGNING) as { signature: string };
    expect(ed25519.verify(base58.decode(r.signature), d.bytes, parseSolanaAddress(SOLANA))).toBe(true);
  });

  it('C1: a bridge (it has no deadline) whose prices expired by the time of signing: refused as stale, nothing derived', () => {
    live(['sodax-solana-bridge', 'sodax-base-bridge']);
    const b = usdcBridgeFor(SOLANA, EVM);
    const request = req(encodeMessage(changed(b.message, (t) => (t.recentBlockhash = MAINNET_HASH))), hex(b.data));
    const subject = approvalSubject(request, ADDRESSES, RULES);
    derived().mockClear();
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, { ...SIGNING, nowMs: Date.UTC(2027, 1, 1) }))).toMatchObject({ code: 4100, reason: 'mainnet_demo_prices_stale' });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('C1: the demo’s assessment runs before the key on the same bytes and details; any refusal derives nothing', () => {
    live();
    const d = deposit();
    const request = req(d.bytes, hex(d.data));
    const subject = approvalSubject(request, ADDRESSES, RULES);
    derived().mockClear();
    // By the signing clock (a later one) the swap's deadline has passed, and the prices have expired: refused, by the
    // deadline (the reader's check comes before the prices), nothing derived.
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, { ...SIGNING, nowMs: Date.UTC(2027, 1, 1) }))).toMatchObject({ code: 4100, reason: 'mainnet_demo_unknown_call', message: expect.stringContaining('a swap with no deadline, a past one, or one more than an hour away') });
    expect(derived()).not.toHaveBeenCalled();
    // Entries no longer live at signing: refused by the demo before the signer's own check.
    vi.restoreAllMocks();
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, SIGNING))).toMatchObject({ code: 4100, reason: 'mainnet_demo_unknown_call' });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('C1: a deposit over the cap (the priority fee alone) never reaches the key, whatever approved it', () => {
    live();
    const d = deposit({ price: 100_000_000n });
    const request = req(d.bytes, hex(d.data));
    // A subject made without the demo's block (as if approved some other way): the signer's own assessment refuses.
    const subject = { kind: 'solana_tx', chain: 'solana', address: SOLANA, context: { solanaNetwork: 'mainnet' }, bytes: d.bytes } as const;
    derived().mockClear();
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, SIGNING))).toMatchObject({ code: 4100, reason: 'mainnet_demo_over_cap' });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('C2: display-only receivers never sign; neither do another session’s wallets', () => {
    live();
    const d = deposit();
    const request = req(d.bytes, hex(d.data));
    const subject = approvalSubject(request, ADDRESSES, RULES);
    derived().mockClear();
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, { ...SIGNING, receivers: 'shown' as never }))).toMatchObject({ reason: 'invalid_request' });
    expect(refusal(() => signRequest(prk(), request, subject, undefined, null, { ...SIGNING, receivers: { wallets: { ...WALLETS, evm: '0x00000000000000000000000000000000000000aa' } } }))).toMatchObject({ code: 4100, reason: 'mainnet_demo_wrong_destination' });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('details changed after approval (the bytes the same): refused before the key; details dropped: refused too', () => {
    live();
    const d = deposit();
    const subject = approvalSubject(req(d.bytes, hex(d.data)), ADDRESSES, RULES);
    const other = deposit({ evm: '0x00000000000000000000000000000000000000aa' }).data;
    derived().mockClear();
    expect(refusal(() => signRequest(prk(), req(d.bytes, hex(other)), subject, undefined, null, SIGNING))).toMatchObject({ code: 4100 });
    expect(refusal(() => signRequest(prk(), req(d.bytes), subject, undefined, null, SIGNING))).toMatchObject({ code: 4100, reason: 'mainnet_demo_unknown_call' });
    expect(refusal(() => signRequest(prk(), req(d.bytes, '0x'), subject, undefined, null, SIGNING))).toMatchObject({ code: 4100 });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('details without the option, or the option on a devnet subject: refused before the key (the old guard’s case)', () => {
    live();
    const d = deposit();
    const request = req(d.bytes, hex(d.data));
    const subject = approvalSubject(request, ADDRESSES, RULES);
    derived().mockClear();
    for (const solanaSodax of [undefined, null]) expect(refusal(() => signRequest(prk(), request, subject, undefined, null, solanaSodax))).toMatchObject({ reason: 'invalid_request' });
    // Empty details (`0x`) are details: present, never read as absent.
    expect(refusal(() => signRequest(prk(), req(d.bytes, '0x'), subject))).toMatchObject({ reason: 'invalid_request' });
    const devnet = { ...subject, context: { solanaNetwork: 'devnet' as const } };
    expect(refusal(() => signRequest(prk(), req(d.bytes, hex(d.data), 'devnet'), devnet, undefined, null, SIGNING))).toMatchObject({ reason: 'invalid_request' });
    expect(derived()).not.toHaveBeenCalled();
  });

  it('without the option a deposit is refused by the signer itself, even with entries live (the option is the only way in)', () => {
    live();
    const d = deposit();
    const request = req(d.bytes);
    const subject = { kind: 'solana_tx', chain: 'solana', address: SOLANA, context: { solanaNetwork: 'mainnet' }, bytes: d.bytes } as const;
    expect(refusal(() => signRequest(prk(), request, subject))).toMatchObject({ reason: 'invalid_request' });
  });
});

describe('empty details on a plain send (presence is `!== undefined`)', () => {
  it('a plain mainnet send with `0x` details is refused by the signer before the key, with or without the option', () => {
    const from = parseSolanaAddress(SOLANA);
    const lamports = new Uint8Array(8);
    new DataView(lamports.buffer).setBigUint64(0, 10_000_000n, true);
    const msg = Uint8Array.from([1, 0, 1, 3, ...from, ...sha256(utf8('to')), ...new Uint8Array(32), ...MAINNET_HASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...lamports]);
    const subject = approvalSubject(req(msg), ADDRESSES, RULES);
    derived().mockClear();
    expect(refusal(() => signRequest(prk(), req(msg, '0x'), subject))).toMatchObject({ reason: 'invalid_request' });
    expect(derived()).not.toHaveBeenCalled();
    // The same send without details is signed (the option changes nothing for it).
    expect(refusal(() => signRequest(prk(), req(msg), subject))).toBe('no error');
  });
});
