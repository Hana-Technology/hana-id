// M5g (the M5 plan's question 1, answer A), through the port: a Sodax deposit from Sui that hands over a whole coin has
// no amount in its bytes. In the staff demo only, the vault reads the coin's balance at the exact version the bytes
// name from both Sui mainnet providers, each balance trusted only from bytes that hash to the coin's digest in the
// transaction; both must agree; then the deposit is read with that amount bound to exactly those coins, capped, sent
// to the window and signed. Sodax's SDK-built whole-coin deposit (core's fixture, never signed or sent) is re-pointed
// at this session and at a test coin whose digest is its own bytes' (core test/sui-coin-object.ts).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErrorCode, SUI_MAINNET_OFF, SUI_SDK_MIN, base64Decode, base64Encode, decodeSuiTransactionData, parseSuiAddress, type SuiObjectRef } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import { approvalSubject } from '../../src/vault/signing.ts';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import { sodaxHubWalletOf } from '../../../core/src/sodax-deposit.ts';
import * as ownAddresses from '../../../core/src/sodax-own-addresses.ts';
import BUILT from '../../../core/test/fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { bridgeOf, coin, withDigest } from '../../../core/test/sui-coin-object.ts';
import { Browser, ENV, type Google, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';
import type { Held } from './sui-grpc-fake.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
  vi.restoreAllMocks();
});

const NOW = (Number(BUILT.deadline) - 600) * 1000;
const LIVE_KEY = 'pk_live_1111111111111111111111';
const ON: HanaEnv = Object.freeze({
  ...ENV,
  sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK },
  suiMainnet: { grpc: SUI_MAINNET_GRPC, grpcFallback: SUI_MAINNET_GRPC_FALLBACK },
  suiMainnetSends: true as const,
});
const PROVIDERS = [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK];
const WHOLE = 'Sui USDC → Base USDC (whole coin)';

function live(...ids: string[]): void {
  const date = '2026-12-18';
  const sha = 'ab'.repeat(32);
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  const real = reviews.liveReviewedCalls;
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}

interface S {
  t: Tab;
  sui: string;
  evm: string;
  stellar: string;
}
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string } = {}): Promise<S> {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SUI_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: NOW, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { sui: string; evm: string; stellar: string } }).addresses;
  return { t, sui: a.sui, evm: a.evm, stellar: a.stellar };
}

const hex = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
function replaceAll(bytes: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(bytes);
  for (let i = 0; i + from.length <= out.length; i++) if (from.every((b, j) => out[i + j] === b)) out.set(to, i);
  return out;
}

interface Deposit {
  bytes: Uint8Array<ArrayBuffer>;
  /** The whole coin as the bytes name it, and its BCS (balance `balance`, owned by the session's Sui address). */
  coin: { ref: SuiObjectRef; bcs: Uint8Array };
}
/** The SDK's whole-coin bridge re-pointed at this session, moving `amount` USDC, its coin a test coin of that balance. */
function deposit(s: S, amount = 1_000_000n): Deposit {
  let b: Uint8Array<ArrayBuffer> = base64Decode(BUILT.transactions.find((t) => t.name === WHOLE)!.transactionData);
  b = replaceAll(b, parseSuiAddress(BUILT.user), parseSuiAddress(s.sui));
  b = replaceAll(b, hex(BUILT.evmUser), hex(s.evm));
  b = replaceAll(b, hex(BUILT.hubWallet), hex(sodaxHubWalletOf('sui', s.sui)));
  if (amount !== 1_000_000n) b = bridgeOf(b, amount);
  const named = decodeSuiTransactionData(b).inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []))[0]!;
  const c = coin({ objectId: named.objectId, version: named.version, owner: s.sui, balance: amount });
  return { bytes: withDigest(b, named, c.ref.digest), coin: c };
}
/** Each provider holds the gas coins and the whole coin (with `bcs`, by provider: default the coin's own). */
function holds(s: S, d: Deposit, bcs: (p: string) => Uint8Array | null = () => d.coin.bcs, providers = PROVIDERS): void {
  const tx = decodeSuiTransactionData(d.bytes);
  for (const p of providers) {
    const b = bcs(p);
    const coins = new Map<string, Held>(tx.gas.payment.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner: s.sui }]));
    coins.set(`${d.coin.ref.objectId}@${d.coin.ref.version}`, { digest: d.coin.ref.digest, owner: s.sui, ...(b ? { bcs: b } : {}) });
    s.t.browser.backend.suiMainnet[p] = { coins };
  }
}
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const params = (bytes: Uint8Array) => ({ network: 'mainnet', transaction: base64Encode(bytes) });
const bcsAsked = (s: S, p: string) => s.t.browser.backend.suiMainnetCalls.filter((c) => new URL(c.url).origin === p && c.url.endsWith('BatchGetObjects') && new TextDecoder().decode(c.init?.body as Uint8Array).includes('bcs')).length;

