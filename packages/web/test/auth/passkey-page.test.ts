// @vitest-environment happy-dom
// docs/passkey-spec.md piece 6, PR 6-2: the sign-in window's passkey step, run from /login's chooser. The chooser's
// two locks (the vault's offer and the build's passkey domain), sign in (one prompt, relayed at once under the relay
// key), sign up (no passkey here, create with `excludeCredentials`, Continue with the registering challenge), the
// vault's `passkey_check` notices and their answers, `leave`, the hand-over to the email step's follow-up mode, the
// no-WebAuthn line and the error screens; every line as chosen (D1027).
import { p256 } from '@noble/curves/nist';
import { ApiError, type PasskeyRemovalChange, type RelayPasskeyAnswer, base64UrlDecode, base64UrlEncode, concatBytes, followSlot, fromHex, identityKeyHex, linkChangeNonce, passkeySwitchLeg, relayIdFor, sessionNonce, sha256 } from '@hana-id/core';
import { ordinaryChallenge, passkeyAud, passkeyCred, passkeySessionNonce, passkeySub, registeringChallenge } from '@hana-id/core/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startLoginPage } from '../../src/auth/login-page.ts';
import { startEmailPage } from '../../src/auth/email-page.ts';
import { runCallbackPage } from '../../src/auth/callback-page.ts';
import { LOGIN_ENTRY_PREFIX, peekLogin, storeLoginEntry, takeLogin } from '../../src/auth/login-storage.ts';
import { readEmailContext } from '../../src/auth/email-storage.ts';
import { PASSKEY_TEXT } from '../../src/auth/passkey-page.ts';
import { BACKUP_OFFER_KEY } from '../../src/auth/backup-offer.ts';
import { PASSKEYS_SAVED_KEY, readSavedPasskeys, savePasskey } from '../../src/auth/passkey-store.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, asWindow, flush, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';
import { SoftAuthenticator, relayApi } from './passkey-helpers.ts';

const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, passkey: { rpId: RP_ID } });
const VAULT_FRAME = `hana-vault-${'ef'.repeat(16)}`;
const NOW = 1_800_000_000_000;
/** The window's clock (tests move it). */
let clock = NOW;
const PASSKEY_EXPIRES = NOW + 600_000;

/** Every test's relay: at its end, its reads fail for good (410), so no step of an earlier test draws on later ones. */
const relays: ReturnType<typeof relayApi>[] = [];
beforeEach(() => {
  clock = NOW;
  resetDom();
  window.localStorage.clear();
});
afterEach(async () => {
  for (const r of relays.splice(0)) r.api.readRelay.mockImplementation(async () => Promise.reject(new ApiError(410, 'relay_gone', 'gone', null, null)));
  await new Promise((r) => setTimeout(r, 20));
  window.localStorage.clear();
});

function params(over: Record<string, unknown> = {}) {
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const base = { signer: ENV.signer, scopeId: 's1', sessionPublicKey, expiresAtMs: 1_900_000_000_000, keyIndex: 0, maxUses: 1, salt };
  return {
    v: 1,
    t: 'hana:auth-params',
    pk: PK,
    appName: 'Partner App',
    parentOrigin: PARTNER,
    scopeId: 's1',
    signer: ENV.signer,
    clientId: CLIENT_ID,
    mode: 'shared',
    sessionPublicKey,
    expiresAtMs: base.expiresAtMs,
    salt,
    keyIndex: 0,
    maxUses: 1,
    nonce: sessionNonce(base),
    relayId: relayIdFor(crypto.getRandomValues(new Uint8Array(32))),
    relayKey: crypto.getRandomValues(new Uint8Array(32)),
    methods: ['google', 'passkey'],
    passkeyExpiresAtMs: PASSKEY_EXPIRES,
    followKey: crypto.getRandomValues(new Uint8Array(32)),
    ...over,
  };
}

type Params = ReturnType<typeof params>;

interface Setup {
  win: FakeWindow;
  vault: ReturnType<typeof remoteWindow>;
  device: SoftAuthenticator;
  relay: ReturnType<typeof relayApi>;
  p: Params;
  relayKey: Uint8Array;
  followKey: Uint8Array;
  page: ReturnType<typeof startLoginPage>;
  /** The progress signals the vault got. */
  acked: string[];
  click(id: string): void;
  /** The vault's notice in follow-up slot `n`. */
  says(n: number, notice: Parameters<ReturnType<typeof relayApi>['vaultSays']>[3]): Promise<void>;
  /** The window's answer in the login's own slot (n = 1) or in follow-up slot `n`. */
  answerIn(n: number): Promise<Record<string, unknown>>;
}

async function setup(o: { env?: HanaEnv; credentials?: SoftAuthenticator | null; over?: Record<string, unknown>; pk?: string } = {}): Promise<Setup> {
  const win = new FakeWindow('/login', `?v=${VAULT_FRAME}`);
  const opener = remoteWindow();
  const vault = remoteWindow({ parent: opener });
  opener.frames[VAULT_FRAME] = vault;
  win.opener = asWindow(opener);
  const acked = vaultAcks(vault, win);
  const device = new SoftAuthenticator(RP_ID, ENV.authOrigin);
  const relay = relayApi();
  relays.push(relay);
  const page = startLoginPage({
    win,
    env: o.env ?? PK_ENV,
    now: () => clock,
    api: relay.api as never,
    credentials: o.credentials === undefined ? device : o.credentials,
    saved: window.localStorage,
  });
  const p = params({ ...(o.pk ? { pk: o.pk } : {}), ...o.over });
  for (const [k, v] of Object.entries(p)) if (v === undefined) delete (p as Record<string, unknown>)[k];
  const relayKey = Uint8Array.from(p.relayKey);
  const followKey = Uint8Array.from((p.followKey as Uint8Array | undefined) ?? new Uint8Array(32));
  win.message(p, ENV.vaultOrigin, vault);
  await page.done;
  return {
    win,
    vault,
    device,
    relay,
    p,
    relayKey,
    followKey,
    page,
    acked,
    click(id) {
      const b = document.getElementById(id) as HTMLButtonElement | null;
      if (!b) throw new Error(`no #${id} on: ${pageText()}`);
      b.click();
    },
    says: (n, notice) => relay.vaultSays(relayKey, followKey, n, notice),
    answerIn: async (n) => (await relay.read(relayKey, n === 1 ? p.relayId : followSlot(followKey, n).id)) as Record<string, unknown>,
  };
}

/** The claims the vault expects (its own, from the same parameters). */
function claimsOf(p: Params) {
  return {
    aud: passkeyAud('s1'),
    expiresAtMs: PASSKEY_EXPIRES,
    nonce: passkeySessionNonce({ signer: ENV.signer, scopeId: 's1', sessionPublicKey: p.sessionPublicKey, expiresAtMs: p.expiresAtMs, keyIndex: 0, maxUses: 1, salt: p.salt }),
  };
}

/** The challenge the device was asked to sign, as the answer's client data carries it. */
function challengeOf(a: RelayPasskeyAnswer): string {
  return (JSON.parse(new TextDecoder().decode(base64UrlDecode(a.clientData))) as { challenge: string }).challenge;
}

/** The answer's signature checks under the soft passkey's key. */
function signedBy(a: RelayPasskeyAnswer, key: Uint8Array): boolean {
  const msg = sha256(concatBytes(base64UrlDecode(a.authData), sha256(base64UrlDecode(a.clientData))));
  return p256.verify(base64UrlDecode(a.sig), msg, key, { prehash: false, lowS: true, format: 'der' });
}

/** Waits until the step left its busy screen ("Finishing sign-in…"). */
const drawn = () => vi.waitFor(() => expect(document.getElementById('passkey-finishing')).toBeNull());

const settle = async () => {
  await flush(50);
  await new Promise((r) => setTimeout(r, 5));
  await flush(50);
};

