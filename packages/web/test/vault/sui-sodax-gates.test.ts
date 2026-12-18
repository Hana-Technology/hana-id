// M5f's three gates on the Sodax option, one by one (PR 581's review, Low 4):
// - suiSodaxRules (the build): only a Sui mainnet transaction, in a demo build with `sui`, Sui mainnet's view and the
//   Sui mainnet rule, and only with a time (the staff switch confirmed, or the decision deferred to sign());
// - suiSodaxOptions (the request's rules): only with `sodaxSui`, under the demo's Sui mainnet rule (the build's rule
//   and a test app under the fresh switch, or the early check's deferral), for a session with a Sui address; its
//   receivers are always the session's own wallets;
// - signRequest: the option reaches the signer only for a subject approved on mainnet.
import { approvalContent, base64Encode } from '@hana-id/core';
import { fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BUILT from '../../../core/test/fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { type SubjectRules, signRequest, suiSodaxOptions, suiSodaxRules } from '../../src/vault/signing.ts';

const signSuiTransfer = vi.hoisted(() => vi.fn(() => ({ bytes: '', signature: '', digest: '' })));
vi.mock('@hana-id/core', async (importOriginal) => ({ ...(await importOriginal<typeof import('@hana-id/core')>()), signSuiTransfer }));


afterEach(() => signSuiTransfer.mockClear());

const NOW = Date.UTC(2026, 11, 18);
const ADDRESSES = { evm: BUILT.evmUser, stellar: BUILT.stellarUser, sui: BUILT.user };
const tx = BUILT.transactions.find((t) => t.name === 'Sui USDC → Base USDC (split)')!.transactionData;
const request = (network: 'mainnet' | 'testnet' = 'mainnet') => ({ method: 'sui_signTransaction', params: { network, transaction: tx } }) as never;
/** Everything on: a test app under the fresh switch, the build's Sui mainnet rule, the Sodax rule. */
const ON: SubjectRules = { rawSign: 'off', testApp: true, mainnetDemo: { nowMs: NOW, prices: fixedMainnetDemoPrices() }, suiMainnet: true, sodaxSui: { nowMs: NOW } };
const BUILD = { demoBuild: true, sui: true, suiMainnetView: true, suiMainnetRule: true } as const;

describe('suiSodaxOptions', () => {
  it('everything on: the demo listing, the session’s own wallets (never `shown`), the rules’ time', () => {
    const o = suiSodaxOptions(ON, ADDRESSES)!;
    expect(o.receivers).toEqual({ wallets: ADDRESSES });
    expect(o.nowMs).toBe(NOW);
    expect(o.chainIdentifier).toBe('4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S');
  });
  it.each<[string, object]>([
    ['without `sodaxSui`', { sodaxSui: undefined }],
    ['without the build’s Sui mainnet rule', { suiMainnet: undefined }],
    ['not a test app (and no deferral)', { testApp: false }],
    ['a test app with the staff switch off (mainnetDemo null)', { mainnetDemo: null }],
    ['a test app with no demo read (mainnetDemo absent)', { mainnetDemo: undefined }],
  ])('H %s: undefined', (_name, over) => {
    expect(suiSodaxOptions({ ...ON, ...over } as SubjectRules, ADDRESSES)).toBeUndefined();
  });
  it('the early check’s deferral counts as the demo half (sign() runs it again in full)', () => {
    expect(suiSodaxOptions({ ...ON, testApp: false, mainnetDemo: undefined, mainnetDeferred: true }, ADDRESSES)).toBeDefined();
    expect(suiSodaxOptions({ ...ON, testApp: false, mainnetDemo: undefined, mainnetDeferred: true, suiMainnet: undefined }, ADDRESSES)).toBeUndefined();
  });
  it('H a session without a Sui address, or with one not canonical: undefined', () => {
    const { sui: _s, ...noSui } = ADDRESSES;
    expect(suiSodaxOptions(ON, noSui)).toBeUndefined();
    expect(suiSodaxOptions(ON, { ...ADDRESSES, sui: BUILT.user.toUpperCase() })).toBeUndefined();
  });
});

describe('suiSodaxRules', () => {
  it('everything on, a Sui mainnet transaction and a time: the rule with that time', () => {
    expect(suiSodaxRules(BUILD, request(), NOW)).toEqual({ sodaxSui: { nowMs: NOW } });
  });
  it.each<[string, object]>([
    ['a non-demo build (a live app, a production or mainnet env)', { demoBuild: false }],
    ['an env without `sui`', { sui: false }],
    ['no Sui mainnet view (none in the manifest, or refused at start-up)', { suiMainnetView: false }],
    ['no Sui mainnet rule (no `demoSends`, or the test-send check not wired)', { suiMainnetRule: false }],
  ])('H %s: nothing', (_name, over) => {
    expect(suiSodaxRules({ ...BUILD, ...over }, request(), NOW)).toEqual({});
  });
  it('H no time (the staff switch off or unread): nothing', () => {
    expect(suiSodaxRules(BUILD, request(), null)).toEqual({});
  });
  it('H a testnet transaction, or another method: nothing', () => {
    expect(suiSodaxRules(BUILD, request('testnet'), NOW)).toEqual({});
    expect(suiSodaxRules(BUILD, { method: 'sui_signPersonalMessage', params: { address: BUILT.user, message: base64Encode(new Uint8Array([104, 105])) } } as never, NOW)).toEqual({});
  });
});

describe('signRequest: the option reaches the signer only on mainnet', () => {
  const prk = new Uint8Array(32).fill(7);
  const subjectOf = (r: never) => ({ kind: 'sui_tx', chain: 'sui', address: BUILT.user, ...approvalContent(r) }) as never;
  const option = suiSodaxOptions(ON, ADDRESSES)!;

  it('a mainnet subject with the option: passed as `{ sodax }`', () => {
    const r = request('mainnet');
    signRequest(prk, r, subjectOf(r), undefined, option);
    expect(signSuiTransfer).toHaveBeenCalledTimes(1);
    expect((signSuiTransfer.mock.calls[0] as unknown[])[2]).toBe('mainnet');
    expect((signSuiTransfer.mock.calls[0] as unknown[])[3]).toEqual({ sodax: option });
  });
  it('H a testnet subject given the option: never passed', () => {
    const r = request('testnet');
    signRequest(prk, r, subjectOf(r), undefined, option);
    expect((signSuiTransfer.mock.calls[0] as unknown[])[2]).toBe('testnet');
    expect((signSuiTransfer.mock.calls[0] as unknown[])[3]).toEqual({});
  });
  it('H a mainnet subject without the option (null or absent): never passed', () => {
    const r = request('mainnet');
    signRequest(prk, r, subjectOf(r), undefined, null);
    signRequest(prk, r, subjectOf(r));
    for (const call of signSuiTransfer.mock.calls as unknown[][]) expect(call[3]).toEqual({});
  });
});

