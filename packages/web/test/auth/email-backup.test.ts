// @vitest-environment happy-dom
// passkey-spec.md piece 6, PR 6-4: the sign-in window's part of a passkey wallet's backup added later (6.3 E; D1028
// question 6; the words W12 to W16, W18, W19, W35 of D1027), shown by /login/email's follow-up mode, and the member's
// notice naming a passkey (W34, 6.4 "The notices").
import { type FollowNotice, type PasskeyProve, type RelayCiphertext, base64UrlDecode, base64UrlEncode, decryptRelayPayload, encryptRelayValue, followSlot, fromHex, identityKeyHex, linkAccountNonce, relayIdFor, sessionNonce } from '@hana-id/core';
import { removalDateText } from '@hana-id/core/removal-text';
import { ordinaryChallenge, passkeyAud } from '@hana-id/core/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailApi } from '../../src/auth/email-api.ts';
import { BACKUP_OFFER_EVERY_MS, BACKUP_OFFER_KEY, backupOfferDue, readBackupSeen } from '../../src/auth/backup-offer.ts';
import { CHANGE_TEXT } from '../../src/auth/change-text.ts';
import { BACKUP_TEXT, type EmailPage, FOLLOW_LIMIT_MS, LEAVE_TEXT, memberKindWords, providerName, startEmailPage } from '../../src/auth/email-page.ts';
import { EMAIL_ENTRY_PREFIX, readEmailContext } from '../../src/auth/email-storage.ts';
import { EMAIL_PATH } from '../../src/auth/login-page.ts';
import { LOGIN_ENTRY_PREFIX, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { linkAccountChallenge } from '../../src/auth/passkey-device.ts';
import { SHARE_PATH, markEmailShare } from '../../src/auth/share-handoff.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, type RemoteWindow, asWindow, flush, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';
import { SoftAuthenticator, domError } from './passkey-helpers.ts';

const ISSUER = 'https://issuer.hana-email.test';
const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email`, passkey: { rpId: RP_ID } });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;
const NOW = 1_800_000_000_000;
const CID = 'c'.repeat(43);
const TOKEN = '{"payload":"eyJ","signatures":[{"protected":"eyJ","signature":"sig"}]}';
const SALT = Array.from({ length: 32 }, (_, i) => i);
const ROOT_IK = 'a'.repeat(64);
const NEW_IK = 'b'.repeat(64);
const NONCE_G = 'G'.repeat(43);

beforeEach(() => {
  resetDom();
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no fetch expected');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const submit = (id: string) => (document.getElementById(id) as HTMLButtonElement).closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const typeInto = (id: string, value: string) => {
  (document.getElementById(id) as HTMLInputElement).value = value;
};
const buttons = () => [...document.querySelectorAll('section button')].map((b) => [b.id, b.textContent]);

interface Setup {
  win: FakeWindow;
  page: EmailPage;
  issuer: Record<'start' | 'startLink' | 'resend' | 'verify', ReturnType<typeof vi.fn>>;
  api: { writeRelay: ReturnType<typeof vi.fn>; readRelay: ReturnType<typeof vi.fn> };
  relayId: string;
  relayKey: Uint8Array;
  followKey: Uint8Array;
  device: SoftAuthenticator;
  vaultSays(n: number, notice: FollowNotice): Promise<void>;
  answerIn(n: number): Promise<unknown>;
}

const slots = new Map<string, RelayCiphertext>();

/** /login/email in follow-up mode from `next` (as the passkey step hands it over), in an env whose build has passkeys. */
function setup(o: { next?: number; credentials?: SoftAuthenticator | null; win?: FakeWindow; keys?: { relayId: string; relayKey: Uint8Array; followKey: Uint8Array }; serverNow?: number; context?: Record<string, unknown>; now?: () => number; at?: number } = {}): Setup {
  const at = o.at ?? NOW;
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const expiresAtMs = 1_900_000_000_000;
  const keys = o.keys ?? { relayId: relayIdFor(crypto.getRandomValues(new Uint8Array(32))), relayKey: crypto.getRandomValues(new Uint8Array(32)), followKey: crypto.getRandomValues(new Uint8Array(32)) };
  const { relayId, relayKey, followKey } = keys;
  const win = o.win ?? new FakeWindow(EMAIL_PATH, '', `#${relayId}`);
  if (!o.win) {
    slots.clear();
    const opener = remoteWindow();
    opener.frames[VAULT_FRAME] = remoteWindow({ parent: opener });
    win.opener = asWindow(opener);
    vaultAcks(opener.frames[VAULT_FRAME] as RemoteWindow, win);
    win.sessionStorage.setItem(
      EMAIL_ENTRY_PREFIX + relayId,
      JSON.stringify({
        v: 1,
        createdAt: at,
        c: {
          pk: PK,
          appName: 'Partner App',
          parentOrigin: PARTNER,
          scopeId: 's1',
          sessionPublicKey: Buffer.from(sessionPublicKey).toString('base64url'),
          expiresAtMs,
          salt: Buffer.from(salt).toString('base64url'),
          keyIndex: 0,
          maxUses: 1,
          nonce: sessionNonce({ signer: ENV.signer, scopeId: 's1', sessionPublicKey, expiresAtMs, keyIndex: 0, maxUses: 1, salt }),
          clientId: CLIENT_ID,
          methods: ['google', 'email'],
          emailHint: null,
          opener: 'partner',
          vaultFrame: VAULT_FRAME,
          challengeId: null,
          ...o.context,
        },
      }),
    );
  }
  storeLoginEntry(win.sessionStorage, relayId, Uint8Array.from(relayKey), at, undefined, { followKey: Uint8Array.from(followKey), clientId: CLIENT_ID, home: relayId, next: o.next ?? 2 });
  const issuer = {
    start: vi.fn(),
    startLink: vi.fn(async () => ({ challengeId: CID, expiresAtMs: NOW + 600_000, resendAfterMs: NOW + 30_000 })),
    resend: vi.fn(),
    verify: vi.fn(async () => ({ kind: 'token', idToken: TOKEN, deviceTicket: null })),
  };
  const api = {
    writeRelay: vi.fn(async (id: string, v: RelayCiphertext) => {
      slots.set(id, v);
    }),
    readRelay: vi.fn(async (id: string) => {
      const v = slots.get(id);
      if (!v) {
        await new Promise((r) => setTimeout(r, 2));
        return null;
      }
      slots.delete(id);
      return { ...v, serverTimeMs: o.serverNow ?? NOW };
    }),
  };
  const device = o.credentials ?? new SoftAuthenticator(RP_ID, ENV.authOrigin);
  const page = startEmailPage({
    win,
    env: PK_ENV,
    issuer: issuer as unknown as EmailApi,
    api: api as never,
    tickets: window.localStorage,
    now: o.now ?? (() => at),
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    clearTimeout: () => {},
    credentials: o.credentials === null ? null : device,
  });
  return {
    win,
    page,
    issuer,
    api,
    relayId,
    relayKey,
    followKey,
    device,
    async vaultSays(n, notice) {
      const { id } = followSlot(followKey, n);
      slots.set(id, await encryptRelayValue(relayKey, id, notice));
    },
    async answerIn(n) {
      const { id } = followSlot(followKey, n);
      await vi.waitFor(() => expect(api.writeRelay.mock.calls.some((c) => c[0] === id)).toBe(true));
      const call = api.writeRelay.mock.calls.find((c) => c[0] === id)!;
      return decryptRelayPayload(relayKey, id, call[1] as RelayCiphertext);
    },
  };
}

