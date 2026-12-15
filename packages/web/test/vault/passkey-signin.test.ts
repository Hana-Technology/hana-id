// docs/passkey-spec.md piece 6, PR 6-1: the vault's passkey path. A sign-in window (played here, as piece 6-2's window
// will run it) relays a passkey's answer; the vault finds the key, reads the record and the identity on both NEAR
// providers, builds and verifies the proof from its own claims, checks the path and any removal before anything is
// sent, and opens the wallet with the combined POST /v1/login only. None of it is reachable unless the env's build has
// passkeys, the app lists them and the page's SDK is PASSKEY_SDK_MIN or later: older SDKs never see a passkey.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type FollowNotice, type PasskeyRemovalChange, type RelayPasskeyAnswer, base64UrlDecode, base64UrlEncode, decryptRelayValue, followSlot, fromHex, identityKeyHex, isFollowNotice, linkChangeNonce, passkeySwitchLeg, sessionMessage, sha256, toHex, utf8, verifyEd25519 } from '@hana-id/core';
import {
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  type PasskeyAlg,
  decodePasskeyProof,
  ordinaryChallenge,
  passkeyAud,
  passkeyCkdPayload,
  passkeyChallengeText,
  passkeyCred,
  passkeyKeyFromSpki,
  passkeyKeyId,
  passkeySessionNonce,
  passkeySignedMessage,
  registeringChallenge,
} from '@hana-id/core/passkey';
import type { HanaEnv } from '../../src/hana-env.ts';
import { RSA_PASSKEYS_READ_MAX, isPasskeyLoginPath, passkeyOffered, parsePasskeyConfig, parsePasskeyRecord } from '../../src/vault/passkey.ts';
import { Browser, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, type LoginRun, PARTNER, RPC_FALLBACK, SCOPE, SUB, type Tab, apiError, emailClaims, emailIssuer, enableEmail, google, login, makeConfig, mpcAnswer, persisted, popupHello, readyTab, tokenClaims, waitLauncher } from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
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
const PK_EMAIL_ENV: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
const SDK = '0.8.0';
const OLD_SDKS = ['0.0.0', '0.5.2', '0.7.0'];

/** A browser whose app lists a passkey, whose scope's passkey client is in force and whose chain lists the auth origin. */
function passkeyBrowser(): Browser {
  const b = new Browser();
  b.backend.app = { ...b.backend.app, loginMethods: ['google', 'passkey'] };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  return b;
}

async function tab(browser: Browser, o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: PK_ENV, sdk: SDK, ...o });
  tabs.push(t);
  return t;
}

// ---- a device: a passkey's key and its answers, as navigator.credentials.get() returns them ----

interface Device {
  alg: PasskeyAlg;
  credentialId: Uint8Array;
  /** The public key in the identity rule's form. */
  key: Uint8Array;
  /** ES256: DER, as the browser returns it; RS256: the 256 raw bytes. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

function esDevice(credentialId: Uint8Array = crypto.getRandomValues(new Uint8Array(16))): Device {
  const priv = p256.utils.randomPrivateKey();
  return { alg: PASSKEY_ALG_ES256, credentialId, key: p256.getPublicKey(priv, true), sign: async (m) => p256.sign(sha256(m), priv, { prehash: false, lowS: true }).toDERRawBytes() };
}

async function rsDevice(credentialId: Uint8Array = crypto.getRandomValues(new Uint8Array(16))): Promise<Device> {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, false, ['sign', 'verify']);
  const { key } = passkeyKeyFromSpki(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
  return { alg: PASSKEY_ALG_RS256, credentialId, key, sign: async (m) => new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, Uint8Array.from(m))) };
}

const keyIdHex = (d: Device): string => toHex(passkeyKeyId(d.alg, d.key));
const credHex = (d: Device): string => toHex(passkeyCred(d.credentialId));
const subOf = keyIdHex;
const pathOf = (d: Device): string => `${SCOPE}#passkey#${subOf(d)}#0`;

/** The passkey's record on chain (as a registering proof writes it), and for RSA its entry in the list under `cred`. */
function record(b: Browser, d: Device): void {
  b.backend.passkeyRecords.set(`${credHex(d)}|${keyIdHex(d)}`, { alg: d.alg, key: toHex(d.key) });
  if (d.alg === PASSKEY_ALG_RS256) b.backend.rsaLists.set(credHex(d), [...(b.backend.rsaLists.get(credHex(d)) ?? []), keyIdHex(d)]);
}

interface AnswerOptions {
  form?: 'ordinary' | 'registering';
  /** The page the browser's statement names (default the auth origin). */
  origin?: string;
  /** Claims other than the vault's (a forged or stale challenge). */
  aud?: string;
  expiresAtMs?: number;
  nonce?: Uint8Array;
  flags?: number;
}

/** What the window relays: the device's answer to the challenge it built from the vault's parameters. */
async function answer(d: Device, run: LoginRun, o: AnswerOptions = {}): Promise<RelayPasskeyAnswer> {
  const p = run.params;
  const nonce =
    o.nonce ??
    passkeySessionNonce({
      signer: p.signer as string,
      scopeId: p.scopeId as string,
      sessionPublicKey: p.sessionPublicKey as Uint8Array,
      expiresAtMs: p.expiresAtMs as number,
      keyIndex: p.keyIndex as number,
      maxUses: p.maxUses as number,
      salt: p.salt as Uint8Array,
    });
  const claims = { aud: o.aud ?? passkeyAud(SCOPE), expiresAtMs: o.expiresAtMs ?? (p.passkeyExpiresAtMs as number), nonce };
  const form = o.form ?? 'ordinary';
  const challenge = form === 'ordinary' ? ordinaryChallenge(claims) : registeringChallenge(claims, { cred: passkeyCred(d.credentialId), alg: d.alg, key: d.key });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: o.origin ?? ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = o.flags ?? 0x05;
  const sig = await d.sign(passkeySignedMessage(authData, clientData));
  return {
    form,
    id: base64UrlEncode(d.credentialId),
    authData: base64UrlEncode(authData),
    clientData: base64UrlEncode(clientData),
    sig: base64UrlEncode(sig),
    ...(form === 'registering' ? { key: { alg: d.alg, key: base64UrlEncode(d.key) } } : {}),
  };
}

/** hana_login and the window's hello; its auth-params. */
async function start(t: Tab, params?: Record<string, unknown>): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', params);
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { run, pending };
}

const relay = (t: Tab, run: LoginRun, a: RelayPasskeyAnswer) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { passkey: a });

/** The window's answer to the notice in follow-up slot `n` (written to slot n + 1). */
function reply(t: Tab, run: LoginRun, n: number, payload: Parameters<Browser['backend']['writeRelay']>[2]): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

/** A whole ordinary passkey sign-in of `d`. */
async function passkeyLogin(t: Tab, d: Device, o: AnswerOptions = {}) {
  const { run, pending } = await start(t);
  await relay(t, run, await answer(d, run, o));
  const r = await pending;
  await persisted(t);
  return { run, reply: r };
}

/** The proof a /v1/login body carried, decoded. */
function proofIn(body: Record<string, unknown>) {
  const d = decodePasskeyProof(body.jwt as string);
  if (!d.ok) throw new Error(d.code);
  return d.proof;
}

const sessionPaths = (b: Browser): string[] => [...b.backend.sessions.values()].map((s) => s.path);
const viewCalls = (b: Browser, method: string) => b.backend.rpcCalls.filter((c) => (c.params as { method_name?: string }).method_name === method);

