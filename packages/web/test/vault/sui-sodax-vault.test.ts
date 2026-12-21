// M5f (the Solana and Sui mainnet plan, sections 2.7 and 5): a Sodax bridge or swap from Sui in the staff mainnet demo,
// through the port. Sodax's SDK-built deposits (core's fixtures, never signed or sent) are re-pointed at this session's
// own addresses: its Sui address as the sender, its EVM address as the payout, its own hub wallet. The entries stay
// waiting on M5f in the build (the Tech Lead lifts that when signing); here a test list makes them live, so this shows
// what happens once they are: the vault's rules pass the Sodax option only in the demo, the two mainnet providers vouch
// for the deposit's coins before the popup, the window that takes it gets the wide ownAddresses, and the signature
// covers exactly the bytes. Every other app, build and window is refused, with nothing fetched where nothing may be.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErrorCode, SUI_MAINNET_OFF, SUI_SDK_MIN, base64Decode, base64Encode, decodeSuiTransactionData, parseSuiAddress, signSuiTransfer, suiAddress, suiTransactionSigningDigest } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import { sodaxHubWalletOf } from '../../../core/src/sodax-deposit.ts';
import BUILT from '../../../core/test/fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { Browser, ENV, type Google, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
// The Sui signer, watched: what the vault gives it (the time it reads a Sodax deposit at), the real signer run.
vi.mock('@hana-id/core', async (importOriginal) => {
  const original = await importOriginal<typeof import('@hana-id/core')>();
  return { ...original, signSuiTransfer: vi.fn(original.signSuiTransfer) };
});

afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
  vi.restoreAllMocks();
});

/** Ten minutes before the fixtures' swap deadline (and inside the price table's validity). */
const NOW = (Number(BUILT.deadline) - 600) * 1000;
const LIVE_KEY = 'pk_live_1111111111111111111111';
const PAIR = { grpc: SUI_MAINNET_GRPC, grpcFallback: SUI_MAINNET_GRPC_FALLBACK };
const TESTNET = { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK };
const ON: HanaEnv = Object.freeze({ ...ENV, sui: TESTNET, suiMainnet: PAIR, suiMainnetSends: true as const });
const PROVIDERS = [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK];

/** The build's entries with Sui's two signed and waiting on nothing (a test list; the build's own stay waiting). */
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
}
/** `nowMs`: the API's (fixed) time the session runs at; the fixtures' own by default. */
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string; nowMs?: number } = {}): Promise<S> {
  const now = o.nowMs ?? NOW;
  const browser = new Browser();
  browser.backend.serverNow = () => now;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SUI_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: now, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { sui: string; evm: string } }).addresses;
  return { t, sui: a.sui, evm: a.evm };
}

const hex = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
function replaceAll(bytes: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(bytes);
  for (let i = 0; i + from.length <= out.length; i++) {
    if (from.every((b, j) => out[i + j] === b)) out.set(to, i);
  }
  return out;
}
/** A fixture deposit re-pointed at this session: its sender, its payout (EVM) and its hub wallet; the same length. */
function depositFor(s: S, name: string, o: { payout?: 'own' | 'fixture'; hub?: 'own' | 'fixture' } = {}): Uint8Array<ArrayBuffer> {
  let b: Uint8Array<ArrayBuffer> = base64Decode(BUILT.transactions.find((t) => t.name === name)!.transactionData);
  b = replaceAll(b, parseSuiAddress(BUILT.user), parseSuiAddress(s.sui));
  // `fixture` keeps the fixture's own value: another user's EVM wallet, or another user's hub wallet.
  if (o.payout !== 'fixture') b = replaceAll(b, hex(BUILT.evmUser), hex(s.evm));
  if (o.hub !== 'fixture') b = replaceAll(b, hex(BUILT.hubWallet), hex(sodaxHubWalletOf('sui', s.sui)));
  return b;
}
/** Every coin the deposit names (gas and token), held by `owner` on `providers` at its version and digest. */
function holds(s: S, bytes: Uint8Array, owner = s.sui, providers = PROVIDERS): void {
  const tx = decodeSuiTransactionData(bytes);
  const coins = [...tx.gas.payment, ...tx.inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []))];
  for (const p of providers) s.t.browser.backend.suiMainnet[p] = { coins: new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner }])) };
}
const BRIDGE = 'Sui USDC → Base USDC (split)';
const SWAP = 'Sui SUI → Base USDC';
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const params = (bytes: Uint8Array) => ({ network: 'mainnet', transaction: base64Encode(bytes) });
const verifies = (signature: string, bytes: Uint8Array, sui: string) => {
  const sig = base64Decode(signature);
  return sig.length === 97 && ed25519.verify(sig.subarray(1, 65), suiTransactionSigningDigest(bytes), sig.subarray(65)) && suiAddress(sig.subarray(65)) === sui;
};