describe('the chooser’s passkey buttons: two locks', () => {
  it('shown when the vault offered a passkey and the build has the auth origin’s host as its passkey domain (W1, then W6 with W7 under them, last: D1083)', async () => {
    const s = await setup();
    expect((await s.page.done).stage).toBe('choosing');
    const buttons = Array.from(document.querySelectorAll('.providers button')).map((b) => b.id);
    expect(buttons).toEqual(['continue-google', 'continue-passkey', 'create-passkey']);
    expect(document.getElementById('continue-passkey')?.textContent).toBe('Sign in with a passkey');
    expect(PASSKEY_TEXT.button).toBe('Sign in with a passkey');
    expect(document.getElementById('create-passkey')?.textContent).toBe('Create a passkey');
    // W7 under the buttons, so the new-wallet warning costs no click.
    const note = document.getElementById('create-passkey-note');
    expect(note?.textContent).toBe('This makes a new, empty wallet.');
    expect(note?.previousElementSibling?.classList.contains('providers')).toBe(true);
    // A screen reader that reaches Create hears W7 too.
    expect(document.getElementById('create-passkey')?.getAttribute('aria-describedby')).toBe('create-passkey-note');
    expect(pageText()).not.toContain(PASSKEY_TEXT.noWebAuthn);
    // Nothing fetched, nothing asked of the device, until the click.
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    expect(s.device.calls).toEqual([]);
  });

  it('with email too: Google, email, passkey', async () => {
    const env = { ...PK_ENV, emailIssuerUrl: 'https://issuer.hana-email.test', emailIss: 'https://issuer.hana-email.test/v1/email' };
    await setup({ env, over: { methods: ['google', 'email', 'passkey'] } });
    expect(Array.from(document.querySelectorAll('.providers button')).map((b) => b.id)).toEqual(['continue-google', 'continue-email', 'continue-passkey', 'create-passkey']);
  });

  it('a build without a passkey domain: Google as before (no chooser, no follow-up key kept)', async () => {
    const s = await setup({ env: ENV });
    expect((await s.page.done).stage).toBe('redirecting');
    expect(s.win.location.assigned[0]).toContain('accounts.google.com');
    expect(JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + s.p.relayId)!).f).toBeUndefined();
    expect(s.device.calls).toEqual([]);
  });

  it('a passkey domain that isn’t this origin’s host: no button', async () => {
    const s = await setup({ env: { ...PK_ENV, passkey: { rpId: 'other.hana-auth.test' } } });
    expect((await s.page.done).stage).toBe('redirecting');
  });

  it.each([
    ['no methods', { methods: undefined, passkeyExpiresAtMs: undefined, followKey: undefined }],
  ])('the vault offered no passkey (an old SDK, the app’s list, the off state): exactly as before (%s)', async (_, over) => {
    {
      const s = await setup({ over });
      expect((await s.page.done).stage).toBe('redirecting');
      expect(document.getElementById('continue-passkey')).toBeNull();
      expect(document.getElementById('create-passkey')).toBeNull();
      expect(pageText()).not.toContain(PASSKEY_TEXT.noWebAuthn);
    }
  });

  it('a preselected Google skips the chooser', async () => {
    const s = await setup({ over: { method: 'google' } });
    expect((await s.page.done).stage).toBe('redirecting');
  });

  it('no WebAuthn in this browser: no button, the muted W23 line under Google', async () => {
    const s = await setup({ credentials: null });
    expect((await s.page.done).stage).toBe('choosing');
    expect(document.getElementById('continue-passkey')).toBeNull();
    expect(document.getElementById('create-passkey')).toBeNull();
    expect(document.getElementById('create-passkey-note')).toBeNull();
    expect(document.getElementById('no-passkeys')?.textContent).toBe('Passkeys don’t work in this browser.');
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
  });

  it('the follow-up key sent only for a passkey never reaches a Google entry', async () => {
    const s = await setup();
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
    expect(JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + s.p.relayId)!).f).toBeUndefined();
    expect((s.p.followKey as Uint8Array).every((b) => b === 0)).toBe(true);
  });
});