describe('a passkey sign-in (ES256)', () => {
  it('opens the passkey identity’s own wallet with the combined login, its session signature over the proof', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, reply: r } = await passkeyLogin(t, d);
    expect(r.error).toBeUndefined();
    expect(run.params.methods).toEqual(['google', 'passkey']);
    expect(run.params.passkeyExpiresAtMs).toBe(Math.floor(b.timers.now) + 600_000);
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
    // Always POST /v1/login: never /v1/sessions, whatever the flow.
    expect(b.backend.calls.filter((c) => c.path === '/v1/sessions')).toEqual([]);
    const [sent] = b.backend.passkeyLogins;
    expect(sent!.outcome).toBe('opened');
    const body = sent!.body;
    // The proof the vault built: this session's nonce, the scope's passkey audience, the end time it sent.
    const proof = proofIn(body);
    expect(proof.form).toBe('ordinary');
    expect(proof.aud).toBe(passkeyAud(SCOPE));
    expect(proof.expiresAtMs).toBe(run.params.passkeyExpiresAtMs);
    // Counter 1 over the passkey CKD payload (it covers the proof's exact text), as the contract checks it.
    const payload = passkeyCkdPayload(body.jwt as string, body.pk1 as string, body.pk2 as string);
    expect(await verifyEd25519(Uint8Array.from(body.sessionPublicKey as number[]), Uint8Array.from(body.signature as number[]), sessionMessage(1, payload))).toBe(true);
    // Both providers were asked for the record and the identity.
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) {
      expect(viewCalls(b, 'get_passkey').some((c) => c.endpoint === endpoint)).toBe(true);
      expect(viewCalls(b, 'get_identity').some((c) => c.endpoint === endpoint)).toBe(true);
      expect(viewCalls(b, 'get_passkey_config').some((c) => c.endpoint === endpoint)).toBe(true);
    }
  });

  it('the window gets `leave` at the chain step, and the partner page hears nothing about a passkey but the progress stage', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, pending } = await start(t);
    t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'passkey' }, origin: ENV.authOrigin, source: run.popup });
    await relay(t, run, await answer(d, run));
    expect((await notice(t, run, 2)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
    const stages = t.events.filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);
    expect(stages).toContain('passkey');
    expect(stages).not.toContain('google');
    // pk_test_ timings name the passkey's own stage (piece 6-2: the kind the progress stage already told), and nothing
    // else of the passkey reaches the page.
    const others = t.portMessages.filter((m) => !(typeof m === 'object' && m !== null && (m as { event?: string }).event === 'loginProgress'));
    const text = JSON.stringify(others);
    expect(text).toMatch(/"passkey":\d/u);
    expect(text).not.toMatch(/"google":\d/u);
    expect(text.replace(/"passkey(?:Prompt)?":[\d.]+/gu, '')).not.toContain('passkey');
    expect(JSON.stringify(others)).not.toContain(subOf(d));
  });

  it('a second sign-in of the same passkey opens the same wallet', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const first = await tab(b);
    const one = await passkeyLogin(first, d);
    const second = await tab(b);
    const two = await passkeyLogin(second, d);
    expect((two.reply.result as { addresses: unknown }).addresses).toEqual((one.reply.result as { addresses: unknown }).addresses);
    expect(sessionPaths(b)).toEqual([pathOf(d), pathOf(d)]);
  });
});

describe('recovery and the key check, as for a token', () => {
  it('a session opened meanwhile under this key (uses left): re-synced from NEAR, derived at the next counter', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.overrides.set('/v1/login', (call) => {
      b.backend.createSession({ ...(call.body as object), maxUses: 2 } as Record<string, unknown>, false, { provider: 'passkey', sub: subOf(d) });
      return apiError(409, 'session_exists');
    });
    const t = await tab(b, { config: makeConfig({ settings: { persistence: 'none' } }) });
    const { reply: r } = await passkeyLogin(t, d);
    expect(r.error).toBeUndefined();
    const derive = b.backend.calls.find((c) => c.path === '/v1/derive')!;
    expect((derive.body as { counter: number }).counter).toBe(1);
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('a key for another path fails its check (a compromised API)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.overrides.set('/v1/login', (call) => {
      const body = call.body as Record<string, unknown>;
      const result = mpcAnswer(body.pk1 as string, `${SCOPE}#google#attacker#0`);
      return new Response(JSON.stringify({ result, session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'rq' }), { status: 200 });
    });
    const t = await tab(b);
    expect((await passkeyLogin(t, d)).reply.error?.code).toBe('pairing_failed');
  });

  it('the split flow is never used, whatever the vault’s loginFlow says', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b, { loginFlow: 'split' });
    expect((await passkeyLogin(t, d)).reply.error).toBeUndefined();
    expect(b.backend.count('/v1/sessions')).toBe(0);
    expect(b.backend.count('/v1/login')).toBe(1);
  });
});

describe('a new passkey (the registering answer)', () => {
  it('“not ready” first (no record yet), then a registering answer opens a new wallet and the contract records the key', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'not_ready' });
    await reply(t, run, 2, { passkey: await answer(d, run, { form: 'registering' }) });
    expect((await notice(t, run, 4)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
    expect(proofIn(b.backend.passkeyLogins[0]!.body).form).toBe('registering');
    expect(b.backend.passkeyRecords.get(`${credHex(d)}|${keyIdHex(d)}`)).toEqual({ alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  });

  it('an RS256 passkey signs up, then signs in through the list under its id', async () => {
    const b = passkeyBrowser();
    const d = await rsDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run, { form: 'registering' }));
    expect((await pending).error).toBeUndefined();
    expect(b.backend.rsaLists.get(credHex(d))).toEqual([keyIdHex(d)]);
    const again = await tab(b);
    const r = await passkeyLogin(again, d);
    expect(r.reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d), pathOf(d)]);
    expect(viewCalls(b, 'get_rsa_passkeys').length).toBeGreaterThanOrEqual(2);
  });
});

describe('RS256: the list under a credential id', () => {
  it('skips other keys listed under the same id (anyone may add one), before and after the real one', { retry: 0 }, async () => {
    const b = passkeyBrowser();
    const id = crypto.getRandomValues(new Uint8Array(16));
    const [before, d, after] = await Promise.all([rsDevice(id), rsDevice(id), rsDevice(id)]);
    record(b, before!);
    record(b, d!);
    record(b, after!);
    const t = await tab(b);
    const r = await passkeyLogin(t, d!);
    expect(r.reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d!)]);
    // One record at a time, each on both providers, stopping at the one that verifies: the entry after it is never read.
    const read = viewCalls(b, 'get_passkey').map((c) => (JSON.parse(Buffer.from(String((c.params as { args_base64: string }).args_base64), 'base64').toString()) as { key_id: string }).key_id);
    expect(read).toEqual([keyIdHex(before!), keyIdHex(before!), keyIdHex(d!), keyIdHex(d!)]);
  });

  it(`reads at most ${RSA_PASSKEYS_READ_MAX} entries: a key listed after them is “not ready”`, async () => {
    const b = passkeyBrowser();
    const d = await rsDevice();
    const filler = Array.from({ length: RSA_PASSKEYS_READ_MAX }, (_, i) => toHex(sha256(utf8(`filler-${i}`))));
    b.backend.rsaLists.set(credHex(d), filler);
    record(b, d);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'not_ready' });
    expect(viewCalls(b, 'get_rsa_passkeys').every((c) => (JSON.parse(Buffer.from(String((c.params as { args_base64: string }).args_base64), 'base64').toString()) as { limit: number }).limit === RSA_PASSKEYS_READ_MAX)).toBe(true);
    await reply(t, run, 2, { error: 'passkey_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
  });

  it('a record filed under another key’s id is a doubt, never used', async () => {
    const b = passkeyBrowser();
    const d = await rsDevice();
    const other = await rsDevice(d.credentialId);
    b.backend.rsaLists.set(credHex(d), [keyIdHex(d)]);
    b.backend.passkeyRecords.set(`${credHex(d)}|${keyIdHex(d)}`, { alg: PASSKEY_ALG_RS256, key: toHex(other.key) });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'record_mismatch' });
    await reply(t, run, 2, { error: 'passkey_cancelled' });
    await pending;
    expect(b.backend.passkeyLogins).toEqual([]);
  });
});

