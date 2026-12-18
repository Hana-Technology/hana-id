// D1088 (option A of the passkey instant sign-in study): instant sign-in's early part for a passkey sign-in, through the
// whole vault (fake-backed). The same early part as a token's (early-signin.ts), started once the passkey's answer passed
// the vault's own check and every notice it led to was answered (since D1152 its lookup leaves beside that check, held
// until it passes, dropped unseen otherwise: the last describe), from the passkey's own identity and the exact proof
// text /v1/login gets: the lookup signed by this sign-in's session key, the two providers' fingerprint reads, the one
// rule at `chain`, the key compared (a mismatch the page was sent stops the sign-in), the confirm, and the record written
// after the key. Off (no `instantSignin: true` in GET /v1/app) a passkey sign-in makes not one extra request. Nothing
// here changes how a path or key is derived: the passkey's path and key are those of the sign-in itself.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type RelayPasskeyAnswer, base64UrlEncode, ckdAppId, decryptCkd, decryptRelayValue, deriveWalletAddresses, extractPrk, followSlot, identityKeyHex, isFollowNotice, newAppKey, sha256, utf8 } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, verifyWalletConfirm, verifyWalletFingerprintWrite, verifyWalletLookup, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage, registeringChallenge } from '@hana-id/core/passkey';
import { LOGIN_TIMING_DETAILS, isTimings } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EARLY_MARKS, type EarlyOutcome, type EarlyResult, sendableAddresses, windowAddresses } from '../../src/vault/early-signin.ts';
import type { VaultConfig } from '../../src/vault/config.ts';
import { APP_ID, Browser, ENV, type Google, type LoginRun, RPC_FALLBACK, SCOPE, type Tab, google, makeConfig, mpcAnswer, persisted, popupHello, readyTab } from './harness.ts';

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
});

const RP_ID = new URL(ENV.authOrigin).hostname;
/** An env whose build has passkeys on, with two NEAR providers. */
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
const SDK = '0.8.0';
/** GET /v1/app with the env's switch and the app's own setting on. */
const BOTH = Object.freeze({ instantSignin: true, earlyAddresses: true });
const EARLY_ROUTES = ['/v1/wallets/lookup', '/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded', '/v1/wallets/fingerprints', '/v1/wallets/fingerprints/unverified'];
const WRITE = '/v1/wallets/fingerprints';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const salt = (c: FingerprintChain) => new Uint8Array(32).fill(FINGERPRINT_CHAINS.indexOf(c) + 11);
const saltHex = (c: FingerprintChain) => Buffer.from(salt(c)).toString('hex');

// ---- a device (as in passkey-signin.test.ts) ----

interface Device {
  credentialId: Uint8Array;
  key: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

function esDevice(): Device {
  const priv = p256.utils.randomPrivateKey();
  return { credentialId: crypto.getRandomValues(new Uint8Array(16)), key: p256.getPublicKey(priv, true), sign: async (m) => p256.sign(sha256(m), priv, { prehash: false, lowS: true }).toDERRawBytes() };
}

const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex');
const subOf = (d: Device): string => hexOf(passkeyKeyId(PASSKEY_ALG_ES256, d.key));
const pathOf = (d: Device): string => `${SCOPE}#passkey#${subOf(d)}#0`;

/** The addresses the key for `path` derives (the fake MPC's answer). */
function walletOf(path: string) {
  const key = newAppKey();
  return deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
}
const WRONG = walletOf(`${SCOPE}#passkey#${'ee'.repeat(32)}#0`);

const entriesFor = (path: string, addresses: Record<FingerprintChain, string>) =>
  FINGERPRINT_CHAINS.map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: ENV.signer, path, generation: 1, derivationVersion: 1, chain, address: addresses[chain], salt: salt(chain) })) }));

/** What the window relays: the device's answer to the challenge built from the vault's parameters. */
async function answer(d: Device, run: LoginRun, form: 'ordinary' | 'registering' = 'ordinary'): Promise<RelayPasskeyAnswer> {
  const p = run.params;
  const nonce = passkeySessionNonce({
    signer: p.signer as string,
    scopeId: p.scopeId as string,
    sessionPublicKey: p.sessionPublicKey as Uint8Array,
    expiresAtMs: p.expiresAtMs as number,
    keyIndex: p.keyIndex as number,
    maxUses: p.maxUses as number,
    salt: p.salt as Uint8Array,
  });
  const claims = { aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce };
  const challenge = form === 'ordinary' ? ordinaryChallenge(claims) : registeringChallenge(claims, { cred: passkeyCred(d.credentialId), alg: PASSKEY_ALG_ES256, key: d.key });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = 0x05;
  const sig = await d.sign(passkeySignedMessage(authData, clientData));
  return {
    form,
    id: base64UrlEncode(d.credentialId),
    authData: base64UrlEncode(authData),
    clientData: base64UrlEncode(clientData),
    sig: base64UrlEncode(sig),
    ...(form === 'registering' ? { key: { alg: PASSKEY_ALG_ES256, key: base64UrlEncode(d.key) } } : {}),
  };
}

const relay = (t: Tab, run: LoginRun, a: RelayPasskeyAnswer) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { passkey: a });

