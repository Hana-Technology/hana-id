// M3e (the M3 plan, sections 1.6, 2 and 4), the Sui twin of solana-mainnet-demo.test.ts: a Sui mainnet send in the
// staff mainnet demo, through the port. A pk_test_ app with the staff switch on, in a dev testnet build whose env has
// `sui.mainnet` and its `demoSends` flag and the test-send check wired, gets the popup with the red banner and a
// signature valued under the cap; every other app and build is refused before any popup and before any provider is
// asked. One network value goes from the request to the providers, the window and the signer. The event's proof is
// made with the signature: it shows the session controls the address, and is not tied to the transaction.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  NEVER_AUTO_APPROVED_KINDS,
  SUI_MAINNET_CHAIN_IDENTIFIER,
  SUI_PROOF_BYTES,
  SUI_SDK_MIN,
  SUI_TESTNET_CHAIN_IDENTIFIER,
  SUI_MAINNET_OFF,
  base64Decode,
  buildSuiTokenSend,
  base64Encode,
  classifySuiMessage,
  identityMessage,
  mainnetDemoEventPayload,
  suiAddress,
  suiTransactionSigningDigest,
  utf8,
} from '@hana-id/core';
import { IDENTITY_WALLET_DOMAIN, verifyWalletProof } from '@hana-id/core/identity';
import type { HanaEnv } from '../../src/hana-env.ts';
import { approvalSubject, signRequest } from '../../src/vault/signing.ts';
import { Vault } from '../../src/vault/vault.ts';
import { chainAddress } from '@hana-id/core/derivation';
import { checkSuiNetwork, suiTestSendWired } from '../../src/vault/chain-network.ts';
import { SuiGrpcView } from '../../src/vault/sui-grpc.ts';
import { APP_ID, Browser, ENV, type Google, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { type SuiCoin, coin, reservation, suiSend, suiTokenSend } from '../sui-bytes.ts';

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

/** Inside the price table's validity (reviewed 2026-12-14, expires 2027-01-28). */
const NOW = Date.UTC(2026, 11, 18);
const LIVE_KEY = 'pk_live_1111111111111111111111';
const MAINNET_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const UNLISTED = `0x${'c0'.repeat(32)}::points::POINTS`;
const PAIR = { grpc: SUI_MAINNET_GRPC, grpcFallback: SUI_MAINNET_GRPC_FALLBACK };
const TESTNET = { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK };
const GAS = coin(0x11);
const TOKEN = coin(0x21);

/** Everything on: the build the switch-on makes (section 4, step 7). */
const ON: HanaEnv = Object.freeze({ ...ENV, sui: TESTNET, suiMainnet: PAIR, suiMainnetSends: true as const });
/** With the window's mainnet check, so a mainnet token send is allowed to the popup. */
const ON_TOKENS: HanaEnv = Object.freeze({ ...ON, suiMainnetPreview: PAIR });

interface S {
  t: Tab;
  sui: string;
}
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string; sdk?: string } = {}): Promise<S> {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: o.sdk ?? SUI_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: NOW, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const sui = (reply.result as { addresses: { sui: string } }).addresses.sui;
  // GAS and TOKEN are this address's coins on mainnet (both providers); testnet's providers know none of them.
  holds(t, sui, [GAS, TOKEN]);
  return { t, sui };
}
/** `providers` of the mainnet fake hold `coins` as `owner`'s (mainnet's chain identifier, the fake's default). */
const holds = (t: Tab, owner: string, coins: SuiCoin[], providers = [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK], chain?: string) => {
  for (const p of providers) t.browser.backend.suiMainnet[p] = { ...(chain ? { chain } : {}), coins: new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner }])) };
};

const plain = (s: S, over: Parameters<typeof suiSend>[1] = {}) => suiSend(s.sui, { coins: [GAS], ...over });
const mainnetMethods = (t: Tab, origin: string) => t.browser.backend.suiMainnetCalls.filter((c) => new URL(c.url).origin === origin).map((c) => c.url.split('/').at(-1));
const demoEvents = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/mainnet-demo/events');
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));