describe('a provider’s failed read is made once more, after a pause (2026-12-15: a 429 said chain_unreadable)', () => {
  /** The passkey check's own views (the settings, the record, the passkey's identity). */
  const checkView = (body: { params: Record<string, unknown> }): string | null => {
    const m = body.params.method_name as string | undefined;
    if (m === 'get_passkey_config' || m === 'scope_for_client' || m === 'get_passkey') return m;
    if (m === 'get_identity' && (JSON.parse(Buffer.from(String(body.params.args_base64), 'base64').toString()) as { provider: string }).provider === 'passkey') return m;
    return null;
  };
  const argsOf = (c: { params: Record<string, unknown> }) => String(c.params.args_base64);
  /** Per view and arguments, how many requests `endpoint` got. */
  const asked = (b: Browser, endpoint: string): number[] => {
    const n = new Map<string, number>();
    for (const c of b.backend.rpcCalls) if (c.endpoint === endpoint && checkView(c)) n.set(`${String(c.params.method_name)}|${argsOf(c)}`, (n.get(`${String(c.params.method_name)}|${argsOf(c)}`) ?? 0) + 1);
    return [...n.values()];
  };

  it('a 429 (or a 503) on each view’s first request: the sign-in opens the wallet, each failed read asked once more on the same provider', async () => {
    for (const [endpoint, status] of [[ENV.rpc, 429], [RPC_FALLBACK, 503]] as const) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      const seen = new Set<string>();
      b.backend.rpcStatus = (body, at) => {
        const m = checkView(body);
        if (at !== endpoint || !m) return undefined;
        const key = `${m}|${argsOf(body)}`;
        if (seen.has(key)) return undefined;
        seen.add(key);
        return status;
      };
      const t = await tab(b);
      const { reply: r } = await passkeyLogin(t, d);
      expect(r.error).toBeUndefined();
      expect(sessionPaths(b)).toEqual([pathOf(d)]);
      expect(b.backend.rpcCalls.filter((c) => c.status === status).length).toBeGreaterThanOrEqual(4);
      // Every view of the check: twice on the provider that failed, once on the other (never asked in its place).
      expect(asked(b, endpoint).every((n) => n === 2)).toBe(true);
      expect(asked(b, endpoint === ENV.rpc ? RPC_FALLBACK : ENV.rpc).every((n) => n === 1)).toBe(true);
    }
  });

  it('a 429 twice is still chain_unreadable, and nothing is sent', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.rpcStatus = (body, at) => (at === ENV.rpc && body.params.method_name === 'get_passkey' ? 429 : undefined);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'chain_unreadable' });
    await reply(t, run, 2, { error: 'passkey_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
    expect(b.backend.sessions.size).toBe(0);
    // Each record asked exactly twice on the failing provider: one retry, never a third request.
    const onPrimary = viewCalls(b, 'get_passkey').filter((c) => c.endpoint === ENV.rpc);
    expect(onPrimary.length).toBeGreaterThan(0);
    expect(new Set(onPrimary.map(argsOf)).size * 2).toBe(onPrimary.length);
  });

  it('a disagreement is never asked again into a pass (with or without a failed read beside it)', async () => {
    for (const failToo of [false, true]) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      b.backend.viewLies.set(RPC_FALLBACK, (method) => (method === 'get_passkey' ? null : undefined));
      if (failToo) b.backend.rpcStatus = (body, at) => (at === ENV.rpc && body.params.method_name === 'get_passkey' && !b.backend.rpcCalls.some((c) => c.status === 429 && argsOf(c) === argsOf(body)) ? 429 : undefined);
      const t = await tab(b);
      const { run, pending } = await start(t);
      await relay(t, run, await answer(d, run));
      expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'providers_disagree' });
      await reply(t, run, 2, { error: 'passkey_cancelled' });
      await pending;
      expect(b.backend.passkeyLogins).toEqual([]);
      // The lying provider's answers were judged as they came: each asked once.
      const lied = viewCalls(b, 'get_passkey').filter((c) => c.endpoint === RPC_FALLBACK);
      expect(new Set(lied.map(argsOf)).size).toBe(lied.length);
    }
  });
});

describe('every doubt is a refusal before anything is sent', () => {
  async function refused(b: Browser, d: Device, o: AnswerOptions = {}, env: HanaEnv = PK_ENV): Promise<FollowNotice> {
    const t = await tab(b, { env });
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run, o));
    const n = await notice(t, run, 2);
    await reply(t, run, 2, { error: 'passkey_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
    expect(b.backend.sessions.size).toBe(0);
    return n;
  }

  it('the providers disagree about the record', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.viewLies.set(RPC_FALLBACK, (method) => (method === 'get_passkey' ? null : undefined));
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'providers_disagree' });
  });

  it('the providers disagree about the identity', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_identity' && args.provider === 'passkey' ? { key: identityKeyHex(SCOPE, 'passkey', args.sub as string), status: 'own', opened: true, account_epoch: 0 } : undefined));
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'providers_disagree' });
  });

  it('a provider is down (the settings are read once more, then refused)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.rpcDown.add(RPC_FALLBACK);
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'chain_unreadable' });
    expect(viewCalls(b, 'get_passkey_config').filter((c) => c.endpoint === ENV.rpc).length).toBe(2);
  });

  it('an env with one provider refuses every passkey', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    expect(await refused(b, d, {}, { ...PK_ENV, rpcFallback: undefined } as HanaEnv)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'one_provider' });
  });

  it('the scope’s passkey client is not in force', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.clientScopes.delete(`passkey|${passkeyAud(SCOPE)}`);
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'client_not_in_force' });
  });

  it('the chain lists no passkey domain', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.passkeyConfig = { origins: [], pending_origins: [] };
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'no_passkey_domain' });
  });

  it('a statement from another web address, even one the chain lists', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin], [RP_ID, 'https://other.auth.test']], pending_origins: [] };
    expect(await refused(b, d, { origin: 'https://other.auth.test' })).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'origin_not_this_env' });
  });

  it('a proof for another session, another audience or an end time the vault did not send', async () => {
    for (const o of [{ nonce: new Uint8Array(32).fill(7) }, { aud: 'passkey:other' }, { expiresAtMs: START_PLUS }]) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      const n = await refused(b, d, o);
      expect(n).toMatchObject({ t: 'passkey_check', result: expect.stringMatching(/^(unchecked|not_ready)$/u) });
    }
  });

  it('a passkey without user verification', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    expect(await refused(b, d, { flags: 0x01 })).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'user_not_verified' });
  });

  it('a passkey identity that the chain calls a member (no contract method makes one)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.link({ provider: 'google', sub: 'g1' }, { provider: 'passkey', sub: subOf(d) }, { active: true });
    expect(await refused(b, d)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'identity_unexpected' });
  });
});

const START_PLUS = 1_800_000_000_000 + 300_000;

describe('a removal, read before `leave`', () => {
  const retirement = (effectiveAtMs: number, inForce: boolean, recorded = false) => ({
    requested_by: 'ab'.repeat(32),
    requested_at_ms: effectiveAtMs - 7 * 86_400_000,
    effective_at_ms: effectiveAtMs,
    in_force: inForce,
    in_force_at_ms: inForce ? effectiveAtMs : null,
    recorded,
  });

  it('in force and recorded: the notice says so (the window then names the date, D1017 line 8); `{error}` ends the sign-in', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const at = b.timers.now - 86_400_000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), retirement(at, true, true));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'removed', effectiveAtMs: at, waitMs: 7 * 86_400_000, recorded: true });
    await reply(t, run, 2, { error: 'passkey_removed' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
  });

  it('waiting: the window is told before the wallet opens; `keep` goes on', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const effectiveAtMs = b.timers.now + 86_400_000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), retirement(effectiveAtMs, false));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'removal_waiting', effectiveAtMs, waitMs: 7 * 86_400_000 });
    expect(b.backend.passkeyLogins).toEqual([]);
    await reply(t, run, 2, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('waiting, but it took force (or is within a minute of it) while the notice was read: `keep` sends nothing, the window is told it is removed', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const effectiveAtMs = b.timers.now + 5 * 60_000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), retirement(effectiveAtMs, false));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'removal_waiting', effectiveAtMs, waitMs: 7 * 86_400_000 });
    b.timers.advance(4.5 * 60_000);
    await reply(t, run, 2, { choice: 'keep' });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_check', result: 'removed', effectiveAtMs, waitMs: 7 * 86_400_000 });
    await reply(t, run, 4, { error: 'passkey_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('in force: nothing is sent, the window is told, and a stop ends the sign-in', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const at = b.timers.now - 1000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), retirement(at, true));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'removed', effectiveAtMs: at, waitMs: 7 * 86_400_000 });
    // `keep` is no answer to a done removal.
    await reply(t, run, 2, { choice: 'keep' });
    expect((await pending).error?.code).toBe('token_invalid');
    expect(b.backend.passkeyLogins).toEqual([]);
  });

  it(`after three notices the sign-in ends with an existing code`, async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    for (const n of [2, 4, 6]) {
      expect(await notice(t, run, n)).toEqual({ t: 'passkey_check', result: 'not_ready' });
      await reply(t, run, n, { passkey: await answer(d, run) });
    }
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.passkeyLogins).toEqual([]);
  });
});