describe('a whole-coin Sodax deposit from Sui in the staff demo (entries live in a test list)', () => {
  it('both providers agree: the amount is capped, sent to the window beside the wide ownAddresses, and the bytes are signed', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const d = deposit(s);
    holds(s, d);
    const reply = s.t.request('sui_signTransaction', params(d.bytes));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: true });
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ kind: 'sui_tx', chain: 'sui', address: s.sui, testApp: true, mainnetDemo: true });
    expect(m.suiWholeCoin).toEqual({ coins: [{ objectId: d.coin.ref.objectId, version: d.coin.ref.version.toString(), digest: d.coin.ref.digest }], amount: '1000000' });
    expect(m.ownAddresses).toMatchObject({ sui: s.sui, evm: s.evm });
    answer(s.t, popup, m, true);
    const r = (await reply).result as { bytes: string; signature: string };
    expect(r.bytes).toBe(base64Encode(d.bytes));
    for (const p of PROVIDERS) expect(bcsAsked(s, p)).toBe(1);
  });

  it('H the providers disagree on the balance (one gives other bytes): refused before any popup, sui_coin_unknown', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const d = deposit(s);
    const richer = coin({ objectId: d.coin.ref.objectId, version: d.coin.ref.version, owner: s.sui, balance: 2_000_000n }).bcs;
    holds(s, d, (p) => (p === SUI_MAINNET_GRPC_FALLBACK ? richer : d.coin.bcs));
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_coin_unknown', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    // Exactly one vouched: both asked once more, then refused.
    for (const p of PROVIDERS) expect(bcsAsked(s, p)).toBe(2);
  });

  it('H a provider without the coin at that version: refused before any popup, sui_coin_unknown', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const d = deposit(s);
    holds(s, d);
    const fallback = s.t.browser.backend.suiMainnet[SUI_MAINNET_GRPC_FALLBACK]!;
    const coins = new Map(fallback.coins as Map<string, Held>);
    coins.delete(`${d.coin.ref.objectId}@${d.coin.ref.version}`);
    s.t.browser.backend.suiMainnet[SUI_MAINNET_GRPC_FALLBACK] = { coins };
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_coin_unknown', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H both providers give bytes for another coin (another digest than the transaction names): refused, sui_coin_unknown', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const d = deposit(s);
    const other = coin({ objectId: d.coin.ref.objectId, version: d.coin.ref.version, owner: `0x${'05'.repeat(32)}`, balance: 1_000_000n }).bcs;
    holds(s, d, () => other);
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_coin_unknown' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H a provider that gives no bytes, or is down: refused before any popup, sui_rpc_unavailable', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    for (const broken of ['no bytes', 'down'] as const) {
      const s = await session();
      const d = deposit(s);
      holds(s, d, (p) => (broken === 'no bytes' && p === SUI_MAINNET_GRPC ? null : d.coin.bcs));
      if (broken === 'down') s.t.browser.backend.suiMainnetDown.add(SUI_MAINNET_GRPC);
      const reply = await s.t.request('sui_signTransaction', params(d.bytes));
      expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_rpc_unavailable', network: 'mainnet' } });
      expect(popups(s.t)).toHaveLength(0);
    }
  });

  it('H a balance above the cap: refused as over the cap, before any popup', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const d = deposit(s, 20_000_000n);
    holds(s, d);
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a non-demo (live) app', { key: LIVE_KEY }],
    ['a demo app with the staff switch off', { demo: false }],
  ])('H %s: mainnet_not_allowed, nothing fetched from a mainnet provider', async (_name, o) => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session(o);
    const d = deposit(s);
    holds(s, d);
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SUI_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });
});

