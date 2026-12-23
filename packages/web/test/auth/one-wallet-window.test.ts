// @vitest-environment happy-dom
// The sign-in window's screens for "one wallet per person" (auth/email-page.ts): what each notice shows, word for word,
// what each button answers, the leg the window goes on with, and that an app without one method never offers it.
import {
  ApiError,
  type FollowNotice,
  type RelayCiphertext,
  decryptRelayPayload,
  encryptRelayValue,
  followSlot,
  passkeySwitchLeg,
  relayIdFor,
  sessionNonce,
} from '@hana-id/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import type { EmailApi } from '../../src/auth/email-api.ts';
import { type EmailPage, GOOGLE_WALLET_TEXT, PASSKEY_GOOGLE_WALLET_TEXT, startEmailPage } from '../../src/auth/email-page.ts';
import { EMAIL_ENTRY_PREFIX, readEmailContext } from '../../src/auth/email-storage.ts';
import { EMAIL_PATH } from '../../src/auth/login-page.ts';
import { LOGIN_ENTRY_PREFIX, peekLogin, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { ONE_WALLET_TEXT } from '../../src/auth/one-wallet-text.ts';
import { SHARE_MARK_PREFIX, markEmailShare } from '../../src/auth/share-handoff.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, type RemoteWindow, asWindow, flush, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';

const ISSUER = 'https://issuer.hana-email.test';
const EMAIL_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email`, passkey: { rpId: 'auth.hana-auth.test' } });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;
const NOW = 1_800_000_000_000;
const CID = 'c'.repeat(43);
const TOKEN = '{"payload":"eyJ","signatures":[{"protected":"eyJ","signature":"sig"}]}';
const SUBJECT = '110248495921238986420';
const CHALLENGE = { challengeId: CID, expiresAtMs: NOW + 600_000, to: 'a…@example.com' };

beforeEach(() => resetDom());

const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const buttons = () => [...document.querySelectorAll('button')].map((b) => b.textContent);
const h1 = () => document.querySelector('h1')?.textContent;
const line = () => document.getElementById('one-wallet-text')?.textContent ?? null;
const submit = (id: string) => (document.getElementById(id) as HTMLButtonElement).closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

type Methods = ('google' | 'email')[];
function setup(o: { methods?: Methods; method?: 'google' | 'email'; env?: HanaEnv; next?: number; context?: Record<string, unknown>; first?: boolean } = {}) {
  const methods = o.methods ?? ['google', 'email'];
  const clientId = methods.includes('google') ? CLIENT_ID : null;
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const expiresAtMs = 1_900_000_000_000;
  const nonce = sessionNonce({ signer: ENV.signer, scopeId: 's1', sessionPublicKey, expiresAtMs, keyIndex: 0, maxUses: 1, salt });
  const relayId = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow(EMAIL_PATH, '', `#${relayId}`);
  const opener = remoteWindow();
  opener.frames[VAULT_FRAME] = remoteWindow({ parent: opener });
  win.opener = asWindow(opener);
  vaultAcks(opener.frames[VAULT_FRAME] as RemoteWindow, win);
  storeLoginEntry(win.sessionStorage, relayId, Uint8Array.from(relayKey), NOW, undefined, { followKey: Uint8Array.from(followKey), ...(clientId ? { clientId } : {}), ...(o.first ? {} : { home: relayId, next: o.next ?? 2 }) });
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
  win.sessionStorage.setItem(
    EMAIL_ENTRY_PREFIX + relayId,
    JSON.stringify({
      v: 1,
      createdAt: NOW,
      c: { pk: PK, appName: 'Partner App', parentOrigin: PARTNER, scopeId: 's1', sessionPublicKey: b64(sessionPublicKey), expiresAtMs, salt: b64(salt), keyIndex: 0, maxUses: 1, nonce, clientId, methods, ...(o.method ? { method: o.method } : {}), emailHint: null, opener: 'partner', vaultFrame: VAULT_FRAME, challengeId: null, ...o.context },
    }),
  );
  const slots = new Map<string, RelayCiphertext>();
  const issuer = {
    start: vi.fn(async () => ({ challengeId: CID, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
    startLink: vi.fn(async () => ({ challengeId: CID, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
    resend: vi.fn(async () => ({ challengeId: CID, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
    verify: vi.fn(async () => ({ kind: 'token', idToken: TOKEN, deviceTicket: null })),
  };
  const writes: { id: string; v: RelayCiphertext }[] = [];
  const api = {
    getApp: vi.fn(),
    login: vi.fn(),
    writeRelay: vi.fn(async (id: string, v: RelayCiphertext) => void writes.push({ id, v })),
    readRelay: vi.fn(async (id: string) => {
      const v = slots.get(id);
      if (!v) {
        await new Promise((r) => setTimeout(r, 2));
        return null;
      }
      slots.delete(id);
      return { ...v, serverTimeMs: NOW };
    }),
  };
  const open = (w: FakeWindow): EmailPage =>
    startEmailPage({ win: w, env: o.env ?? EMAIL_ENV, issuer: issuer as unknown as EmailApi, api: api as unknown as AuthApi, tickets: null, now: () => NOW, googleEmailFlow: 'token_first', setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: () => {} });
  const page = open(win);
  const read = async (id: string) => {
    await vi.waitFor(() => expect(writes.some((w) => w.id === id)).toBe(true));
    return decryptRelayPayload(relayKey, id, writes.find((w) => w.id === id)!.v);
  };
  return {
    win,
    page,
    open,
    issuer,
    api,
    writes,
    relayId,
    relayKey,
    followKey,
    nonce,
    read,
    async says(n: number, notice: FollowNotice, key = followKey) {
      const { id } = followSlot(key, n);
      slots.set(id, await encryptRelayValue(relayKey, id, notice));
    },
    answerIn: (n: number, key = followKey) => read(followSlot(key, n).id),
    leg: (n: number) => passkeySwitchLeg(followKey, n),
  };
}
type S = ReturnType<typeof setup>;

async function shown(s: S, n: number, notice: FollowNotice, code: string): Promise<void> {
  await s.says(n, notice);
  await vi.waitFor(() => expect(s.page.notice).toBe(code));
}
/** Google's request the window left for, and the entry its answer comes back to. */
async function wentToGoogle(s: S) {
  await vi.waitFor(() => expect(s.win.location.assigned).toHaveLength(1));
  const url = new URL(s.win.location.assigned[0]!);
  const state = url.searchParams.get('state')!;
  return { url, entry: JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + state)!) as Record<string, unknown> };
}

describe('the words, one screen each', () => {
  it.each<[string, FollowNotice, string, string | null, string[], Methods?]>([
    ['Google was just used', { t: 'use_other', method: 'google', why: 'in_use' }, 'Continue with Google', 'You just used Google here. Use it again to sign in.', ['Continue with Google', 'Cancel']],
    ['email was just used', { t: 'use_other', method: 'email', why: 'in_use' }, 'Continue with email', 'You just used email here. Use it again to sign in.', ['Continue with email', 'Cancel']],
    ['Google has the wallet', { t: 'use_other', method: 'google', why: 'has_wallet' }, 'Sign in with Google', GOOGLE_WALLET_TEXT, ['Continue with Google', 'Cancel']],
    ['a passkey’s wallet', { t: 'use_other', method: 'google', why: 'has_wallet', root: 'passkey' }, 'Sign in with Google', PASSKEY_GOOGLE_WALLET_TEXT, ['Continue with Google', 'Cancel']],
    ['Google before?', { t: 'google_before' }, 'Used Google here before?', null, ['Yes', 'No']],
    ['Google before, of an email being added?', { t: 'google_before', backup: true }, 'Used Google here with the email you’re adding?', null, ['Yes', 'No']],
    ['the same, of a wallet with Google', { t: 'google_before', backup: true, another: true }, 'Used another Google account here with the email you’re adding?', null, ['Yes', 'No']],
    ['link?', { t: 'link_ask', canLink: true }, 'This email already has a wallet', 'Link Google to open it.', ['Link and continue', 'No'], ['google']],
    ['can’t be linked', { t: 'link_ask', canLink: false }, 'This email already has a wallet.', 'Open it in Passport Home.', ['Passport Home'], ['google']],
  ])('%s', async (_name, notice, title, text, all, methods) => {
    const s = setup(methods ? { methods } : {});
    await s.says(2, notice);
    await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
    expect(h1()).toBe(title);
    expect(line()).toBe(text);
    expect(buttons()).toEqual(all);
    // The keyboard starts on the first choice; every button has its words as its name.
    expect(document.activeElement).toBe(document.querySelector('button'));
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(s.writes).toEqual([]);
  });

  it.each<[string, string, string]>([
    ['sign_in_not_offered', 'Sign-in stopped', 'You can’t sign in to this app with this email yet.'],
    ['google_email_unverified', 'Google hasn’t confirmed this email.', 'Confirm it with Google, then try again.'],
  ])('stop %s', async (code, title, text) => {
    const s = setup();
    await s.says(2, { t: 'stop', code });
    await vi.waitFor(() => expect(s.page.stage).toBe('stopped'));
    expect(h1()).toBe(title);
    expect(pageText()).toContain(text);
  });
});

describe('going on with the other sign-in', () => {
  it.each<[string, FollowNotice, string, 'other' | 'yes']>([
    ['use_other', { t: 'use_other', method: 'google', why: 'in_use' }, 'other-continue', 'other'],
    ['use_other, has a wallet', { t: 'use_other', method: 'google', why: 'has_wallet' }, 'other-continue', 'other'],
    ['google_before, Yes', { t: 'google_before' }, 'google-yes', 'yes'],
  ])('%s: tells the vault, then Google on a leg of its own', async (_n, notice, button, choice) => {
    const s = setup();
    markEmailShare(s.win.sessionStorage, s.relayId, NOW);
    await s.says(2, notice);
    await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
    click(button);
    expect(await s.answerIn(3)).toEqual({ choice });
    const { url, entry } = await wentToGoogle(s);
    const leg = s.leg(2);
    expect(leg.id).not.toBe(s.relayId);
    // Google's answer goes to the leg's first slot, under the login's own nonce and relay key and the leg's follow-up key.
    expect(entry).toMatchObject({ s: leg.id, n: s.nonce, f: Buffer.from(leg.followKey).toString('base64url'), relayKey: Buffer.from(s.relayKey).toString('base64url') });
    expect([url.searchParams.get('response_type'), url.searchParams.get('prompt')]).toEqual(['token', 'select_account']);
    // The context moved with it (the login's limit unchanged), and so did the email sheet's mark.
    expect(readEmailContext(s.win.sessionStorage, s.relayId, NOW)).toBeNull();
    expect(readEmailContext(s.win.sessionStorage, leg.id, NOW)?.createdAt).toBe(NOW);
    expect(s.win.sessionStorage.getItem(SHARE_MARK_PREFIX + leg.id)).not.toBeNull();
    expect(s.win.sessionStorage.getItem(SHARE_MARK_PREFIX + s.relayId)).toBeNull();
  });

  it('email: the address step in the same window; its token goes to the leg, and the window follows the leg', async () => {
    const s = setup({ method: 'google' });
    await shown(s, 2, { t: 'use_other', method: 'email', why: 'in_use' }, 'use_other');
    click('other-continue');
    await vi.waitFor(() => expect(s.page.stage).toBe('address'));
    const leg = s.leg(2);
    expect(s.win.replaced).toEqual([`${EMAIL_PATH}#${leg.id}`]);
    (document.getElementById('email-address') as HTMLInputElement).value = 'ada@example.com';
    submit('email-send');
    await vi.waitFor(() => expect(s.page.stage).toBe('code'));
    (document.getElementById('email-code') as HTMLInputElement).value = '123456';
    submit('email-verify');
    expect(await s.read(leg.id)).toEqual({ idToken: TOKEN });
    await s.says(2, { t: 'stop', code: 'login_cancelled' }, leg.followKey);
    await vi.waitFor(() => expect(s.page.stage).toBe('stopped'));
  });

  it('a reload on that address step goes on; the login’s used slot opens nothing', async () => {
    const s = setup();
    await shown(s, 2, { t: 'use_other', method: 'email', why: 'in_use' }, 'use_other');
    click('other-continue');
    await vi.waitFor(() => expect(s.page.stage).toBe('address'));
    const again = new FakeWindow(EMAIL_PATH, '', `#${s.leg(2).id}`);
    again.opener = s.win.opener;
    expect(s.open(again).stage).toBe('address');
    const old = new FakeWindow(EMAIL_PATH, '', `#${s.relayId}`);
    old.opener = s.win.opener;
    expect(s.open(old).stage).toBe('error');
  });

  it('a reload on a choice: the notice can’t be read twice, so the window says to start again', async () => {
    const s = setup();
    await shown(s, 2, { t: 'google_before' }, 'google_before');
    const again = new FakeWindow(EMAIL_PATH, '', `#${s.relayId}`);
    again.opener = s.win.opener;
    const p = s.open(again);
    expect([p.stage, p.notice]).not.toContain('google_before');
  });

  it('two presses answer once; Cancel ends the sign-in', async () => {
    const s = setup();
    await shown(s, 2, { t: 'google_before' }, 'google_before');
    const [yes, no] = [document.getElementById('google-yes') as HTMLButtonElement, document.getElementById('google-no') as HTMLButtonElement];
    no.click();
    yes.click();
    expect(await s.answerIn(3)).toEqual({ choice: 'no' });
    await flush();
    expect(s.writes).toHaveLength(1);
    // "No" goes on with this sign-in: the window reads the vault's next word.
    expect(s.page.stage).toBe('following');

    resetDom();
    const c = setup();
    await shown(c, 2, { t: 'use_other', method: 'google', why: 'in_use' }, 'use_other');
    click('email-cancel');
    expect(await c.answerIn(3)).toEqual({ error: 'email_cancelled' });
    await vi.waitFor(() => expect(c.page.stage).toBe('done'));
  });

  it('a backup’s "Yes" opens no leg: the vault says how it ends', async () => {
    const s = setup();
    await shown(s, 2, { t: 'google_before', backup: true }, 'google_before');
    click('google-yes');
    expect(await s.answerIn(3)).toEqual({ choice: 'yes' });
    await flush();
    expect(s.win.location.assigned).toEqual([]);
    expect(s.page.stage).toBe('following');
  });
});

describe('an app without email sign-in never offers it', () => {
  const noEmail = () => expect(pageText()).not.toMatch(/sign in with (your )?email|continue with email|different email/iu);

  it('"No" to the link: the choices again, Google only, with no word of a cancel', async () => {
    const s = setup({ methods: ['google'] });
    await shown(s, 2, { t: 'link_ask', canLink: true }, 'link_ask');
    noEmail();
    click('link-no');
    expect(await s.answerIn(3)).toEqual({ choice: 'no' });
    await vi.waitFor(() => expect(s.page.stage).toBe('choosing'));
    expect(buttons()).toEqual(['Continue with Google']);
    expect(document.getElementById('google-cancelled')).toBeNull();
    noEmail();
    click('continue-google');
    const { entry } = await wentToGoogle(s);
    expect(entry).toMatchObject({ s: s.leg(2).id });
  });

  it('Back from Google’s screen after "No": start again from the app, never the address step', async () => {
    const s = setup({ methods: ['google'] });
    await shown(s, 2, { t: 'link_ask', canLink: true }, 'link_ask');
    click('link-no');
    await vi.waitFor(() => expect(s.page.stage).toBe('choosing'));
    click('continue-google');
    await wentToGoogle(s);
    const again = new FakeWindow(EMAIL_PATH, '', `#${s.leg(2).id}`);
    again.opener = s.win.opener;
    const p = s.open(again);
    expect([p.stage, h1(), document.getElementById('email-address')]).toEqual(['error', 'Sign-in stopped', null]);
    expect(pageText()).toContain('Start again from the app.');
    noEmail();
  });

  it('the window closed on the choices after "No": the vault hears it at once, on the leg it waits on', async () => {
    const s = setup({ methods: ['google'] });
    await shown(s, 2, { t: 'link_ask', canLink: true }, 'link_ask');
    click('link-no');
    await vi.waitFor(() => expect(s.page.stage).toBe('choosing'));
    await flush();
    s.win.dispatch('pagehide');
    expect(await s.read(s.leg(2).id)).toEqual({ error: 'google_cancelled' });
  });

  it('"Link and continue", then the code the vault’s next notice brings: sent at once, answered as a link', async () => {
    const s = setup({ methods: ['google'] });
    await shown(s, 2, { t: 'link_ask', canLink: true }, 'link_ask');
    click('link-continue');
    expect(await s.answerIn(3)).toEqual({ choice: 'link' });
    expect(s.issuer.resend).not.toHaveBeenCalled();
    await s.says(4, { t: 'link_ask', canLink: true, challenge: CHALLENGE });
    await vi.waitFor(() => expect(s.page.stage).toBe('code'));
    expect(s.issuer.resend).toHaveBeenCalledWith(CID);
    expect(pageText()).toContain('a…@example.com');
    noEmail();
    expect(document.getElementById('email-other')).toBeNull();
    (document.getElementById('email-code') as HTMLInputElement).value = '123456';
    submit('email-verify');
    expect(await s.answerIn(5)).toEqual({ idToken: TOKEN, as: 'link' });
  });

  it('a code that can’t be used any more ends the sign-in: never the address step', async () => {
    const { ApiError } = await import('@hana-id/core');
    const s = setup({ methods: ['google'] });
    await s.says(2, { t: 'link_ask', canLink: true, challenge: CHALLENGE });
    await vi.waitFor(() => expect(s.page.stage).toBe('code'));
    s.issuer.verify.mockRejectedValueOnce(new ApiError(410, 'challenge_expired', 'x', null, null));
    (document.getElementById('email-code') as HTMLInputElement).value = '123456';
    submit('email-verify');
    expect(await s.answerIn(3)).toEqual({ error: 'email_challenge_expired' });
    expect(document.getElementById('email-address')).toBeNull();
    noEmail();
  });

  it('a link refused after the code: the way to Passport Home', async () => {
    const { ApiError } = await import('@hana-id/core');
    const s = setup({ methods: ['google'] });
    await s.says(2, { t: 'link_ask', canLink: true, challenge: CHALLENGE });
    await vi.waitFor(() => expect(s.page.stage).toBe('code'));
    s.issuer.verify.mockRejectedValueOnce(new ApiError(409, 'link_refused', 'x', null, null));
    (document.getElementById('email-code') as HTMLInputElement).value = '123456';
    submit('email-verify');
    await vi.waitFor(() => expect(h1()).toBe(ONE_WALLET_TEXT.homeTitle));
    noEmail();
  });

  it('Passport Home: the vault hears the end first, then the window goes to /home', async () => {
    const s = setup({ methods: ['google'] });
    await shown(s, 2, { t: 'link_ask', canLink: false }, 'link_home');
    click('go-home');
    expect(await s.answerIn(3)).toEqual({ error: 'email_cancelled' });
    await vi.waitFor(() => expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/home`]));
  });

  it('Google’s permission screen: no email button, and the other account’s own line', async () => {
    for (const reason of ['declined', 'account_mismatch'] as const) {
      resetDom();
      const s = setup({ methods: ['google'] });
      await s.says(2, { t: 'email_consent', reason, loginHint: SUBJECT });
      await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
      expect(buttons()).toEqual(['Try Google again', 'Cancel']);
      if (reason === 'account_mismatch') expect(document.getElementById('consent-text')?.textContent).toBe('You picked another Google account. Try again with the first one.');
      noEmail();
    }
    resetDom();
    // With email sign-in the screen is as it was.
    const s = setup();
    await s.says(2, { t: 'email_consent', reason: 'account_mismatch', loginHint: SUBJECT });
    await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
    expect(buttons()).toEqual(['Try Google again', 'Sign in with email instead', 'Cancel']);
    expect(pageText()).toContain('or sign in with email instead.');
  });
});

describe('an app without Google', () => {
  it('"Yes" goes nowhere by itself: the vault’s next notice points to Passport Home', async () => {
    const s = setup({ methods: ['email'] });
    await shown(s, 2, { t: 'google_before' }, 'google_before');
    click('google-yes');
    expect(await s.answerIn(3)).toEqual({ choice: 'yes' });
    await s.says(4, { t: 'link_ask', canLink: false });
    await vi.waitFor(() => expect(s.page.notice).toBe('link_home'));
    expect(s.win.location.assigned).toEqual([]);
    expect(buttons()).toEqual(['Passport Home']);
    expect(pageText()).not.toContain('Google');
  });
});

// ---- adding a sign-in to a wallet: the same check, asked of the address being added ----

const LINK_PENDING = 'This sign-in method was added to a wallet recently. It can open the wallet once its waiting period ends.';
const EMAIL_TAKEN = 'This email already has a wallet here. Use another one.';
const GOOGLE_TAKEN = 'This Google account already has a wallet here. Use another one.';
const linkNew = { purpose: 'link_new', commitment: { scopeId: 's1', rootIk: '1a'.repeat(32), epoch: 0, salt: Array(32).fill(7) } };
const typed = (id: string, value: string) => ((document.getElementById(id) as HTMLInputElement).value = value);
async function code(s: S): Promise<void> {
  typed('email-address', 'ada@example.com');
  submit('email-send');
  await vi.waitFor(() => expect(s.page.stage).toBe('code'));
  typed('email-code', '123456');
  submit('email-verify');
}

describe('adding a sign-in: why it stopped', () => {
  it.each<[string, string, string?]>([
    ['google_has_wallet', GOOGLE_TAKEN],
    ['email_has_wallet', EMAIL_TAKEN],
    ['link_waits', LINK_PENDING],
    ['link_try_later', 'Journear couldn’t do this just now. Try again later.'],
    ['link_try_again', 'Journear couldn’t finish the sign-in. Close this window and try again from the app.'],
    ['link_unverified', 'Confirm it with Google, then try again.', 'Google hasn’t confirmed this email.'],
  ])('%s: its line and a Close button', async (stop, text, title = 'Sign-in stopped') => {
    const s = setup();
    await s.says(2, { t: 'stop', code: stop });
    await vi.waitFor(() => expect(s.page.stage).toBe('stopped'));
    expect(h1()).toBe(title);
    expect(pageText()).toContain(text);
    expect(buttons()).toEqual(['Close']);
    click('stop-close');
    expect(s.win.closed).toBe(true);
  });

  it('the stops that were there before the check have no new button', async () => {
    for (const stop of ['link_pending', 'link_refused', 'api_unavailable', 'google_email_unverified']) {
      resetDom();
      const s = setup();
      await s.says(2, { t: 'stop', code: stop });
      await vi.waitFor(() => expect(s.page.stage).toBe('stopped'));
      expect(buttons(), stop).toEqual([]);
    }
  });

  it('Google’s address needed: Google again or Cancel, never an email sign-in; the answer comes back one notice on, in the kept slots too', async () => {
    for (const next of [4, 12]) {
      resetDom();
      const s = setup({ next });
      await s.says(next, { t: 'email_consent', reason: 'declined', loginHint: SUBJECT, link: true });
      await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
      expect(buttons()).toEqual(['Try Google again', 'Cancel']);
      expect(document.getElementById('consent-text')?.textContent).toContain('Without it you can’t add this Google account.');
      click('consent-google');
      const { url, entry } = await wentToGoogle(s);
      expect(url.searchParams.get('scope')).toBe('email');
      expect(url.searchParams.get('login_hint')).toBe(SUBJECT);
      expect(url.searchParams.get('state')).toBe(followSlot(s.followKey, next + 1).id);
      expect(entry).toMatchObject({ leg: 'access', sn: 'g', h: SUBJECT, next: next + 2 });
      // The callback reads that entry whole, the kept slots' too.
      expect(peekLogin(s.win.sessionStorage, url.searchParams.get('state')!, NOW)?.next).toBe(next + 2);
    }
  });
});

describe('the email step of an added sign-in', () => {
  it.each([
    ['google_wallet', EMAIL_TAKEN, 'has_wallet'],
    ['link_pending', LINK_PENDING, 'link_pending'],
  ])('%s from the code: said on the address screen; another address goes on, Cancel is a plain cancel', async (what, text, notice) => {
    for (const end of ['another', 'cancel'] as const) {
      resetDom();
      const s = setup({ first: true, context: { proof: linkNew } });
      await vi.waitFor(() => expect(s.page.stage).toBe('address'));
      s.issuer.verify.mockImplementationOnce(async () => {
        if (what === 'google_wallet') return { kind: 'google_wallet' } as never;
        throw new ApiError(409, 'link_pending', 'x', null, null, {});
      });
      await code(s);
      await vi.waitFor(() => expect(s.page.notice).toBe(notice));
      expect(s.page.stage).toBe('address');
      expect(document.getElementById('email-notice')?.textContent).toBe(text);
      expect(s.writes).toEqual([]);
      if (end === 'another') {
        await code(s);
        expect(await s.read(s.relayId)).toEqual({ idToken: TOKEN });
      } else {
        click('email-cancel');
        // The vault, and so the app, learns no more than from any cancel.
        expect(await s.read(s.relayId)).toEqual({ error: 'email_cancelled' });
      }
    }
  });

  it('a sign-in whose email waits to join a wallet: the same line and ways on', async () => {
    const s = setup({ first: true });
    await vi.waitFor(() => expect(s.page.stage).toBe('address'));
    s.issuer.verify.mockImplementationOnce(async () => Promise.reject(new ApiError(409, 'link_pending', 'x', null, null, {})));
    await code(s);
    await vi.waitFor(() => expect(s.page.notice).toBe('link_pending'));
    expect(document.getElementById('email-notice')?.textContent).toBe(LINK_PENDING);
    expect(buttons()).toEqual(['Cancel', 'Send code']);
  });
});

describe('a passkey wallet’s backup: one question, and the last word after it', () => {
  const backupDone: FollowNotice = { t: 'done', banners: [{ provider: 'email', status: 'pending', effectiveAtMs: NOW + 86_400_000, fresh: true }] };
  /** The window after the passkey's answer: `at` is where its backup began, so the last word is due four slots on. */
  const waiting = (at: number, provider: 'google' | 'email' = 'email') => setup({ next: at + 4, context: { backup: { provider, at } } });

  it.each([0, 4, 8])('asked where the last word was due (a backup begun at slot %i): the last word is read one notice later', async (at) => {
    const s = waiting(at);
    await shown(s, at + 4, { t: 'google_before', backup: true }, 'google_before');
    click('google-no');
    expect(await s.answerIn(at + 5)).toEqual({ choice: 'no' });
    await s.says(at + 6, backupDone);
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(h1()).toBe('Backup added.');
  });

  it('Google asked again: the window is another page by then, and still knows', async () => {
    const s = waiting(4, 'google');
    await s.says(8, { t: 'email_consent', reason: 'declined', loginHint: SUBJECT, link: true });
    await vi.waitFor(() => expect(s.page.stage).toBe('link_choice'));
    expect(readEmailContext(s.win.sessionStorage, s.relayId, NOW)?.context.backup).toEqual({ provider: 'google', at: 4, asked: true });
  });

  it('why it stopped, in the backup’s own screen, with the question before it or not', async () => {
    for (const asked of [false, true])
      for (const [stop, text] of [
        ['has_wallet', EMAIL_TAKEN],
        ['link_waits', LINK_PENDING],
        ['link_unverified', 'Google hasn’t confirmed this email. Confirm it with Google, then try again.'],
        // The answer from before the check keeps its words.
        ['link_pending', 'Journear couldn’t do this just now.'],
        ['link_try_later', 'Journear couldn’t do this just now.'],
        ['wallet_check_unavailable', 'Journear couldn’t do this just now.'],
      ] as const) {
        resetDom();
        const s = waiting(4);
        if (asked) {
          await shown(s, 8, { t: 'google_before', backup: true }, 'google_before');
          click('google-yes');
          expect(await s.answerIn(9)).toEqual({ choice: 'yes' });
        }
        await s.says(asked ? 10 : 8, { t: 'stop', code: stop });
        await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
        expect(document.getElementById('backup-what')?.textContent).toBe(text);
        expect(buttons()).toEqual(['Close']);
      }
  });

  it('Google as the backup: its address first, while the vault asks for it; else the request as before', async () => {
    for (const address of [true, false]) {
      resetDom();
      const s = setup({ next: 4 });
      await s.says(4, { t: 'done', banners: [], backup: { deviceBound: false, google: { method: 'google', nonce: 'N'.repeat(43), loginHint: null, ...(address ? { address: true as const } : {}) } } });
      await vi.waitFor(() => expect(s.page.stage).toBe('backup_offer'));
      click('backup-google');
      const { url, entry } = await wentToGoogle(s);
      if (address) {
        expect(url.searchParams.get('response_type')).toBe('token');
        expect(url.searchParams.get('scope')).toBe('openid email');
        expect(url.searchParams.has('nonce')).toBe(false);
        expect(entry).toMatchObject({ leg: 'proof', sn: 'a', n: 'N'.repeat(43), next: 6 });
      } else {
        expect(url.searchParams.get('response_type')).toBe('id_token');
        expect(url.searchParams.get('scope')).toBe('openid');
        expect(url.searchParams.get('nonce')).toBe('N'.repeat(43));
        expect(entry).not.toHaveProperty('sn');
      }
    }
  });
});