describe('piece 6-5: the passkey holder keeps the passkey, or removes the sign-in that asked', () => {
  const G = { provider: 'google', sub: 'g-backup' };
  const E = { provider: 'email', sub: 'e1.' + 'A'.repeat(43) };
  const keyOf = (r: { provider: string; sub: string }) => identityKeyHex(SCOPE, r.provider, r.sub);
  const waitingBy = (by: string, effectiveAtMs: number) => ({ requested_by: by, requested_at_ms: effectiveAtMs - 7 * 86_400_000, effective_at_ms: effectiveAtMs, in_force: false, in_force_at_ms: null, recorded: false });

  /** A passkey wallet with backups `members` (active), whose removal `by` asked; the window's first answer relayed. */
  async function waiting(o: { members?: { provider: string; sub: string }[]; by?: 'passkey' | number; effectiveAtMs?: (now: number) => number } = {}) {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const root = { provider: 'passkey', sub: subOf(d) };
    const members = o.members ?? [G];
    for (const m of members) b.backend.link(root, m, { active: true, effectiveAtMs: b.timers.now - 86_400_000 });
    const effectiveAtMs = o.effectiveAtMs ? o.effectiveAtMs(b.timers.now) : b.timers.now + 86_400_000;
    const by = o.by === 'passkey' ? keyOf(root) : keyOf(members[o.by ?? 0]!);
    b.backend.retirements.set(keyOf(root), waitingBy(by, effectiveAtMs));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    return { b, d, t, run, pending, root, effectiveAtMs };
  }

  /** The device's answer for a change: the challenge's nonce is the action's `link_change` nonce under `change`. */
  async function changeAnswer(d: Device, run: LoginRun, change: PasskeyRemovalChange, action: 'keep' | 'unlink', o: AnswerOptions = {}) {
    const member = action === 'keep' ? change.rootIk : (change.by as { ik: string }).ik;
    const nonce = base64UrlDecode(linkChangeNonce(ENV.signer, SCOPE, action === 'keep' ? 'cancel-retire-root' : 'unlink', fromHex(change.rootIk), fromHex(member), change.epoch, base64UrlDecode(change.salt)));
    return answer(d, run, { nonce, ...o });
  }

  const changeOf = (n: FollowNotice): PasskeyRemovalChange => {
    if (n.t !== 'passkey_check' || !n.change) throw new Error('no change offered');
    return n.change;
  };

  it('offers the change: the passkey’s identity key, the epoch, a fresh salt, and the Google backup that asked', async () => {
    const { b, run, t, root, effectiveAtMs } = await waiting();
    const n = await notice(t, run, 2);
    expect(n).toMatchObject({ t: 'passkey_check', result: 'removal_waiting', effectiveAtMs, waitMs: 7 * 86_400_000 });
    expect('self' in n).toBe(false);
    const c = changeOf(n);
    expect(c.rootIk).toBe(keyOf(root));
    expect(c.epoch).toBe(b.backend.accounts.get(keyOf(root))!.epoch);
    expect(base64UrlDecode(c.salt)).toHaveLength(32);
    expect(c.by).toEqual({ ik: keyOf(G), provider: 'google' });
    // No sub, no credential id, no key in the notice.
    expect(JSON.stringify(n)).not.toContain(root.sub);
    expect(b.backend.removalCalls).toEqual([]);
  });

  it('Keep this passkey: the proof over the cancel nonce is checked, sent once to /v1/link/retire/cancel, and the sign-in goes on', async () => {
    const { b, d, run, t, pending, root } = await waiting();
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
    expect(b.backend.removalCalls.map((x) => [x.path, x.outcome])).toEqual([['/v1/link/retire/cancel', 'stopped']]);
    const body = b.backend.removalCalls[0]!.body;
    expect(Object.keys(body).sort()).toEqual(['epoch', 'jwt', 'salt']);
    expect(body.epoch).toBe(c.epoch);
    expect(Uint8Array.from(body.salt as number[])).toEqual(base64UrlDecode(c.salt));
    // The vault's own claims: the scope's passkey audience, this sign-in's end time, the cancel nonce.
    const proof = proofIn(body);
    expect(proof.form).toBe('ordinary');
    expect(proof.aud).toBe(passkeyAud(SCOPE));
    expect(proof.expiresAtMs).toBe(run.params.passkeyExpiresAtMs);
    expect(b.backend.retirements.has(keyOf(root))).toBe(false);
    expect(b.backend.passkeyLogins).toEqual([]);
    await reply(t, run, 4, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('Remove that sign-in: the proof over the unlink nonce for that member goes to /v1/link/unlink; the removal is void with no backup left', async () => {
    const { b, d, run, t, pending, root } = await waiting();
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    expect(b.backend.removalCalls.map((x) => [x.path, x.outcome])).toEqual([['/v1/link/unlink', 'unlinked']]);
    expect(b.backend.removalCalls[0]!.body.memberKey).toBe(keyOf(G));
    expect(b.backend.accounts.get(keyOf(root))!.members).toEqual([]);
    await reply(t, run, 4, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('Remove that sign-in with another backup left: the removal still waits and is shown again, without that sign-in', async () => {
    const { b, d, run, t, pending, root, effectiveAtMs } = await waiting({ members: [G, E] });
    const c = changeOf(await notice(t, run, 2));
    expect(c.by).toEqual({ ik: keyOf(G), provider: 'google' });
    await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    await reply(t, run, 4, { choice: 'keep' });
    const again = await notice(t, run, 6);
    expect(again).toMatchObject({ t: 'passkey_check', result: 'removal_waiting', effectiveAtMs });
    const c2 = changeOf(again);
    expect(c2.by).toBeUndefined();
    expect(c2.epoch).toBe(b.backend.accounts.get(keyOf(root))!.epoch);
    expect(c2.salt).not.toBe(c.salt);
    await reply(t, run, 6, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c2, 'keep') } });
    expect(await notice(t, run, 8)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
    await reply(t, run, 8, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(b.backend.removalCalls.map((x) => x.outcome)).toEqual(['unlinked', 'stopped']);
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('the passkey asked itself: `self`, and nobody to remove', async () => {
    const { run, t } = await waiting({ by: 'passkey' });
    const n = await notice(t, run, 2);
    expect(n).toMatchObject({ t: 'passkey_check', result: 'removal_waiting', self: true });
    expect(changeOf(n).by).toBeUndefined();
  });

  it('an answer over another action’s nonce, or another passkey’s, is refused by the vault: nothing is sent, and Close goes on', async () => {
    for (const wrong of ['action', 'device'] as const) {
      const { b, d, run, t, pending, root, effectiveAtMs } = await waiting();
      const c = changeOf(await notice(t, run, 2));
      // "Keep" named, but signed over the unlink nonce; or signed by a device that isn't this sign-in's passkey.
      const other = esDevice();
      record(b, other);
      const a = wrong === 'action' ? await changeAnswer(d, run, c, 'unlink') : await changeAnswer(other, run, c, 'keep');
      await reply(t, run, 2, { removal: { action: 'keep', passkey: a } });
      expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'token_invalid' });
      expect(b.backend.removalCalls).toEqual([]);
      expect(b.backend.retirements.get(keyOf(root))).toMatchObject({ effective_at_ms: effectiveAtMs });
      await reply(t, run, 4, { choice: 'keep' });
      expect((await pending).error).toBeUndefined();
    }
  });

  it('a refusal before anything executed: the removal still waits (dated); Close goes on', async () => {
    const { b, d, run, t, pending, effectiveAtMs } = await waiting();
    b.backend.removalAnswer = () => ({ response: apiError(503, 'near_unavailable') });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'near_unavailable', effectiveAtMs, waitMs: 7 * 86_400_000 });
    await reply(t, run, 4, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
  });

  it('a contract refusal names its reason (`link_refused` → the reason)', async () => {
    const { b, d, run, t, effectiveAtMs } = await waiting();
    b.backend.removalAnswer = () => ({ response: apiError(422, 'link_refused', { reason: 'stale_epoch' }) });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'stale_epoch', effectiveAtMs, waitMs: 7 * 86_400_000 });
  });

  it('a lost answer that landed: the chain says the removal is gone, so it was stopped', async () => {
    const { b, d, run, t } = await waiting();
    b.backend.removalAnswer = () => ({ response: apiError(504, 'timeout'), landed: true });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
  });

  it('a send that can’t be told apart, the removal still waiting: unknown', async () => {
    const { b, d, run, t, effectiveAtMs } = await waiting();
    b.backend.removalAnswer = () => ({ response: apiError(409, 'link_in_flight') });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'link_in_flight', effectiveAtMs, waitMs: 7 * 86_400_000 });
  });

  it('Remove that sign-in refused: the reason, the removal still waiting; a lost answer that landed: done; one that can’t be told: unknown', async () => {
    {
      const { b, d, run, t, pending, root } = await waiting();
      b.backend.removalAnswer = () => ({ response: apiError(429, 'rate_limited') });
      const c = changeOf(await notice(t, run, 2));
      await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
      expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'refused', code: 'rate_limited' });
      expect(b.backend.accounts.get(keyOf(root))!.members.map((m) => m.key)).toEqual([keyOf(G)]);
      await reply(t, run, 4, { choice: 'keep' });
      expect((await pending).error).toBeUndefined();
    }
    {
      const { b, d, run, t } = await waiting();
      b.backend.removalAnswer = () => ({ response: apiError(504, 'timeout'), landed: true });
      const c = changeOf(await notice(t, run, 2));
      await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
      expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    }
    {
      const { b, d, run, t } = await waiting();
      b.backend.removalAnswer = () => ({ response: apiError(504, 'timeout') });
      const c = changeOf(await notice(t, run, 2));
      await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
      expect(await notice(t, run, 4)).toMatchObject({ t: 'passkey_removal', action: 'unlink', outcome: 'unknown', code: 'timeout' });
    }
  });

  it('a Remove answer to a removal the passkey itself asked (nobody offered to remove) is refused as changed; nothing is sent', async () => {
    const { b, d, run, t } = await waiting({ by: 'passkey' });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, { ...c, by: { ik: keyOf(G), provider: 'google' } }, 'unlink') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'refused', code: 'not_in_account' });
    expect(b.backend.removalCalls).toEqual([]);
  });

  it('someone else stopped it first: nothing to stop', async () => {
    const { b, d, run, t, root } = await waiting();
    const c = changeOf(await notice(t, run, 2));
    b.backend.retirements.delete(keyOf(root));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'none', code: 'no_removal' });
  });

  it('too late: the removal took force first; the window ends the sign-in, nothing opens', async () => {
    const { b, d, run, t, pending, root } = await waiting();
    const c = changeOf(await notice(t, run, 2));
    const at = b.timers.now - 1000;
    b.backend.retirements.set(keyOf(root), { ...waitingBy(keyOf(G), at), in_force: true, in_force_at_ms: at });
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'late', code: 'sign_in_removed', effectiveAtMs: at, waitMs: 7 * 86_400_000 });
    await reply(t, run, 4, { error: 'passkey_removed' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(sessionPaths(b)).toEqual([]);
    expect(b.backend.passkeyLogins).toEqual([]);
  });

  it('after a failed change, Close near the removal’s time opens nothing: the window is told it is removed', async () => {
    const { b, d, run, t, pending, effectiveAtMs } = await waiting({ effectiveAtMs: (now) => now + 5 * 60_000 });
    b.backend.removalAnswer = () => ({ response: apiError(429, 'rate_limited') });
    const c = changeOf(await notice(t, run, 2));
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toMatchObject({ t: 'passkey_removal', outcome: 'refused', code: 'rate_limited' });
    b.timers.advance(4.5 * 60_000);
    await reply(t, run, 4, { choice: 'keep' });
    expect(await notice(t, run, 6)).toEqual({ t: 'passkey_check', result: 'removed', effectiveAtMs, waitMs: 7 * 86_400_000 });
    await reply(t, run, 6, { error: 'passkey_removed' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(sessionPaths(b)).toEqual([]);
  });

  it('a waiting removal as the third notice still offers a change: its outcome is the fourth, and the sign-in finishes', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const root = { provider: 'passkey', sub: subOf(d) };
    b.backend.link(root, G, { active: true });
    b.backend.retirements.set(keyOf(root), waitingBy(keyOf(G), b.timers.now + 86_400_000));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    for (const n of [2, 4]) {
      expect(await notice(t, run, n)).toEqual({ t: 'passkey_check', result: 'not_ready' });
      if (n === 4) record(b, d);
      await reply(t, run, n, { passkey: await answer(d, run) });
    }
    const c = changeOf(await notice(t, run, 6));
    await reply(t, run, 6, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 8)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
    await reply(t, run, 8, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('a success the chain doesn’t show is not reported as done: the API’s 200 alone is “can’t tell”', async () => {
    for (const action of ['keep', 'unlink'] as const) {
      const { b, d, run, t, pending, effectiveAtMs } = await waiting();
      // The API says it worked, but nothing landed on chain.
      b.backend.removalAnswer = () => ({ response: new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }) });
      const c = changeOf(await notice(t, run, 2));
      await reply(t, run, 2, { removal: { action, passkey: await changeAnswer(d, run, c, action) } });
      expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action, outcome: 'unknown', code: 'unchecked' });
      await reply(t, run, 4, { choice: 'keep' });
      // Close goes on as Continue does: the removal still waits, the sign-in opens.
      expect((await pending).error).toBeUndefined();
      expect(effectiveAtMs).toBeGreaterThan(b.timers.now);
    }
  });

  it('a success the two providers disagree about is “can’t tell” too', async () => {
    for (const action of ['keep', 'unlink'] as const) {
      const { b, d, run, t } = await waiting();
      const c = changeOf(await notice(t, run, 2));
      // The fallback still shows the removal (or the member), whatever the primary says.
      const before = { identity: null as unknown, account: null as unknown };
      b.backend.viewLies.set(RPC_FALLBACK, (method) => {
        if (method === 'get_identity' && before.identity) return before.identity;
        if (method === 'get_account' && before.account) return before.account;
        return undefined;
      });
      before.identity = b.backend.identityView('passkey', subOf(d));
      before.account = b.backend.accountView('passkey', subOf(d));
      await reply(t, run, 2, { removal: { action, passkey: await changeAnswer(d, run, c, action) } });
      expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action, outcome: 'unknown', code: 'unchecked' });
      expect(b.backend.removalCalls).toHaveLength(1);
    }
  });

  it('a failed stop that finds another removal than the one offered waiting: can’t tell', async () => {
    const { b, d, run, t, root } = await waiting();
    const c = changeOf(await notice(t, run, 2));
    // Ours ended and a new one began (another requested time) before the answer was lost.
    const later = b.timers.now + 2 * 86_400_000;
    b.backend.retirements.set(keyOf(root), waitingBy(keyOf(G), later));
    b.backend.removalAnswer = () => ({ response: apiError(504, 'timeout') });
    await reply(t, run, 2, { removal: { action: 'keep', passkey: await changeAnswer(d, run, c, 'keep') } });
    expect(await notice(t, run, 4)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'timeout', effectiveAtMs: later, waitMs: 7 * 86_400_000 });
  });

  it('Remove that sign-in with another backup left and no notice left: Close signs in as Continue does', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const root = { provider: 'passkey', sub: subOf(d) };
    for (const m of [G, E]) b.backend.link(root, m, { active: true, effectiveAtMs: b.timers.now - 86_400_000 });
    b.backend.retirements.set(keyOf(root), waitingBy(keyOf(G), b.timers.now + 86_400_000));
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    for (const n of [2, 4]) {
      expect(await notice(t, run, n)).toEqual({ t: 'passkey_check', result: 'not_ready' });
      if (n === 4) record(b, d);
      await reply(t, run, n, { passkey: await answer(d, run) });
    }
    const c = changeOf(await notice(t, run, 6));
    await reply(t, run, 6, { removal: { action: 'unlink', passkey: await changeAnswer(d, run, c, 'unlink') } });
    expect(await notice(t, run, 8)).toEqual({ t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    await reply(t, run, 8, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
    expect(b.backend.retirements.get(keyOf(root))).toBeDefined();
  });

  it('no change is offered when the providers disagree about the account; a change answer to such a notice is refused', async () => {
    const w = await waiting();
    w.b.backend.viewLies.set(RPC_FALLBACK, (method) => (method === 'get_account' ? null : undefined));
    const n = await notice(w.t, w.run, 2);
    expect(n).toMatchObject({ t: 'passkey_check', result: 'removal_waiting' });
    expect('change' in n).toBe(false);
    await reply(w.t, w.run, 2, { removal: { action: 'keep', passkey: await answer(w.d, w.run) } });
    expect((await w.pending).error?.code).toBe('token_invalid');
    expect(w.b.backend.removalCalls).toEqual([]);
  });
});

