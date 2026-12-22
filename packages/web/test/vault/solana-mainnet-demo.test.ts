// M3d (the M3 plan, sections 1.6, 2 and 4): a Solana mainnet send in the staff mainnet demo, through the port. A
// pk_test_ app with the staff switch on, in a dev testnet build whose env has `solana.mainnet` and its `demoSends`
// flag and the test-send check (D1165) wired, gets the popup with the red banner and a signature valued under the cap;
// every other app and build is refused before any popup and before any provider is asked. One network value goes from
// the request to the providers, the window and the signer. The event's proof is made with the signature.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErrorCode, NEVER_AUTO_APPROVED_KINDS, SOLANA_MAINNET_OFF, SOLANA_SDK_MIN, buildSolanaTokenSend, base64Encode, classifySolanaMessage, identityMessage, mainnetDemoEventPayload, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import { IDENTITY_WALLET_DOMAIN, verifyWalletProof } from '@hana-id/core/identity';
import { base58 } from '@scure/base';
import type { HanaEnv } from '../../src/hana-env.ts';
import { approvalSubject } from '../../src/vault/signing.ts';
import { checkSolanaNetwork, recheckSolanaMainnet, solanaTestSendWired } from '../../src/vault/chain-network.ts';
import { SolanaView } from '../../src/vault/solana.ts';
import { APP_ID, Browser, ENV, type Google, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { tokenSendMessage } from './solana-token-message.ts';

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
const MAINNET_HASH = sha256(utf8('a mainnet blockhash'));
const DEVNET_HASH = sha256(utf8('a devnet blockhash'));
const RECIPIENT = sha256(utf8('a recipient'));
const MAINNET_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PAIR = { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK };
const DEVNET = { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK };

/** Everything on: the build the switch-on makes (section 4, step 7). */
const ON: HanaEnv = Object.freeze({ ...ENV, solana: DEVNET, solanaMainnet: PAIR, solanaMainnetSends: true as const });
/** D1173: the staff demo on one mainnet provider (PublicNode). */
const ON_ONE: HanaEnv = Object.freeze({ ...ON, solanaMainnet: { rpc: SOLANA_MAINNET_RPC } });

const u32 = (n: number) => Uint8Array.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
/** A plain SOL send's legacy message (one System transfer, the fee payer the sender). */
function plain(from: Uint8Array, lamports = 10_000_000n, blockhash = MAINNET_HASH): Uint8Array {
  const data = [...u32(2), ...u64(lamports)];
  return Uint8Array.from([1, 0, 1, 3, ...from, ...RECIPIENT, ...new Uint8Array(32), ...blockhash, 1, 2, 2, 0, 1, data.length, ...data]);
}
const wire = (msg: Uint8Array): string => base64Encode(Uint8Array.from([msg[0] as number, ...new Uint8Array(64 * (msg[0] as number)), ...msg]));

interface S {
  t: Tab;
  solana: string;
  from: Uint8Array;
}
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string; sdk?: string } = {}): Promise<S> {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: o.sdk ?? SOLANA_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: NOW, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const solana = (reply.result as { addresses: { solana: string } }).addresses.solana;
  for (const p of [SOLANA_RPC, SOLANA_RPC_FALLBACK]) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(DEVNET_HASH)]));
  for (const p of [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(MAINNET_HASH)]));
  return { t, solana, from: parseSolanaAddress(solana) };
}

const calls = (t: Tab, endpoints: readonly string[]) => t.browser.backend.solanaCalls.filter((c) => endpoints.includes(c.endpoint));
const mainnetCalls = (t: Tab) => calls(t, [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]);
const devnetCalls = (t: Tab) => calls(t, [SOLANA_RPC, SOLANA_RPC_FALLBACK]);
const demoEvents = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/mainnet-demo/events');
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));

async function approved(s: S, params: unknown, approve = true) {
  const reply = s.t.request('solana_signTransaction', params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, approve);
  return { m, reply: await reply };
}