async function approved(s: S, params: unknown, approve = true) {
  const reply = s.t.request('sui_signTransaction', params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, approve);
  return { m, reply: await reply };
}
const verifies = (signature: string, bytes: Uint8Array, sui: string) => {
  const sig = base64Decode(signature);
  return sig.length === 97 && ed25519.verify(sig.subarray(1, 65), suiTransactionSigningDigest(bytes), sig.subarray(65)) && suiAddress(sig.subarray(65)) === sui;
};

describe('a Sui mainnet send in the staff demo (everything on)', () => {
  it('the popup shows it as a mainnet demo request; mainnet’s pair is asked before the popup, testnet never; signed and reported once', async () => {
    const s = await session();
    const bytes = plain(s);
    const { m, reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(m).toMatchObject({ kind: 'sui_tx', chain: 'sui', address: s.sui, context: { suiNetwork: 'mainnet' }, testApp: true, mainnetDemo: true });
    const r = reply.result as { signature: string; bytes: string };
    expect(r.bytes).toBe(base64Encode(bytes));
    expect(verifies(r.signature, bytes, s.sui)).toBe(true);
    // One network value: mainnet's two providers proved mainnet and vouched for the coin before the popup; no testnet
    // provider was asked, and no test-send check (a testnet request's) ran.
    for (const p of [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]) expect(mainnetMethods(s.t, p)).toEqual(['GetServiceInfo', 'BatchGetObjects']);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
    // The event: once, Sui mainnet, signed by the session key, with a proof of the address made by the same key.
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(1);
    const b = demoEvents(s.t)[0]!.body as { chain: string; network: string; kind: string; usdMicros: string; walletProof: { address: string; signature: number[] }; sessionPublicKey: number[]; issuedAtMs: number; nonce: number[]; signature: number[] };
    expect(b).toMatchObject({ chain: 'sui', network: 'mainnet', kind: 'sui_tx', walletProof: { address: s.sui } });
    // 0.25 SUI and the 0.005 SUI gas budget at the fixed table's SUI ceiling ($3.00): $0.765.
    expect(b.usdMicros).toBe('765000');
    const proof = { address: b.walletProof.address, signature: Uint8Array.from(b.walletProof.signature) };
    const ctx = { signer: ENV.signer, appId: APP_ID, sessionPublicKey: Uint8Array.from(b.sessionPublicKey) };
    expect(proof.signature).toHaveLength(SUI_PROOF_BYTES);
    expect(verifyWalletProof(ctx, 'sui', proof)).toBe(s.sui);
    // The proof's key is the signature's key: the same derivation.
    expect(proof.signature.subarray(65)).toEqual(base64Decode(r.signature).subarray(65));
    // The proof is for this session only, and shows address control only: it signs no transaction bytes.
    expect(verifyWalletProof({ ...ctx, appId: 'another-app' }, 'sui', proof)).toBeNull();
    expect(ed25519.verify(proof.signature.subarray(1, 65), suiTransactionSigningDigest(bytes), proof.signature.subarray(65))).toBe(false);
    const payload = mainnetDemoEventPayload({ chain: 'sui', network: 'mainnet', kind: 'sui_tx', usdMicros: b.usdMicros, walletProof: proof });
    const message = identityMessage({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: ctx.sessionPublicKey, issuedAtMs: b.issuedAtMs, nonce: Uint8Array.from(b.nonce), payload });
    expect(ed25519.verify(Uint8Array.from(b.signature), message, ctx.sessionPublicKey)).toBe(true);
    // The proof's bytes reach neither the page's reply nor any port event.
    const seen = JSON.stringify([reply, s.t.events]);
    expect(seen).not.toContain(base64Encode(proof.signature));
    expect(seen).not.toContain(base64Encode(proof.signature.subarray(1, 65)));
    expect(seen).not.toContain(b.walletProof.signature.join(','));
  });

  it('the no-coins binding: a send paid from the address balance alone (mainnet’s reservation, no coin object, a bounded expiry naming mainnet) is checked by both providers’ chain identifier and signs', async () => {
    const s = await session();
    const bytes = plain(s, { coins: [reservation(s.sui, 2_000_000_000n, SUI_MAINNET_CHAIN_IDENTIFIER)], validDuring: SUI_MAINNET_CHAIN_IDENTIFIER });
    const { reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(verifies((reply.result as { signature: string }).signature, bytes, s.sui)).toBe(true);
    // Nothing to look up: both providers still proved they are on mainnet (no answer stands in for a missing one); the
    // reservation was bound to mainnet offline by the rule run for the subject's network.
    for (const p of [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]) expect(mainnetMethods(s.t, p)).toEqual(['GetServiceInfo']);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
  });

  it.each<[string, Parameters<typeof suiSend>[1]]>([
    ['no expiration', {}],
    ['an expiry of three epochs', { validDuring: SUI_MAINNET_CHAIN_IDENTIFIER, epochs: [10n, 12n] }],
  ])('H replay: a reservation-only mainnet send with %s is refused offline (sui_no_gas_payment), no provider, no popup', async (_name, over) => {
    const s = await session();
    const bytes = plain(s, { coins: [reservation(s.sui, 2_000_000_000n, SUI_MAINNET_CHAIN_IDENTIFIER)], ...over });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_no_gas_payment', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H sponsored gas (another gas owner) on mainnet: refused offline (sui_sponsored), no provider, no popup', async () => {
    const s = await session();
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s, { gasOwner: `0x${'05'.repeat(32)}` })) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_sponsored', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H one mainnet provider disagrees (says the coin is someone else’s): asked again, still split, refused before any popup', async () => {
    const s = await session();
    holds(s.t, `0x${'05'.repeat(32)}`, [GAS, TOKEN], [SUI_MAINNET_GRPC_FALLBACK]);
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_gas_unknown', chain: 'sui', network: 'mainnet' } });
    // Both were asked twice (the re-ask after exactly one vouched), and the split stood.
    for (const p of [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]) expect(mainnetMethods(s.t, p)).toEqual(['GetServiceInfo', 'BatchGetObjects', 'GetServiceInfo', 'BatchGetObjects']);
    expect(popups(s.t)).toHaveLength(0);
  });

  it.each([
    ['switched off', (t: Tab) => {
      t.browser.backend.app = { ...t.browser.backend.app, mainnetDemo: false };
    }, { code: ErrorCode.unauthorized, message: SUI_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } }],
    ['unconfirmable', (t: Tab) => {
      t.browser.backend.overrides.set('/v1/app', async () => new Response('{"error":"down","code":"config_unavailable"}', { status: 503 }));
    }, { code: 'api_unavailable', data: { reason: 'mainnet_demo_unconfirmed' } }],
  ] as const)('H the staff switch %s while the popup is up: confirmed again after Approve, nothing signed, no event', async (_name, change, error) => {
    const s = await session();
    const reply = s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    change(s.t);
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    expect((await reply).error).toMatchObject(error);
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H the no-coins binding, the other way: testnet’s reservation in a mainnet request is refused offline (sui_other_network), no provider, no popup', async () => {
    const s = await session();
    const bytes = plain(s, { coins: [reservation(s.sui, 2_000_000_000n, SUI_TESTNET_CHAIN_IDENTIFIER)] });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_other_network', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
  });

  it('H with no mainnet provider up, a reservation-only mainnet send is refused (sui_rpc_unavailable): the binding is offline, the network proof is not skipped', async () => {
    const s = await session();
    s.t.browser.backend.suiMainnetDown.add(SUI_MAINNET_GRPC_FALLBACK);
    const bytes = plain(s, { coins: [reservation(s.sui, 2_000_000_000n, SUI_MAINNET_CHAIN_IDENTIFIER)], validDuring: SUI_MAINNET_CHAIN_IDENTIFIER });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_rpc_unavailable', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('a mainnet USDC send with the window’s mainnet check: valued (budget + USDC), signed', async () => {
    const s = await session({ env: ON_TOKENS });
    const bytes = suiTokenSend(s.sui, { coinType: MAINNET_USDC, tokenCoins: [TOKEN], gasCoins: [GAS], amount: 2_000_000n });
    const { m, reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(m).toMatchObject({ context: { suiNetwork: 'mainnet' }, mainnetDemo: true });
    expect(verifies((reply.result as { signature: string }).signature, bytes, s.sui)).toBe(true);
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
    // 2 USDC at the table's $1.05 and 0.005 SUI at $3.00: $2.115.
    expect((demoEvents(s.t)[0]!.body as { usdMicros: string }).usdMicros).toBe('2115000');
  });

  it('H an unlisted coin type on mainnet (mainnet EURC is unlisted too): refused as unpriced (mainnet_demo_unpriced), never valued at zero; no popup, no provider', async () => {
    const s = await session({ env: ON_TOKENS });
    const bytes = suiTokenSend(s.sui, { coinType: UNLISTED, tokenCoins: [TOKEN], gasCoins: [GAS], amount: 1n });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unpriced', chain: 'sui', network: 'mainnet', token: UNLISTED } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H a mainnet request naming testnet’s USDC: refused offline (sui_other_network), no provider', async () => {
    const s = await session({ env: ON_TOKENS });
    const bytes = suiTokenSend(s.sui, { tokenCoins: [TOKEN], gasCoins: [GAS] });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_other_network', chain: 'sui' } });
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H another sender: refused by the signing rule (sui_other_sender) before the demo is asked, so the demo’s “another wallet” refusal is unreachable here', async () => {
    const s = await session();
    const other = `0x${'05'.repeat(32)}`;
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(suiSend(other, { coins: [GAS] })) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_other_sender', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('a rejected popup: nothing signed, no event', async () => {
    const s = await session();
    const { reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(plain(s)) }, false);
    expect(reply.error?.code).toBe(4001);
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('a failing report leaves the signature untouched', async () => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/mainnet-demo/events', async () => new Response('{"error":"down","code":"event_unavailable"}', { status: 503 }));
    const bytes = plain(s);
    const { reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(verifies((reply.result as { signature: string }).signature, bytes, s.sui)).toBe(true);
  });

  it('H over the cap: refused before any popup or provider (mainnet_demo_over_cap), with the value', async () => {
    const s = await session();
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s, { mist: 4_000_000_000n })) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', chain: 'sui', network: 'mainnet', capUsd: '$9.99' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H a gas budget of 2^64 − 1: over the cap, no overflow', async () => {
    const s = await session();
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s, { budget: 0xffff_ffff_ffff_ffffn })) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap' } });
  });

  it.each([
    ['doesn’t hold the coin', (t: Tab, sui: string) => holds(t, sui, [], [SUI_MAINNET_GRPC_FALLBACK]), 'sui_gas_unknown'],
    ['is down', (t: Tab) => t.browser.backend.suiMainnetDown.add(SUI_MAINNET_GRPC_FALLBACK), 'sui_rpc_unavailable'],
    ['is really testnet', (t: Tab, sui: string) => holds(t, sui, [GAS], [SUI_MAINNET_GRPC_FALLBACK], SUI_TESTNET_CHAIN_IDENTIFIER), 'sui_rpc_unavailable'],
  ] as const)('H a mainnet provider %s: refused before any popup (%s); testnet never asked, nothing signed, no event', async (_name, breakIt, reason) => {
    const s = await session();
    breakIt(s.t, s.sui);
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error).toMatchObject({ data: { reason, network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H a mainnet USDC send without the window’s mainnet check (`suiMainnetPreview`): refused before any popup (sui_token_check_off)', async () => {
    const s = await session({ env: { ...ON, suiPreview: PAIR } as HanaEnv });
    const bytes = suiTokenSend(s.sui, { coinType: MAINNET_USDC, tokenCoins: [TOKEN], gasCoins: [GAS], amount: 1_000_000n });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'sui_token_check_off', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H the demo on, a failed GET /v1/app re-read: mainnet_demo_unconfirmed, no popup, no provider asked', async () => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/app', async () => new Response('{"error":"down","code":"config_unavailable"}', { status: 503 }));
    s.t.browser.timers.advance(11_000);
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'mainnet_demo_unconfirmed' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('H never auto-approved: a Sui transaction is never an auto-approve kind, and a demo request is never eligible', () => {
    // vault.ts sign(): `eligible = !demo && !NEVER_AUTO_APPROVED_KINDS.has(subject.kind)`; either alone is enough.
    expect(NEVER_AUTO_APPROVED_KINDS.has('sui_tx')).toBe(true);
  });

  it('one network value, the other way: a testnet request in the same build is checked on testnet (and asked of mainnet by the test-send check), not valued, no event', async () => {
    const s = await session();
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) s.t.browser.backend.suiObjects.set(p, new Map([[`${GAS.objectId}@${GAS.version}`, { digest: GAS.digest, owner: s.sui }]]));
    holds(s.t, s.sui, []);
    const { m, reply } = await approved(s, { network: 'testnet', transaction: base64Encode(plain(s)) });
    expect(m).toMatchObject({ context: { suiNetwork: 'testnet' } });
    expect(reply.error).toBeUndefined();
    expect(new Set(s.t.browser.backend.suiCalls.map((c) => c.endpoint))).toEqual(new Set([SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]));
    // The test-send check asks mainnet whether the coin is there (BatchGetObjects), never coinsOn's owner question.
    expect(s.t.browser.backend.suiMainnetCalls.filter((c) => c.url.endsWith('BatchGetObjects'))).toHaveLength(2);
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });
});

describe('every gate of the M3 plan’s section 4, alone, refuses a Sui mainnet request before any popup or provider', () => {
  const refusedFirst = async (s: S) => {
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SUI_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  };
  const view = (t: Tab) => (t.vault as unknown as { suiMainnet: unknown }).suiMainnet;

  it('gate 1: an env without the `demoSends` flag', async () => {
    await refusedFirst(await session({ env: { ...ON, suiMainnetSends: undefined } as HanaEnv }));
  });

  it('gate 1: Solana’s flag does not open Sui', async () => {
    await refusedFirst(await session({ env: { ...ON, suiMainnetSends: undefined, solanaMainnetSends: true } as HanaEnv }));
  });

  it('gate 2: a build whose mainnet view was refused at start-up (the test-send check can’t be asked): no rule', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = await session({ env: { ...ON, suiMainnet: { grpc: SUI_MAINNET_GRPC, grpcFallback: `${SUI_MAINNET_GRPC}/` } } });
    expect((s.t.vault as unknown as { suiMainnetRefused: boolean }).suiMainnetRefused).toBe(true);
    await refusedFirst(s);
  });

  it('gate 3: no mainnet providers (no `sui.mainnet`), the flag forged on', async () => {
    await refusedFirst(await session({ env: { ...ON, suiMainnet: undefined } as HanaEnv }));
  });

  it('gate 4: a live app (pk_live_) in a dev build with everything on', async () => {
    const s = await session({ key: LIVE_KEY });
    expect(view(s.t)).toBeNull();
    await refusedFirst(s);
  });

  it.each<[string, HanaEnv]>([
    ['a production build (not a dev env), every flag forged on', Object.freeze({ ...ON, devEnv: false })],
    ['a mainnet env, every flag forged on', Object.freeze({ ...ON, network: 'mainnet' }) as unknown as HanaEnv],
  ])('gate 4: %s', async (_name, env) => {
    const s = await session({ env });
    expect(view(s.t)).toBeNull();
    await refusedFirst(s);
  });

  it('gate 5: a test app with the staff switch off, in a build with everything on: refused before the view is asked', async () => {
    const s = await session({ demo: false });
    expect(view(s.t)).toBeInstanceOf(SuiGrpcView);
    await refusedFirst(s);
  });
});

// M4: the SDK (from 0.10.0) and `@hana-id/sodax/sui` send `network: 'mainnet'` as the page asks, for any app. The SDK
// is never the gate: a page on the newest SDK gets exactly what the port gave before, refused here for every app
// outside the staff demo, and the demo's own path unchanged.
describe('a page on SDK 0.10.0 asking for Sui mainnet: the SDK version opens nothing', () => {
  const SDK = '0.10.0';
  const refused = async (s: S) => {
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SUI_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  };

  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a live app (pk_live_), everything on', { key: LIVE_KEY }],
    ['a test app with the staff switch off', { demo: false }],
    ['a test app in a build without the `demoSends` flag', { env: { ...ON, suiMainnetSends: undefined } as HanaEnv }],
    ['a test app in a build with no mainnet providers', { env: { ...ON, suiMainnet: undefined } as HanaEnv }],
    ['a test app in a production build, every flag forged on', { env: Object.freeze({ ...ON, devEnv: false }) }],
  ])('%s: refused before any popup or provider (mainnet_not_allowed)', async (_n, o) => {
    await refused(await session({ ...o, sdk: SDK }));
  });

  // D1184: the SDK's own mainnet token send (hana.sui.tokenSend with network 'mainnet', the gas-coin form) is refused
  // the same way for every app outside the demo.
  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a live app (pk_live_), everything on', { key: LIVE_KEY, env: ON_TOKENS }],
    ['a test app with the staff switch off', { demo: false, env: ON_TOKENS }],
  ])('%s: the SDK’s mainnet USDC send is refused before any popup or provider (mainnet_not_allowed)', async (_n, o) => {
    const s = await session({ ...o, sdk: SDK });
    const built = buildSuiTokenSend({ from: s.sui, coinType: MAINNET_USDC, to: `0x${'09'.repeat(32)}`, amount: 1_000_000n, coins: [TOKEN], gasPrice: 1000n, gasBudget: 5_000_000n, gasPayment: [GAS], epoch: null }, 'mainnet');
    if (!built.ok) throw new Error(built.reason);
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(built.transaction) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, data: { reason: 'mainnet_not_allowed', chain: 'sui' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  // D1185 point 2: the refusal's words name the chain, for a live app above all (the test-app line would be wrong).
  it('a live app’s refusal reads “Journear doesn’t sign on Sui mainnet yet.”', async () => {
    const s = await session({ key: LIVE_KEY, sdk: SDK });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: base64Encode(plain(s)) });
    expect(reply.error?.message).toBe('Journear doesn’t sign on Sui mainnet yet.');
    expect(SUI_MAINNET_OFF).toBe('Journear doesn’t sign on Sui mainnet yet.');
  });

  it('the staff demo, everything on: the same popup and signature as before', async () => {
    const s = await session({ sdk: SDK });
    const bytes = plain(s);
    const { m, reply } = await approved(s, { network: 'mainnet', transaction: base64Encode(bytes) });
    expect(m).toMatchObject({ kind: 'sui_tx', context: { suiNetwork: 'mainnet' }, testApp: true, mainnetDemo: true });
    expect(verifies((reply.result as { signature: string }).signature, bytes, s.sui)).toBe(true);
  });
});