describe('“Use another way” after a check (D1035, the Tech Lead’s decision)', () => {
  /** The switch leg of the notice in `at`: its first slot, and its follow-up key. */
  const legOf = (run: LoginRun, at: number) => passkeySwitchLeg(run.params.followKey as Uint8Array, at);
  const googleToken = (t: Tab, run: LoginRun, over: Record<string, unknown> = {}) => g.token(tokenClaims(run.params, over, t.browser.timers.now));

  /** A passkey sign-in up to its first `passkey_check` (`not_ready`: no record), then `{choice: 'other'}`. */
  async function switched(b: Browser, o: Parameters<typeof readyTab>[1] = {}) {
    const d = esDevice();
    const t = await tab(b, o);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'not_ready' });
    await reply(t, run, 2, { choice: 'other' });
    return { d, t, run, pending, leg: legOf(run, 2) };
  }

  it('goes on as a fresh Google sign-in on the leg’s own slot: the Google wallet, nothing of the passkey', async () => {
    const b = passkeyBrowser();
    const { d, t, run, pending, leg } = await switched(b);
    t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'google' }, origin: ENV.authOrigin, source: run.popup });
    await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { idToken: await googleToken(t, run) });
    const r = await pending;
    // The page's progress ends on the leg's token after Google, never on Google.
    const stages = t.events.filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);
    expect(stages.lastIndexOf('token')).toBeGreaterThan(stages.indexOf('google'));
    expect(stages.indexOf('google')).toBeGreaterThan(-1);
    expect(r.error).toBeUndefined();
    await persisted(t);
    expect(sessionPaths(b)).toEqual([`${SCOPE}#google#${SUB}#0`]);
    expect(sessionPaths(b)).not.toContain(pathOf(d));
    expect(b.backend.passkeyLogins).toEqual([]);
    // No follow-up slot of the login is written after the answer (an app without email: a Google sign-in has none).
    expect(b.backend.relayWrites).not.toContain(followSlot(run.params.followKey as Uint8Array, 4).id);
  });

  it('pk_test_ timings hold Google’s stages, never the passkey’s, and still add up', async () => {
    const b = passkeyBrowser();
    const { t, run, pending, leg } = await switched(b);
    await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { idToken: await googleToken(t, run) });
    expect((await pending).error).toBeUndefined();
    const text = JSON.stringify(t.portMessages);
    expect(text).toMatch(/"google":\d/u);
    expect(text).not.toMatch(/"passkey(?:Prompt)?":/u);
  });

  it('the token is checked from scratch: the login’s own nonce only (not the passkey’s), and its audience', async () => {
    const passkeyNonce = (run: LoginRun) => {
      const p = run.params;
      return passkeySessionNonce({ signer: p.signer as string, scopeId: p.scopeId as string, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
    };
    for (const over of [{ nonce: 'passkey' }, { nonce: 'f'.repeat(64) }, { aud: 'other.apps.googleusercontent.com', azp: 'other.apps.googleusercontent.com' }]) {
      const b = passkeyBrowser();
      const { t, run, pending, leg } = await switched(b);
      const claims = over.nonce === 'passkey' ? { nonce: toHex(passkeyNonce(run)) } : over;
      await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { idToken: await googleToken(t, run, claims) });
      expect((await pending).error?.code, JSON.stringify(over)).toBeDefined();
      expect(b.backend.sessions.size).toBe(0);
    }
  });

  it('a passkey answer on the leg is refused (no second passkey attempt, no second switch)', async () => {
    const b = passkeyBrowser();
    const { d, run, pending, leg } = await switched(b);
    record(b, d);
    await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { passkey: await answer(d, run) });
    expect((await pending).error?.code).toBe('token_invalid');
    expect(b.backend.passkeyLogins).toEqual([]);
    expect(b.backend.sessions.size).toBe(0);
  });

  it('a token written anywhere but the leg’s slot is never read: the login’s spent slot, the next follow-up slot', async () => {
    const b = passkeyBrowser();
    const { t, run, pending, leg } = await switched(b);
    const token = await googleToken(t, run);
    await b.backend.writeRelay(followSlot(run.params.followKey as Uint8Array, 4).id, run.params.relayKey as Uint8Array, { idToken: token });
    await b.backend.writeRelay(followSlot(leg.followKey, 1).id, run.params.relayKey as Uint8Array, { idToken: token });
    await new Promise((r) => setTimeout(r, 300));
    expect(b.backend.sessions.size).toBe(0);
    await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { idToken: token });
    expect((await pending).error).toBeUndefined();
  });

  it('an email app: the leg has its own follow-up channel (the vault’s notices on the leg’s key, none on the login’s)', async () => {
    const b = passkeyBrowser();
    enableEmail(b.backend, issuer);
    b.backend.app = { ...b.backend.app, loginMethods: ['google', 'email', 'passkey'] };
    const { t, run, pending, leg } = await switched(b, { env: PK_EMAIL_ENV });
    expect(run.params.methods).toEqual(['google', 'email', 'passkey']);
    await b.backend.writeRelay(leg.id, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    expect(sessionPaths(b)).toEqual([`${SCOPE}#email#${EMAIL_SUB}#0`]);
    const n = await decryptRelayValue(run.params.relayKey as Uint8Array, followSlot(leg.followKey, 2).id, await b.backend.takeRelay(followSlot(leg.followKey, 2).id), isFollowNotice);
    expect(n.t).toBe('leave');
    expect(b.backend.relayWrites).not.toContain(followSlot(run.params.followKey as Uint8Array, 4).id);
  });

  it('only after “not ready” (where the window offers it): after a removal, in force or waiting, it is refused', async () => {
    for (const inForce of [true, false]) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      const at = inForce ? b.timers.now - 1000 : b.timers.now + 86_400_000;
      b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), {
        requested_by: 'ab'.repeat(32),
        requested_at_ms: at - 7 * 86_400_000,
        effective_at_ms: at,
        in_force: inForce,
        in_force_at_ms: inForce ? at : null,
        recorded: false,
      });
      const t = await tab(b);
      const { run, pending } = await start(t);
      await relay(t, run, await answer(d, run));
      expect((await notice(t, run, 2)) as { result: string }).toMatchObject({ t: 'passkey_check', result: inForce ? 'removed' : 'removal_waiting' });
      await reply(t, run, 2, { choice: 'other' });
      expect((await pending).error?.code, String(inForce)).toBe('token_invalid');
      // Nothing was switched: the leg is never read, nothing opened.
      await b.backend.writeRelay(legOf(run, 2).id, run.params.relayKey as Uint8Array, { idToken: await googleToken(t, run) });
      expect(b.backend.sessions.size).toBe(0);
      expect(b.backend.passkeyLogins).toEqual([]);
    }
  });

  it('only as the answer to a passkey check: in the login’s first slot it is refused', async () => {
    const b = passkeyBrowser();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { choice: 'other' });
    expect((await pending).error?.code).toBe('token_invalid');
    expect(b.backend.sessions.size).toBe(0);
  });

  it('only from the window over the follow-up channel: an answer under any other key is no answer', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await answer(d, run));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'not_ready' });
    // The right slot (the API sees its id), the wrong relay key: only the window and the vault hold the login's.
    await b.backend.writeRelay(followSlot(run.params.followKey as Uint8Array, 3).id, new Uint8Array(32).fill(9), { choice: 'other' });
    const r = await pending;
    expect(r.error?.code).not.toBeUndefined();
    expect(b.backend.sessions.size).toBe(0);
    // Nothing was switched: the leg is never read.
    await b.backend.writeRelay(legOf(run, 2).id, run.params.relayKey as Uint8Array, { idToken: await googleToken(t, run) });
    expect(b.backend.sessions.size).toBe(0);
  });

  it('old SDKs: never offered a passkey, so never a check to answer; `other` in their first slot is refused', async () => {
    for (const sdk of OLD_SDKS) {
      const b = passkeyBrowser();
      const t = await tab(b, { sdk });
      const { run, pending } = await start(t);
      expect(run.params).not.toHaveProperty('passkeyExpiresAtMs');
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { choice: 'other' });
      expect((await pending).error?.code).toBe('token_invalid');
    }
  });
});

