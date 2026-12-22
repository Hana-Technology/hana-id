// @vitest-environment happy-dom
// Passport Home's passkey (piece 6-6, D1039): the prompt and the proof Home builds and checks itself (the record and the
// passkey domains read on both providers, this env's domain and the auth origin's own address), a later prompt of the
// sign-in's passkey only, the wallets read on both providers, and "Keep this passkey" (one prompt, one request, the
// removal flow's chosen words for every outcome).
import { ApiError, CANCEL_RETIRE_ROOT_ACTION, base64UrlDecode, base64UrlEncode, fromHex, identityKeyHex, linkChangeNonce, parseIdentityView, toHex } from '@hana-id/core';
import { PASSKEY_ALG_ES256, PASSKEY_HOME_AUD, decodePasskeyProof, ordinaryChallenge, passkeyAud, passkeyCred, passkeyKeyId, verifyPasskeyProofFor } from '@hana-id/core/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerClock } from '../../src/auth/clock.ts';
import { dom } from '../../src/auth/dom.ts';
import { type HomeIdentity, homeApi } from '../../src/auth/home-api.ts';
import { exportPath } from '../../src/auth/export-path.ts';
import { CANCEL_TEXT } from '../../src/auth/home-link-cancel.ts';
import { HOME_PASSKEY_TEXT, type KnownPasskey, homePasskeyOffered, homePasskeyProof, homeSignInClaims, isPasskeyWallet, passkeyRemovedIn, readPasskeyWallets } from '../../src/auth/home-passkey.ts';
import { type HomePasskeyKeep, keepChecked, keepOutcome, keepReason, startHomePasskeyKeep } from '../../src/auth/home-passkey-keep.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, resetDom } from './helpers.ts';
import { SoftAuthenticator, type SoftPasskey } from './passkey-helpers.ts';

const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, passkey: { rpId: RP_ID } });
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const S = 'scope1';

const keyIdOf = (p: SoftPasskey): Uint8Array => passkeyKeyId(PASSKEY_ALG_ES256, p.key);
const subOf = (p: SoftPasskey): string => toHex(keyIdOf(p));

/** The chain as both providers answer it (a second that differs, or fails, when set). */
class Chain {
  readonly records = new Map<string, { alg: number; key: string }>();
  config: unknown = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  readonly identities = new Map<string, unknown>();
  readonly calls: { which: string; method: string; args: Record<string, unknown> }[] = [];
  /** Changes what the second provider answers (a lying or stale one). */
  second: ((method: string, args: Record<string, unknown>, answer: unknown) => unknown) | null = null;
  noSecond = false;

  record(p: SoftPasskey): void {
    this.records.set(`${toHex(passkeyCred(p.id))}|${subOf(p)}`, { alg: PASSKEY_ALG_ES256, key: toHex(p.key) });
  }

  identity(scopeId: string, p: SoftPasskey, o: { status?: 'own' | 'pending'; opened?: boolean; retirement?: unknown } = {}): void {
    const sub = subOf(p);
    this.identities.set(`${scopeId}|${sub}`, {
      key: identityKeyHex(scopeId, 'passkey', sub),
      status: o.status ?? 'own',
      opened: o.opened ?? true,
      root: o.status === 'pending' ? { provider: 'google', sub: 'g1' } : null,
      effective_at_ms: null,
      account_epoch: 3,
      ...(o.retirement === undefined ? {} : { retirement: o.retirement }),
    });
  }

  answer(method: string, a: Record<string, unknown>): unknown {
    if (method === 'get_passkey') return this.records.get(`${a.cred}|${a.key_id}`) ?? null;
    if (method === 'get_passkey_config') return this.config;
    if (method === 'get_identity') {
      return this.identities.get(`${a.scope_id}|${a.sub}`) ?? { key: identityKeyHex(a.scope_id as string, a.provider as string, a.sub as string), status: 'own', opened: false, root: null, effective_at_ms: null, account_epoch: 0 };
    }
    throw new Error(`unexpected view ${method}`);
  }

  near(): Pick<NearReader, 'independent'> {
    const at = (which: string) => async (method: string, args: unknown) => {
      const a = args as Record<string, unknown>;
      this.calls.push({ which, method, args: a });
      const v = this.answer(method, a);
      return which === 'second' && this.second ? this.second(method, a, v) : v;
    };
    return {
      independent: (signer) => {
        expect(signer).toBe(ENV.signer);
        return this.noSecond ? null : { primary: at('primary'), second: at('second') };
      },
    };
  }
}