const leaveWith = (deviceBound: boolean): FollowNotice => ({ t: 'leave', banners: [], backup: { deviceBound } });
const doneWith = (deviceBound = true): FollowNotice => ({
  t: 'done',
  banners: [],
  backup: { deviceBound, google: { method: 'google', nonce: NONCE_G, loginHint: null }, email: { method: 'email', purpose: 'link_new', commitment: { scopeId: 's1', rootIk: ROOT_IK, epoch: 0, salt: SALT } } },
});

async function onOffer(o: { deviceBound?: boolean; now?: () => number } = {}): Promise<Setup> {
  const s = setup({ now: o.now });
  await s.vaultSays(2, leaveWith(o.deviceBound ?? true));
  await vi.waitFor(() => expect(s.page.stage).toBe('backup_offer'));
  return s;
}

describe('the offer (W12 to W16)', () => {
  it('at `leave`: Add a backup? under “Your wallet in”, W14 for a passkey only on this device, Add Google as backup, Add email as backup, Not now; no Don’t ask again the first time (D1084)', async () => {
    const s = await onOffer();
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
    // Not "Signed in to": at `leave` the chain step may not have finished (D1084, the Tech Lead 2026-12-16).
    expect(document.querySelector('#backup-offer .asker')?.textContent).toBe(`Your wallet in Partner App at ${PARTNER}`);
    expect(document.body.textContent).not.toContain('Signed in to');
    expect(document.getElementById('backup-why')?.textContent).toBe('This passkey is only on this device. Lose the device, lose the wallet.');
    expect(buttons()).toEqual([
      ['backup-google', 'Add Google as backup'],
      ['backup-email', 'Add email as backup'],
      ['backup-not-now', 'Not now'],
    ]);
    // This browser remembers it showed the offer once (no key, id or address).
    expect(readBackupSeen(window.localStorage)).toEqual({ at: NOW, n: 1, never: false });
    expect(window.localStorage.getItem(BACKUP_OFFER_KEY)).toBe(JSON.stringify({ at: NOW, n: 1, never: false }));
    // The window stays: it is not told to leave yet.
    expect(s.win.closed).toBe(false);
  });

  it('W13 for a passkey that syncs', async () => {
    await onOffer({ deviceBound: false });
    expect(document.getElementById('backup-why')?.textContent).toBe('If you lose this passkey, you lose this wallet. Nobody can get it back.');
  });

  it('Not now: the window leaves as with nothing to show, nothing written', async () => {
    const s = await onOffer();
    click('backup-not-now');
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(document.getElementById('signin-left')?.textContent).toBe(`${LEAVE_TEXT.heading}${LEAVE_TEXT.text}`);
    expect(s.api.writeRelay).not.toHaveBeenCalled();
  });

  it('from the second time (a week on), Don’t ask again; it is never offered here after that', async () => {
    window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify({ at: NOW - BACKUP_OFFER_EVERY_MS, n: 1, never: false }));
    const s = await onOffer();
    expect(buttons().map((b) => b[1])).toEqual(['Add Google as backup', 'Add email as backup', 'Not now', 'Don’t ask again']);
    click('backup-never');
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(readBackupSeen(window.localStorage)?.never).toBe(true);
    expect(backupOfferDue(readBackupSeen(window.localStorage), NOW + 100 * BACKUP_OFFER_EVERY_MS)).toBe(false);
  });

  it('at most once every 7 days in this browser: within the week the window leaves at once', async () => {
    window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify({ at: NOW - BACKUP_OFFER_EVERY_MS + 1, n: 1, never: false }));
    const s = setup();
    await s.vaultSays(2, leaveWith(true));
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(document.getElementById('backup-offer')).toBeNull();
    expect(backupOfferDue(readBackupSeen(window.localStorage), NOW + 1)).toBe(true);
    // A record out of shape is taken as never shown (the offer is the safe side).
    window.localStorage.setItem(BACKUP_OFFER_KEY, '{"at":"x"}');
    expect(readBackupSeen(window.localStorage)).toBeNull();
  });

  it('a window that stayed (no `leave`) offers it at `done`; Not now answers keep so the vault stops waiting', async () => {
    const s = setup();
    await s.vaultSays(2, doneWith(false));
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_offer'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
    expect(document.querySelector('#backup-offer .asker')?.textContent).toBe(`Your wallet in Partner App at ${PARTNER}`);
    expect(document.getElementById('backup-why')?.textContent).toBe(BACKUP_TEXT.body);
    click('backup-not-now');
    expect(await s.answerIn(3)).toEqual({ choice: 'keep' });
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Signed in'));
  });

  it('a `done` with the offer when it isn’t due: a plain finish, the vault told not to wait', async () => {
    window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify({ at: NOW, n: 1, never: false }));
    const s = setup();
    await s.vaultSays(2, doneWith());
    expect(await s.answerIn(3)).toEqual({ choice: 'keep' });
    expect(document.getElementById('backup-offer')).toBeNull();
  });
});