async function approved(s: S, bytes: Uint8Array, takes = true) {
  const reply = s.t.request('sui_signTransaction', params(bytes));
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t, { takes });
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, true);
  return { m, reply: await reply };
}

describe('a Sodax deposit from Sui in the staff demo, with the entries live (a test list)', () => {
  it.each([BRIDGE, SWAP])('%s: both providers vouch for its coins, the window gets the wide ownAddresses, the signature covers the bytes', async (name) => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, name);
    holds(s, bytes);
    const { m, reply } = await approved(s, bytes);
    expect(m).toMatchObject({ kind: 'sui_tx', chain: 'sui', address: s.sui, context: { suiNetwork: 'mainnet' }, testApp: true, mainnetDemo: true });
    expect(m.ownAddresses).toMatchObject({ evm: s.evm, sui: s.sui });
    expect(Object.keys(m.ownAddresses as object).sort()).toEqual(['evm', 'stellar', 'sui']);
    const r = reply.result as { signature: string; bytes: string };
    expect(r.bytes).toBe(base64Encode(bytes));
    expect(verifies(r.signature, bytes, s.sui)).toBe(true);
    for (const p of PROVIDERS) expect(s.t.browser.backend.suiMainnetCalls.some((c) => new URL(c.url).origin === p && c.url.endsWith('BatchGetObjects'))).toBe(true);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
  });

  it('H the swap’s deadline comes while the popup is up: refused after Approve, nothing signed', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    // 5 seconds before the fixture's deadline.
    const s = await session({ nowMs: (Number(BUILT.deadline) - 5) * 1000 });
    const bytes = depositFor(s, SWAP);
    holds(s, bytes);
    const reply = s.t.request('sui_signTransaction', params(bytes));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: true });
    const m = await popup.next('hana:approve-request');
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    const r = await reply;
    expect(r.result).toBeUndefined();
    expect(r.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'sui' } });
    expect((r.error as { message: string }).message).toContain('a swap with no deadline, a past one, or one more than an hour away');
  });

  it('the signer reads the deposit at the vault’s fresh time after the popup, not the time before it', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, SWAP);
    holds(s, bytes);
    const reply = s.t.request('sui_signTransaction', params(bytes));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: true });
    const m = await popup.next('hana:approve-request');
    // While the popup is up, the API's clock moves on with the device's (11 s: past the demo's 10 s re-read).
    s.t.browser.backend.serverNow = () => NOW + 11_000;
    s.t.browser.timers.advance(11_000);
    vi.mocked(signSuiTransfer).mockClear();
    answer(s.t, popup, m, true);
    expect((await reply).error).toBeUndefined();
    expect(vi.mocked(signSuiTransfer)).toHaveBeenCalledTimes(1);
    const options = vi.mocked(signSuiTransfer).mock.calls[0]![3];
    expect(options?.sodax?.nowMs).toBeGreaterThanOrEqual(NOW + 11_000);
  });

  it('H an older window (no hana:approve-takes): refused in the Tech Lead’s words, never shown, nothing signed', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, BRIDGE);
    holds(s, bytes);
    const reply = s.t.request('sui_signTransaction', params(bytes));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: false });
    const r = await reply;
    expect(r.error).toMatchObject({ code: ErrorCode.unauthorized, message: 'Reload this page and try again.', data: { reason: 'sui_reload', chain: 'sui' } });
    expect(popup.posted.map((p) => p.message.t)).not.toContain('hana:approve-request');
  });

  it('H the deposit’s token coin is someone else’s on one provider: refused before any popup (sui_coin_unknown)', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, BRIDGE);
    holds(s, bytes);
    const tx = decodeSuiTransactionData(bytes);
    const gas = tx.gas.payment;
    const token = tx.inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
    // The fallback holds the gas coins as the user's and the token coin as someone else's.
    const coins = new Map([...gas.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner: s.sui }] as const), ...token.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner: `0x${'05'.repeat(32)}` }] as const)]);
    s.t.browser.backend.suiMainnet[SUI_MAINNET_GRPC_FALLBACK] = { coins };
    expect(gas.length + token.length).toBeGreaterThan(1);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_coin_unknown', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H a mainnet provider down: refused before any popup (sui_rpc_unavailable)', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, BRIDGE);
    holds(s, bytes);
    s.t.browser.backend.suiMainnetDown.add(SUI_MAINNET_GRPC_FALLBACK);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_rpc_unavailable', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H Sodax’s package upgraded (another package given Sodax’s own Config and State): refused in the Tech Lead’s words, nothing fetched', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const pkg = reviews.REVIEWED_PROGRAMS.find((e) => e.network === 'sui')!.program;
    const bytes = replaceAll(depositFor(s, BRIDGE), parseSuiAddress(pkg), Uint8Array.from({ length: 32 }, () => 0x5d));
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: 4100, message: 'Sodax changed this program since Journear checked it.', data: { reason: 'sui_sodax_changed', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it.each([
    ['a payout to another wallet (the bridge)', BRIDGE, { payout: 'fixture' }],
    ['a payout to another wallet (the swap)', SWAP, { payout: 'fixture' }],
    ['a foreign hub wallet (the bridge)', BRIDGE, { hub: 'fixture' }],
    ['a foreign hub wallet (the swap)', SWAP, { hub: 'fixture' }],
  ] as const)('H %s: refused as the demo maps it (mainnet_demo_wrong_destination), before any provider or popup', async (_name, name, o) => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, name, o);
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    // The demo's own words for a wrong destination, as a Base deposit gets them (no new wording).
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: expect.stringMatching(/^This sends funds somewhere other than your own wallet \(.+\), so the mainnet demo won’t sign it$/u), data: { reason: 'mainnet_demo_wrong_destination', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });
});