describe('a whole-coin deposit, refused before any provider or popup', () => {
  it('H the entries as the build has them (unsigned): sui_move_call, no provider asked, no popup', async () => {
    const s = await session();
    const d = deposit(s);
    holds(s, d);
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_move_call', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H the window’s wide form can’t be read (while the signing read passed): refused before any popup, sui_reload', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const real = ownAddresses.sodaxOwnAddresses;
    // Only the wide read fails (the call given the session's Sui address); the narrow one is real.
    vi.spyOn(ownAddresses, 'sodaxOwnAddresses').mockImplementation((subject, wallets, options) => (wallets.sui !== undefined ? null : real(subject, wallets, options)));
    const s = await session();
    const d = deposit(s);
    holds(s, d);
    const reply = await s.t.request('sui_signTransaction', params(d.bytes));
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: 'Reload this page and try again.', data: { reason: 'sui_reload', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(vi.mocked(ownAddresses.sodaxOwnAddresses)).toHaveBeenCalled();
  });
});

describe('the vault’s rules with an amount: bound to exactly the deposit’s coins', () => {
  const user = { sui: BUILT.user, evm: BUILT.evmUser, stellar: BUILT.stellarUser } as Parameters<typeof approvalSubject>[1];
  const prices = undefined as never;
  const bytes = base64Decode(BUILT.transactions.find((t) => t.name === WHOLE)!.transactionData);
  const merged = base64Decode(BUILT.transactions.find((t) => t.name === 'Sui USDC → Base USDC (merge, whole coin)')!.transactionData);
  const coinsOf = (b: Uint8Array) => decodeSuiTransactionData(b).inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
  const subjectWith = (wholeCoin?: { coins: SuiObjectRef[]; amount: bigint }, extra: Record<string, unknown> = {}) =>
    approvalSubject({ method: 'sui_signTransaction', params: params(bytes) } as Parameters<typeof approvalSubject>[0], user, {
      rawSign: 'off',
      testApp: true,
      mainnetDemo: { nowMs: NOW, prices: prices ?? (undefined as never) },
      suiMainnet: true,
      sodaxSui: { nowMs: NOW, ...(wholeCoin ? { wholeCoin } : {}) },
      ...extra,
    } as Parameters<typeof approvalSubject>[2]);
  const other = (k: 'objectId' | 'version' | 'digest') => coinsOf(bytes).map((c) => ({ ...c, [k]: k === 'version' ? c.version + 1n : k === 'objectId' ? `0x${'ee'.repeat(32)}` : '11111111111111111111111111111111' }));
  it('with the coins’ own refs, accepted; without an amount, refused (sui_move_call)', () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    expect(subjectWith({ coins: coinsOf(bytes), amount: 1_000_000n }).chain).toBe('sui');
    expect(() => subjectWith()).toThrow(expect.objectContaining({ data: expect.objectContaining({ reason: 'sui_move_call' }) }));
  });
  it.each(['objectId', 'version', 'digest'] as const)('H a coin whose %s differs from the transaction’s: refused', (k) => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    expect(() => subjectWith({ coins: other(k), amount: 1_000_000n })).toThrow(expect.objectContaining({ code: 4100 }));
  });
  it('H an amount read for other coins (another deposit’s): refused', () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    expect(() => subjectWith({ coins: coinsOf(merged), amount: 1_000_000n })).toThrow(expect.objectContaining({ code: 4100 }));
  });
  it('the early check (decision deferred to sign()) lets a whole coin without its amount go on, and nothing else', () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    expect(() => subjectWith(undefined, { testApp: false, mainnetDemo: null, mainnetDeferred: true })).not.toThrow();
  });
});