describe('the gate: a passkey only behind every lock', () => {
  it(`old SDKs (${OLD_SDKS.join(', ')}) are never offered one, never sent one, and a relayed answer is refused`, async () => {
    for (const sdk of OLD_SDKS) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      const t = await tab(b, { sdk });
      const { run, pending } = await start(t);
      expect(run.params, sdk).not.toHaveProperty('methods');
      expect(run.params, sdk).not.toHaveProperty('passkeyExpiresAtMs');
      expect(run.params, sdk).not.toHaveProperty('followKey');
      t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'passkey' }, origin: ENV.authOrigin, source: run.popup });
      await relay(t, run, await answer(d, run, { expiresAtMs: b.timers.now + 600_000 }));
      expect((await pending).error?.code, sdk).toBe('token_invalid');
      expect(b.backend.passkeyLogins, sdk).toEqual([]);
      expect(JSON.stringify(t.portMessages), sdk).not.toContain('passkey');
      // A Google sign-in in the same app goes on as before.
      const again = await tab(b, { sdk });
      const r = await login(again, g);
      expect(r.reply.error, sdk).toBeUndefined();
      expect(JSON.stringify(again.portMessages), sdk).not.toContain('passkey');
    }
  });

  it('old SDKs never reopen a passkey wallet’s saved session, and leave it for the newer page', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    await passkeyLogin(t, d);
    t.close();
    for (const sdk of OLD_SDKS) {
      const old = await tab(b, { sdk });
      expect((await old.request('hana_account')).error?.code, sdk).toBe(4100);
      expect(JSON.stringify(old.portMessages), sdk).not.toContain('passkey');
    }
    const fresh = await tab(b);
    expect((await fresh.request('hana_account')).error).toBeUndefined();
  });

  it('the switch off (no passkey domain in the build), or the app not listing it: nothing offered, an answer refused', async () => {
    for (const [env, methods] of [
      [{ ...PK_ENV, passkey: undefined } as HanaEnv, ['google', 'passkey']],
      [PK_ENV, ['google']],
    ] as const) {
      const b = passkeyBrowser();
      b.backend.app = { ...b.backend.app, loginMethods: [...methods] };
      const d = esDevice();
      record(b, d);
      const t = await tab(b, { env });
      const { run, pending } = await start(t);
      expect(run.params).not.toHaveProperty('methods');
      await relay(t, run, await answer(d, run, { expiresAtMs: b.timers.now + 600_000 }));
      expect((await pending).error?.code).toBe('token_invalid');
      expect(b.backend.passkeyLogins).toEqual([]);
    }
  });

  it('a page that asks for Google by name is offered Google only', async () => {
    const b = passkeyBrowser();
    const t = await tab(b);
    const { run, pending } = await start(t, { method: 'google' });
    expect(run.params).not.toHaveProperty('passkeyExpiresAtMs');
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token({ iss: 'https://accounts.google.com', azp: 'shared.apps.googleusercontent.com', aud: 'shared.apps.googleusercontent.com', sub: '1', iat: Math.floor(b.timers.now / 1000), exp: Math.floor(b.timers.now / 1000) + 3600, nonce: run.params.nonce, jti: 'j' }) });
    expect((await pending).error).toBeUndefined();
  });

  it('a Google sign-in where a passkey was offered runs as before: no follow-up channel, the same wallet', async () => {
    const b = passkeyBrowser();
    const t = await tab(b);
    const r = await login(t, g);
    expect(r.reply.error).toBeUndefined();
    expect(r.run.params.methods).toEqual(['google', 'passkey']);
    expect(sessionPaths(b)).toEqual([`${SCOPE}#google#110248495921238986420#0`]);
    expect(b.backend.passkeyLogins).toEqual([]);
  });

  it('passkeyOffered: every lock', () => {
    const app = { loginMethods: ['google', 'passkey'] as const };
    expect(passkeyOffered(PK_ENV, { loginMethods: [...app.loginMethods] }, '0.8.0', undefined)).toBe(true);
    expect(passkeyOffered(PK_ENV, { loginMethods: [...app.loginMethods] }, '0.9.1', undefined)).toBe(true);
    for (const sdk of [...OLD_SDKS, '0.7.9', undefined, null, 'x']) expect(passkeyOffered(PK_ENV, { loginMethods: [...app.loginMethods] }, sdk, undefined), String(sdk)).toBe(false);
    expect(passkeyOffered({ ...PK_ENV, passkey: undefined }, { loginMethods: [...app.loginMethods] }, '0.8.0', undefined)).toBe(false);
    expect(passkeyOffered(PK_ENV, { loginMethods: ['google'] }, '0.8.0', undefined)).toBe(false);
    expect(passkeyOffered(PK_ENV, { loginMethods: [...app.loginMethods] }, '0.8.0', 'google')).toBe(false);
    // A passkey domain that is not the auth origin's exact host.
    expect(passkeyOffered({ ...PK_ENV, passkey: { rpId: 'test' } }, { loginMethods: [...app.loginMethods] }, '0.8.0', undefined)).toBe(false);
  });
});