describe('the rules, alone (signing.ts, chain-network.ts)', () => {
  /** A key whose Sui address is ME, so the signer's own sender check passes and only the network can refuse. */
  const PRK = new Uint8Array(32).fill(1);
  const ME = chainAddress(PRK, 'sui');
  const ADDRESSES = { stellar: 'G', evm: '0x', sui: ME };
  const request = (network: string) => ({ method: 'sui_signTransaction', params: { network, transaction: base64Encode(suiSend(ME, { coins: [GAS] })) } }) as never;
  const demo = { nowMs: NOW, prices: undefined as never };
  const reason = (network: string, rules: Parameters<typeof approvalSubject>[2]) => {
    try {
      approvalSubject(request(network), ADDRESSES, rules);
      return 'ok';
    } catch (e) {
      return (e as { data?: { reason?: string } }).data?.reason;
    }
  };

  it('approvalSubject: a live app with the rule forged on is still refused; the early check takes it only as deferred; a test app needs the demo; Solana’s rule is not Sui’s', () => {
    expect(reason('mainnet', { rawSign: 'off', testApp: false, suiMainnet: true })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: false, suiMainnet: true, mainnetDemo: demo })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: true, suiMainnet: true, mainnetDemo: null })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: true, mainnetDemo: demo })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: true, solanaMainnet: true, mainnetDemo: demo })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: false, mainnetDeferred: true })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: false, solanaMainnet: true, mainnetDeferred: true })).toBe('mainnet_not_allowed');
    expect(reason('mainnet', { rawSign: 'off', testApp: false, suiMainnet: true, mainnetDeferred: true })).toBe('ok');
    // A testnet request is untouched by the rule.
    expect(reason('testnet', { rawSign: 'off', testApp: true })).toBe('ok');
    expect(reason('testnet', { rawSign: 'off', testApp: false })).toBe('ok');
  });

  it('the any-app rule runs before the bytes are read: unreadable bytes naming mainnet get mainnet_not_allowed, not invalid_request', () => {
    const bad = { method: 'sui_signTransaction', params: { network: 'mainnet', transaction: base64Encode(Uint8Array.of(1, 2, 3)) } } as never;
    expect(() => approvalSubject(bad, ADDRESSES, { rawSign: 'off', testApp: true })).toThrow(expect.objectContaining({ data: expect.objectContaining({ reason: 'mainnet_not_allowed' }) }));
  });

  it('the signer takes the approved subject’s network: a request swapped to testnet after a mainnet approval signs nothing', () => {
    const subject = approvalSubject(request('mainnet'), ADDRESSES, { rawSign: 'off', testApp: false, suiMainnet: true, mainnetDeferred: true });
    expect(subject.context).toEqual({ suiNetwork: 'mainnet' });
    // The control: the approved request itself signs, with this key.
    expect(signRequest(PRK, request('mainnet'), subject)).toMatchObject({ bytes: base64Encode(suiSend(ME, { coins: [GAS] })) });
    // The bytes are the same; only the network differs, and the signer refuses (signing.ts approvedSuiNetwork).
    expect(() => signRequest(PRK, request('testnet'), subject)).toThrow('The request could not be signed');
    const testSubject = approvalSubject(request('testnet'), ADDRESSES, { rawSign: 'off', testApp: false });
    expect(() => signRequest(PRK, request('mainnet'), testSubject)).toThrow('The request could not be signed');
  });

  it('the vault’s rule needs a demo build even with a mainnet view, the flag and the tie all forged on', () => {
    const v = new SuiGrpcView([SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK], undefined, undefined, { network: 'mainnet' });
    const proto = Vault.prototype as unknown as { suiMainnetRules: (this: unknown) => { suiMainnet?: true }; suiViews: () => unknown };
    const as = (demoBuild: boolean, env: HanaEnv) => proto.suiMainnetRules.call({ demoBuild, env, suiViews: () => ({ testnet: null, mainnet: v }) });
    expect(as(true, ON)).toEqual({ suiMainnet: true });
    expect(as(false, ON)).toEqual({});
    expect(as(true, { ...ON, suiMainnetSends: undefined } as HanaEnv)).toEqual({});
  });

  it('the test-send tie: wired only with a mainnet view that was not refused', () => {
    const v = new SuiGrpcView([SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK], undefined, undefined, { network: 'mainnet' });
    expect(suiTestSendWired({ testnet: null, mainnet: v })).toBe(true);
    expect(suiTestSendWired({ testnet: null, mainnet: null })).toBe(false);
    expect(suiTestSendWired({ testnet: null, mainnet: null, mainnetRefused: true })).toBe(false);
    expect(suiTestSendWired({ testnet: null, mainnet: v, mainnetRefused: true })).toBe(false);
  });

  it('the start-up refusal covers a mainnet request too (fail closed, api_unavailable); with no view at all, 4200', async () => {
    const bytes = suiSend(ME, { coins: [GAS] });
    await expect(checkSuiNetwork({ testnet: null, mainnet: null, mainnetRefused: true }, bytes, ME, 'mainnet')).rejects.toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_mainnet_check_unavailable', chain: 'sui', network: 'mainnet' } });
    await expect(checkSuiNetwork({ testnet: null, mainnet: null }, bytes, ME, 'mainnet')).rejects.toMatchObject({ code: ErrorCode.unsupportedMethod });
  });

  it('a mainnet request is run under mainnet’s rule in the check (a refusal refuses, never reads as “no coins”)', async () => {
    const calls: string[] = [];
    const v = new SuiGrpcView([SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK], (async (u: string) => {
      calls.push(String(u));
      throw new TypeError('unreachable');
    }) as never, undefined, { network: 'mainnet' });
    // Testnet's reservation in a mainnet request: the rule refuses it, before any provider.
    const bytes = suiSend(ME, { coins: [reservation(ME, 1n, SUI_TESTNET_CHAIN_IDENTIFIER)] });
    await expect(checkSuiNetwork({ testnet: null, mainnet: v }, bytes, ME, 'mainnet')).rejects.toMatchObject({ code: ErrorCode.unauthorized, data: { reason: 'sui_other_network', chain: 'sui', network: 'mainnet' } });
    expect(calls).toEqual([]);
  });

  it('the proof’s domain can never be a Sui personal message the vault signs (the message rule’s reserved prefix)', () => {
    const proofish = Uint8Array.from([...utf8(IDENTITY_WALLET_DOMAIN), 0, ...utf8('anything')]);
    expect(classifySuiMessage(proofish, ME)).toMatchObject({ ok: false, reason: 'sui_message_reserved' });
  });
});