describe('a Sodax deposit from Sui, every other case refused before any popup', () => {
  it('H the entries as the build has them (waiting on M5f): mainnet_demo_unknown_call, nothing fetched', async () => {
    const s = await session();
    const bytes = depositFor(s, BRIDGE);
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it.each([BRIDGE, SWAP])('H %s with only the Sui entries live, the Base end missing: mainnet_demo_unknown_call, nothing signed', async (name) => {
    live('sodax-sui-swap', 'sodax-sui-bridge');
    const s = await session();
    const bytes = depositFor(s, name);
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.result).toBeUndefined();
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H a bridge entry live, a swap asked for: mainnet_demo_unknown_call', async () => {
    live('sodax-sui-bridge', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, SWAP);
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a non-demo (live) app', { key: LIVE_KEY }],
    ['a demo app with the staff switch off', { demo: false }],
    ['a production build', { env: { ...ON, devEnv: false } as HanaEnv }],
    ['an env without Sui mainnet’s view', { env: { ...ON, suiMainnet: undefined } as HanaEnv }],
    ['an env without the Sui mainnet sends flag', { env: { ...ON, suiMainnetSends: undefined } as HanaEnv }],
  ])('H %s: mainnet_not_allowed, nothing fetched from a mainnet provider', async (_name, o) => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session(o);
    const bytes = depositFor(s, BRIDGE);
    holds(s, bytes);
    const reply = await s.t.request('sui_signTransaction', params(bytes));
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SUI_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H the same bytes said to be testnet: today’s rule (a Move call), the Sodax option never applies', async () => {
    live('sodax-sui-swap', 'sodax-sui-bridge', 'sodax-base-swap', 'sodax-base-bridge');
    const s = await session();
    const bytes = depositFor(s, BRIDGE);
    const reply = await s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_move_call', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
  });
});