describe('what the vault takes from the chain', () => {
  it('parses the passkey settings and records strictly', () => {
    expect(parsePasskeyConfig({ origins: [['a.test', 'https://a.test']], pending_origins: [{ rp_id: 'b.test', origin: 'https://b.test', effective_at_ms: 5 }] })).toEqual({
      origins: [{ rpId: 'a.test', origin: 'https://a.test' }],
      pending: [{ rpId: 'b.test', origin: 'https://b.test', effectiveAtMs: 5 }],
    });
    for (const bad of [null, { origins: 'x' }, { origins: [['a']] }, { origins: [], pending_origins: [{ rp_id: 'a' }] }, { origins: Array.from({ length: 5 }, () => ['a', 'b']) }]) expect(() => parsePasskeyConfig(bad)).toThrow();
    expect(parsePasskeyRecord(null)).toBeNull();
    expect(parsePasskeyRecord({ alg: 1, key: 'ab' })).toEqual({ alg: 1, key: Uint8Array.of(0xab) });
    for (const bad of [{ alg: 3, key: 'ab' }, { alg: 1, key: 'AB' }, { alg: 1, key: 'abc' }, { alg: 1 }, 'x']) expect(() => parsePasskeyRecord(bad)).toThrow();
  });

  it('an addition to the passkey domains counts 60 s after its time', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    b.backend.passkeyConfig = { origins: [], pending_origins: [{ rp_id: RP_ID, origin: ENV.authOrigin, effective_at_ms: b.timers.now - 61_000 }] };
    const t = await tab(b);
    expect((await passkeyLogin(t, d)).reply.error).toBeUndefined();
    const b2 = passkeyBrowser();
    record(b2, d);
    b2.backend.passkeyConfig = { origins: [], pending_origins: [{ rp_id: RP_ID, origin: ENV.authOrigin, effective_at_ms: b2.timers.now - 1_000 }] };
    const t2 = await tab(b2);
    const { run, pending } = await start(t2);
    await relay(t2, run, await answer(d, run));
    expect(await notice(t2, run, 2)).toEqual({ t: 'passkey_check', result: 'unchecked', code: 'no_passkey_domain' });
    await reply(t2, run, 2, { error: 'passkey_cancelled' });
    await pending;
  });

  it('isPasskeyLoginPath: the identity rule’s sub, this scope, key index digits', () => {
    const sub = 'ab'.repeat(32);
    expect(isPasskeyLoginPath(`${SCOPE}#passkey#${sub}#0`, SCOPE)).toBe(true);
    for (const p of [`x${SCOPE}#passkey#${sub}#0`, `${SCOPE}#passkey#${sub.toUpperCase()}#0`, `${SCOPE}#passkey#${sub}x#0`, `${SCOPE}#google#${sub}#0`, `${SCOPE}#passkey#${sub}#`]) expect(isPasskeyLoginPath(p, SCOPE), p).toBe(false);
  });
});

// ---- piece 6-3: the SDK's part (a passkey asked for by name; hana.account()'s passkeyRemoval) ----

describe('hana.login({method: "passkey"}) (piece 6-3)', () => {
  it('opens the window on its passkey step: a passkey offered and named, its end time, the follow-up key; the sign-in goes on', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, pending } = await start(t, { method: 'passkey' });
    expect(run.params.methods).toEqual(['google', 'passkey']);
    expect(run.params.method).toBe('passkey');
    expect(run.params.passkeyExpiresAtMs).toBe(Math.floor(b.timers.now) + 600_000);
    expect(run.params.followKey).toBeInstanceOf(Uint8Array);
    expect(run.params).not.toHaveProperty('emailHint');
    await relay(t, run, await answer(d, run));
    expect((await pending).error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([pathOf(d)]);
  });

  it('with email on too: all three offered, the passkey named, no email hint', async () => {
    const b = passkeyBrowser();
    enableEmail(b.backend, issuer);
    b.backend.app = { ...b.backend.app, loginMethods: ['google', 'email', 'passkey'] };
    const t = await tab(b, { env: { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } } });
    const { run, pending } = await start(t, { method: 'passkey' });
    expect(run.params.methods).toEqual(['google', 'email', 'passkey']);
    expect(run.params.method).toBe('passkey');
    expect(run.params).not.toHaveProperty('emailHint');
    await t.request('hana_cancelLogin');
    expect((await pending).error?.code).toBe('login_cancelled');
  });

  it('where no passkey is offered (old SDKs, the switch off, the app not listing it): login_method_unavailable, no window parameters', async () => {
    const cases: [string, Browser, HanaEnv, string][] = [
      ...OLD_SDKS.map((sdk): [string, Browser, HanaEnv, string] => [`sdk ${sdk}`, passkeyBrowser(), PK_ENV, sdk]),
      ['switch off', passkeyBrowser(), { ...PK_ENV, passkey: undefined } as HanaEnv, SDK],
    ];
    const noApp = passkeyBrowser();
    noApp.backend.app = { ...noApp.backend.app, loginMethods: ['google'] };
    cases.push(['app without passkeys', noApp, PK_ENV, SDK]);
    for (const [what, b, env, sdk] of cases) {
      const t = await tab(b, { env, sdk });
      const r = await t.request('hana_login', { method: 'passkey' });
      expect(r.error?.code, what).toBe('login_method_unavailable');
      expect(b.backend.passkeyLogins, what).toEqual([]);
      expect(sessionPaths(b), what).toEqual([]);
    }
  });

  it('passkeyOffered: a passkey named passes every lock; a token method named never offers one', () => {
    const app = { loginMethods: ['google', 'passkey'] as ('google' | 'passkey')[] };
    expect(passkeyOffered(PK_ENV, app, '0.8.0', 'passkey')).toBe(true);
    for (const named of ['google', 'email']) expect(passkeyOffered(PK_ENV, app, '0.8.0', named), named).toBe(false);
    for (const sdk of OLD_SDKS) expect(passkeyOffered(PK_ENV, app, sdk, 'passkey'), sdk).toBe(false);
    expect(passkeyOffered({ ...PK_ENV, passkey: undefined }, app, '0.8.0', 'passkey')).toBe(false);
    expect(passkeyOffered(PK_ENV, { loginMethods: ['google'] }, '0.8.0', 'passkey')).toBe(false);
  });
});