/** A page with WebAuthn: the software authenticator answering for the auth origin. */
function webAuthnWindow(auth: SoftAuthenticator): FakeWindow {
  const win = new FakeWindow('/home', '');
  Object.assign(win, { PublicKeyCredential: function PublicKeyCredential() {}, navigator: { credentials: auth } });
  return win;
}

const homeClaims = (): { aud: string; nonce: Uint8Array; expiresAtMs: number } => ({ aud: PASSKEY_HOME_AUD, nonce: crypto.getRandomValues(new Uint8Array(32)), expiresAtMs: T0 + 15 * 60_000 });

let chain: Chain;
let auth: SoftAuthenticator;
let passkey: SoftPasskey;

beforeEach(async () => {
  resetDom();
  chain = new Chain();
  auth = new SoftAuthenticator(RP_ID, ENV.authOrigin);
  await auth.create({ publicKey: { rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } });
  passkey = auth.passkeys[0]!;
  chain.record(passkey);
});
afterEach(() => vi.restoreAllMocks());

const deps = (win = webAuthnWindow(auth), env: HanaEnv = PK_ENV) => ({ win, env, near: chain.near(), now: () => T0 });

describe('homePasskeyOffered: only a passkey domain on the auth origin’s own host, with the API’s switch', () => {
  it('needs the build’s passkey domain, the auth origin’s host as that domain, and `passkeySignIn`', () => {
    expect(homePasskeyOffered(PK_ENV, true)).toBe(true);
    expect(homePasskeyOffered(PK_ENV, false)).toBe(false);
    expect(homePasskeyOffered(ENV, true)).toBe(false);
    expect(homePasskeyOffered({ ...PK_ENV, passkey: { rpId: 'other.test' } }, true)).toBe(false);
  });
});

