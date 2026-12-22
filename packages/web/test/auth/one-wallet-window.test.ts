// @vitest-environment happy-dom
// The sign-in window's screens for "one wallet per person" (auth/email-page.ts): what each notice shows, word for word,
// what each button answers, the leg the window goes on with, and that an app without one method never offers it.
import {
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
import { LOGIN_ENTRY_PREFIX, storeLoginEntry } from '../../src/auth/login-storage.ts';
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
function setup(o: { methods?: Methods; method?: 'google' | 'email'; env?: HanaEnv } = {}) {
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
  storeLoginEntry(win.sessionStorage, relayId, Uint8Array.from(relayKey), NOW, undefined, { followKey: Uint8Array.from(followKey), ...(clientId ? { clientId } : {}), home: relayId, next: 2 });
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
  win.sessionStorage.setItem(
    EMAIL_ENTRY_PREFIX + relayId,
    JSON.stringify({
      v: 1,
      createdAt: NOW,
      c: { pk: PK, appName: 'Partner App', parentOrigin: PARTNER, scopeId: 's1', sessionPublicKey: b64(sessionPublicKey), expiresAtMs, salt: b64(salt), keyIndex: 0, maxUses: 1, nonce, clientId, methods, ...(o.method ? { method: o.method } : {}), emailHint: null, opener: 'partner', vaultFrame: VAULT_FRAME, challengeId: null },
    }),
  );
  const slots = new Map<string, RelayCiphertext>();
  const issuer = {
    start: vi.fn(async () => ({ challengeId: CID, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
    startLink: vi.fn(),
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
    await vi.waitFor(() => expect(s.win.location.assigned).toEqual(['/home']));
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