/** The window's answer to the notice in follow-up slot `n` (written to slot n + 1). */
function reply(t: Tab, run: LoginRun, n: number, payload: Parameters<Browser['backend']['writeRelay']>[2]): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}

async function notice(t: Tab, run: LoginRun, n: number) {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

interface Returning {
  b: Browser;
  d: Device;
  path: string;
  key: ReturnType<typeof walletOf>;
  sent: { path: string; body: Record<string, unknown> }[];
}

/**
 * A returning passkey wallet (its record on chain, its path opened) whose fingerprint records are on both providers and
 * in the API's lookup, in `state`. `app`: GET /v1/app's early switches (default both on); `recorded`: what the chain's
 * records hold (default the key's own addresses).
 */
function returning(o: { app?: Record<string, unknown> | null; state?: 'on_chain' | 'confirmed'; recorded?: Partial<Record<FingerprintChain, string>>; opened?: boolean } = {}): Returning {
  const b = new Browser();
  const d = esDevice();
  const path = pathOf(d);
  const key = walletOf(path);
  b.backend.app = { ...b.backend.app, loginMethods: ['google', 'passkey'], ...(o.app === null ? {} : (o.app ?? BOTH)) };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  b.backend.passkeyRecords.set(`${hexOf(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: hexOf(d.key) });
  if (o.opened !== false) b.backend.opened.add(identityKeyHex(SCOPE, 'passkey', subOf(d)));
  const recorded = { ...key, ...(o.recorded ?? {}) };
  const view = { generation: 1, entries: entriesFor(path, recorded) };
  for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? view : undefined));
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  b.backend.overrides.set('/v1/wallets/lookup', (call) => {
    sent.push({ path: call.path, body: call.body as Record<string, unknown> });
    return Promise.resolve(json(200, { known: true, path, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: recorded[chain], salt: saltHex(chain), state: o.state ?? 'confirmed' })), requestId: 'rq' }));
  });
  for (const route of EARLY_ROUTES.slice(1)) {
    b.backend.overrides.set(route, (call) => {
      sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      const body = call.body as Record<string, unknown>;
      return Promise.resolve(json(200, route.endsWith('confirm') ? { confirmed: Object.keys(body.addresses as object) } : route === WRITE ? { fingerprints: [] } : { reported: true }));
    });
  }
  return { b, d, path, key, sent };
}

/**
 * A tab whose /v1/login is held until the early check ended (`checked`), or the result was let through
 * (`untilReleased`), as a real derivation's seconds would hold it; the early hooks record what they are handed.
 */
async function tab(
  b: Browser,
  o: { results?: EarlyResult[]; outcomes?: EarlyOutcome[]; marks?: string[]; send?: boolean; works?: Promise<unknown>[]; untilReleased?: true; hold?: false; config?: VaultConfig; fakePerf?: true } = {},
): Promise<Tab> {
  let checked!: () => void;
  const done = new Promise<void>((r) => (checked = r));
  let releasedNow!: () => void;
  const released = new Promise<void>((r) => (releasedNow = r));
  let started = false;
  if (o.hold !== false) {
    b.backend.overrides.set('/v1/login', async () => {
      if (started) await (o.untilReleased ? released : done);
      await new Promise((r) => setTimeout(r, 5));
      return undefined;
    });
  }
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: PK_ENV,
    ...(o.config ? { config: o.config } : {}),
    ...(o.fakePerf ? { fakePerf: true } : {}),
    sdk: SDK,
    options: {
      earlyObserver: {
        onResult: (r, c) => {
          o.results?.push(r);
          if (o.send) {
            c.sentToPage(sendableAddresses(r).map((a) => a.chain));
            if (windowAddresses(r).length) c.shownInWindow();
          }
        },
        onOutcome: (x) => o.outcomes?.push(x),
      },
      earlyMark: (n) => {
        o.marks?.push(n);
        if (n === EARLY_MARKS.start) started = true;
        if (n === EARLY_MARKS.checked) checked();
        if (n === EARLY_MARKS.released) releasedNow();
      },
      earlyTrack: (w) => void o.works?.push(w),
    },
  });
  tabs.push(t);
  return t;
}

/** hana_login and the window's hello. */
async function start(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'passkey' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { run, pending };
}

/** A whole ordinary passkey sign-in of `d`. */
async function passkeyLogin(t: Tab, d: Device) {
  const { run, pending } = await start(t);
  await relay(t, run, await answer(d, run));
  const r = await pending;
  await persisted(t);
  return { run, reply: r };
}

async function idle(works: Promise<unknown>[]): Promise<void> {
  for (;;) {
    const n = works.length;
    await Promise.allSettled(works);
    await new Promise((r) => setTimeout(r, 0));
    if (works.length === n) return;
  }
}

const earlyCalls = (b: Browser) => b.backend.calls.filter((c) => EARLY_ROUTES.includes(c.path));
const fingerprintReads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_wallet_fingerprints');
const addressesOf = (r: { result?: unknown }) => (r.result as { addresses: Record<string, string> }).addresses;
const timingsOf = (r: { result?: unknown }) => (r.result as { timings?: Record<string, number> }).timings;
const loginBodyOf = (b: Browser) => b.backend.calls.find((c) => c.path === '/v1/login')!.body as Record<string, unknown>;
const msgCtx = (body: Record<string, unknown>) => ({ env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(body.sessionPublicKey as number[]), issuedAtMs: body.issuedAtMs as number });

describe('a passkey sign-in, instant sign-in off', { retry: 0 }, () => {
  it('not one extra request, no hook, no mark: the sign-in answers as before', async () => {
    const results: EarlyResult[] = [];
    const marks: string[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ app: null });
    const t = await tab(r.b, { results, marks, works });
    const { reply: out } = await passkeyLogin(t, r.d);
    expect(out.error).toBeUndefined();
    expect(addressesOf(out)).toMatchObject({ stellar: r.key.stellar, evm: r.key.evm });
    await t.waitUntil(() => r.b.backend.count('/v1/wallets/record') === 1, 'the record');
    await idle(works);
    expect(earlyCalls(r.b)).toEqual([]);
    expect(fingerprintReads(r.b)).toEqual([]);
    expect([results, marks]).toEqual([[], []]);
    expect(timingsOf(out)).not.toHaveProperty('early');
  });
});

describe('a passkey sign-in, instant sign-in on (D1088)', { retry: 0 }, () => {
  it('a returning wallet: the lookup carries the exact proof /v1/login gets, signed by the session key; the result is let through at `chain` on the passkey’s own path; `confirmed` after the key; the `early` timing', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const marks: string[] = [];
    const r = returning();
    // The result let through before the key (a release still reads the page's marks after the check): pinned here.
    const t = await tab(r.b, { results, outcomes, marks, untilReleased: true });
    const { reply: out } = await passkeyLogin(t, r.d);
    expect(out.error).toBeUndefined();
    expect(addressesOf(out)).toMatchObject({ stellar: r.key.stellar, evm: r.key.evm, near: r.key.near });
    await t.waitUntil(() => outcomes.length === 1, 'the outcome');
    const loginBody = loginBodyOf(r.b);
    // D1152: a lookup per candidate key may leave beside the check; the one the early part used carries the proof that passed.
    const lookup = r.sent.find((s) => s.path === '/v1/wallets/lookup' && s.body.jwt === loginBody.jwt)!.body;
    // The same session the sign-in opens; `jwt` is the passkey proof exactly as /v1/login carries it.
    for (const k of ['sessionPublicKey', 'expiresAtMs', 'salt', 'maxUses', 'keyIndex', 'jwt'] as const) expect(lookup[k], k).toEqual(loginBody[k]);
    expect((lookup.jwt as string).startsWith('passkey:')).toBe(true);
    expect(verifyWalletLookup(msgCtx(lookup), lookup.jwt as string, Uint8Array.from(lookup.signature as number[]))).toBe(true);
    expect(results).toHaveLength(1);
    const res = results[0]!;
    expect(res.kind === 'found' && res.addresses.map((a) => [a.chain, a.unverifiedAddress, a.recordState, a.displayable])).toEqual(FINGERPRINT_CHAINS.map((c) => [c, r.key[c], 'confirmed', true]));
    expect(res.page).toBe(true);
    expect(outcomes[0]).toMatchObject({ kind: 'confirmed', chains: [...FINGERPRINT_CHAINS] });
    // Each provider read alone, for the passkey's own path.
    expect(fingerprintReads(r.b).map((c) => c.endpoint).sort()).toEqual([ENV.rpc, RPC_FALLBACK].sort());
    expect(fingerprintReads(r.b).map((c) => (JSON.parse(Buffer.from(c.params.args_base64 as string, 'base64').toString()) as { path: string }).path)).toEqual([r.path, r.path]);
    expect(marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp, EARLY_MARKS.checked, EARLY_MARKS.released, EARLY_MARKS.settled]);
    // D1152: the lookup leaves beside the vault's own check (so before /v1/login); the early part itself after it.
    const calls = r.b.backend.calls.map((c) => c.path);
    expect(calls.indexOf('/v1/wallets/lookup')).toBeLessThan(calls.indexOf('/v1/login'));
    // Records already confirmed: nothing more is sent (a candidate whose request had not left when the check passed is never sent).
    expect(r.sent.filter((s) => s.path !== '/v1/wallets/lookup')).toEqual([]);
    expect(r.sent.length).toBeGreaterThanOrEqual(1);
    expect(r.sent.length).toBeLessThanOrEqual(2);
    const timings = timingsOf(out)!;
    expect(isTimings(timings)).toBe(true);
    expect(LOGIN_TIMING_DETAILS).toContain('early');
    expect(timings.early).toBeGreaterThanOrEqual(0);
  });

  it('records only `on_chain` (the second sign-in): the confirm follows the key, signed, for the passkey’s path; nothing reaches the page or the window', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ state: 'on_chain' });
    // The result let through before the key, as a real derivation's seconds would: holding /v1/login only until the
    // check ended left the release's own store read racing the key on a loaded machine (the result then dropped).
    const t = await tab(r.b, { results, works, untilReleased: true });
    const { reply: out } = await passkeyLogin(t, r.d);
    expect(out.error).toBeUndefined();
    await t.waitUntil(() => r.sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
    await idle(works);
    // The third-sign-in rule (decision 11, the Tech Lead's Q2): an `on_chain` record is let through but shows nothing.
    expect(results.map((x) => [sendableAddresses(x).length, windowAddresses(x).length])).toEqual([[0, 0]]);
    const c = r.sent.find((s) => s.path === '/v1/wallets/fingerprints/confirm')!.body;
    expect(c.addresses).toEqual({ stellar: r.key.stellar, evm: r.key.evm, near: r.key.near });
    expect(c.sessionPublicKey).toEqual(loginBodyOf(r.b).sessionPublicKey);
    const addresses = FINGERPRINT_CHAINS.map((chain) => ({ chain, address: r.key[chain] }));
    expect(verifyWalletConfirm({ ...msgCtx(c) }, addresses, Uint8Array.from(c.signature as number[]))).toBe(true);
    expect(r.sent.filter((s) => s.path === '/v1/wallets/fingerprints/confirm')).toHaveLength(1);
  });

  it('the first sign-in after the deploy (no record yet): the record is written once the sign-in is done, from the key’s own addresses, signed for the passkey’s path; nothing shown, no confirm', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning();
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) r.b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
    r.b.backend.overrides.set('/v1/wallets/lookup', (call) => {
      r.sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      return Promise.resolve(json(200, { known: false, requestId: 'rq' }));
    });
    r.b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: r.key[chain], state: 'pending', salt: saltHex(chain) })) });
    const t = await tab(r.b, { results, works });
    const { reply: out } = await passkeyLogin(t, r.d);
    expect(out.error).toBeUndefined();
    await t.waitUntil(() => r.sent.some((s) => s.path === WRITE), 'the write');
    await idle(works);
    expect(results).toEqual([]);
    const calls = r.b.backend.calls.map((c) => c.path);
    expect(calls.indexOf('/v1/login')).toBeLessThan(calls.indexOf('/v1/wallets/record'));
    expect(calls.indexOf('/v1/wallets/record')).toBeLessThan(calls.indexOf(WRITE));
    const w = r.sent.filter((s) => s.path === WRITE);
    expect(w).toHaveLength(1);
    const entries = (w[0]!.body.entries as { chain: FingerprintChain; entry: number[] }[]).map((e) => ({ chain: e.chain, entry: Uint8Array.from(e.entry) }));
    expect(entries.map((e) => e.chain)).toEqual(['stellar', 'evm', 'near']);
    for (const e of entries) expect(Array.from(e.entry)).toEqual(entriesFor(r.path, r.key).find((x) => x.chain === e.chain)!.entry);
    expect(w[0]!.body.sessionPublicKey).toEqual(loginBodyOf(r.b).sessionPublicKey);
    expect(verifyWalletFingerprintWrite(Uint8Array.from(w[0]!.body.sessionPublicKey as number[]), { signer: ENV.signer, path: r.path, generation: 1, derivationVersion: 1, entries }, Uint8Array.from(w[0]!.body.signature as number[]))).toBe(true);
    expect(r.sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm')).toBe(false);
    expect(timingsOf(out)).not.toHaveProperty('early');
  });

  it('a brand-new passkey (its sign-up): `new`, never an address; the record is written after the key', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ opened: false });
    r.b.backend.passkeyRecords.clear();
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) r.b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
    r.b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: r.key[chain], state: 'pending', salt: saltHex(chain) })) });
    const t = await tab(r.b, { results, works, hold: false });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run, 'registering'));
    const out = await pending;
    await persisted(t);
    expect(out.error).toBeUndefined();
    await t.waitUntil(() => r.sent.some((s) => s.path === WRITE), 'the write');
    await idle(works);
    expect(results.map((x) => x.kind)).toEqual(['new']);
    expect(timingsOf(out)).not.toHaveProperty('early');
  });

  it('a mismatch the page was sent stops the sign-in (`wallet_check_failed`) after the reports; the session revoked; no address answered', async () => {
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ recorded: { evm: WRONG.evm } });
    const t = await tab(r.b, { outcomes, works, send: true, untilReleased: true });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run));
    const out = await pending;
    expect(out.error?.code).toBe('wallet_check_failed');
    expect(out.result).toBeUndefined();
    expect(outcomes).toMatchObject([{ kind: 'mismatch', chains: ['evm'], refuse: true, pageEnd: 'discard' }]);
    expect(r.sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body)).toMatchObject([{ chain: 'evm', address: r.key.evm, sentToPage: true }]);
    expect(r.sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded').map((s) => s.body.reason)).toEqual(['mismatch']);
    expect(r.b.backend.count('/v1/sessions/revoke')).toBe(1);
    await idle(works);
    expect(r.b.backend.count('/v1/vault/shares')).toBe(0);
    expect(r.sent.some((s) => s.path === WRITE)).toBe(false);
  });

  it('a mismatch nothing was sent of: the sign-in finishes with the key’s addresses; the withdrawal names the key’s address; no record write', async () => {
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ recorded: { near: WRONG.near } });
    const t = await tab(r.b, { outcomes, works, untilReleased: true });
    const { reply: out } = await passkeyLogin(t, r.d);
    expect(out.error).toBeUndefined();
    expect(addressesOf(out)).toMatchObject({ near: r.key.near });
    await t.waitUntil(() => r.sent.some((s) => s.path === '/v1/wallets/fingerprints/withdraw'), 'the withdrawal');
    await idle(works);
    expect(outcomes).toMatchObject([{ kind: 'mismatch', chains: ['near'], refuse: false }]);
    expect(r.sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body)).toMatchObject([{ chain: 'near', address: r.key.near, sentToPage: false }]);
    expect(r.b.backend.count('/v1/sessions/revoke')).toBe(0);
    expect(r.sent.some((s) => s.path === WRITE)).toBe(false);
  });
});

describe('decision 4: nothing early while a passkey notice is unanswered (D1088)', { retry: 0 }, () => {
  const waiting = (effectiveAtMs: number) => ({ requested_by: 'ab'.repeat(32), requested_at_ms: effectiveAtMs - 7 * 86_400_000, effective_at_ms: effectiveAtMs, in_force: false, in_force_at_ms: null, recorded: false });

  it('a waiting removal: nothing early while its notice is open, and still nothing after `keep` (the Tech Lead, 2026-12-16): the held lookup dropped unseen (D1152), no other request, no read, no mark, no record write; the key’s addresses as today', async () => {
    const results: EarlyResult[] = [];
    const marks: string[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning();
    const effectiveAtMs = r.b.timers.now + 86_400_000;
    r.b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(r.d)), waiting(effectiveAtMs));
    r.b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: r.key[chain], state: 'pending', salt: saltHex(chain) })) });
    // The check held until the lookups (D1152) have left, so both are on the wire.
    holdCheck(r, { afterMs: 20 });
    const t = await tab(r.b, { results, marks, works, hold: false });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run));
    expect(await notice(t, run, 2)).toMatchObject({ t: 'passkey_check', result: 'removal_waiting', effectiveAtMs });
    await new Promise((res) => setTimeout(res, 50));
    // D1152: only the held lookup, sent beside the check (one per candidate key), dropped unseen at the notice.
    expect(earlyCalls(r.b).map((c) => c.path)).toEqual(['/v1/wallets/lookup', '/v1/wallets/lookup']);
    await reply(t, run, 2, { choice: 'keep' });
    const out = await pending;
    expect(out.error).toBeUndefined();
    expect(addressesOf(out)).toMatchObject({ stellar: r.key.stellar, evm: r.key.evm, near: r.key.near });
    await persisted(t);
    await t.waitUntil(() => r.b.backend.count('/v1/wallets/record') === 1, 'the record');
    await idle(works);
    await new Promise((res) => setTimeout(res, 20));
    // After `keep`: the held lookup dropped, no early part, so no lookup of its own either.
    expect(earlyCalls(r.b).map((c) => c.path)).toEqual(['/v1/wallets/lookup', '/v1/wallets/lookup']);
    expect(fingerprintReads(r.b)).toEqual([]);
    expect([results, marks]).toEqual([[], []]);
    expect(timingsOf(out)).not.toHaveProperty('early');
    expect(timingsOf(out)).not.toHaveProperty('earlyLead');
  });

  it('a removal in force: the sign-in is refused at its notice and nothing early is ever sent or read', async () => {
    const marks: string[] = [];
    const r = returning();
    const at = r.b.timers.now - 1000;
    r.b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(r.d)), { ...waiting(at), in_force: true, in_force_at_ms: at });
    const t = await tab(r.b, { marks });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run));
    expect(await notice(t, run, 2)).toMatchObject({ t: 'passkey_check', result: 'removed' });
    await reply(t, run, 2, { error: 'passkey_removed' });
    expect((await pending).error?.code).toBe('login_cancelled');
    // D1152: the held lookup only, dropped unseen.
    expect(earlyCalls(r.b).every((c) => c.path === '/v1/wallets/lookup')).toBe(true);
    expect(fingerprintReads(r.b)).toEqual([]);
    expect(marks).toEqual([]);
  });

  it('a proof the vault refuses (no record on chain): nothing early is started', async () => {
    const marks: string[] = [];
    const r = returning();
    r.b.backend.passkeyRecords.clear();
    const t = await tab(r.b, { marks });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run));
    expect(await notice(t, run, 2)).toMatchObject({ t: 'passkey_check' });
    await reply(t, run, 2, { error: 'passkey_cancelled' });
    expect((await pending).error).toBeDefined();
    // D1152: the held lookup only, dropped unseen.
    expect(earlyCalls(r.b).every((c) => c.path === '/v1/wallets/lookup')).toBe(true);
    expect(fingerprintReads(r.b)).toEqual([]);
    expect(marks).toEqual([]);
  });
});

// ---- D1152: the lookup leaves beside the vault's own passkey check, and is held until that check passes ----

const LOOKUP = '/v1/wallets/lookup';
const lookupsOf = (b: Browser) => b.backend.calls.filter((c) => c.path === LOOKUP);
const jwtOf = (c: { body: unknown }) => (c.body as { jwt: string }).jwt;
const isPasskeyRead = (body: { params?: Record<string, unknown> }) => body.params?.method_name === 'get_passkey';

/**
 * Holds the vault's check (its `get_passkey` reads) until a lookup has been sent and `afterMs` more have passed, or
 * `capMs` in all (so a lookup sent only after the check never hangs the test). `endedAt()`: the lookups sent when the
 * check ended (the early part's `start` mark comes right after it), and the early routes called by then.
 */
function holdCheck(r: Returning, o: { afterMs?: number; capMs?: number } = {}) {
  let open!: () => void;
  const opened = new Promise<void>((res) => (open = res));
  const cap = setTimeout(open, o.capMs ?? 1_500);
  void opened.then(() => clearTimeout(cap));
  r.b.backend.rpcGate = (body) => (isPasskeyRead(body) ? opened : undefined);
  const answer = r.b.backend.overrides.get(LOOKUP)!;
  r.b.backend.overrides.set(LOOKUP, (call) => {
    setTimeout(open, o.afterMs ?? 60);
    return answer(call);
  });
  return { open };
}

/** What the partner's page saw of a sign-in: every message on its port (events and the reply), as JSON. */
const pageSaw = (t: Tab) => JSON.stringify(t.portMessages);

/** A sign-in the vault's check refuses at its first notice, the window giving up: what the page saw, and the early part's traces. */
async function refused(app: Record<string, unknown> | null, setup: (r: Returning) => void, giveUp: Parameters<Browser['backend']['writeRelay']>[2]) {
  const marks: string[] = [];
  const results: EarlyResult[] = [];
  const works: Promise<unknown>[] = [];
  const r = returning({ app });
  setup(r);
  // The check held until the lookups have left (instant sign-in on), or 300 ms (off: none leaves), the same in both runs.
  holdCheck(r, { afterMs: 20, capMs: 300 });
  const t = await tab(r.b, { marks, results, works, hold: false });
  const { run, pending } = await start(t);
  await relay(t, run, await answer(r.d, run));
  const shown = await notice(t, run, 2);
  await reply(t, run, 2, giveUp);
  const out = await pending;
  await idle(works);
  await new Promise((res) => setTimeout(res, 20));
  return { r, t, out, shown, marks, results, saw: pageSaw(t) };
}

/** The page's view with this run's own ids and clock readings (the `ready` timings) taken out: all that may differ between two runs. */
function sameShape(saw: string): string {
  return saw.replace(/"timings":\{[^}]*\}/gu, '"timings":{…}').replace(/"(id|attempt|requestId|supportId)":"[^"]*"/gu, '"$1":"…"');
}

describe('a passkey sign-in, the page asking: the settings read for the release, and the lookup’s timings', { retry: 0 }, () => {
  it('the person took a while at the passkey sheet: the read starts with the answer, before the lookup; the release takes it with no read of its own; the lookup’s timings in the reply', async () => {
    const r = returning();
    const lookup = r.b.backend.overrides.get('/v1/wallets/lookup')!;
    r.b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      const res = (await lookup(call)) as Response;
      return json(200, { ...((await res.json()) as object), timings: { totalMs: 300, phases: { app: 9, ipLimit: 1, tokenCheck: 80, budgets: 90, standing: 100, rowsRead: 15, record: 8 } } });
    });
    const t = await tab(r.b, { untilReleased: true, fakePerf: true });
    await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
    const { run, pending } = await start(t);
    // The answer in hand is 6 s old (on the vault's monotonic clock) when the passkey's answer arrives: fresh, but less
    // than EARLY_PRIME_LEFT_MS left.
    t.browser.timers.perf += 6_000;
    const from = r.b.backend.calls.length;
    await relay(t, run, await answer(r.d, run));
    const out = await pending;
    await persisted(t);
    expect(out.error).toBeUndefined();
    const paths = r.b.backend.calls.slice(from).map((c) => c.path);
    expect(paths.filter((p) => p === '/v1/app')).toHaveLength(1);
    expect(paths.indexOf('/v1/app')).toBeLessThan(paths.indexOf('/v1/wallets/lookup'));
    expect(t.events.filter((e) => e.event === 'unconfirmedAddresses')).toHaveLength(1);
    const timings = timingsOf(out)!;
    expect(isTimings(timings)).toBe(true);
    expect(timings).toMatchObject({ lookupServer: 300, lookupServerGate: 9, lookupServerLimits: 1, lookupServerToken: 80, lookupServerBudgets: 90, lookupServerChain: 100, lookupServerReads: 15, lookupServerInsert: 8 });
    expect(timings.lookupRtt).toBeGreaterThanOrEqual(0);
  });
});

describe('D1152: the lookup leaves beside the vault’s own passkey check, held until that check passes', { retry: 0 }, () => {
  it('the lookup leaves before the check ends; the check passing hands the held answer to the early part as its own lookup (no second one); `earlyLead` shows the overlap', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning();
    holdCheck(r, { afterMs: 80 });
    let atStart: { lookups: number; early: string[]; reads: number } | null = null;
    const t = await tab(r.b, { results, works, untilReleased: true });
    const { run, pending } = await start(t);
    // The early part's `start` mark: the vault's check has passed (it is set right after it).
    const watch = setInterval(() => {
      if (atStart === null && results.length === 0 && fingerprintReads(r.b).length > 0) {
        // Fingerprint reads begin only with the early part, after the check: by then every candidate's lookup had left.
        atStart = { lookups: lookupsOf(r.b).length, early: earlyCalls(r.b).map((c) => c.path), reads: fingerprintReads(r.b).length };
      }
    }, 1);
    await relay(t, run, await answer(r.d, run));
    const out = await pending;
    clearInterval(watch);
    await persisted(t);
    await idle(works);
    expect(out.error).toBeUndefined();
    // Both candidate proofs' lookups left while the check was held; one of them carries the proof /v1/login got.
    expect(atStart).not.toBeNull();
    expect(atStart!.lookups).toBe(2);
    expect(atStart!.early.every((p) => p === LOOKUP)).toBe(true);
    const loginJwt = loginBodyOf(r.b).jwt as string;
    expect(lookupsOf(r.b).map(jwtOf)).toContain(loginJwt);
    // No second lookup: the early part used the held one.
    expect(lookupsOf(r.b)).toHaveLength(2);
    // The held answer, released at `chain` as before.
    expect(results).toHaveLength(1);
    expect(results[0]!.kind === 'found' && results[0]!.addresses.map((a) => a.unverifiedAddress)).toEqual(FINGERPRINT_CHAINS.map((c) => r.key[c]));
    const timings = timingsOf(out)!;
    expect(isTimings(timings)).toBe(true);
    // Sent at least the hold's 80 ms before the check ended.
    expect(timings.earlyLead).toBeGreaterThanOrEqual(70);
    expect(timings.early).toBeGreaterThanOrEqual(0);
  });

  it('a pk_live_ app: the held lookup is used just the same, and neither `earlyLead` nor any other timing is in the result', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning();
    holdCheck(r, { afterMs: 40 });
    const t = await tab(r.b, { results, works, untilReleased: true, config: makeConfig({ publishableKey: 'pk_live_1111111111111111111111' }) });
    const { reply: out } = await passkeyLogin(t, r.d);
    await idle(works);
    expect(out.error).toBeUndefined();
    expect(lookupsOf(r.b)).toHaveLength(2);
    expect(results.map((x) => x.kind)).toEqual(['found']);
    expect(timingsOf(out)).toBeUndefined();
  });

  it('no write starts before the check: while it runs only the lookups leave; the confirm follows the key', async () => {
    const works: Promise<unknown>[] = [];
    const r = returning({ state: 'on_chain' });
    holdCheck(r, { afterMs: 60 });
    const t = await tab(r.b, { works, untilReleased: true });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run));
    // While the check is held: lookups only, no provider read of the fingerprints, nothing written.
    await t.waitUntil(() => lookupsOf(r.b).length === 2, 'the held lookups');
    expect(earlyCalls(r.b).map((c) => c.path)).toEqual([LOOKUP, LOOKUP]);
    expect(fingerprintReads(r.b)).toEqual([]);
    expect(r.b.backend.count('/v1/login')).toBe(0);
    const out = await pending;
    expect(out.error).toBeUndefined();
    await t.waitUntil(() => r.sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
    await idle(works);
    const calls = r.b.backend.calls.map((c) => c.path);
    // Every request that writes comes after /v1/login (so after the check and the key); the lookups before it.
    for (const route of EARLY_ROUTES.filter((x) => x !== LOOKUP)) for (const [i, p] of calls.entries()) if (p === route) expect(i, route).toBeGreaterThan(calls.indexOf('/v1/login'));
    expect(r.sent.filter((s) => s.path === '/v1/wallets/fingerprints/confirm')).toHaveLength(1);
    expect(lookupsOf(r.b)).toHaveLength(2);
  });

  it('a check that fails (no record on chain): the held answer is dropped unseen; the page sees exactly what it sees with instant sign-in off', async () => {
    const clear = (r: Returning) => r.b.backend.passkeyRecords.clear();
    const on = await refused(BOTH, clear, { error: 'passkey_cancelled' });
    const off = await refused(null, clear, { error: 'passkey_cancelled' });
    expect(lookupsOf(on.r.b).length).toBeGreaterThan(0);
    expect(lookupsOf(off.r.b)).toHaveLength(0);
    for (const x of [on, off]) {
      expect(x.out.error?.code).toBeDefined();
      expect([x.marks, x.results]).toEqual([[], []]);
      expect(fingerprintReads(x.r.b)).toEqual([]);
      expect(earlyCalls(x.r.b).every((c) => c.path === LOOKUP)).toBe(true);
    }
    expect(on.out.error).toEqual(off.out.error);
    expect(on.shown).toEqual(off.shown);
    expect(sameShape(on.saw)).toBe(sameShape(off.saw));
  });

  it('a removed passkey: the held answer (even one that knows the wallet) is dropped unseen; the page sees exactly what it sees with instant sign-in off', async () => {
    const removed = (r: Returning) => {
      const at = r.b.timers.now - 1000;
      r.b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(r.d)), { requested_by: 'ab'.repeat(32), requested_at_ms: at - 7 * 86_400_000, effective_at_ms: at, in_force: true, in_force_at_ms: at, recorded: false });
    };
    const on = await refused(BOTH, removed, { error: 'passkey_removed' });
    const off = await refused(null, removed, { error: 'passkey_removed' });
    expect(on.shown).toMatchObject({ t: 'passkey_check', result: 'removed' });
    expect(lookupsOf(on.r.b).length).toBeGreaterThan(0);
    expect([on.marks, on.results]).toEqual([[], []]);
    expect(fingerprintReads(on.r.b)).toEqual([]);
    expect(earlyCalls(on.r.b).every((c) => c.path === LOOKUP)).toBe(true);
    expect(on.out.error).toEqual(off.out.error);
    expect(sameShape(on.saw)).toBe(sameShape(off.saw));
  });

  it('a sign-up (a registering answer): no lookup before the check; the early part’s own lookup after it, as before', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning({ opened: false });
    r.b.backend.passkeyRecords.clear();
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) r.b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
    r.b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: r.key[chain], state: 'pending', salt: saltHex(chain) })) });
    let atCheck = -1;
    let held = false;
    r.b.backend.rpcGate = (body) => {
      // The check's identity read of the new passkey, held 100 ms (time enough for any lookup sent beside the check to
      // leave): none has left by its end. Removing the sign-up guard of `passkeyCandidateProofs` fails this.
      if (held || body.params?.method_name !== 'get_identity') return undefined;
      held = true;
      return new Promise<void>((res) =>
        setTimeout(() => {
          atCheck = lookupsOf(r.b).length;
          res();
        }, 100),
      );
    };
    const t = await tab(r.b, { results, works, hold: false });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(r.d, run, 'registering'));
    const out = await pending;
    await persisted(t);
    expect(out.error).toBeUndefined();
    await t.waitUntil(() => r.sent.some((s) => s.path === WRITE), 'the write');
    await idle(works);
    expect(atCheck).toBe(0);
    expect(lookupsOf(r.b)).toHaveLength(1);
    expect(jwtOf(lookupsOf(r.b)[0]!)).toBe(loginBodyOf(r.b).jwt);
    expect(results.map((x) => x.kind)).toEqual(['new']);
    expect(timingsOf(out)).not.toHaveProperty('earlyLead');
  });

  it('an abort while the check runs: the held answer, arriving after, is dropped unseen; the page sees exactly what it sees with instant sign-in off', async () => {
    const run1 = async (app: Record<string, unknown> | null) => {
      const marks: string[] = [];
      const results: EarlyResult[] = [];
      const works: Promise<unknown>[] = [];
      const r = returning({ app });
      let openCheck!: () => void;
      const checkOpen = new Promise<void>((res) => (openCheck = res));
      let checking = false;
      r.b.backend.rpcGate = (body) => {
        if (!isPasskeyRead(body)) return undefined;
        checking = true;
        return checkOpen;
      };
      let answerLookups!: () => void;
      const lookupsAnswer = new Promise<void>((res) => (answerLookups = res));
      const known = r.b.backend.overrides.get(LOOKUP)!;
      r.b.backend.overrides.set(LOOKUP, async (call) => {
        await lookupsAnswer;
        return known(call);
      });
      const t = await tab(r.b, { marks, results, works, hold: false });
      const { run, pending } = await start(t);
      await relay(t, run, await answer(r.d, run));
      await t.waitUntil(() => checking && (app === null || lookupsOf(r.b).length === 2), 'the check under way');
      await new Promise((res) => setTimeout(res, 30));
      await t.request('hana_cancelLogin');
      const out = await pending;
      answerLookups();
      openCheck();
      await idle(works);
      await new Promise((res) => setTimeout(res, 30));
      return { r, out, marks, results, saw: pageSaw(t) };
    };
    const on = await run1(BOTH);
    const off = await run1(null);
    expect(on.out.error?.code).toBe('login_cancelled');
    expect(lookupsOf(on.r.b).length).toBeGreaterThan(0);
    expect([on.marks, on.results]).toEqual([[], []]);
    expect(fingerprintReads(on.r.b)).toEqual([]);
    expect(earlyCalls(on.r.b).every((c) => c.path === LOOKUP)).toBe(true);
    expect(on.out.error).toEqual(off.out.error);
    expect(sameShape(on.saw)).toBe(sameShape(off.saw));
  });

  it('a retried answer: the first answer’s held lookup is dropped (never used, even when it answers first); the early part sends its own lookup for the proof that passed', async () => {
    const results: EarlyResult[] = [];
    const works: Promise<unknown>[] = [];
    const r = returning();
    const stranger = esDevice();
    // The first answer's lookups answer `known` with a wallet the second answer's check never names: taking one would drop the result.
    const known = r.b.backend.overrides.get(LOOKUP)!;
    const strangerPath = pathOf(stranger);
    r.b.backend.overrides.set(LOOKUP, async (call) => {
      if (lookupsOf(r.b).length <= 2) return json(200, { known: true, path: strangerPath, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: WRONG[chain], salt: saltHex(chain), state: 'confirmed' })), requestId: 'rq' });
      return known(call);
    });
    holdCheck(r, { afterMs: 20 });
    const t = await tab(r.b, { results, works, untilReleased: true });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(stranger, run));
    expect(await notice(t, run, 2)).toMatchObject({ t: 'passkey_check' });
    const firstJwts = lookupsOf(r.b).map(jwtOf);
    expect(firstJwts).toHaveLength(2);
    await reply(t, run, 2, { passkey: await answer(r.d, run) });
    const out = await pending;
    await persisted(t);
    await idle(works);
    expect(out.error).toBeUndefined();
    const all = lookupsOf(r.b).map(jwtOf);
    expect(all).toHaveLength(3);
    expect(all[2]).toBe(loginBodyOf(r.b).jwt);
    expect(firstJwts).not.toContain(loginBodyOf(r.b).jwt);
    expect(results).toHaveLength(1);
    expect(results[0]!.kind === 'found' && results[0]!.addresses.map((a) => a.unverifiedAddress)).toEqual(FINGERPRINT_CHAINS.map((c) => r.key[c]));
    expect(timingsOf(out)).not.toHaveProperty('earlyLead');
  });
});