describe('homePasskeyProof: Home’s sign-in proof, built and checked on the page', () => {
  it('asks the device for exactly the challenge of its claims (rpId, user verification, any passkey), and returns a proof the core verifier takes', async () => {
    const claims = homeClaims();
    const kept = Uint8Array.from(claims.nonce);
    const out = await homePasskeyProof(deps(), claims);
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    const [options] = auth.of('get');
    const pk = options!.publicKey!;
    expect(pk.rpId).toBe(RP_ID);
    expect(pk.userVerification).toBe('required');
    expect(pk.allowCredentials).toBeUndefined();
    expect(new Uint8Array(pk.challenge as ArrayBuffer)).toEqual(ordinaryChallenge({ aud: PASSKEY_HOME_AUD, expiresAtMs: claims.expiresAtMs, nonce: kept }));
    // The caller's nonce is zeroed; the proof names the audience, the nonce and the end.
    expect(claims.nonce.every((b) => b === 0)).toBe(true);
    const verified = await verifyPasskeyProofFor(out.proof, { nowMs: T0, origins: [{ rpId: RP_ID, origin: ENV.authOrigin }], record: () => ({ alg: PASSKEY_ALG_ES256, key: passkey.key }) }, { aud: PASSKEY_HOME_AUD, nonce: kept });
    expect(verified.ok).toBe(true);
    expect(out.sub).toBe(subOf(passkey));
    expect(toHex(out.passkey.id)).toBe(toHex(passkey.id));
    expect(toHex(out.passkey.cred)).toBe(toHex(passkeyCred(passkey.id)));
    const decoded = decodePasskeyProof(out.proof);
    expect(decoded.ok && decoded.proof.form).toBe('ordinary');
    // The record and the settings were read on both providers.
    for (const method of ['get_passkey', 'get_passkey_config']) {
      expect(chain.calls.filter((c) => c.method === method).map((c) => c.which)).toEqual(expect.arrayContaining(['primary', 'second']));
    }
  });

  it('the Home sign-in’s claims: `hana-home`, the Home key’s nonce bytes and the sign-in’s own end (D1032)', () => {
    const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const c = homeSignInClaims({ nonce, expiresAtMs: T0 + 900_000 });
    expect(c.aud).toBe('hana-home');
    expect(toHex(c.nonce)).toBe(toHex(base64UrlDecode(nonce)));
    expect(c.expiresAtMs).toBe(T0 + 900_000);
  });

  it('a closed sheet or no passkey is `cancelled`; a SecurityError is `security`; neither reads the chain', async () => {
    auth.refusals.push('NotAllowedError');
    expect(await homePasskeyProof(deps(), homeClaims())).toEqual({ kind: 'cancelled', code: 'webauthn_notallowed' });
    auth.refusals.push('AbortError');
    expect((await homePasskeyProof(deps(), homeClaims())).kind).toBe('cancelled');
    auth.refusals.push('SecurityError');
    expect(await homePasskeyProof(deps(), homeClaims())).toEqual({ kind: 'security', code: 'webauthn_security' });
    expect(chain.calls.filter((c) => c.method === 'get_passkey')).toEqual([]);
  });

  it('no WebAuthn in the browser: `no_webauthn`, and nothing is asked', async () => {
    expect(await homePasskeyProof(deps(new FakeWindow('/home', '')), homeClaims())).toEqual({ kind: 'no_webauthn' });
  });

  it('a passkey whose record isn’t on the chain is `not_ready` (W20)', async () => {
    chain.records.clear();
    expect(await homePasskeyProof(deps(), homeClaims())).toEqual({ kind: 'not_ready' });
  });

  it('every doubt is `unchecked`: providers that disagree, one provider, settings without this domain, an answer from another web address, an env without passkeys', async () => {
    chain.second = (method, _a, v) => (method === 'get_passkey' ? null : v);
    expect((await homePasskeyProof(deps(), homeClaims())).kind).toBe('unchecked');
    chain.second = null;
    chain.noSecond = true;
    expect(await homePasskeyProof(deps(), homeClaims())).toEqual({ kind: 'unchecked', code: 'one_provider' });
    chain.noSecond = false;
    chain.config = { origins: [['other.test', 'https://other.test']], pending_origins: [] };
    expect((await homePasskeyProof(deps(), homeClaims())).kind).toBe('unchecked');
    chain.config = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
    const elsewhere = new SoftAuthenticator(RP_ID, 'https://evil.test');
    elsewhere.passkeys.push(passkey);
    expect((await homePasskeyProof(deps(webAuthnWindow(elsewhere)), homeClaims())).kind).toBe('unchecked');
    expect(await homePasskeyProof(deps(webAuthnWindow(auth), ENV), homeClaims())).toEqual({ kind: 'unchecked', code: 'passkeys_off' });
  });

  it('a provider’s failed read (a 429) is made once more after a pause: failing once passes', async () => {
    let failures = 1;
    chain.second = (method, _a, v) => {
      if (method === 'get_passkey' && failures-- > 0) throw new Error('NEAR RPC HTTP 429');
      return v;
    };
    expect((await homePasskeyProof(deps(), homeClaims())).kind).toBe('ok');
    const seconds = () => chain.calls.filter((c) => c.method === 'get_passkey' && c.which === 'second');
    expect(seconds().length).toBe(chain.calls.filter((c) => c.method === 'get_passkey' && c.which === 'primary').length + 1);
    chain.second = null;
  });

  it('a provider’s failed read (a 429) is made once more after a pause: failing twice is `chain_unreadable`', async () => {
    chain.calls.length = 0;
    chain.second = (method, _a, v) => {
      if (method === 'get_passkey_config') throw new Error('NEAR RPC HTTP 429');
      return v;
    };
    expect(await homePasskeyProof(deps(), homeClaims())).toEqual({ kind: 'unchecked', code: 'chain_unreadable' });
    expect(chain.calls.filter((c) => c.method === 'get_passkey_config').map((c) => c.which).sort()).toEqual(['primary', 'second', 'second']);
    chain.second = null;
  });

  it('after the sign-in: only that passkey is offered (allowCredentials), it is not read again, and another passkey’s answer is `mismatch`', async () => {
    const first = await homePasskeyProof(deps(), homeClaims());
    if (first.kind !== 'ok') throw new Error('no sign-in');
    const reads = chain.calls.filter((c) => c.method === 'get_passkey').length;
    const again = await homePasskeyProof(deps(), homeClaims(), first.passkey);
    expect(again.kind).toBe('ok');
    const options = auth.of('get').at(-1)!.publicKey!;
    expect(options.allowCredentials?.map((c) => toHex(new Uint8Array(c.id as ArrayBuffer)))).toEqual([toHex(passkey.id)]);
    expect(chain.calls.filter((c) => c.method === 'get_passkey').length).toBe(reads);
    // A device that answers with another passkey anyway.
    const other = new SoftAuthenticator(RP_ID, ENV.authOrigin);
    await other.create({ publicKey: { rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } });
    const known: KnownPasskey = { ...first.passkey, id: other.passkeys[0]!.id };
    other.get = async (o) => other.assert(other.passkeys[0]!, new Uint8Array((o.publicKey as PublicKeyCredentialRequestOptions).challenge as ArrayBuffer));
    expect((await homePasskeyProof(deps(webAuthnWindow(other)), homeClaims(), first.passkey)).kind).toBe('mismatch');
    // Its id as the known one but another key: the signature fails under the recorded key.
    expect((await homePasskeyProof(deps(webAuthnWindow(other)), homeClaims(), { ...known, cred: passkeyCred(other.passkeys[0]!.id) })).kind).toBe('unchecked');
  });

  it('logs nothing of the answer, the proof or the key', async () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'info'), vi.spyOn(console, 'debug')];
    await homePasskeyProof(deps(), homeClaims());
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('readPasskeyWallets: the passkey’s wallets, on both providers', () => {
  it('reads get_identity(scope, "passkey", sub) on both for each scope; a wallet is its own identity whose path was derived', async () => {
    chain.identity('s1', passkey);
    chain.identity('s2', passkey, { opened: false });
    chain.identity('s3', passkey, { retirement: { requested_by: identityKeyHex('s3', 'google', 'g1'), requested_at_ms: T0 - 8 * DAY, effective_at_ms: T0 - DAY, in_force: true, in_force_at_ms: T0 - DAY, recorded: true } });
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];
    const read = await readPasskeyWallets(chain.near(), ENV.signer, subOf(passkey), ids);
    expect(read.map((r) => r.scopeId)).toEqual(ids);
    const wallets = read.filter((r) => 'view' in r && isPasskeyWallet(r.view)).map((r) => r.scopeId);
    expect(wallets).toEqual(['s1', 's3']);
    const s3 = read[2]!;
    expect('view' in s3 && passkeyRemovedIn(s3.view)).toBe(true);
    for (const id of ids) {
      for (const which of ['primary', 'second']) expect(chain.calls.some((c) => c.which === which && c.method === 'get_identity' && c.args.scope_id === id && c.args.provider === 'passkey' && c.args.sub === subOf(passkey))).toBe(true);
    }
  });

  it('a difference between the providers, or one provider, is a failed read for that scope, never “no wallet”', async () => {
    chain.identity('s1', passkey);
    chain.second = (method, a, v) => (method === 'get_identity' && a.scope_id === 's1' ? { ...(v as object), opened: false } : v);
    const read = await readPasskeyWallets(chain.near(), ENV.signer, subOf(passkey), ['s1', 's2']);
    expect(read[0]).toEqual({ scopeId: 's1', code: 'providers_disagree' });
    expect('view' in read[1]!).toBe(true);
    chain.noSecond = true;
    expect(await readPasskeyWallets(chain.near(), ENV.signer, subOf(passkey), ['s1'])).toEqual([{ scopeId: 's1', code: 'one_provider' }]);
  });
});