describe('a Solana mainnet send in the staff demo (everything on)', () => {
  it('the popup shows it as a mainnet demo request; the mainnet pair is asked before the popup and before signing, devnet never; signed and reported once', async () => {
    const s = await session();
    const msg = plain(s.from);
    const { m, reply } = await approved(s, { network: 'mainnet', transaction: wire(msg) });
    expect(m).toMatchObject({ kind: 'solana_tx', chain: 'solana', address: s.solana, context: { solanaNetwork: 'mainnet' }, testApp: true, mainnetDemo: true });
    const r = reply.result as { signature: string };
    expect(ed25519.verify(base58.decode(r.signature), msg, s.from)).toBe(true);
    // One network value: mainnet's providers vouched for the blockhash before the popup and again before the key was
    // used (both of the pair, genesis first); no devnet provider, and no test-send check (a devnet request's), was asked.
    for (const p of [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]) {
      expect(mainnetCalls(s.t).filter((c) => c.endpoint === p).map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid', 'getGenesisHash', 'isBlockhashValid']);
    }
    expect(devnetCalls(s.t)).toEqual([]);
    // The event: once, Solana mainnet, signed by the session key, with a proof of the address made by the same key.
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(1);
    const b = demoEvents(s.t)[0]!.body as { chain: string; network: string; kind: string; usdMicros: string; walletProof: { address: string; signature: number[] }; sessionPublicKey: number[]; issuedAtMs: number; nonce: number[]; signature: number[] };
    expect(b).toMatchObject({ chain: 'solana', network: 'mainnet', kind: 'solana_tx', walletProof: { address: s.solana } });
    // 0.01 SOL and the 5,000-lamport fee at the fixed table's SOL ceiling ($300): $3.0015.
    expect(b.usdMicros).toBe('3001500');
    const proof = { address: b.walletProof.address, signature: Uint8Array.from(b.walletProof.signature) };
    const ctx = { signer: ENV.signer, appId: APP_ID, sessionPublicKey: Uint8Array.from(b.sessionPublicKey) };
    expect(proof.signature).toHaveLength(64);
    expect(verifyWalletProof(ctx, 'solana', proof)).toBe(s.solana);
    // The proof is for this session only.
    expect(verifyWalletProof({ ...ctx, appId: 'another-app' }, 'solana', proof)).toBeNull();
    const payload = mainnetDemoEventPayload({ chain: 'solana', network: 'mainnet', kind: 'solana_tx', usdMicros: b.usdMicros, walletProof: proof });
    const message = identityMessage({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: ctx.sessionPublicKey, issuedAtMs: b.issuedAtMs, nonce: Uint8Array.from(b.nonce), payload });
    expect(ed25519.verify(Uint8Array.from(b.signature), message, ctx.sessionPublicKey)).toBe(true);
    // The proof's bytes reach neither the page's reply nor any port event.
    const proofB64 = base64Encode(proof.signature);
    const proofB58 = base58.encode(proof.signature);
    const seen = JSON.stringify([reply, s.t.events]);
    expect(seen).not.toContain(proofB64);
    expect(seen).not.toContain(proofB58);
    expect(seen).not.toContain(b.walletProof.signature.join(','));
  });

  it('D1173: one mainnet provider in the demo: asked alone, before the popup and before signing; signed', async () => {
    const s = await session({ env: ON_ONE });
    const { reply } = await approved(s, { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error).toBeUndefined();
    expect(mainnetCalls(s.t).map((c) => [c.endpoint, c.method])).toEqual([...['getGenesisHash', 'isBlockhashValid'], ...['getGenesisHash', 'isBlockhashValid']].map((x) => [SOLANA_MAINNET_RPC, x]));
  });

  it('a rejected popup: nothing signed, no event', async () => {
    const s = await session();
    const { reply } = await approved(s, { network: 'mainnet', transaction: wire(plain(s.from)) }, false);
    expect(reply.error?.code).toBe(4001);
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('a failing report leaves the signature untouched', async () => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/mainnet-demo/events', async () => new Response('{"error":"down","code":"event_unavailable"}', { status: 503 }));
    const { reply } = await approved(s, { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(ed25519.verify(base58.decode((reply.result as { signature: string }).signature), plain(s.from), s.from)).toBe(true);
  });

  it('H over the cap: refused before any popup or provider (mainnet_demo_over_cap), with the value', async () => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from, 40_000_000n)) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', chain: 'solana', network: 'mainnet', usd: '$12.01', capUsd: '$9.99' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
  });

  it.each([
    ['says no', (t: Tab) => t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC_FALLBACK, new Set()), 'solana_blockhash_unknown'],
    ['is down', (t: Tab) => t.browser.backend.solanaDown.add(SOLANA_MAINNET_RPC_FALLBACK), 'solana_rpc_unavailable'],
    ['is really devnet', (t: Tab) => t.browser.backend.solanaGenesis.set(SOLANA_MAINNET_RPC_FALLBACK, 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'), 'solana_rpc_unavailable'],
  ] as const)('H a mainnet provider %s: refused before any popup (%s); nothing signed, no event', async (_name, breakIt, reason) => {
    const s = await session();
    breakIt(s.t);
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error).toMatchObject({ data: { reason, network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(devnetCalls(s.t)).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H a devnet blockhash named mainnet: refused before any popup, the devnet providers never asked', async () => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from, 10_000_000n, DEVNET_HASH)) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'solana_blockhash_unknown', network: 'mainnet' } });
    expect(devnetCalls(s.t)).toEqual([]);
  });

  it('H asked again after Approve: a mainnet provider that stopped vouching signs nothing, no event', async () => {
    const s = await session();
    const reply = s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set());
    answer(s.t, popup, m, true);
    expect((await reply).error).toMatchObject({ code: 4100, data: { reason: 'solana_blockhash_unknown', network: 'mainnet' } });
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H the staff switch turned off while the popup is up: refused after Approve (mainnet_not_allowed), not asked again of the providers, no event', async () => {
    const s = await session();
    const reply = s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    const before = mainnetCalls(s.t).length;
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    expect((await reply).error).toMatchObject({ code: ErrorCode.unauthorized, message: SOLANA_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' } });
    expect(mainnetCalls(s.t)).toHaveLength(before);
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H never auto-approved: a Solana transaction is never an auto-approve kind, and a demo request is never eligible', () => {
    // vault.ts sign(): `eligible = !demo && !NEVER_AUTO_APPROVED_KINDS.has(subject.kind)`; either alone is enough.
    expect(NEVER_AUTO_APPROVED_KINDS.has('solana_tx')).toBe(true);
  });

  it('H a mainnet USDC send without the window’s mainnet check (`solanaMainnetPreview`): refused before any popup (solana_token_check_off)', async () => {
    const s = await session({ env: { ...ON, solanaPreview: PAIR } });
    const msg = tokenSendMessage(s.solana, base58.encode(RECIPIENT), MAINNET_HASH, { mint: MAINNET_USDC, amount: 1_000_000n });
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(msg) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'solana_token_check_off', chain: 'solana' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
  });

  it('H the demo on, a failed GET /v1/app re-read: mainnet_demo_unconfirmed, no popup, no provider asked', async () => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/app', async () => new Response('{"error":"down","code":"config_unavailable"}', { status: 503 }));
    s.t.browser.timers.advance(11_000);
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'mainnet_demo_unconfirmed' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
  });
});

describe('every gate of the M3 plan’s section 4, alone, refuses a Solana mainnet request before any popup or provider', () => {
  const refusedFirst = async (s: S) => {
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SOLANA_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
    expect(devnetCalls(s.t)).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  };

  it('gate 1: an env without the `demoSends` flag', async () => {
    await refusedFirst(await session({ env: { ...ON, solanaMainnetSends: undefined } as HanaEnv }));
  });

  it('gate 2: a build whose mainnet view was refused at start-up (the test-send check can’t be asked): no rule', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = await session({ env: { ...ON, solanaMainnet: { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC } } });
    expect((s.t.vault as unknown as { solanaMainnetRefused: boolean }).solanaMainnetRefused).toBe(true);
    await refusedFirst(s);
  });

  it('gate 3: no mainnet providers (no `solana.mainnet`), the flag forged on', async () => {
    await refusedFirst(await session({ env: { ...ON, solanaMainnet: undefined } as HanaEnv }));
  });

  // PR 557's review, LOW-3: the three cases a one-provider view must never reach, through the port. Since M3d the
  // any-app rule refuses them first (4100 mainnet_not_allowed), before checkSolanaNetwork's 4200, which stays behind it.
  it('gate 4: a live app (pk_live_) in a dev build with everything on and one provider', async () => {
    const s = await session({ env: ON_ONE, key: LIVE_KEY });
    expect((s.t.vault as unknown as { solanaMainnet: unknown }).solanaMainnet).toBeNull();
    await refusedFirst(s);
  });

  it.each<[string, HanaEnv]>([
    ['a production build (not a dev env), every flag forged on, one provider', Object.freeze({ ...ON_ONE, devEnv: false })],
    ['a mainnet env, every flag forged on, one provider', Object.freeze({ ...ON_ONE, network: 'mainnet' }) as unknown as HanaEnv],
    ['a production build (`devEnv: false`), every flag forged on, the pair', Object.freeze({ ...ON, devEnv: false })],
    ['a mainnet env (`network: \'mainnet\'`), every flag forged on, the pair', Object.freeze({ ...ON, network: 'mainnet' }) as unknown as HanaEnv],
  ])('gate 4: %s', async (_name, env) => {
    const s = await session({ env });
    expect((s.t.vault as unknown as { solanaMainnet: unknown }).solanaMainnet).toBeNull();
    await refusedFirst(s);
  });

  // PR 557's review, LOW-2: the one-provider view is built for any test app in a dev testnet build, so the staff switch
  // (freshMainnetDemo) and the subject check (subjectOf) must come before checkSolanaNetwork: a test app without the
  // demo never reaches PublicNode with a mainnet request.
  it('gate 5: a test app with the staff switch off, in a build with the one-provider view: refused before the view is asked', async () => {
    const s = await session({ env: ON_ONE, demo: false });
    expect((s.t.vault as unknown as { solanaMainnet: unknown }).solanaMainnet).toBeInstanceOf(SolanaView);
    await refusedFirst(s);
  });
});

// M4: the SDK (from 0.10.0) and `@hana-id/sodax/solana` send `network: 'mainnet'` as the page asks, for any app. The
// SDK is never the gate: a page on the newest SDK gets exactly what the port gave before, refused here for every app
// outside the staff demo, and the demo's own path unchanged.
describe('a page on SDK 0.10.0 asking for Solana mainnet: the SDK version opens nothing', () => {
  const SDK = '0.10.0';
  const refused = async (s: S) => {
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, message: SOLANA_MAINNET_OFF, data: { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
    expect(demoEvents(s.t)).toHaveLength(0);
  };

  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a live app (pk_live_), everything on', { key: LIVE_KEY }],
    ['a test app with the staff switch off', { demo: false }],
    ['a test app in a build without the `demoSends` flag', { env: { ...ON, solanaMainnetSends: undefined } as HanaEnv }],
    ['a test app in a build with no mainnet providers', { env: { ...ON, solanaMainnet: undefined } as HanaEnv }],
    ['a test app in a production build, every flag forged on', { env: Object.freeze({ ...ON, devEnv: false }) }],
  ])('%s: refused before any popup or provider (mainnet_not_allowed)', async (_n, o) => {
    await refused(await session({ ...o, sdk: SDK }));
  });

  // D1184: the SDK's own mainnet token send (hana.solana.tokenSend with network 'mainnet') is refused the same way for
  // every app outside the demo.
  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }]>([
    ['a live app (pk_live_), everything on', { key: LIVE_KEY, env: { ...ON, solanaMainnetPreview: PAIR } as HanaEnv }],
    ['a test app with the staff switch off', { demo: false, env: { ...ON, solanaMainnetPreview: PAIR } as HanaEnv }],
  ])('%s: the SDK’s mainnet USDC send is refused before any popup or provider (mainnet_not_allowed)', async (_n, o) => {
    const s = await session({ ...o, sdk: SDK });
    const built = buildSolanaTokenSend({ from: s.solana, to: base58.encode(RECIPIENT), mint: MAINNET_USDC, amount: 1_000_000n, decimals: 6, recentBlockhash: base58.encode(MAINNET_HASH) }, 'mainnet');
    if (!built.ok) throw new Error(built.reason);
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: base64Encode(built.transaction) });
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, data: { reason: 'mainnet_not_allowed', chain: 'solana' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(mainnetCalls(s.t)).toEqual([]);
  });

  // D1185 point 2: the refusal's words name the chain, for a live app above all (the test-app line would be wrong).
  it('a live app’s refusal reads “Journear doesn’t sign on Solana mainnet yet.”', async () => {
    const s = await session({ key: LIVE_KEY, sdk: SDK });
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(s.from)) });
    expect(reply.error?.message).toBe('Journear doesn’t sign on Solana mainnet yet.');
    expect(SOLANA_MAINNET_OFF).toBe('Journear doesn’t sign on Solana mainnet yet.');
  });

  it('the staff demo, everything on: the same popup and signature as before', async () => {
    const s = await session({ sdk: SDK });
    const msg = plain(s.from);
    const { m, reply } = await approved(s, { network: 'mainnet', transaction: wire(msg) });
    expect(m).toMatchObject({ kind: 'solana_tx', context: { solanaNetwork: 'mainnet' }, testApp: true, mainnetDemo: true });
    expect(ed25519.verify(base58.decode((reply.result as { signature: string }).signature), msg, s.from)).toBe(true);
  });
});