describe('a passkey asked for by name (`login({method: passkey})`, piece 6-3)', () => {
  it('opens on the passkey step: "Sign in", the two passkey buttons with W7, Use another way (D1083); the device is asked only on the click', async () => {
    const s = await setup({ pk: 'pk_test_1111111111111111', over: { method: 'passkey' } });
    expect((await s.page.done).stage).toBe('choosing');
    expect(document.querySelector('h1')?.textContent).toBe('Sign in');
    expect(document.getElementById('passkey-first')).not.toBeNull();
    // W2 is the sheet's line only, no longer on this screen.
    expect(pageText()).not.toContain(PASSKEY_TEXT.useYours);
    expect(document.getElementById('continue-google')).toBeNull();
    expect(Array.from(document.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Sign in with a passkey', 'Create a passkey', 'Use another way']);
    expect(document.getElementById('create-passkey-note')?.textContent).toBe('This makes a new, empty wallet.');
    expect(document.getElementById('create-passkey')?.getAttribute('aria-describedby')).toBe('create-passkey-note');
    expect(s.device.calls).toEqual([]);
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    expect(s.device.calls.map((c) => c.kind)).toEqual(['get']);
    const first = await s.answerIn(1);
    expect((first.passkey as RelayPasskeyAnswer).form).toBe('ordinary');
    expect(Object.keys(first.timings as object)).toEqual(expect.arrayContaining(['authCheck', 'choose', 'passkeyPrompt']));
  });

  it('Use another way: the chooser, every method there', async () => {
    const env = { ...PK_ENV, emailIssuerUrl: 'https://issuer.hana-email.test', emailIss: 'https://issuer.hana-email.test/v1/email' };
    const s = await setup({ env, over: { methods: ['google', 'email', 'passkey'], method: 'passkey' } });
    expect(document.getElementById('passkey-first')).not.toBeNull();
    s.click('passkey-other');
    expect(Array.from(document.querySelectorAll('.providers button')).map((b) => b.id)).toEqual(['continue-google', 'continue-email', 'continue-passkey', 'create-passkey']);
    expect(s.device.calls).toEqual([]);
  });

  it('Create on the first screen: the create sheet in the click, with excludeCredentials (D1083)', async () => {
    const s = await setup({ over: { method: 'passkey' } });
    const earlier = await soft();
    savePasskey(window.localStorage, { id: earlier.id, alg: 1, key: earlier.key });
    s.click('create-passkey');
    expect(s.device.calls.map((c) => c.kind)).toEqual(['create']);
    const c = s.device.of('create')[0]!.publicKey!;
    expect(c.excludeCredentials?.map((x) => Buffer.from(x.id as ArrayBuffer).toString('base64url'))).toEqual([base64UrlEncode(earlier.id)]);
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Passkey created');
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
  });

  it('no WebAuthn in this browser (W23): the chooser, with its line', async () => {
    const s = await setup({ credentials: null, over: { method: 'passkey' } });
    expect((await s.page.done).stage).toBe('choosing');
    expect(document.getElementById('passkey-first')).toBeNull();
    expect(document.getElementById('continue-google')).not.toBeNull();
    expect(document.getElementById('no-passkeys')?.textContent).toBe('Passkeys don’t work in this browser.');
  });
});

describe('sign in (6.3 A, B)', () => {
  it('one click, one prompt: the window’s own ordinary challenge, relayed at once to the login’s slot; `leave` closes', async () => {
    const s = await setup({ pk: 'pk_test_1111111111111111' });
    await s.device.create({ publicKey: { rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [] } });
    s.device.calls.length = 0;
    s.click('continue-passkey');
    // The sheet is asked for inside the click, before anything is drawn.
    expect(s.device.calls.map((c) => c.kind)).toEqual(['get']);
    const opts = s.device.of('get')[0]!.publicKey!;
    expect(opts.rpId).toBe(RP_ID);
    expect(opts.userVerification).toBe('required');
    expect(opts.allowCredentials).toBeUndefined();
    expect(Buffer.from(opts.challenge as ArrayBuffer).equals(Buffer.from(ordinaryChallenge(claimsOf(s.p))))).toBe(true);
    expect(pageText()).toContain(PASSKEY_TEXT.useYours);
    const first = await s.answerIn(1);
    const a = first.passkey as RelayPasskeyAnswer;
    expect(a.form).toBe('ordinary');
    expect(a.key).toBeUndefined();
    expect(challengeOf(a)).toBe(base64UrlEncode(ordinaryChallenge(claimsOf(s.p))));
    expect(signedBy(a, s.device.passkeys[0]!.key)).toBe(true);
    // pk_test_: the sheet's time is its own stage; the login entry was taken (single use).
    expect(Object.keys(first.timings as object)).toEqual(expect.arrayContaining(['authCheck', 'choose', 'passkeyPrompt']));
    expect(peekLogin(s.win.sessionStorage, s.p.relayId, NOW)).toBeNull();
    // The vault heard `passkey` once.
    await settle();
    expect(s.acked.filter((x) => x === 'passkey')).toEqual(['passkey']);
    await s.says(2, { t: 'leave', banners: [] });
    await vi.waitFor(() => expect(pageText()).toContain('Almost done'));
    await settle();
    expect(s.win.closed).toBe(true);
    expect(s.acked).toContain('left');
  });

  it('6-4: a `leave` offering a backup hands over to the email step when the offer is due here; within the week it closes', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    await s.answerIn(1);
    await s.says(2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await vi.waitFor(() => expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${s.p.relayId}`]));
    expect(s.win.closed).toBe(false);
    expect(takeLogin(s.win.sessionStorage, s.p.relayId, NOW)!.next).toBe(2);

    // Shown in this browser less than a week ago (or "Don't ask again"): the window leaves as before.
    for (const seen of [{ at: NOW - 1000, n: 1, never: false }, { at: NOW - 30 * 86_400_000, n: 2, never: true }]) {
      resetDom();
      window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify(seen));
      const t = await setup();
      t.device.passkeys.push(await soft());
      t.click('continue-passkey');
      await t.answerIn(1);
      await t.says(2, { t: 'leave', banners: [], backup: { deviceBound: false } });
      await vi.waitFor(() => expect(pageText()).toContain('Almost done'));
      await settle();
      expect(t.win.closed).toBe(true);
      expect(t.win.location.assigned).toEqual([]);
    }
  });

  it('a pk_live_ app sends no timings', async () => {
    const s = await setup({ pk: 'pk_live_1111111111111111' });
    s.device.passkeys.push({ ...(await soft()) });
    s.click('continue-passkey');
    expect((await s.answerIn(1)).timings).toBeUndefined();
  });

  it('a banner (or any other notice) is handed to the email step’s follow-up mode with the notice already read', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    await s.answerIn(1);
    await s.says(2, { t: 'leave', banners: [{ provider: 'google', status: 'active', effectiveAtMs: NOW - 86_400_000, fresh: false }] });
    await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${s.p.relayId}`]);
    const entry = takeLogin(s.win.sessionStorage, s.p.relayId, NOW)!;
    expect(entry.next).toBe(2);
    expect(entry.clientId).toBe(CLIENT_ID);
    expect(entry.ahead).toBeDefined();
    expect(Buffer.from(entry.followKey!).equals(Buffer.from(s.followKey))).toBe(true);
    // The email step's follow-up mode (in an env without an email issuer too) shows the banner from the notice read
    // here, without reading its slot again (a slot is read once).
    storeLoginEntry(s.win.sessionStorage, s.p.relayId, Uint8Array.from(s.relayKey), NOW, undefined, {
      followKey: entry.followKey!,
      clientId: CLIENT_ID,
      home: s.p.relayId,
      next: 2,
      ahead: entry.ahead!,
    });
    const kept = Object.entries(window.sessionStorage);
    resetDom();
    for (const [k, v] of kept) window.sessionStorage.setItem(k, v);
    const reads = s.relay.api.readRelay.mock.calls.length;
    const win = new FakeWindow('/login/email', '', `#${s.p.relayId}`);
    win.opener = s.win.opener;
    await s.says(4, { t: 'done', banners: [{ provider: 'google', status: 'active', effectiveAtMs: NOW - 86_400_000, fresh: false }] });
    startEmailPage({ win, env: PK_ENV, issuer: {} as never, api: s.relay.api as never, tickets: null, now: () => NOW, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: () => {} });
    await vi.waitFor(() => expect(pageText()).toContain('A sign-in method was added: Google on'));
    expect(s.relay.api.readRelay.mock.calls.slice(reads).some((c) => c[0] === followSlot(s.followKey, 2).id)).toBe(false);
  });
});

/** A soft passkey for the device (as if made earlier). */
async function soft() {
  const priv = p256.utils.randomPrivateKey();
  return { id: crypto.getRandomValues(new Uint8Array(16)), priv, key: p256.getPublicKey(priv, true) };
}

describe('sign up (6.3 C)', () => {
  it('no passkey here: W3, W4, Try again, Create a passkey (W6 with W7), Use another way', async () => {
    const s = await setup();
    s.click('continue-passkey');
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('No passkey here?');
    expect(pageText()).toContain('Try again, or create a new one.');
    expect(pageText()).toContain('This makes a new, empty wallet.');
    expect(Array.from(document.querySelectorAll('.passkey-step button')).map((b) => b.textContent)).toEqual(['Try again', 'Create a passkey', 'Use another way']);
    // Nothing was relayed; the login's entry is still there.
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    expect(peekLogin(s.win.sessionStorage, s.p.relayId, NOW)).not.toBeNull();
  });

  it('Use another way before any relay: the chooser again, and Google still works', async () => {
    const s = await setup();
    s.click('continue-passkey');
    await settle();
    s.click('passkey-other');
    expect(document.getElementById('continue-google')).not.toBeNull();
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
  });

  it('create from the chooser (D1083), then Continue: the create sheet in the click, the create options pinned, the key saved, the registering challenge naming it, relayed with its key', async () => {
    const s = await setup();
    s.click('create-passkey');
    // The sheet is asked for inside the click, before anything is drawn; no sign-in sheet first.
    expect(s.device.calls.map((c) => c.kind)).toEqual(['create']);
    const c = s.device.of('create')[0]!.publicKey!;
    expect(c.rp.id).toBe(RP_ID);
    expect(c.authenticatorSelection).toEqual({ residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
    expect(c.attestation).toBe('none');
    expect(c.pubKeyCredParams.map((x) => x.alg)).toEqual([-7, -257]);
    expect((c.user.id as ArrayBuffer).byteLength).toBe(32);
    expect(c.user.name).toMatch(/^Journear Passport · \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/u);
    expect(c.excludeCredentials).toEqual([]);
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Passkey created');
    expect(pageText()).toContain('Confirm once more to finish.');
    const made = s.device.passkeys[0]!;
    expect(readSavedPasskeys(window.localStorage)).toEqual([{ id: base64UrlEncode(made.id), alg: 1, key: base64UrlEncode(made.key) }]);
    s.click('passkey-continue');
    const g = s.device.of('get')[0]!.publicKey!;
    expect(g.allowCredentials?.map((x) => Buffer.from(x.id as ArrayBuffer).toString('base64url'))).toEqual([base64UrlEncode(made.id)]);
    const a = (await s.answerIn(1)).passkey as RelayPasskeyAnswer;
    expect(a.form).toBe('registering');
    expect(a.key).toEqual({ alg: 1, key: base64UrlEncode(made.key) });
    expect(challengeOf(a)).toBe(base64UrlEncode(registeringChallenge(claimsOf(s.p), { cred: passkeyCred(made.id), alg: 1, key: made.key })));
    expect(signedBy(a, made.key)).toBe(true);
  });

  it('a closed sheet at Continue comes back to "Passkey created"', async () => {
    const s = await setup();
    s.click('continue-passkey');
    await settle();
    s.click('passkey-create');
    await settle();
    s.device.refusals.push('NotAllowedError');
    s.click('passkey-continue');
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Passkey created');
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
  });

  it('excludeCredentials: the passkeys this browser made; a second one refused says W8 with Sign in with a passkey and Use another way (D1083)', async () => {
    const s = await setup();
    const earlier = await soft();
    s.device.passkeys.push(earlier);
    savePasskey(window.localStorage, { id: earlier.id, alg: 1, key: earlier.key });
    s.click('create-passkey');
    await settle();
    const c = s.device.of('create')[0]!.publicKey!;
    expect(c.excludeCredentials?.map((x) => Buffer.from(x.id as ArrayBuffer).toString('base64url'))).toEqual([base64UrlEncode(earlier.id)]);
    expect(document.querySelector('h1')?.textContent).toBe('Signing in');
    expect(document.getElementById('passkey-exists')?.textContent).toBe('This device already has a passkey here. Use it to sign in.');
    expect(Array.from(document.querySelectorAll('.passkey-step button')).map((b) => b.textContent)).toEqual(['Sign in with a passkey', 'Use another way']);
    // Use another way: the chooser again, nothing relayed; Create again comes back to W8.
    s.click('passkey-other');
    expect(document.getElementById('continue-google')).not.toBeNull();
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    s.click('create-passkey');
    await settle();
    expect(document.getElementById('passkey-exists')).not.toBeNull();
    s.click('passkey-again');
    const a = (await s.answerIn(1)).passkey as RelayPasskeyAnswer;
    expect(a.id).toBe(base64UrlEncode(earlier.id));
  });

  it('a device that can’t make one (NotSupportedError, or no public key): W25 with Use another way', async () => {
    for (const how of ['refuse', 'nokey'] as const) {
      resetDom();
      const s = await setup();
      s.click('continue-passkey');
      await settle();
      if (how === 'refuse') s.device.refusals.push('NotSupportedError');
      else s.device.noPublicKey = true;
      s.click('passkey-create');
      await settle();
      expect(document.getElementById('passkey-cant-make')?.textContent).toBe('This device can’t make a passkey. Use another way.');
      expect(s.page.state.stage).toBe('passkey');
      s.click('passkey-other');
      expect(document.getElementById('continue-google')).not.toBeNull();
    }
  });

  it('SecurityError (a set-up fault): "Sign-in stopped", W25’s second sentence, the code only as the report', async () => {
    const s = await setup();
    s.device.refusals.push('SecurityError');
    s.click('continue-passkey');
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in stopped');
    expect(document.getElementById('passkey-security')?.textContent).toBe('Use another way.');
    expect(pageText()).toContain('webauthn_security');
    expect(document.getElementById('passkey-other')).not.toBeNull();
  });
});

describe('the vault’s passkey_check (6.3 H)', () => {
  async function signedIn(): Promise<Setup> {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    await s.answerIn(1);
    return s;
  }

  it('not ready, no saved key: W20, W21, Try again, Use another way; the next answer goes to the slot after the notice', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'not_ready' });
    await drawn();
    expect(document.querySelector('h1')?.textContent).toBe('This passkey isn’t ready yet.');
    expect(pageText()).toContain('Try again in a minute. Just made it on another device? Finish there first.');
    expect(Array.from(document.querySelectorAll('.passkey-step button')).map((b) => b.textContent)).toEqual(['Try again', 'Use another way']);
    s.click('passkey-again');
    const a = (await s.answerIn(3)).passkey as RelayPasskeyAnswer;
    expect(a.form).toBe('ordinary');
    await s.says(4, { t: 'leave', banners: [] });
    await settle();
    await settle();
    expect(s.win.closed).toBe(true);
  });

  it('not ready, this browser saved the key: W20 and Continue, a registering answer', async () => {
    const s = await setup();
    s.click('continue-passkey');
    await settle();
    s.click('passkey-create');
    await settle();
    s.click('passkey-continue');
    await s.answerIn(1);
    await s.says(2, { t: 'passkey_check', result: 'not_ready' });
    await drawn();
    expect(document.querySelector('h1')?.textContent).toBe('This passkey isn’t ready yet.');
    expect(pageText()).not.toContain('Try again in a minute');
    expect(document.getElementById('passkey-other')).toBeNull();
    s.click('passkey-continue');
    const a = (await s.answerIn(3)).passkey as RelayPasskeyAnswer;
    expect(a.form).toBe('registering');
    expect(a.key?.key).toBe(base64UrlEncode(s.device.passkeys[0]!.key));
  });

  it('a cancelled retry comes back to the notice’s screen; nothing written', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'not_ready' });
    await drawn();
    s.device.refusals.push('NotAllowedError');
    s.click('passkey-again');
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('This passkey isn’t ready yet.');
    expect(s.relay.api.writeRelay.mock.calls.some((c) => c[0] === followSlot(s.followKey, 3).id)).toBe(false);
  });

  it('not checked: W22 with Try again, the code as the report only', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'unchecked', code: 'rpc_disagree' });
    await drawn();
    expect(document.getElementById('passkey-unchecked')?.textContent).toBe('Journear couldn’t check your passkey. Try again.');
    expect(pageText()).toContain('rpc_disagree');
    s.click('passkey-again');
    expect(((await s.answerIn(3)).passkey as RelayPasskeyAnswer).form).toBe('ordinary');
  });

  it('removed, recorded: "Passkey removed on" its UTC date and the money line; the sign-in ends ({error})', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'removed', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000, recorded: true });
    await drawn();
    expect(document.querySelector('h1')?.textContent).toBe('Passkey removed on 17 December');
    expect(document.getElementById('passkey-removed')?.textContent).toBe('Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.');
    expect(await s.answerIn(3)).toEqual({ error: 'passkey_removed' });
    expect(document.querySelectorAll('.passkey-step button')).toHaveLength(0);
  });

  it('removed, not yet recorded: "This passkey no longer works here"', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'removed', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000 });
    await drawn();
    expect(document.querySelector('h1')?.textContent).toBe('This passkey no longer works here');
    expect(await s.answerIn(3)).toEqual({ error: 'passkey_removed' });
  });

  it('a removal waiting: the D1017 line with its date, Continue answers keep', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000 });
    await drawn();
    expect(document.getElementById('passkey-removal-waiting')?.textContent).toBe('Another sign-in asked to remove the passkey. It stops working on 17 December.');
    s.click('passkey-continue');
    expect(await s.answerIn(3)).toEqual({ choice: 'keep' });
    await s.says(4, { t: 'leave', banners: [] });
    await settle();
    await settle();
    expect(s.win.closed).toBe(true);
  });

  it('a short wait names the time too (D1023)', async () => {
    const s = await signedIn();
    await s.says(2, { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: Date.UTC(2026, 11, 17, 9, 5), waitMs: 60_000 });
    await drawn();
    expect(document.getElementById('passkey-removal-waiting')?.textContent).toMatch(/^Another sign-in asked to remove the passkey\. It stops working on 17 December, 09:05 UTC\.$/u);
  });

  it('the relay key and follow-up key are dropped after `leave`; no saved passkey holds anything but public values', async () => {
    const s = await setup();
    s.click('continue-passkey');
    await settle();
    s.click('passkey-create');
    await settle();
    const stored = JSON.parse(window.localStorage.getItem(PASSKEYS_SAVED_KEY)!) as { v: number; list: Record<string, unknown>[] };
    expect(Object.keys(stored.list[0]!).sort()).toEqual(['alg', 'id', 'key']);
  });
});