describe('hana.account()’s passkeyRemoval (piece 6-3)', () => {
  const MEMBER = { provider: 'email', sub: 'member-1' };
  const retirement = (requestedBy: string, effectiveAtMs: number, o: { inForce?: boolean; recorded?: boolean } = {}) => ({
    requested_by: requestedBy,
    requested_at_ms: effectiveAtMs - 7 * 86_400_000,
    effective_at_ms: effectiveAtMs,
    in_force: o.inForce ?? false,
    in_force_at_ms: o.inForce ? effectiveAtMs : null,
    recorded: o.recorded ?? false,
  });

  /** A passkey wallet signed in, with an email backup; `root` is the passkey's identity key. */
  async function wallet(): Promise<{ b: Browser; t: Tab; root: string; d: Device }> {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    await passkeyLogin(t, d);
    b.backend.link({ provider: 'passkey', sub: subOf(d) }, MEMBER, { active: true, effectiveAtMs: b.timers.now - 1000 });
    return { b, t, root: identityKeyHex(SCOPE, 'passkey', subOf(d)), d };
  }

  /** A fresh read (past the vault's 5 s cache). */
  async function account(t: Tab) {
    t.browser.timers.advance(6_000);
    return t.request('hana_account');
  }

  it('none: null beside the methods; read on both providers', async () => {
    const { b, t } = await wallet();
    const r = await account(t);
    expect(r.result).toEqual({
      methods: [
        { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
        { provider: 'email', status: 'active', effectiveAtMs: expect.any(Number), root: false },
      ],
      passkeyRemoval: null,
    });
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) expect(viewCalls(b, 'get_account').some((c) => c.endpoint === endpoint), endpoint).toBe(true);
  });

  it('a passkey wallet without a backup (no account on chain): null', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    await passkeyLogin(t, d);
    expect((await account(t)).result).toEqual({ methods: [{ provider: 'passkey', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
  });

  it('waiting, asked by the backup: its kind and the date, nothing else (no key, no sub)', async () => {
    const { b, t, d } = await wallet();
    const at = b.timers.now + 86_400_000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), retirement(identityKeyHex(SCOPE, MEMBER.provider, MEMBER.sub), at));
    const r = await account(t);
    expect((r.result as { passkeyRemoval: unknown }).passkeyRemoval).toEqual({ effectiveAtMs: at, requestedByKind: 'email', inForce: false, final: false });
    const sent = JSON.stringify(t.portMessages);
    expect(sent).not.toContain(subOf(d));
    expect(sent).not.toContain(identityKeyHex(SCOPE, MEMBER.provider, MEMBER.sub));
  });

  it('asked by the passkey itself; by a sign-in no longer in the wallet (null)', async () => {
    const { b, t, root } = await wallet();
    const at = b.timers.now + 86_400_000;
    b.backend.retirements.set(root, retirement(root, at));
    expect(((await account(t)).result as { passkeyRemoval: unknown }).passkeyRemoval).toEqual({ effectiveAtMs: at, requestedByKind: 'passkey', inForce: false, final: false });
    b.backend.retirements.set(root, retirement('cd'.repeat(32), at));
    expect(((await account(t)).result as { passkeyRemoval: unknown }).passkeyRemoval).toEqual({ effectiveAtMs: at, requestedByKind: null, inForce: false, final: false });
  });

  it('in force, then recorded on chain (final)', async () => {
    const { b, t, root } = await wallet();
    const member = identityKeyHex(SCOPE, MEMBER.provider, MEMBER.sub);
    const at = b.timers.now - 1000;
    b.backend.retirements.set(root, retirement(member, at, { inForce: true }));
    expect(((await account(t)).result as { passkeyRemoval: unknown }).passkeyRemoval).toEqual({ effectiveAtMs: at, requestedByKind: 'email', inForce: true, final: false });
    b.backend.retirements.set(root, retirement(member, at, { inForce: true, recorded: true }));
    expect(((await account(t)).result as { passkeyRemoval: unknown }).passkeyRemoval).toEqual({ effectiveAtMs: at, requestedByKind: 'email', inForce: true, final: true });
  });

  it('the providers disagree, or one is down: an error, never a guess', async () => {
    const { b, t, root } = await wallet();
    b.backend.retirements.set(root, retirement(root, b.timers.now + 86_400_000));
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' ? { root: { provider: 'passkey', sub: args.sub }, members: [], epoch: 0, unlinked: [] } : undefined));
    const lied = await account(t);
    expect(lied.error?.code).toBe('api_unavailable');
    expect(lied.result).toBeUndefined();
    b.backend.viewLies.clear();
    b.backend.rpcDown.add(RPC_FALLBACK);
    expect((await account(t)).error?.code).toBe('api_unavailable');
    b.backend.rpcDown.clear();
    expect((await account(t)).error).toBeUndefined();
  });

  it('a Google wallet: null to an SDK that takes passkeys, no key at all to an older one', async () => {
    for (const sdk of [SDK, ...OLD_SDKS]) {
      const b = passkeyBrowser();
      const t = await tab(b, { sdk });
      await login(t, g);
      const r = await account(t);
      const methods = [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }];
      expect(r.result, sdk).toEqual(sdk === SDK ? { methods, passkeyRemoval: null } : { methods });
    }
  });
});

describe('key export for a passkey’s wallet (D1041): the vault names the passkey, the export window asks for it', () => {
  const LABEL = 'Export key in Journear Passport';

  /** hana_export, the launcher's click, the window's hello: the context it gets. */
  async function exportContext(t: Tab, chain: 'stellar' | 'evm' | 'near' = 'stellar') {
    const reply = t.request('hana_export', { chain });
    await waitLauncher(t, LABEL);
    t.launcher.click();
    const w = t.opened.at(-1)!;
    t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
    const ctx = await w.next('hana:export-context');
    return { ctx, w, reply };
  }

  it('opens the export window with the passkey identity’s `sub` beside the usual public values, to the auth origin only', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { reply: signedIn } = await passkeyLogin(t, d);
    const addresses = (signedIn.result as { addresses: { stellar: string } }).addresses;
    const { ctx, w, reply } = await exportContext(t);
    expect(w.url).toBe(`${ENV.authOrigin}/export`);
    expect(ctx).toEqual({
      v: 1,
      t: 'hana:export-context',
      pk: makeConfig().publishableKey,
      appName: 'Partner',
      parentOrigin: PARTNER,
      scopeId: SCOPE,
      signer: ENV.signer,
      keyIndex: 0,
      chain: 'stellar',
      address: addresses.stellar,
      sessionExpiresAtMs: expect.any(Number),
      passkeySub: subOf(d),
    });
    expect(w.posted.every((m) => m.targetOrigin === ENV.authOrigin)).toBe(true);
    expect((await reply).result).toBeNull();
    // The partner's page hears nothing of the passkey: the export's answer is null and no event names the `sub`.
    expect(JSON.stringify(t.portMessages)).not.toContain(subOf(d));
    // The vault itself made no login for it, and asked the device nothing (it never calls WebAuthn).
    expect(b.backend.passkeyLogins).toHaveLength(1);
  });

  it('a Google wallet’s context in the same build is exactly the message it was (no `passkeySub`)', async () => {
    const b = passkeyBrowser();
    const t = await tab(b);
    const { reply: signedIn } = await login(t, g);
    expect(signedIn.error).toBeUndefined();
    const { ctx, reply } = await exportContext(t, 'evm');
    expect((await reply).result).toBeNull();
    expect(Object.keys(ctx).sort()).toEqual(['address', 'appName', 'chain', 'keyIndex', 'parentOrigin', 'pk', 'scopeId', 'sessionExpiresAtMs', 'signer', 't', 'v']);
  });

  it('an older SDK’s page, or a build with the switch off, has no passkey session to export: refused as signed out, no window', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    await passkeyLogin(t, d);
    t.close();
    for (const o of [...OLD_SDKS.map((sdk) => ({ sdk })), { env: { ...PK_ENV, passkey: undefined } as HanaEnv }]) {
      const old = await tab(b, o);
      expect((await old.request('hana_export', { chain: 'stellar' })).error?.code, JSON.stringify(o)).toBe(4100);
      expect(old.opened).toEqual([]);
      expect(JSON.stringify(old.portMessages)).not.toContain('passkey');
    }
  });

  it('the session’s end reaches a passkey wallet’s export window as every other’s (`hana:export-end`)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    await passkeyLogin(t, d);
    const { w, reply } = await exportContext(t);
    await reply;
    await t.request('hana_logout');
    expect(await w.next('hana:export-end')).toEqual({ v: 1, t: 'hana:export-end' });
  });
});