describe('the rule is set only where the test-send check is live (the M3 plan, section 1.6)', () => {
  // Fails if checkSolanaNetwork stops putting a devnet request to mainnet's view (withMainnetCheck) in the very build
  // whose Solana mainnet rule is on: the tie (solanaTestSendWired) checks the view is there, this checks it is asked.
  it.each([
    ['the pair', ON],
    ['one provider (D1173)', ON_ONE],
  ] as const)('%s: the rule is on, and a devnet request whose blockhash mainnet calls current is refused before any popup (solana_is_mainnet)', async (_name, env) => {
    const s = await session({ env });
    expect((s.t.vault as unknown as { solanaMainnetRules(): unknown }).solanaMainnetRules()).toEqual({ solanaMainnet: true });
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set([base58.encode(DEVNET_HASH)]));
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(plain(s.from, 10_000_000n, DEVNET_HASH)) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'solana_is_mainnet', chain: 'solana' } });
    expect(popups(s.t)).toHaveLength(0);
  });
});

describe('the rules, alone (signing.ts, chain-network.ts)', () => {
  const ADDRESSES = { stellar: 'G', evm: '0x', solana: base58.encode(new Uint8Array(32).fill(7)) };
  const request = (network: string) => ({ method: 'solana_signTransaction', params: { network, transaction: wire(plain(new Uint8Array(32).fill(7))) } }) as never;
  const demo = { nowMs: NOW, prices: null as never };

  it('approvalSubject: a live app with the rule forged on is still refused; the early check takes it only as deferred; a test app needs the demo', () => {
    const reason = (rules: Parameters<typeof approvalSubject>[2]) => {
      try {
        approvalSubject(request('mainnet'), ADDRESSES, rules);
        return 'ok';
      } catch (e) {
        return (e as { data?: { reason?: string } }).data?.reason;
      }
    };
    expect(reason({ rawSign: 'off', testApp: false, solanaMainnet: true })).toBe('mainnet_not_allowed');
    expect(reason({ rawSign: 'off', testApp: false, solanaMainnet: true, mainnetDemo: demo })).toBe('mainnet_not_allowed');
    expect(reason({ rawSign: 'off', testApp: true, solanaMainnet: true, mainnetDemo: null })).toBe('mainnet_not_allowed');
    expect(reason({ rawSign: 'off', testApp: true, mainnetDemo: demo })).toBe('mainnet_not_allowed');
    expect(reason({ rawSign: 'off', testApp: false, mainnetDeferred: true })).toBe('mainnet_not_allowed');
    expect(reason({ rawSign: 'off', testApp: false, solanaMainnet: true, mainnetDeferred: true })).toBe('ok');
    // A devnet request is untouched by the rule.
    expect(() => approvalSubject(request('devnet'), ADDRESSES, { rawSign: 'off', testApp: true })).not.toThrow();
  });

  it('the test-send tie: wired only with a mainnet view that was not refused', () => {
    const view = new SolanaView([SOLANA_MAINNET_RPC], undefined, undefined, { network: 'mainnet', demoBuild: true, now: () => NOW });
    expect(solanaTestSendWired({ devnet: null, mainnet: view })).toBe(true);
    expect(solanaTestSendWired({ devnet: null, mainnet: null })).toBe(false);
    expect(solanaTestSendWired({ devnet: null, mainnet: null, mainnetRefused: true })).toBe(false);
    expect(solanaTestSendWired({ devnet: null, mainnet: view, mainnetRefused: true })).toBe(false);
  });

  it('the start-up refusal covers a mainnet request too (fail closed, api_unavailable), and the re-ask before signing', async () => {
    for (const run of [checkSolanaNetwork, recheckSolanaMainnet]) {
      await expect(run({ devnet: null, mainnet: null, mainnetRefused: true }, plain(new Uint8Array(32).fill(7)), 'mainnet')).rejects.toMatchObject({ code: 'api_unavailable', data: { reason: 'solana_mainnet_check_unavailable', chain: 'solana', network: 'mainnet' } });
      await expect(run({ devnet: null, mainnet: null }, plain(new Uint8Array(32).fill(7)), 'mainnet')).rejects.toMatchObject({ code: ErrorCode.unsupportedMethod });
    }
  });

  it('the proof’s domain can never be a Solana message the vault signs (the message rule’s reserved prefix)', () => {
    const me = base58.encode(new Uint8Array(32).fill(7));
    const proofish = Uint8Array.from([...utf8(IDENTITY_WALLET_DOMAIN), 0, ...utf8('anything')]);
    expect(classifySolanaMessage(proofish, me)).toMatchObject({ ok: false });
  });
});