describe('piece 6-5: a waiting removal’s screens (6.5, D1027)', () => {
  const ROOT = 'a'.repeat(64);
  const BY = 'b'.repeat(64);
  const AT = Date.UTC(2026, 11, 17, 9);
  const change = (o: Partial<PasskeyRemovalChange> = {}): PasskeyRemovalChange => ({ rootIk: ROOT, epoch: 4, salt: base64UrlEncode(new Uint8Array(32).fill(9)), by: { ik: BY, provider: 'google' }, ...o });

  async function waitingScreen(o: { self?: true; change?: PasskeyRemovalChange | null } = {}) {
    const s = await setup();
    const pk = await soft();
    s.device.passkeys.push(pk);
    s.click('continue-passkey');
    await s.answerIn(1);
    const c = o.change === undefined ? change() : o.change;
    await s.says(2, { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: AT, waitMs: 7 * 86_400_000, ...(o.self ? { self: true as const } : {}), ...(c ? { change: c } : {}) });
    await drawn();
    return { s, pk, c: c ?? change() };
  }

  /** The challenge the window must build: the action's `link_change` nonce under the vault's parts, this sign-in's claims. */
  function expectedChallenge(c: PasskeyRemovalChange, action: 'keep' | 'unlink'): string {
    const member = action === 'keep' ? c.rootIk : c.by!.ik;
    const nonce = base64UrlDecode(linkChangeNonce(ENV.signer, 's1', action === 'keep' ? 'cancel-retire-root' : 'unlink', fromHex(c.rootIk), fromHex(member), c.epoch, base64UrlDecode(c.salt)));
    return base64UrlEncode(ordinaryChallenge({ aud: passkeyAud('s1'), expiresAtMs: PASSKEY_EXPIRES, nonce }));
  }

  const buttons = () => Array.from(document.querySelectorAll('.passkey-step button')).map((b) => [b.id, b.textContent]);

  it('Another sign-in asked: D1017 line 6, Keep this passkey, Remove that sign-in, Continue', async () => {
    await waitingScreen();
    expect(document.getElementById('passkey-removal-waiting')?.textContent).toBe('Another sign-in asked to remove the passkey. It stops working on 17 December.');
    expect(buttons()).toEqual([
      ['passkey-keep', 'Keep this passkey'],
      ['passkey-remove-asker', 'Remove that sign-in'],
      ['passkey-continue', 'Continue'],
    ]);
  });

  it('the passkey asked itself: F, and no Remove that sign-in', async () => {
    await waitingScreen({ self: true, change: change({ by: undefined }) });
    expect(document.getElementById('passkey-removal-waiting')?.textContent).toBe('You asked to remove this passkey. It stops working on 17 December.');
    expect(buttons().map((b) => b[0])).toEqual(['passkey-keep', 'passkey-continue']);
  });

  it('no change offered (the vault can’t take one in this sign-in): Continue only, as before', async () => {
    await waitingScreen({ change: null });
    expect(buttons()).toEqual([['passkey-continue', 'Continue']]);
  });

  it('Keep this passkey: one prompt for this passkey over the cancel challenge the window recomputes; C while it is sent; E; Close goes on', async () => {
    const { s, pk, c } = await waitingScreen();
    s.click('passkey-keep');
    await settle();
    const opts = s.device.of('get')[1]!.publicKey!;
    expect(base64UrlEncode(new Uint8Array(opts.challenge as ArrayBuffer))).toBe(expectedChallenge(c, 'keep'));
    expect(opts.userVerification).toBe('required');
    expect((opts.allowCredentials ?? []).map((x) => base64UrlEncode(new Uint8Array(x.id as ArrayBuffer)))).toEqual([base64UrlEncode(pk.id)]);
    const a = (await s.answerIn(3)) as { removal: { action: string; passkey: RelayPasskeyAnswer } };
    expect(Object.keys(a)).toEqual(['removal']);
    expect(a.removal.action).toBe('keep');
    expect(a.removal.passkey.form).toBe('ordinary');
    expect(challengeOf(a.removal.passkey)).toBe(expectedChallenge(c, 'keep'));
    expect(signedBy(a.removal.passkey, pk.key)).toBe(true);
    expect(document.querySelector('h1')?.textContent).toBe('Stopping the removal');
    expect(document.getElementById('passkey-change-working')?.textContent).toBe('This takes a few seconds…');
    await s.says(4, { t: 'passkey_removal', action: 'keep', outcome: 'done' });
    await vi.waitFor(() => expect(document.getElementById('passkey-change-result')).not.toBeNull());
    expect(document.querySelector('h1')?.textContent).toBe('Removal stopped');
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('The passkey still works.');
    expect(document.getElementById('passkey-change-devices')?.textContent).toBe('Devices signed in to this wallet, this one too, will be asked to sign in again.');
    s.click('passkey-change-close');
    expect(await s.answerIn(5)).toEqual({ choice: 'keep' });
    await s.says(6, { t: 'leave', banners: [] });
    await settle();
    await settle();
    expect(s.win.closed).toBe(true);
  });

  it('Remove that sign-in: the unlink challenge for the sign-in that asked; D881’s busy line; W28 and the backup line', async () => {
    const { s, c } = await waitingScreen();
    s.click('passkey-remove-asker');
    s.click('passkey-remove-confirm');
    await settle();
    const a = (await s.answerIn(3)) as { removal: { action: string; passkey: RelayPasskeyAnswer } };
    expect(a.removal.action).toBe('unlink');
    expect(challengeOf(a.removal.passkey)).toBe(expectedChallenge(c, 'unlink'));
    expect(document.querySelector('h1')?.textContent).toBe('Removing the Google account');
    await s.says(4, { t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    await vi.waitFor(() => expect(document.getElementById('passkey-change-result')).not.toBeNull());
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in removed.');
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('Removing this sign-in won’t make this wallet safe. If someone else may have used it, move your money to a new wallet.');
    s.click('passkey-change-close');
    expect(await s.answerIn(5)).toEqual({ choice: 'keep' });
  });

  it('Remove that sign-in asks first in D881’s words; Go back returns to the waiting screen with nothing asked of the device', async () => {
    const { s } = await waitingScreen();
    s.click('passkey-remove-asker');
    expect(document.querySelector('h1')?.textContent).toBe('Remove the Google account from this wallet?');
    expect(document.getElementById('passkey-remove-what')?.textContent).toBe('After you remove it, the Google account can’t open this wallet any more. Your money stays in this wallet.');
    expect(document.getElementById('passkey-remove-next')?.textContent).toBe('If you sign in with that Google account later, it opens a new, empty wallet of its own. It won’t be added back automatically.');
    expect(buttons()).toEqual([
      ['passkey-remove-confirm', 'Remove it'],
      ['passkey-remove-back', 'Go back'],
    ]);
    // Only the first sheet (the sign-in) so far.
    expect(s.device.of('get')).toHaveLength(1);
    s.click('passkey-remove-back');
    expect(document.getElementById('passkey-removal-waiting')).not.toBeNull();
    expect(s.device.of('get')).toHaveLength(1);
    expect(s.relay.api.writeRelay.mock.calls.some((x) => x[0] === followSlot(s.followKey, 3).id)).toBe(false);
  });

  it('an outcome for another action than the one sent ends the sign-in, showing nothing of it', async () => {
    const { s } = await waitingScreen();
    s.click('passkey-keep');
    await settle();
    await s.answerIn(3);
    await s.says(4, { t: 'passkey_removal', action: 'unlink', outcome: 'done' });
    expect(await s.answerIn(5)).toEqual({ error: 'passkey_unavailable' });
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Sign-in stopped'));
    expect(document.getElementById('passkey-change-result')).toBeNull();
    expect(pageText()).toContain('passkey_removal_mismatch');
  });

  it('a closed sheet goes back to the waiting screen; nothing is written', async () => {
    const { s } = await waitingScreen();
    s.device.refusals.push('NotAllowedError');
    s.click('passkey-keep');
    await settle();
    expect(document.getElementById('passkey-removal-waiting')).not.toBeNull();
    expect(s.relay.api.writeRelay.mock.calls.some((x) => x[0] === followSlot(s.followKey, 3).id)).toBe(false);
  });

  async function keepThen(notice: Parameters<Setup['says']>[1]) {
    const { s } = await waitingScreen();
    s.click('passkey-keep');
    await settle();
    await s.answerIn(3);
    await s.says(4, notice);
    await vi.waitFor(() => expect(document.getElementById('passkey-change-result')).not.toBeNull());
    return s;
  }

  /** The result's own lines (not the header's), in order. */
  const lines = () => Array.from(document.querySelectorAll('#passkey-change-result [id^="passkey-change-"], #passkey-change-result .code')).filter((e) => e.tagName !== 'BUTTON').map((e) => e.textContent);

  it('a stop refused before anything executed (N): G, the date line, "couldn’t do this just now", sign in later; the code for support', async () => {
    const s = await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'near_unavailable', effectiveAtMs: AT, waitMs: 7 * 86_400_000 });
    expect(document.querySelector('h1')?.textContent).toBe('Removal not stopped');
    expect(lines()).toEqual([
      'The passkey still stops working on 17 December.',
      'Journear couldn’t do this just now.',
      'Close this window, then sign in to Partner App again later to try again.',
      expect.stringContaining('near_unavailable'),
    ]);
    s.click('passkey-change-close');
    expect(await s.answerIn(5)).toEqual({ choice: 'keep' });
  });

  it('the ways to sign in changed (M) and the proof wasn’t checked (H)', async () => {
    await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'stale_epoch', effectiveAtMs: AT });
    expect(lines().slice(0, 3)).toEqual(['The passkey still stops working on 17 December.', 'Nothing was changed. The ways to sign in to this wallet may have changed after this window opened.', 'Close this window, then sign in to Partner App again to see them as they are now.']);
    resetDom();
    await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'token_invalid' });
    expect(lines().slice(0, 3)).toEqual(['The passkey still stops working on 17 December.', 'We couldn’t check it was you.', 'Close this window, then sign in to Partner App again to try again.']);
  });

  it('nothing to stop (J), and an outcome that can’t be told (O)', async () => {
    await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'none', code: 'no_removal' });
    expect(document.querySelector('h1')?.textContent).toBe('Removal not stopped');
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('Nothing to stop. The passkey still works.');
    resetDom();
    await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'link_in_flight', effectiveAtMs: AT });
    expect(document.querySelector('h1')?.textContent).toBe('We couldn’t check the removal');
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('Something went wrong, so we can’t tell whether the removal stopped. Sign in again to check.');
  });

  it('too late (L): the window ends the sign-in at once, and Close closes it', async () => {
    const at = Date.UTC(2026, 11, 11, 8);
    const s = await keepThen({ t: 'passkey_removal', action: 'keep', outcome: 'late', code: 'sign_in_removed', effectiveAtMs: at, waitMs: 7 * 86_400_000 });
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('Too late. Passkey removed on 11 December');
    expect(await s.answerIn(5)).toEqual({ error: 'passkey_removed' });
    s.click('passkey-change-close');
    expect(s.win.closed).toBe(true);
  });

  it('a removal of the sign-in that failed: D881’s words for it', async () => {
    const { s } = await waitingScreen();
    s.click('passkey-remove-asker');
    s.click('passkey-remove-confirm');
    await settle();
    await s.answerIn(3);
    await s.says(4, { t: 'passkey_removal', action: 'unlink', outcome: 'refused', code: 'rate_limited' });
    await vi.waitFor(() => expect(document.getElementById('passkey-change-result')).not.toBeNull());
    expect(document.querySelector('h1')?.textContent).toBe('The Google account wasn’t removed');
    expect(lines().slice(0, 2)).toEqual(['Nothing changed. The Google account still opens this wallet. Journear couldn’t do this just now.', 'Close this window, then sign in to Partner App again later to try again.']);
    resetDom();
    const w = await waitingScreen();
    w.s.click('passkey-remove-asker');
    w.s.click('passkey-remove-confirm');
    await settle();
    await w.s.answerIn(3);
    await w.s.says(4, { t: 'passkey_removal', action: 'unlink', outcome: 'unknown', code: 'timeout' });
    await vi.waitFor(() => expect(document.getElementById('passkey-change-result')).not.toBeNull());
    expect(document.querySelector('h1')?.textContent).toBe('We couldn’t check the removal');
    expect(document.getElementById('passkey-change-what')?.textContent).toBe('Something went wrong, so we can’t tell whether the Google account was removed.');
  });
});