describe('taking it', () => {
  const prove: PasskeyProve = { method: 'passkey', purpose: 'link_account', commitment: { rootIk: ROOT_IK, newIk: NEW_IK, epoch: 0, salt: SALT }, expiresAtMs: NOW + 600_000, credentialId: '' };

  it('email: the code step under Add a backup over the vault’s link_new commitment; then W35, the passkey, W18', async () => {
    const s = await onOffer();
    const pk = await s.device.create({ publicKey: { challenge: new Uint8Array(32), rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, pubKeyCredParams: [] } });
    const credentialId = base64UrlEncode(new Uint8Array((pk as unknown as { rawId: ArrayBuffer }).rawId));
    click('backup-email');
    await s.vaultSays(4, doneWith());
    await vi.waitFor(() => expect(s.page.stage).toBe('address'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
    // The window remembers the backup it started (a kind and the slot of the offer), also across a Google round trip.
    expect(readEmailContext(s.win.sessionStorage, s.relayId, NOW)?.context.backup).toEqual({ provider: 'email', at: 4 });
    typeInto('email-address', 'ada@example.com');
    submit('email-send');
    await flush();
    expect(s.issuer.startLink.mock.calls[0]!.slice(1, 4)).toEqual(['ada@example.com', 'link_new', { scopeId: 's1', rootIk: ROOT_IK, epoch: 0, salt: SALT }]);
    typeInto('email-code', '123456');
    submit('email-verify');
    expect(await s.answerIn(5)).toEqual({ idToken: TOKEN, as: 'proof' });

    const p = { ...prove, credentialId };
    await s.vaultSays(6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: p });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
    expect(document.getElementById('backup-confirm')?.textContent).toBe('Now confirm with your passkey.');
    expect(buttons()).toEqual([['backup-passkey-continue', 'Continue']]);
    click('backup-passkey-continue');
    const answer = (await s.answerIn(7)) as { passkey: { form: string; id: string; clientData: string } };
    // The sheet: this wallet's passkey only, the challenge the window built from the commitment.
    const get = s.device.of('get').at(-1)!.publicKey as PublicKeyCredentialRequestOptions;
    expect(get.rpId).toBe(RP_ID);
    expect(get.userVerification).toBe('required');
    expect(base64UrlEncode(new Uint8Array(get.allowCredentials![0]!.id as ArrayBuffer))).toBe(credentialId);
    const nonce = base64UrlDecode(linkAccountNonce(ENV.signer, 's1', fromHex(ROOT_IK), fromHex(NEW_IK), 0, Uint8Array.from(SALT)));
    expect(base64UrlEncode(new Uint8Array(get.challenge as ArrayBuffer))).toBe(base64UrlEncode(ordinaryChallenge({ aud: passkeyAud('s1'), expiresAtMs: p.expiresAtMs, nonce })));
    expect(answer.passkey.form).toBe('ordinary');
    expect(answer.passkey.id).toBe(credentialId);

    const effectiveAtMs = NOW + 86_400_000;
    await s.vaultSays(8, { t: 'done', banners: [{ provider: 'email', status: 'pending', effectiveAtMs, fresh: true }] });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(document.querySelector('h1')?.textContent).toBe('Backup added.');
    expect(document.getElementById('backup-works')?.textContent).toBe(`It works from ${removalDateText(effectiveAtMs, 86_400_000)}.`);
    expect(buttons()).toEqual([['backup-close', 'Close']]);
    expect(pageText()).not.toContain('ada@example.com');
  });

  it('Google: on to Google with the vault’s link_new nonce; back from Google, a backup with a wallet here is W19', async () => {
    const s = await onOffer();
    click('backup-google');
    await s.vaultSays(4, doneWith());
    await vi.waitFor(() => expect(s.win.location.assigned.length).toBe(1));
    const url = new URL(s.win.location.assigned[0]!);
    expect(url.searchParams.get('nonce')).toBe(NONCE_G);
    expect(url.searchParams.get('scope')).toBe('openid');
    // Google's own account chooser shows the account the person picks before the link is sent (D1038); no hint.
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.has('login_hint')).toBe(false);
    expect(url.searchParams.has('max_age')).toBe(false);
    const state = url.searchParams.get('state')!;
    const entry = JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + state)!);
    expect(entry).toMatchObject({ leg: 'proof', next: 6 });

    // /login/callback relayed the token and came back here for slot 6: the vault's refusal of the new sign-in.
    expect(readEmailContext(s.win.sessionStorage, s.relayId, NOW)?.context.backup).toEqual({ provider: 'google', at: 4 });
    const kept = Object.entries(window.sessionStorage).filter(([k]) => k.startsWith(EMAIL_ENTRY_PREFIX));
    resetDom();
    for (const [k, v] of kept) window.sessionStorage.setItem(k, v);
    const win = new FakeWindow(EMAIL_PATH, '', `#${s.relayId}`);
    win.opener = s.win.opener;
    const again = setup({ next: 6, win, keys: s });
    await again.vaultSays(6, { t: 'stop', code: 'has_wallet' });
    await vi.waitFor(() => expect(again.page.stage).toBe('backup_done'));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
    expect(document.getElementById('backup-what')?.textContent).toBe('This Google account already has a wallet here. Use another one.');
  });

  it('W19’s email form, and D881’s reused lines for any other refusal, with the code for support', async () => {
    const run = async (code: string) => {
      window.localStorage.clear();
      resetDom();
      const s = await onOffer();
      click('backup-email');
      await s.vaultSays(4, doneWith());
      await vi.waitFor(() => expect(s.page.stage).toBe('address'));
      await s.vaultSays(6, { t: 'stop', code });
      // The email step answered nothing yet; the vault's word is read once the code is in.
      typeInto('email-address', 'ada@example.com');
      submit('email-send');
      await flush();
      typeInto('email-code', '123456');
      submit('email-verify');
      await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
      return document.getElementById('backup-stopped')!;
    };
    expect((await run('already_linked')).querySelector('#backup-what')?.textContent).toBe('This email already has a wallet here. Use another one.');
    const busy = await run('rate_limited');
    expect(busy.querySelector('#backup-what')?.textContent).toBe('Journear couldn’t do this just now.');
    expect(busy.querySelector('#backup-advice')?.textContent).toBe('Close this window, then sign in to Partner App again later to try again.');
    expect(busy.querySelector('.code')?.textContent).toContain('rate_limited');
    const notYou = await run('token_invalid');
    expect(notYou.querySelector('#backup-what')?.textContent).toBe('We couldn’t check it was you.');
    expect(notYou.querySelector('#backup-advice')?.textContent).toBe('Close this window, then sign in to Partner App again to try again.');
    const unknown = await run('link_unknown');
    expect(unknown.querySelector('#backup-what')?.textContent).toBe('We couldn’t tell if the backup was added.');
    expect(unknown.querySelector('#backup-advice')).toBeNull();
    expect(unknown.querySelector('.code')?.textContent).toContain('link_unknown');
    const changed = await run('link_refused');
    expect(changed.querySelector('#backup-what')?.textContent).toBe('Nothing was changed. The ways to sign in to this wallet may have changed after this window opened.');
    expect(changed.querySelector('#backup-advice')?.textContent).toBe('Close this window, then sign in to Partner App again to see them as they are now.');
  });

  it('the passkey’s sheet closed: the same screen again, nothing sent; a set-up fault stops it', async () => {
    const s = setup({ next: 6 });
    await s.vaultSays(6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { ...prove, credentialId: 'AAAA' } });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    s.device.refusals.push('NotAllowedError');
    click('backup-passkey-continue');
    await vi.waitFor(() => expect((document.getElementById('backup-passkey-continue') as HTMLButtonElement | null)?.disabled).toBe(false));
    expect(s.api.writeRelay).not.toHaveBeenCalled();
    s.device.refusals.push('SecurityError');
    click('backup-passkey-continue');
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(document.getElementById('backup-stopped')?.getAttribute('data-code')).toBe('passkey_unavailable');
    expect(s.api.writeRelay).not.toHaveBeenCalled();
    expect(domError('x')).toBeInstanceOf(Error);
  });

  it('a browser without WebAuthn, or a build without passkeys, can’t prompt: it stops, nothing sent', async () => {
    const s = setup({ next: 6, credentials: null });
    await s.vaultSays(6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { ...prove, credentialId: 'AAAA' } });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    click('backup-passkey-continue');
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(s.api.writeRelay).not.toHaveBeenCalled();
  });

  it('the challenge is rebuilt from the commitment, the build’s signer and the login’s scope', () => {
    const a = linkAccountChallenge(ENV.signer, 's1', prove);
    expect(a).toEqual(linkAccountChallenge(ENV.signer, 's1', { ...prove }));
    expect(a).not.toEqual(linkAccountChallenge('other.testnet', 's1', prove));
    expect(a).not.toEqual(linkAccountChallenge(ENV.signer, 's2', prove));
    expect(a).not.toEqual(linkAccountChallenge(ENV.signer, 's1', { ...prove, commitment: { ...prove.commitment, epoch: 1 } }));
  });
});