// ---- Keep this passkey ----

interface KeepHarness {
  keep: HomePasskeyKeep;
  sent: Record<string, unknown>[];
  answer: () => Promise<{ nearTx: string | null; sharesRevoked: boolean }>;
  signedOut: number;
  again: number;
  idle(): Promise<void>;
  draw(): void;
  click(id: string): void;
}

/** The removal on the chain, by state: waiting (the row's), another waiting one, in force, or none. */
const REQUESTED = T0 - DAY;
const removalOn = (state: 'waiting' | 'other' | 'in_force' | 'none'): unknown =>
  state === 'none'
    ? undefined
    : {
        requested_by: identityKeyHex(S, 'google', 'g1'),
        requested_at_ms: state === 'other' ? REQUESTED + 60_000 : REQUESTED,
        effective_at_ms: T0 + 6 * DAY,
        in_force: state === 'in_force',
        in_force_at_ms: state === 'in_force' ? T0 + 6 * DAY : null,
        recorded: false,
      };
/** What the chain shows (both providers) once the API has answered. */
const chainShows = (state: 'waiting' | 'other' | 'in_force' | 'none'): void => chain.identity(S, passkey, { retirement: removalOn(state) });

async function keepHarness(o: { session?: boolean } = {}): Promise<KeepHarness> {
  const first = await homePasskeyProof(deps(), homeClaims());
  if (first.kind !== 'ok') throw new Error('no sign-in');
  chainShows('waiting');
  const running = new Set<Promise<unknown>>();
  const win = webAuthnWindow(auth);
  const clock = new ServerClock(() => T0);
  const identity = { usable: true } as unknown as HomeIdentity;
  const row = { scopeId: S, key: identityKeyHex(S, 'passkey', first.sub), epoch: 3, stops: { atMs: T0 + 6 * DAY, waitMs: 7 * DAY, requestedAtMs: REQUESTED } };
  const h = {
    sent: [],
    signedOut: 0,
    again: 0,
    answer: async () => {
      chainShows('none');
      return { nearTx: 'tx1', sharesRevoked: true };
    },
  } as unknown as KeepHarness;
  h.keep = startHomePasskeyKeep({
    win,
    d: dom(document),
    signer: ENV.signer,
    api: {
      retireCancel: async (id, body) => {
        expect(id).toBe(identity);
        h.sent.push({ ...body, salt: [...body.salt] });
        return h.answer();
      },
    },
    clock,
    isGesture: () => true,
    passkey: { env: PK_ENV, near: chain.near() },
    session: () => (o.session === false ? null : { identity, passkey: first.passkey }),
    date: (at) => new Date(at).toISOString().slice(0, 10),
    onSignedOut: () => (h.signedOut += 1),
    showAgain: () => (h.again += 1),
    changed: () => h.draw(),
    track: (p) => {
      running.add(p);
      void p.finally(() => running.delete(p));
    },
  });
  h.draw = () => document.getElementById('app')!.replaceChildren(h.keep.panel(row, 0, false));
  h.idle = async () => {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      await new Promise((r) => setImmediate(r));
      if (running.size === 0) return;
    }
    throw new Error('still running');
  };
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id}: ${document.body.textContent}`);
    (el as HTMLElement).click();
  };
  h.draw();
  return h;
}

const text = (): string => document.getElementById('app')?.textContent ?? '';

describe('Keep this passkey: one prompt, one request, the removal flow’s chosen words', () => {
  it('sends an ordinary proof for passkey:<scope> over the cancel-retire-root nonce (root = actor = the passkey), the epoch and its salt; then “Removal stopped”', async () => {
    const h = await keepHarness();
    expect(text()).toBe(HOME_PASSKEY_TEXT.keep);
    h.click('home-passkey-keep-0');
    expect(text()).toContain(HOME_PASSKEY_TEXT.stopping);
    expect(text()).toContain(HOME_PASSKEY_TEXT.useYours);
    await h.idle();
    expect(h.sent).toHaveLength(1);
    const body = h.sent[0]!;
    expect(Object.keys(body)).toEqual(['jwt', 'epoch', 'salt', 'scopeId']);
    expect(body.epoch).toBe(3);
    expect(body.scopeId).toBe(S);
    const salt = Uint8Array.from(body.salt as number[]);
    expect(salt.length).toBe(32);
    const ik = fromHex(identityKeyHex(S, 'passkey', subOf(passkey)));
    const nonce = base64UrlDecode(linkChangeNonce(ENV.signer, S, CANCEL_RETIRE_ROOT_ACTION, ik, ik, 3, salt));
    const verified = await verifyPasskeyProofFor(body.jwt as string, { nowMs: T0, origins: [{ rpId: RP_ID, origin: ENV.authOrigin }], record: () => ({ alg: PASSKEY_ALG_ES256, key: passkey.key }) }, { aud: passkeyAud(S), nonce });
    expect(verified.ok).toBe(true);
    // Never `hana-home`: a Home proof fails the link methods.
    const decoded = decodePasskeyProof(body.jwt as string);
    expect(decoded.ok && decoded.proof.aud).toBe(`passkey:${S}`);
    // Only the sign-in's passkey was offered.
    expect(auth.of('get').at(-1)!.publicKey!.allowCredentials).toHaveLength(1);
    expect(text()).toContain(HOME_PASSKEY_TEXT.stoppedTitle);
    expect(text()).toContain(HOME_PASSKEY_TEXT.stillWorks);
    expect(text()).toContain(CANCEL_TEXT.devices);
    h.click('home-passkey-keep-close');
    expect(h.again).toBe(1);
  });

  it('devices the API couldn’t sign out: Home’s own line for that', async () => {
    const h = await keepHarness();
    h.answer = async () => {
      chainShows('none');
      return { nearTx: 'tx', sharesRevoked: false };
    };
    h.click('home-passkey-keep-0');
    await h.idle();
    expect(text()).toContain(CANCEL_TEXT.devicesStay);
  });

  it('a closed sheet sends nothing and leaves the row as it was', async () => {
    const h = await keepHarness();
    auth.refusals.push('NotAllowedError');
    h.click('home-passkey-keep-0');
    await h.idle();
    expect(h.sent).toEqual([]);
    expect(text()).toBe(HOME_PASSKEY_TEXT.keep);
  });

  it('a prompt that gave no proof: “Removal not stopped”, why, and the date it still stops; nothing sent', async () => {
    const h = await keepHarness();
    auth.refusals.push('SecurityError');
    h.click('home-passkey-keep-0');
    await h.idle();
    expect(h.sent).toEqual([]);
    expect(text()).toContain(HOME_PASSKEY_TEXT.notStoppedTitle);
    expect(text()).toContain(HOME_PASSKEY_TEXT.stopped);
    expect(text()).toContain(`${HOME_PASSKEY_TEXT.stillStopsStart}${new Date(T0 + 6 * DAY).toISOString().slice(0, 10)}${HOME_PASSKEY_TEXT.stillStopsEnd}`);
  });

  it('signed out of Home: nothing is asked or sent', async () => {
    const h = await keepHarness({ session: false });
    const asked = auth.of('get').length;
    h.click('home-passkey-keep-0');
    await h.idle();
    expect(auth.of('get').length).toBe(asked);
    expect(h.sent).toEqual([]);
    expect(text()).toContain(HOME_PASSKEY_TEXT.notStoppedTitle);
  });

  type Shows = 'waiting' | 'other' | 'in_force' | 'none';
  const LATE = `${HOME_PASSKEY_TEXT.tooLateStart}${new Date(T0 + 6 * DAY).toISOString().slice(0, 10)}`;
  const refusals: [string, ApiError, Shows, RegExp | string][] = [
    ['no_removal (J)', new ApiError(422, 'link_refused', 'x', null, null, { reason: 'no_removal' }), 'none', HOME_PASSKEY_TEXT.nothingToStop],
    ['the contract’s no_removal (J)', new ApiError(422, 'contract_rejected', 'x', null, null, { reason: 'no_removal' }), 'none', HOME_PASSKEY_TEXT.nothingToStop],
    ['sign_in_removed (L), the date from the chain', new ApiError(409, 'sign_in_removed', 'x', null, null), 'in_force', LATE],
    ['stale_epoch (M)', new ApiError(422, 'link_refused', 'x', null, null, { reason: 'stale_epoch' }), 'waiting', CANCEL_TEXT.changed],
    ['a refused proof (H)', new ApiError(403, 'bad_signature', 'x', null, null), 'waiting', CANCEL_TEXT.notYou],
    ['a limit (N)', new ApiError(429, 'rate_limited', 'x', null, null), 'waiting', CANCEL_TEXT.notNow],
    ['Home’s sign-in ended', new ApiError(401, 'home_identity_expired', 'x', null, null), 'waiting', 'Your sign-in to Passport Home has ended'],
    ['link_in_flight, still waiting (O)', new ApiError(409, 'link_in_flight', 'x', null, null), 'waiting', HOME_PASSKEY_TEXT.unknown],
    ['relayer_unavailable, still waiting (O)', new ApiError(503, 'relayer_unavailable', 'x', null, null), 'waiting', HOME_PASSKEY_TEXT.unknown],
    // Never on the API's word alone (security review of PR 359): the chain read right after decides.
    ['no_removal while the chain still shows it waiting (O)', new ApiError(422, 'link_refused', 'x', null, null, { reason: 'no_removal' }), 'waiting', HOME_PASSKEY_TEXT.unknown],
    ['sign_in_removed while the chain shows it waiting (O)', new ApiError(409, 'sign_in_removed', 'x', null, null), 'waiting', HOME_PASSKEY_TEXT.unknown],
    ['a limit, and the chain shows another removal (O)', new ApiError(429, 'rate_limited', 'x', null, null), 'other', HOME_PASSKEY_TEXT.unknown],
    ['a limit, and the chain shows none (J)', new ApiError(429, 'rate_limited', 'x', null, null), 'none', HOME_PASSKEY_TEXT.nothingToStop],
    ['a limit, and the chain shows it in force (L)', new ApiError(429, 'rate_limited', 'x', null, null), 'in_force', LATE],
    ['a lost answer that landed (E)', new ApiError(503, 'relayer_unavailable', 'x', null, null), 'none', HOME_PASSKEY_TEXT.stoppedTitle],
    ['a lost answer, now in force (L)', new ApiError(503, 'relayer_unavailable', 'x', null, null), 'in_force', LATE],
  ];
  for (const [name, err, shows, line] of refusals) {
    it(`${name}: its chosen line`, async () => {
      const h = await keepHarness();
      h.answer = async () => {
        chainShows(shows);
        throw err;
      };
      h.click('home-passkey-keep-0');
      await h.idle();
      expect(h.sent).toHaveLength(1);
      expect(text()).toContain(line);
      if (err.status === 401) expect(h.signedOut).toBe(1);
    });
  }

  it('a success the chain doesn’t show is O: still waiting, another removal, in force, providers that disagree, one provider', async () => {
    for (const shows of ['waiting', 'other', 'in_force'] as const) {
      resetDom();
      const h = await keepHarness();
      h.answer = async () => {
        chainShows(shows);
        return { nearTx: 'tx', sharesRevoked: true };
      };
      h.click('home-passkey-keep-0');
      await h.idle();
      expect(text(), shows).toContain(HOME_PASSKEY_TEXT.unknownTitle);
      expect(text()).not.toContain(HOME_PASSKEY_TEXT.stoppedTitle);
    }
    resetDom();
    const h = await keepHarness();
    chain.second = (method, _a, v) => (method === 'get_identity' ? { ...(v as object), retirement: removalOn('waiting') } : v);
    h.click('home-passkey-keep-0');
    await h.idle();
    expect(text()).toContain(HOME_PASSKEY_TEXT.unknownTitle);
    chain.second = null;
    resetDom();
    const one = await keepHarness();
    one.answer = async () => {
      chainShows('none');
      chain.noSecond = true;
      return { nearTx: 'tx', sharesRevoked: true };
    };
    one.click('home-passkey-keep-0');
    await one.idle();
    expect(text()).toContain(HOME_PASSKEY_TEXT.unknownTitle);
    expect(one.sent).toHaveLength(1);
    chain.noSecond = false;
    // The read after the answer was made on both providers.
    expect(chain.calls.filter((c) => c.method === 'get_identity' && c.args.scope_id === S).map((c) => c.which)).toEqual(expect.arrayContaining(['primary', 'second']));
  });

  it('keepChecked: each outcome only where the chain agrees', () => {
    const row = { stops: { atMs: T0 + 6 * DAY, waitMs: 7 * DAY, requestedAtMs: REQUESTED } };
    const view = (state: Shows) => parseIdentityView({ key: identityKeyHex(S, 'passkey', 'a'.repeat(64)), status: 'own', opened: true, root: null, account_epoch: 3, ...(state === 'none' ? {} : { retirement: removalOn(state) }) });
    const done = { kind: 'done', sharesRevoked: true } as const;
    expect(keepChecked(done, view('none'), row)).toEqual(done);
    expect(keepChecked(done, null, row).kind).toBe('unknown');
    expect(keepChecked({ kind: 'nothing_to_stop', code: 'no_removal' }, view('other'), row).kind).toBe('unknown');
    expect(keepChecked({ kind: 'too_late', code: 'sign_in_removed' }, view('in_force'), row)).toEqual({ kind: 'too_late', code: 'sign_in_removed', atMs: T0 + 6 * DAY, waitMs: 7 * DAY });
    expect(keepChecked({ kind: 'too_late', code: 'sign_in_removed' }, view('none'), row).kind).toBe('unknown');
    expect(keepChecked({ kind: 'not_stopped', group: 'now', code: 'rate_limited' }, view('waiting'), row).kind).toBe('not_stopped');
    expect(keepChecked({ kind: 'not_stopped', group: 'now', code: 'rate_limited' }, null, row).kind).toBe('unknown');
    expect(keepChecked({ kind: 'unknown', code: 'x' }, view('waiting'), row).kind).toBe('unknown');
  });

  it('keepOutcome is fail closed: anything not known to have changed nothing is unknown', () => {
    expect(keepOutcome(new Error('network')).kind).toBe('unknown');
    expect(keepOutcome(new ApiError(500, 'internal', 'x', null, null)).kind).toBe('unknown');
    expect(keepOutcome(new ApiError(502, 'contract_rejected', 'x', null, null)).kind).toBe('unknown');
    expect(keepReason('browser', 'x')).toBe(HOME_PASSKEY_TEXT.noWebAuthn);
  });
});

// ---- the API client and the path ----

describe('homeApi: `passkeySignIn` and retireCancel (piece 6-6)', () => {
  const answering = (answer: unknown, status = 200) => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { sent, api: homeApi(ENV.apiUrl, fetchFn) };
  };
  const identity = { header: async () => 'h' } as unknown as HomeIdentity;

  it('`passkeySignIn` is true only when the API says exactly true; an older API without the field offers none', async () => {
    const base = { serverTimeMs: T0, signer: ENV.signer, sharedGoogleClientId: 'c', exitGoogleClientId: null };
    expect((await answering({ ...base, passkeySignIn: true }).api.config()).passkeySignIn).toBe(true);
    expect((await answering(base).api.config()).passkeySignIn).toBe(false);
    expect((await answering({ ...base, passkeySignIn: 'yes' }).api.config()).passkeySignIn).toBe(false);
  });

  it('retireCancel sends exactly its four fields to /v1/home/link/retire/cancel and believes only {result: null}', async () => {
    const body = { jwt: 'passkey:x', epoch: 3, salt: Array.from(new Uint8Array(32).fill(1)), scopeId: S };
    const a = answering({ result: null, nearTx: 'tx9', sharesRevoked: true });
    expect(await a.api.retireCancel(identity, body)).toEqual({ nearTx: 'tx9', sharesRevoked: true });
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]!.url).toBe(`${new URL(ENV.apiUrl).origin}/v1/home/link/retire/cancel`);
    expect(JSON.parse(new TextDecoder().decode(a.sent[0]!.init.body as Uint8Array))).toEqual(body);
    expect((await answering({ result: null, nearTx: 'tx9' }).api.retireCancel(identity, body)).sharesRevoked).toBe(false);
    await expect(answering({ nearTx: 'tx9' }).api.retireCancel(identity, body)).rejects.toMatchObject({ code: 'bad_response' });
    await expect(answering({ error: 'x', code: 'sign_in_removed' }, 409).api.retireCancel(identity, body)).rejects.toMatchObject({ status: 409, code: 'sign_in_removed' });
  });
});

describe('exportPath for a passkey: its own path, only where it has a wallet that still works', () => {
  const sub = 'b'.repeat(64);
  const near = (view: Record<string, unknown>) => ({ view: async () => view, independent: () => null, getSession: async () => null, txOutcome: async () => null }) as unknown as NearReader;
  const own = { key: identityKeyHex(S, 'passkey', sub), status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 1 };
  const path = (view: Record<string, unknown>) => exportPath({ near: near(view), signer: ENV.signer, scopeId: S, who: { provider: 'passkey', sub }, keyIndex: 0 });

  it('`{scope}#passkey#{sub}#0`, as the vault derives it; not linked', async () => {
    expect(await path(own)).toEqual({ path: `${S}#passkey#${sub}#0`, linked: false });
  });

  it('no wallet, a removal in force, another identity’s view: refused, never another path', async () => {
    await expect(path({ ...own, opened: false })).rejects.toMatchObject({ reason: 'home_no_wallet' });
    await expect(path({ ...own, status: 'pending', root: { provider: 'google', sub: 'g' } })).rejects.toMatchObject({ reason: 'home_no_wallet' });
    const removed = { requested_by: identityKeyHex(S, 'google', 'g'), requested_at_ms: T0 - 8 * DAY, effective_at_ms: T0 - DAY, in_force: true, in_force_at_ms: T0 - DAY, recorded: true };
    await expect(path({ ...own, retirement: removed })).rejects.toMatchObject({ reason: 'sign_in_removed' });
    // Still waiting: it opens.
    expect((await path({ ...own, retirement: { ...removed, in_force: false, in_force_at_ms: null, recorded: false, effective_at_ms: T0 + DAY } })).path).toBe(`${S}#passkey#${sub}#0`);
    await expect(path({ ...own, key: identityKeyHex(S, 'passkey', 'c'.repeat(64)) })).rejects.toMatchObject({ reason: 'identity_unreadable' });
  });
});