describe('“Use another way” after a check (D1035, the Tech Lead’s decision)', () => {
  const EMAIL_PK_ENV: HanaEnv = Object.freeze({ ...PK_ENV, emailIssuerUrl: 'https://issuer.hana-email.test', emailIss: 'https://issuer.hana-email.test/v1/email' });

  /** A sign-in answered once, told “not ready” in slot 2, then “Use another way”. */
  async function switched(o: Parameters<typeof setup>[0] = {}) {
    const s = await setup(o);
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    await s.answerIn(1);
    await s.says(2, { t: 'passkey_check', result: 'not_ready' });
    await drawn();
    s.click('passkey-other');
    const leg = passkeySwitchLeg(s.followKey, 2);
    return { s, leg };
  }

  it('answers `{choice: other}` after the notice, then the chooser with Google only (no passkey, no W23)', async () => {
    const { s } = await switched();
    expect(await s.answerIn(3)).toEqual({ choice: 'other' });
    await vi.waitFor(() => expect(document.getElementById('continue-google')).not.toBeNull());
    expect(document.querySelector('h1')?.textContent).toBe('Sign in');
    expect(Array.from(document.querySelectorAll('.providers button')).map((b) => b.id)).toEqual(['continue-google']);
    expect(document.getElementById('no-passkeys')).toBeNull();
    expect(s.page.state.stage).toBe('choosing');
  });

  it('Google answers the leg’s own slot: its entry under the leg’s id, the login’s relay key and nonce, the entry’s time kept', async () => {
    const { s, leg } = await switched({ pk: 'pk_test_1111111111111111' });
    await s.answerIn(3);
    await vi.waitFor(() => expect(document.getElementById('continue-google')).not.toBeNull());
    clock = NOW + 60_000;
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
    const url = new URL(s.win.location.assigned[0]!);
    expect(url.searchParams.get('state')).toBe(leg.id);
    expect(url.searchParams.get('nonce')).toBe(s.p.nonce);
    const peek = peekLogin(s.win.sessionStorage, leg.id, clock)!;
    expect(peek.createdAt).toBe(NOW);
    // An app without email: no follow-up key, as a first Google sign-in of it.
    expect(peek.follows).toBe(false);
    expect(Object.keys(peek.timings ?? {})).toEqual(['choose']);
    const taken = takeLogin(s.win.sessionStorage, leg.id, clock)!;
    expect(Buffer.from(taken.relayKey).equals(Buffer.from(s.relayKey))).toBe(true);
    // Nothing for the login's own spent slot; the step's keys are gone.
    expect(peekLogin(s.win.sessionStorage, s.p.relayId, clock)).toBeNull();
    expect((s.p.followKey as Uint8Array).every((b) => b === 0)).toBe(true);
    expect(s.acked).toContain('google');
  });

  it('an email app: Google and email; email goes to the step on the leg (its context there), the entry with the leg’s follow-up key', async () => {
    const { s, leg } = await switched({ env: EMAIL_PK_ENV, over: { methods: ['google', 'email', 'passkey'] } });
    expect(await s.answerIn(3)).toEqual({ choice: 'other' });
    await vi.waitFor(() => expect(document.getElementById('continue-google')).not.toBeNull());
    expect(Array.from(document.querySelectorAll('.providers button')).map((b) => b.id)).toEqual(['continue-google', 'continue-email']);
    s.click('continue-email');
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${leg.id}`]);
    const ctx = readEmailContext(s.win.sessionStorage, leg.id, NOW)!.context;
    expect(ctx.methods).toEqual(['google', 'email']);
    expect(ctx.nonce).toBe(s.p.nonce);
    const taken = takeLogin(s.win.sessionStorage, leg.id, NOW)!;
    expect(Buffer.from(taken.followKey!).equals(Buffer.from(leg.followKey))).toBe(true);
    expect(Buffer.from(taken.followKey!).equals(Buffer.from(s.followKey))).toBe(false);
    expect(readEmailContext(s.win.sessionStorage, s.p.relayId, NOW)).toBeNull();
  });

  it('Google cancelled on the leg (D341): back to a chooser on the leg, Google and email, no passkey; nothing relayed', async () => {
    const { s, leg } = await switched({ env: EMAIL_PK_ENV, over: { methods: ['google', 'email', 'passkey'] } });
    await s.answerIn(3);
    await vi.waitFor(() => expect(document.getElementById('continue-google')).not.toBeNull());
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
    expect(new URL(s.win.location.assigned[0]!).searchParams.get('state')).toBe(leg.id);
    // Google's screen cancelled: /login/callback parks the leg's keys and goes back to the email page on the leg.
    const kept = Object.entries(window.sessionStorage);
    resetDom();
    for (const [k, v] of kept) window.sessionStorage.setItem(k, v);
    const writes = s.relay.api.writeRelay.mock.calls.length;
    const cb = new FakeWindow('/login/callback', '', `#error=access_denied&state=${leg.id}`);
    cb.opener = s.win.opener;
    expect(await runCallbackPage({ win: cb, api: s.relay.api as never, now: () => NOW, authOrigin: PK_ENV.authOrigin })).toBe('cancelled');
    expect(cb.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${leg.id}`]);
    const parked = Object.entries(window.sessionStorage);
    resetDom();
    for (const [k, v] of parked) window.sessionStorage.setItem(k, v);
    const win = new FakeWindow('/login/email', '', `#${leg.id}`);
    win.opener = s.win.opener;
    const page = startEmailPage({ win, env: EMAIL_PK_ENV, issuer: {} as never, api: s.relay.api as never, tickets: null, now: () => NOW, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: () => {} });
    await vi.waitFor(() => expect(page.stage).toBe('choosing'));
    expect(document.getElementById('google-cancelled')?.textContent).toBe('Google sign-in was cancelled.');
    expect(document.getElementById('continue-google')).not.toBeNull();
    expect(document.getElementById('continue-email')).not.toBeNull();
    expect(document.getElementById('continue-passkey')).toBeNull();
    expect(pageText()).not.toContain(PASSKEY_TEXT.button);
    // The vault heard nothing more: no write after the window's `other`.
    expect(s.relay.api.writeRelay.mock.calls.slice(writes)).toEqual([]);
  });

  it('an email app’s Google: the leg’s state, its follow-up key in the entry', async () => {
    const { s, leg } = await switched({ env: EMAIL_PK_ENV, over: { methods: ['google', 'email', 'passkey'] } });
    await s.answerIn(3);
    await vi.waitFor(() => expect(document.getElementById('continue-google')).not.toBeNull());
    s.click('continue-google');
    await vi.waitFor(() => expect(s.win.location.assigned[0]).toContain('accounts.google.com'));
    expect(new URL(s.win.location.assigned[0]!).searchParams.get('state')).toBe(leg.id);
    const taken = takeLogin(s.win.sessionStorage, leg.id, NOW)!;
    expect(Buffer.from(taken.followKey!).equals(Buffer.from(leg.followKey))).toBe(true);
  });

  it('the answer can’t be written: "Sign-in couldn’t finish", no chooser, nothing stored', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.click('continue-passkey');
    await s.answerIn(1);
    await s.says(2, { t: 'passkey_check', result: 'not_ready' });
    await drawn();
    s.relay.api.writeRelay.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    s.click('passkey-other');
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Sign-in couldn’t finish'));
    expect(document.getElementById('continue-google')).toBeNull();
    expect(peekLogin(s.win.sessionStorage, passkeySwitchLeg(s.followKey, 2).id, NOW)).toBeNull();
  });

  it('no other screen after a check offers it: not checked, a waiting removal, a removed passkey (the saved key’s Continue: above)', async () => {
    for (const n of [
      { t: 'passkey_check', result: 'unchecked', code: 'rpc_disagree' },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000 },
      { t: 'passkey_check', result: 'removed', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000 },
    ] as const) {
      resetDom();
      const s = await setup();
      s.device.passkeys.push(await soft());
      s.click('continue-passkey');
      await s.answerIn(1);
      await s.says(2, n);
      await drawn();
      expect(document.getElementById('passkey-other'), n.result).toBeNull();
    }
  });
});