// D1090 (the Tech Lead, 2026-12-16): after a choice on the offer at `leave` the vault's `done` is seconds away; the
// offer stays, its buttons off, and says so in a polite status line until the next screen or the error replaces it.
describe('while the backup’s first step is on its way (D1090)', () => {
  const waitLine = () => document.getElementById('backup-wait');
  const allOff = () => [...document.querySelectorAll('#backup-offer button')].every((b) => (b as HTMLButtonElement).disabled);

  it('the offer holds a polite status line, empty until a choice', async () => {
    await onOffer();
    const line = waitLine()!;
    expect(line.getAttribute('role')).toBe('status');
    expect(line.getAttribute('aria-live')).toBe('polite');
    expect(line.textContent).toBe('');
    expect(line.closest('#backup-offer')).not.toBeNull();
    expect(BACKUP_TEXT.adding).toBe('Adding your backup…');
  });

  for (const method of ['google', 'email'] as const) {
    it(`${method}: “Adding your backup…” on the offer, its buttons off, until the vault’s \`done\` brings the next screen`, async () => {
      const s = await onOffer();
      // The live region is there before the tap (empty), so filling it is a change a screen reader hears.
      expect(waitLine()?.getAttribute('role')).toBe('status');
      expect(waitLine()?.textContent).toBe('');
      const region = waitLine();
      click(`backup-${method}`);
      expect(waitLine()).toBe(region);
      expect(waitLine()?.textContent).toBe('Adding your backup…');
      // The wait reads the vault's word on the offer itself: nothing replaces it (no "Signing in" screen).
      await new Promise((r) => setTimeout(r, 20));
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
      expect(waitLine()?.textContent).toBe('Adding your backup…');
      expect(allOff()).toBe(true);
      expect(pageText()).not.toContain('Signing in');
      await s.vaultSays(4, doneWith());
      if (method === 'google') await vi.waitFor(() => expect(s.win.location.assigned.length).toBe(1));
      else await vi.waitFor(() => expect(s.page.stage).toBe('address'));
      expect(waitLine()).toBeNull();
      expect(pageText()).not.toContain('Adding your backup');
    });
  }

  it('a `stop` instead: the error replaces it', async () => {
    const s = await onOffer();
    click('backup-google');
    expect(waitLine()?.textContent).toBe('Adding your backup…');
    await s.vaultSays(4, { t: 'stop', code: 'login_timeout' });
    await vi.waitFor(() => expect(s.page.stage).toBe('stopped'));
    expect(document.querySelector('h1')?.textContent).toBe('Sign-in stopped');
    expect(waitLine()).toBeNull();
    expect(pageText()).not.toContain('Adding your backup');
  });

  it('a `done` without the offer’s proofs: the plain finish, the wait over', async () => {
    const s = await onOffer();
    click('backup-email');
    await s.vaultSays(4, { t: 'done', banners: [] });
    await vi.waitFor(() => expect(waitLine()).toBeNull());
    expect(pageText()).not.toContain('Adding your backup');
  });

  it('never where nothing is added: Not now, Don’t ask again, and the offer at `done` (no wait there)', async () => {
    const s = await onOffer();
    click('backup-not-now');
    expect(waitLine()?.textContent ?? '').toBe('');
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(pageText()).not.toContain('Adding your backup');

    resetDom();
    window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify({ at: NOW - BACKUP_OFFER_EVERY_MS, n: 1, never: false }));
    const n = await onOffer();
    click('backup-never');
    expect(waitLine()?.textContent ?? '').toBe('');
    await vi.waitFor(() => expect(n.win.closed).toBe(true));
    expect(pageText()).not.toContain('Adding your backup');

    resetDom();
    window.localStorage.clear();
    const d = setup();
    await d.vaultSays(2, doneWith());
    await vi.waitFor(() => expect(d.page.stage).toBe('backup_offer'));
    expect(waitLine()).toBeNull();
    click('backup-google');
    await vi.waitFor(() => expect(d.win.location.assigned.length).toBe(1));
    expect(pageText()).not.toContain('Adding your backup');
  });
});