describe('time', () => {
  it('every sheet waits at most until the proof’s end time less the margin, held to 30 s … 300 s', async () => {
    const s = await setup();
    s.click('continue-passkey');
    expect(s.device.of('get')[0]!.publicKey!.timeout).toBe(300_000);
    await settle();
    clock = PASSKEY_EXPIRES - 100_000;
    s.click('passkey-create');
    expect(s.device.of('create')[0]!.publicKey!.timeout).toBe(70_000);
    await settle();
    clock = PASSKEY_EXPIRES - 45_000;
    s.click('passkey-continue');
    expect(s.device.of('get')[1]!.publicKey!.timeout).toBe(30_000);
  });

  it('the proof’s time already gone: no prompt, "Sign-in stopped", nothing relayed', async () => {
    const s = await setup();
    clock = PASSKEY_EXPIRES - 30_000;
    s.click('continue-passkey');
    expect(s.device.calls).toEqual([]);
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in stopped');
    expect(pageText()).toContain('passkey_expired');
    await settle();
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
  });

  it('the follow-up limit counts from the login entry’s time, not from the click', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    // The person waits 9 minutes on the chooser, then signs in: one minute of reading is left.
    clock = NOW + 9 * 60_000;
    s.click('continue-passkey');
    await s.answerIn(1);
    clock = NOW + 10 * 60_000;
    await vi.waitFor(() => expect(pageText()).toContain('You can close this window.'));
    expect(document.getElementById('passkey-finishing')).toBeNull();
  });
});

describe('failures', () => {
  it('the relay write fails: "Sign-in couldn’t finish" and the API’s code', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.relay.api.writeRelay.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    s.click('continue-passkey');
    await settle();
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in couldn’t finish');
    expect(pageText()).toContain('api_unavailable');
  });

  it('an expired login entry: "Sign-in stopped", nothing written', async () => {
    const s = await setup();
    s.device.passkeys.push(await soft());
    s.win.sessionStorage.removeItem(LOGIN_ENTRY_PREFIX + s.p.relayId);
    s.click('continue-passkey');
    await settle();
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in stopped');
    expect(pageText()).toContain('login_timeout');
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
  });
});

// Piece 6-4 (D1038; spec 6.3 D, email only: the Tech Lead, 2026-12-11): the backup chosen at sign-up, offered between
// Create and Continue only where the vault sent `signupBackup` (it read the contract's mark on both providers).
describe('the backup at sign-up (D1038)', () => {
  const ISSUER = 'https://issuer.hana-email.test';
  const EMAIL_ENV: HanaEnv = Object.freeze({ ...PK_ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email` });
  const TOKEN_1 = `{"payload":"${'a'.repeat(40)}","signatures":[]}`;
  const TOKEN_2 = `{"payload":"${'b'.repeat(40)}","signatures":[]}`;
  const typeInto = (id: string, value: string) => {
    (document.getElementById(id) as HTMLInputElement).value = value;
  };
  const submit = (id: string) => (document.getElementById(id) as HTMLButtonElement).closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  const shown = () => [...document.querySelectorAll('section button')].map((b) => b.textContent);
  const signupSetup = (o: { over?: Record<string, unknown>; createFlags?: number | null } = {}) =>
    setup({ env: EMAIL_ENV, over: { methods: ['google', 'email', 'passkey'], signupBackup: true, ...o.over } }).then((s) => {
      if (o.createFlags !== undefined) s.device.createFlags = o.createFlags;
      return s;
    });
  async function created(s: Setup) {
    s.click('continue-passkey');
    await settle();
    s.click('passkey-create');
    await settle();
  }
  /** The email step this window navigated to, with the issuer faked; its storage carried over as a navigation keeps it. */
  function emailStep(s: Setup, tokens: string[], over: Record<string, unknown> = {}) {
    const kept = Object.entries(window.sessionStorage);
    resetDom();
    for (const [k, v] of kept) window.sessionStorage.setItem(k, v);
    const win = new FakeWindow('/login/email', '', `#${s.p.relayId}`);
    win.opener = s.win.opener;
    const issuer = {
      start: vi.fn(),
      startLink: vi.fn(async () => ({ challengeId: `c1.${'A'.repeat(43)}`, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
      resend: vi.fn(),
      verify: vi.fn(async () => ({ kind: 'token', idToken: tokens.shift(), deviceTicket: null })),
      ...over,
    };
    const page = startEmailPage({ win, env: EMAIL_ENV, issuer: issuer as never, api: s.relay.api as never, tickets: window.localStorage, now: () => clock, credentials: s.device, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: () => {} });
    return { win, issuer, page };
  }
  async function code(address: string) {
    typeInto('email-address', address);
    submit('email-send');
    await vi.waitFor(() => expect(document.getElementById('email-code')).not.toBeNull());
    typeInto('email-code', '123456');
    submit('email-verify');
  }

  it('not offered without the vault’s mark, nor without email: create goes straight to “Passkey created”', async () => {
    for (const over of [{ signupBackup: undefined }, { methods: ['google', 'passkey'], signupBackup: undefined }]) {
      resetDom();
      const s = await signupSetup({ over });
      await created(s);
      expect(document.querySelector('h1')?.textContent).toBe('Passkey created');
    }
    // A message claiming the offer without email is refused outright (core auth-params): nothing is drawn from it.
    resetDom();
    const win = new FakeWindow('/login', `?v=${VAULT_FRAME}`);
    const opener = remoteWindow();
    const vault = remoteWindow({ parent: opener });
    opener.frames[VAULT_FRAME] = vault;
    win.opener = asWindow(opener);
    const page = startLoginPage({ win, env: EMAIL_ENV, now: () => clock, api: relayApi().api as never, credentials: new SoftAuthenticator(RP_ID, ENV.authOrigin), saved: window.localStorage });
    win.message(params({ methods: ['google', 'passkey'], signupBackup: true }), ENV.vaultOrigin, vault);
    await flush();
    expect(page.state.stage).toBe('connecting');
    expect(document.getElementById('continue-passkey')).toBeNull();
  });

  it('offered between Create and Continue: Add a backup? (D1084) with W13 (W14 on a device-bound passkey), Add email as backup, Not now', async () => {
    for (const [flags, line] of [
      [null, 'If you lose this passkey, you lose this wallet. Nobody can get it back.'],
      [0x5d, 'If you lose this passkey, you lose this wallet. Nobody can get it back.'],
      [0x45, 'This passkey is only on this device. Lose the device, lose the wallet.'],
    ] as const) {
      resetDom();
      const s = await signupSetup({ createFlags: flags });
      await created(s);
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
      expect(document.getElementById('signup-backup-body')?.textContent).toBe(line);
      expect(shown()).toEqual(['Add email as backup', 'Not now']);
      // Not now: the sign-up as before (W9, W10, Continue), no backup in its answer.
      s.click('signup-backup-not-now');
      expect(document.querySelector('h1')?.textContent).toBe('Passkey created');
      s.click('passkey-continue');
      const first = await s.answerIn(1);
      expect((first.passkey as RelayPasskeyAnswer).form).toBe('registering');
      expect(first.backup).toBeUndefined();
    }
  });

  it('email: the code step for the signup_backup nonce, then “Backup added.”, then Continue sends the backup with the sign-up', async () => {
    const s = await signupSetup();
    await created(s);
    const made = s.device.passkeys[0]!;
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${s.p.relayId}`]));
    // Nothing relayed yet; the login's entry is kept for the sign-up; the context names the purpose and the passkey.
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    expect(peekLogin(s.win.sessionStorage, s.p.relayId, NOW)).not.toBeNull();
    const ctx = readEmailContext(s.win.sessionStorage, s.p.relayId, NOW)!.context;
    const passkeyIk = identityKeyHex('s1', 'passkey', passkeySub(1, made.key));
    expect(ctx.proof).toEqual({
      purpose: 'signup_backup',
      commitment: { scopeId: 's1', sessionPublicKey: Array.from(s.p.sessionPublicKey), expiresAtMs: s.p.expiresAtMs, keyIndex: 0, maxUses: 1, salt: Array.from(s.p.salt), passkeyIk },
    });
    expect(ctx.signup).toEqual({ id: base64UrlEncode(made.id), alg: 1, key: base64UrlEncode(made.key), deviceBound: false, passkeyExpiresAtMs: PASSKEY_EXPIRES });
    // The commitment's nonce is the one the vault expects for this session and passkey (core signupBackupNonceFor).
    const acked = s.acked.length;
    const e = emailStep(s, [TOKEN_1]);
    await vi.waitFor(() => expect(e.page.stage).toBe('address'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
    await code('ada@example.com');
    expect(e.issuer.startLink.mock.calls[0]!.slice(1, 4)).toEqual(['ada@example.com', 'signup_backup', ctx.proof!.commitment]);
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Backup added.'));
    expect(pageText()).toContain('Confirm once more to finish.');
    expect(shown()).toEqual(['Continue']);
    // The vault heard no email progress: this is no email sign-in.
    expect(s.acked.slice(acked)).not.toContain('email_code');
    s.click('passkey-continue');
    const g = s.device.of('get').at(-1)!.publicKey!;
    expect(g.allowCredentials?.map((x) => Buffer.from(x.id as ArrayBuffer).toString('base64url'))).toEqual([base64UrlEncode(made.id)]);
    const first = await s.answerIn(1);
    const a = first.passkey as RelayPasskeyAnswer;
    expect(a.form).toBe('registering');
    expect(challengeOf(a)).toBe(base64UrlEncode(registeringChallenge(claimsOf(s.p), { cred: passkeyCred(made.id), alg: 1, key: made.key })));
    expect(first.backup).toBe(TOKEN_1);
    // The vault lets the window go: it closes as any passkey sign-in does.
    await s.says(2, { t: 'leave', banners: [] });
    await vi.waitFor(() => expect(e.win.closed).toBe(true));
  });

  it('an address that opens a Google-made wallet: W19 on the address screen, the sign-up goes on (Cancel skips)', async () => {
    const s = await signupSetup();
    await created(s);
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
    const e = emailStep(s, [], { verify: vi.fn(async () => ({ kind: 'google_wallet', deviceTicket: null })) });
    await vi.waitFor(() => expect(e.page.stage).toBe('address'));
    await code('ada@example.com');
    await vi.waitFor(() => expect(e.page.notice).toBe('has_wallet'));
    expect(e.page.stage).toBe('address');
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
    expect(document.getElementById('email-notice')?.textContent).toContain('This email already has a wallet here. Use another one.');
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    (document.getElementById('email-cancel') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Passkey created'));
    s.click('passkey-continue');
    const first = await s.answerIn(1);
    expect((first.passkey as RelayPasskeyAnswer).form).toBe('registering');
    expect(first.backup).toBeUndefined();
  });

  it('an issuer refusal that ends an email sign-in (`email_not_enabled`): its code on the address screen, the sign-up goes on', async () => {
    const s = await signupSetup();
    await created(s);
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
    const e = emailStep(s, [], { startLink: vi.fn(async () => Promise.reject(new ApiError(403, 'email_not_enabled', 'off', null, null))) });
    await vi.waitFor(() => expect(e.page.stage).toBe('address'));
    typeInto('email-address', 'ada@example.com');
    submit('email-send');
    await vi.waitFor(() => expect(e.page.notice).toBe('email_not_enabled'));
    expect(e.page.stage).toBe('address');
    expect(document.getElementById('email-notice')?.textContent).toContain('email_not_enabled');
    expect(s.relay.api.writeRelay).not.toHaveBeenCalled();
    (document.getElementById('email-cancel') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Passkey created'));
  });

  it('Cancel on the email step skips the backup, not the sign-up', async () => {
    const s = await signupSetup();
    await created(s);
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
    const e = emailStep(s, []);
    await vi.waitFor(() => expect(e.page.stage).toBe('address'));
    (document.getElementById('email-cancel') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Passkey created'));
    s.click('passkey-continue');
    const first = await s.answerIn(1);
    expect((first.passkey as RelayPasskeyAnswer).form).toBe('registering');
    expect(first.backup).toBeUndefined();
  });

  it('refused by the vault: W19 (or the code) with the offer again; another address goes to the same notice’s answer', async () => {
    const s = await signupSetup();
    await created(s);
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
    emailStep(s, [TOKEN_1, TOKEN_2]);
    await vi.waitFor(() => expect(document.getElementById('email-address')).not.toBeNull());
    await code('ada@example.com');
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Backup added.'));
    s.click('passkey-continue');
    expect((await s.answerIn(1)).backup).toBe(TOKEN_1);
    await s.says(2, { t: 'passkey_check', result: 'backup_refused', code: 'has_wallet' });
    await vi.waitFor(() => expect(document.getElementById('signup-backup-taken')?.textContent).toBe('This email already has a wallet here. Use another one.'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
    expect(shown()).toEqual(['Add email as backup', 'Not now']);
    s.click('signup-backup-email');
    await vi.waitFor(() => expect(document.getElementById('email-address')).not.toBeNull());
    await code('bea@example.com');
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Backup added.'));
    s.click('passkey-continue');
    const second = await s.answerIn(3);
    expect((second.passkey as RelayPasskeyAnswer).form).toBe('registering');
    expect(second.backup).toBe(TOKEN_2);
    // Another refusal, of another kind: its code under W13, and Not now sends the sign-up alone.
    await s.says(4, { t: 'passkey_check', result: 'backup_refused', code: 'token_invalid' });
    await vi.waitFor(() => expect(document.getElementById('signup-backup-body')).not.toBeNull());
    expect(pageText()).toContain('token_invalid');
    s.click('signup-backup-not-now');
    s.click('passkey-continue');
    const third = await s.answerIn(5);
    expect((third.passkey as RelayPasskeyAnswer).form).toBe('registering');
    expect(third.backup).toBeUndefined();
  });
});