// D1090 (the Tech Lead, 2026-12-16): after "Adding your backup…", a finish with nothing added while the wallet may
// still have no backup says "Backup not added. Try again next time you sign in." and the offer comes back at the next
// sign-in (not counted as shown). A backup that came some other way: the plain finish, the offer counted as shown.
describe('a backup chosen, nothing added (D1090)', () => {
  const NOT_ADDED = 'Backup not added. Try again next time you sign in.';
  const notAdded = () => document.getElementById('backup-not-added-what');
  const shownBefore = { at: NOW - BACKUP_OFFER_EVERY_MS - 5, n: 1, never: false };

  it('the words', () => {
    expect(BACKUP_TEXT.notAdded).toBe(NOT_ADDED);
  });

  it('the vault’s `done` with `noBackup` (a signing call waits, or the account couldn’t be read): Signed in, the line, Close; the offer comes back next time', async () => {
    const s = await onOffer();
    expect(readBackupSeen(window.localStorage)).toEqual({ at: NOW, n: 1, never: false });
    click('backup-google');
    await s.vaultSays(4, { t: 'done', banners: [], noBackup: true });
    await vi.waitFor(() => expect(notAdded()?.textContent).toBe(NOT_ADDED));
    expect(document.querySelector('h1')?.textContent).toBe('Signed in');
    expect(notAdded()?.getAttribute('role')).toBe('alert');
    expect(document.getElementById('backup-wait')).toBeNull();
    expect(buttons()).toEqual([['backup-close', 'Close']]);
    // It stays to be read: it closes on Close only.
    await new Promise((r) => setTimeout(r, 20));
    expect(s.win.closed).toBe(false);
    // Not counted as shown: never shown before in this browser, so no record at all, and the offer is due again.
    expect(window.localStorage.getItem(BACKUP_OFFER_KEY)).toBeNull();
    expect(backupOfferDue(readBackupSeen(window.localStorage), NOW)).toBe(true);
    expect(s.api.writeRelay).not.toHaveBeenCalled();
    click('backup-close');
    expect(s.win.closed).toBe(true);
  });

  it('an earlier showing stays as it was (its count too), so Don’t ask again keeps its turn', async () => {
    window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify(shownBefore));
    const s = await onOffer();
    expect(readBackupSeen(window.localStorage)).toEqual({ at: NOW, n: 2, never: false });
    click('backup-email');
    await s.vaultSays(4, { t: 'done', banners: [], noBackup: true });
    await vi.waitFor(() => expect(notAdded()?.textContent).toBe(NOT_ADDED));
    expect(readBackupSeen(window.localStorage)).toEqual(shownBefore);
    expect(backupOfferDue(readBackupSeen(window.localStorage), NOW)).toBe(true);
  });

  it('Close goes on to the sharing sheet when the sign-in is marked for it (D411), as the finishes it replaces do', async () => {
    const s = await onOffer();
    markEmailShare(s.win.sessionStorage, s.relayId, NOW);
    click('backup-google');
    await s.vaultSays(4, { t: 'done', banners: [], noBackup: true });
    await vi.waitFor(() => expect(notAdded()?.textContent).toBe(NOT_ADDED));
    click('backup-close');
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${SHARE_PATH}?from=login`]);
    expect(s.win.closed).toBe(false);
  });

  it('two windows: another window’s Don’t ask again (or newer showing) written meanwhile is never taken back', async () => {
    for (const later of ['never', 'shown'] as const) {
      resetDom();
      window.localStorage.setItem(BACKUP_OFFER_KEY, JSON.stringify(shownBefore));
      const first = await onOffer();
      click('backup-google');
      // A second window of this browser, a week on: its offer (the second showing here, so with Don't ask again).
      const second = setup({ at: NOW + BACKUP_OFFER_EVERY_MS });
      await second.vaultSays(2, leaveWith(true));
      await vi.waitFor(() => expect(second.page.stage).toBe('backup_offer'));
      if (later === 'never') {
        click('backup-never');
        await vi.waitFor(() => expect(second.win.closed).toBe(true));
      }
      const written = window.localStorage.getItem(BACKUP_OFFER_KEY);
      expect(readBackupSeen(window.localStorage)).toEqual({ at: NOW + BACKUP_OFFER_EVERY_MS, n: 3, never: later === 'never' });
      // The first window's choice ends with nothing added: its own record is gone already, so nothing is put back.
      await first.vaultSays(4, { t: 'done', banners: [], noBackup: true });
      await vi.waitFor(() => expect(first.page.notice).toBe('backup_not_added'));
      expect(window.localStorage.getItem(BACKUP_OFFER_KEY)).toBe(written);
    }
  });

  it('a plain `done` (a backup came some other way meanwhile): the plain finish, no line, the offer counted as shown', async () => {
    const s = await onOffer();
    click('backup-google');
    await s.vaultSays(4, { t: 'done', banners: [] });
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(document.querySelector('h1')?.textContent).toBe('Signed in');
    expect(pageText()).not.toContain('Backup not added');
    expect(readBackupSeen(window.localStorage)).toEqual({ at: NOW, n: 1, never: false });
  });

  it('`noBackup` to a window that chose nothing (no offer at `leave`): the plain finish', async () => {
    const s = setup();
    await s.vaultSays(2, { t: 'done', banners: [], noBackup: true });
    await vi.waitFor(() => expect(s.win.closed).toBe(true));
    expect(pageText()).not.toContain('Backup not added');
  });

  it('a `done` with the offer’s proofs but none for the method chosen: the line, the vault told not to wait, the offer back next time', async () => {
    const s = await onOffer();
    click('backup-email');
    await s.vaultSays(4, { t: 'done', banners: [], backup: { deviceBound: true, google: { method: 'google', nonce: NONCE_G, loginHint: null } } });
    expect(await s.answerIn(5)).toEqual({ choice: 'keep' });
    await vi.waitFor(() => expect(notAdded()?.textContent).toBe(NOT_ADDED));
    expect(document.querySelector('h1')?.textContent).toBe('Signed in');
    expect(document.getElementById('backup-wait')).toBeNull();
    expect(s.win.location.assigned).toEqual([]);
    expect(window.localStorage.getItem(BACKUP_OFFER_KEY)).toBeNull();
  });

  it('the follow-up’s time limit during the wait: “Signing in”, the line, the offer back next time', async () => {
    let clock = NOW;
    const s = await onOffer({ now: () => clock });
    click('backup-google');
    expect(document.getElementById('backup-wait')?.textContent).toBe('Adding your backup…');
    clock = NOW + FOLLOW_LIMIT_MS;
    await vi.waitFor(() => expect(notAdded()?.textContent).toBe(NOT_ADDED));
    expect(document.querySelector('h1')?.textContent).toBe('Signing in');
    expect(document.getElementById('backup-wait')).toBeNull();
    expect(s.page.stage).toBe('done');
    expect(window.localStorage.getItem(BACKUP_OFFER_KEY)).toBeNull();
  });

  it('an instant sign-in notice during the wait (`early_*`): the offer and its line stay; the `done` after it goes on', async () => {
    const s = await onOffer();
    click('backup-google');
    await s.vaultSays(4, { t: 'early_found', lines: [{ chain: 'evm', short: '0x3623…fE72' }] });
    await vi.waitFor(() => expect(s.api.readRelay.mock.calls.some((c) => c[0] === followSlot(s.followKey, 6).id)).toBe(true));
    expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
    expect(document.getElementById('backup-wait')?.textContent).toBe('Adding your backup…');
    expect(document.getElementById('early-lines')).toBeNull();
    await s.vaultSays(6, { t: 'early_discard' });
    await vi.waitFor(() => expect(s.api.readRelay.mock.calls.some((c) => c[0] === followSlot(s.followKey, 8).id)).toBe(true));
    expect(document.getElementById('backup-wait')?.textContent).toBe('Adding your backup…');
    await s.vaultSays(8, doneWith());
    await vi.waitFor(() => expect(s.win.location.assigned.length).toBe(1));
    expect(new URL(s.win.location.assigned[0]!).searchParams.get('nonce')).toBe(NONCE_G);
    expect(pageText()).not.toContain('Adding your backup');
  });
});

describe('a passkey is named as a passkey (W34)', () => {
  it('the member’s notice: “This email address and a passkey open the same wallet”, the kind only', async () => {
    const s = setup();
    const since = NOW - 86_400_000;
    await s.vaultSays(2, { t: 'member_link', method: 'email', rootProvider: 'passkey', sinceMs: since, linkId: 'f'.repeat(64), how: 'chosen' });
    await vi.waitFor(() => expect(s.page.stage).toBe('member_link'));
    expect(document.querySelector('h1')?.textContent).toBe('This email address and a passkey open the same wallet');
    expect(document.getElementById('member-link-what')?.textContent).toBe(
      `Since ${new Date(since).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}, a passkey opens the same wallet as this email address. It may not be yours: we can’t show which one. Anyone who can sign in with it can use the money in this wallet.`,
    );
    expect(document.getElementById('member-link-advice')?.textContent).toBe(
      'If you linked this email address to a passkey yourself and want to keep the link, choose That was me. If not, or you’re not sure, choose Remove this link. Nothing is removed until you confirm.',
    );
    expect(pageText()).not.toContain('email address and an email address');
  });

  it('the kinds’ words and names', () => {
    expect(memberKindWords('google', 'passkey')).toEqual({ self: 'Google account', other: 'passkey', otherA: 'a passkey' });
    expect(memberKindWords('email', 'google')).toEqual({ self: 'email address', other: 'Google account', otherA: 'a Google account' });
    expect(memberKindWords('google', 'email')).toEqual({ self: 'Google account', other: 'email address', otherA: 'an email address' });
    expect(providerName('passkey')).toBe('passkey');
    expect(providerName('google')).toBe('Google');
    expect(providerName('email')).toBe('email');
    expect(identityKeyHex('s1', 'passkey', 'a'.repeat(64))).toMatch(/^[0-9a-f]{64}$/u);
  });
});

// Passkey linking piece 4 (D1065): `hana.linkAccount()` on a passkey wallet, back in the follow-up mode after the new
// sign-in (the login's first slot): the backup started at slot 0, so the passkey's `prove` is at 2 and the last word
// at 4, shown with 6-4's screens and words.
describe('hana.linkAccount()’s backup: the same screens', () => {
  const prove: PasskeyProve = { method: 'passkey', purpose: 'link_account', commitment: { rootIk: ROOT_IK, newIk: NEW_IK, epoch: 0, salt: SALT }, expiresAtMs: NOW + 600_000 };
  const linkTask = (o: { credentials?: SoftAuthenticator | null; provider?: 'google' | 'email' } = {}) => setup({ context: { backup: { provider: o.provider ?? 'google', at: 0 } }, ...('credentials' in o ? { credentials: o.credentials } : {}) });

  it('W12, W35, Continue; the sheet lists the site’s passkeys when no id is named; then “Backup added.” and its date', async () => {
    const s = linkTask();
    await s.device.create({ publicKey: { challenge: new Uint8Array(32), rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, pubKeyCredParams: [] } });
    await s.vaultSays(2, { t: 'prove', why: 'link_account', provider: 'passkey', prove });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    expect(document.querySelector('h1')?.textContent).toBe(BACKUP_TEXT.heading);
    expect(document.getElementById('backup-confirm')?.textContent).toBe(BACKUP_TEXT.confirm);
    expect(document.getElementById('backup-confirm')?.textContent).toBe('Now confirm with your passkey.');
    expect(buttons()).toEqual([['backup-passkey-continue', BACKUP_TEXT.continue]]);
    click('backup-passkey-continue');
    const answer = (await s.answerIn(3)) as { passkey: { form: string } };
    expect(answer.passkey.form).toBe('ordinary');
    const get = s.device.of('get').at(-1)!.publicKey as PublicKeyCredentialRequestOptions;
    expect(get.allowCredentials).toBeUndefined();
    expect(get.userVerification).toBe('required');
    const nonce = base64UrlDecode(linkAccountNonce(ENV.signer, 's1', fromHex(ROOT_IK), fromHex(NEW_IK), 0, Uint8Array.from(SALT)));
    expect(base64UrlEncode(new Uint8Array(get.challenge as ArrayBuffer))).toBe(base64UrlEncode(ordinaryChallenge({ aud: passkeyAud('s1'), expiresAtMs: prove.expiresAtMs, nonce })));
    const effectiveAtMs = NOW + 86_400_000;
    await s.vaultSays(4, { t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs, fresh: true }] });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(document.querySelector('h1')?.textContent).toBe(BACKUP_TEXT.added);
    expect(document.getElementById('backup-works')?.textContent).toBe(BACKUP_TEXT.worksFrom(removalDateText(effectiveAtMs, 86_400_000)));
    expect(buttons()).toEqual([['backup-close', 'Close']]);
  });

  it('the passkey named when the vault knows it (the passkey opened this session)', async () => {
    const s = linkTask();
    const pk = await s.device.create({ publicKey: { challenge: new Uint8Array(32), rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, pubKeyCredParams: [] } });
    const credentialId = base64UrlEncode(new Uint8Array((pk as unknown as { rawId: ArrayBuffer }).rawId));
    await s.vaultSays(2, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { ...prove, credentialId } });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    click('backup-passkey-continue');
    await s.answerIn(3);
    const get = s.device.of('get').at(-1)!.publicKey as PublicKeyCredentialRequestOptions;
    expect(base64UrlEncode(new Uint8Array(get.allowCredentials![0]!.id as ArrayBuffer))).toBe(credentialId);
  });

  it('another passkey answered: “Wrong passkey.”; a new sign-in with a wallet (W19), before the passkey; can’t tell (D1038 item 12)', async () => {
    const at = async (slot: number, code: string) => {
      resetDom();
      // The window reads on from `slot` (after the passkey's answer, slot 4).
      const s = setup({ context: { backup: { provider: 'google', at: 0 } }, next: slot });
      await s.vaultSays(slot, { t: 'stop', code });
      await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
      return document.getElementById('backup-what')?.textContent;
    };
    expect(await at(4, 'passkey_mismatch')).toBe('Wrong passkey.');
    expect(await at(2, 'has_wallet')).toBe(BACKUP_TEXT.taken('google'));
    expect(await at(2, 'already_linked')).toBe('This Google account already has a wallet here. Use another one.');
    expect(await at(4, 'link_unknown')).toBe(BACKUP_TEXT.unknown);
    expect(await at(4, 'token_invalid')).toBe(CHANGE_TEXT.notYou);
  });

  it('a browser with no passkeys: the vault is told (it rejects the link), and the screen says it as the offer’s does', async () => {
    const s = linkTask({ credentials: null });
    await s.vaultSays(2, { t: 'prove', why: 'link_account', provider: 'passkey', prove });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    click('backup-passkey-continue');
    expect(await s.answerIn(3)).toEqual({ error: 'passkey_unavailable' });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(document.getElementById('backup-stopped')?.getAttribute('data-code')).toBe('passkey_unavailable');
  });

  it('the offer after a sign-in (6-4) still tells the vault nothing there', async () => {
    const s = setup({ context: { backup: { provider: 'google', at: 4 } }, credentials: null, next: 6 });
    await s.vaultSays(6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { ...prove, credentialId: 'AA' } });
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_passkey'));
    click('backup-passkey-continue');
    await vi.waitFor(() => expect(s.page.stage).toBe('backup_done'));
    expect(s.api.writeRelay).not.toHaveBeenCalled();
  });
});
