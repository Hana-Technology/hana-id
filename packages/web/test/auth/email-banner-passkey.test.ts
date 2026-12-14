// @vitest-environment happy-dom
// Passkey linking piece 1 (D1059, the design's gap 3a): the sign-in window's part of a banner's Cancel or Remove when
// the wallet's own passkey signed in (the passkey step hands the vault's last word to /login/email's follow-up mode).
// The button's click prompts that passkey once more over the challenge the window builds for the action the button
// names; Remove asks first (D881) with "Confirm with your passkey first."; a closed sheet shows the banners again.
import { type FollowNotice, type LinkBanner, type PasskeyChangeProve, type RelayCiphertext, base64UrlDecode, base64UrlEncode, decryptRelayPayload, encryptRelayValue, followSlot, fromHex, linkChangeNonce, relayIdFor, sessionNonce } from '@hana-id/core';
import { ordinaryChallenge, passkeyAud } from '@hana-id/core/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailApi } from '../../src/auth/email-api.ts';
import { BANNER_ACTION_TEXT, CHANGE_TEXT, type EmailPage, changeFailure, startEmailPage } from '../../src/auth/email-page.ts';
import { EMAIL_ENTRY_PREFIX, isBannerAction } from '../../src/auth/email-storage.ts';
import { EXPORT_PASSKEY_TEXT } from '../../src/auth/export-page.ts';
import { HOME_PASSKEY_TEXT } from '../../src/auth/home-passkey.ts';
import { EMAIL_PATH } from '../../src/auth/login-page.ts';
import { storeLoginEntry } from '../../src/auth/login-storage.ts';
import { type PasskeyCredentials, linkChangeChallenge } from '../../src/auth/passkey-device.ts';
import { PASSKEY_TEXT } from '../../src/auth/passkey-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';
import { SoftAuthenticator, domError } from './passkey-helpers.ts';

const ISSUER = 'https://issuer.hana-email.test';
const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email`, passkey: { rpId: RP_ID } });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const SALT = Array.from({ length: 32 }, (_, i) => i);
const ROOT_IK = 'a'.repeat(64);
const G_IK = 'b'.repeat(64);
const E_IK = 'c'.repeat(64);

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
const buttons = () => [...document.querySelectorAll('section button')].map((b) => [b.id, b.textContent]);
const h1 = () => document.querySelector('h1')?.textContent;

interface Setup {
  win: FakeWindow;
  page: EmailPage;
  api: { writeRelay: ReturnType<typeof vi.fn>; readRelay: ReturnType<typeof vi.fn> };
  vaultSays(n: number, notice: FollowNotice): Promise<void>;
  answerIn(n: number): Promise<unknown>;
  written(n: number): boolean;
}

const slots = new Map<string, RelayCiphertext>();

/** /login/email in follow-up mode from slot 2 (as the passkey step hands it over), in an env whose build has passkeys. */
function setup(credentials: PasskeyCredentials | null, env: HanaEnv = PK_ENV): Setup {
  slots.clear();
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const expiresAtMs = 1_900_000_000_000;
  const relayId = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow(EMAIL_PATH, '', `#${relayId}`);
  const opener = remoteWindow();
  opener.frames[VAULT_FRAME] = remoteWindow({ parent: opener });
  win.opener = asWindow(opener);
  vaultAcks(opener.frames[VAULT_FRAME] as RemoteWindow, win);
  win.sessionStorage.setItem(
    EMAIL_ENTRY_PREFIX + relayId,
    JSON.stringify({
      v: 1,
      createdAt: NOW,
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
      },
    }),
  );
  storeLoginEntry(win.sessionStorage, relayId, Uint8Array.from(relayKey), NOW, undefined, { followKey: Uint8Array.from(followKey), clientId: CLIENT_ID, home: relayId, next: 2 });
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
      return { ...v, serverTimeMs: NOW };
    }),
  };
  const page = startEmailPage({
    win,
    env,
    issuer: { start: vi.fn(), startLink: vi.fn(), resend: vi.fn(), verify: vi.fn() } as unknown as EmailApi,
    api: api as never,
    tickets: window.localStorage,
    now: () => NOW,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    clearTimeout: () => {},
    credentials,
  });
  return {
    win,
    page,
    api,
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
    written(n) {
      const { id } = followSlot(followKey, n);
      return api.writeRelay.mock.calls.some((c) => c[0] === id);
    },
  };
}

/** A device with one passkey (the one that signed in): its credential id for the vault's offer. */
async function device(): Promise<{ device: SoftAuthenticator; credentialId: string }> {
  const dev = new SoftAuthenticator(RP_ID, ENV.authOrigin);
  const made = await dev.create({ publicKey: { challenge: new Uint8Array(32), rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, pubKeyCredParams: [] } });
  return { device: dev, credentialId: base64UrlEncode(new Uint8Array((made as unknown as { rawId: ArrayBuffer }).rawId)) };
}

const prove = (memberIk: string, credentialId: string, expiresAtMs = NOW + 600_000): PasskeyChangeProve => ({ method: 'passkey', purpose: 'link_change', commitment: { rootIk: ROOT_IK, memberIk, epoch: 2, salt: SALT }, expiresAtMs, credentialId });
/** The vault's last word after a passkey sign-in: a waiting Google backup (Cancel) and an active email one (Remove). */
const doneWith = (credentialId: string): FollowNotice => ({
  t: 'done',
  banners: [
    { provider: 'google', status: 'pending', effectiveAtMs: NOW + DAY, fresh: false, action: { kind: 'cancel', prove: prove(G_IK, credentialId) } },
    { provider: 'email', status: 'active', effectiveAtMs: NOW - DAY, fresh: false, action: { kind: 'unlink', prove: prove(E_IK, credentialId) } },
  ] as LinkBanner[],
});

async function onBanners(credentials?: PasskeyCredentials | null) {
  const d = await device();
  const s = setup(credentials === undefined ? d.device : credentials);
  await s.vaultSays(2, doneWith(d.credentialId));
  await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
  return { ...s, ...d };
}

const expectedChallenge = (action: 'cancel' | 'unlink', memberIk: string, expiresAtMs = NOW + 600_000) =>
  base64UrlEncode(ordinaryChallenge({ aud: passkeyAud('s1'), expiresAtMs, nonce: base64UrlDecode(linkChangeNonce(ENV.signer, 's1', action, fromHex(ROOT_IK), fromHex(memberIk), 2, Uint8Array.from(SALT))) }));

describe('the banners after a passkey sign-in', () => {
  it('the approved words: the waiting backup with “Cancel this link”, the active one with “Remove it”, after “Don’t recognise it?”', async () => {
    await onBanners();
    const text = pageText();
    expect(text).toContain('A Google account will be able to open this wallet from');
    expect(text).toContain('A sign-in method was added: email on');
    expect(document.querySelectorAll('.banner-action-lead')).toHaveLength(2);
    expect([...document.querySelectorAll('.banner-action-lead')].map((e) => e.textContent)).toEqual([BANNER_ACTION_TEXT.lead, BANNER_ACTION_TEXT.lead]);
    expect(buttons()).toEqual([
      ['banner-cancel-0', `${BANNER_ACTION_TEXT.cancel}${BANNER_ACTION_TEXT.cancelMore('Google account')}`],
      ['banner-unlink-1', `${BANNER_ACTION_TEXT.remove}${BANNER_ACTION_TEXT.removeMore('email address')}`],
      ['banner-done', 'Done'],
    ]);
  });

  it('every passkey line is a chosen one: “Confirm with your passkey first.” (D1039), “Use your passkey.” (W2), “Wrong passkey.” (D1041)', () => {
    expect(CHANGE_TEXT.checkPasskey).toBe('Confirm with your passkey first.');
    expect(CHANGE_TEXT.checkPasskey).toBe(HOME_PASSKEY_TEXT.moveIntro);
    expect(CHANGE_TEXT.checkPasskey).toBe(EXPORT_PASSKEY_TEXT.intro);
    expect(CHANGE_TEXT.usePasskey).toBe(PASSKEY_TEXT.useYours);
    expect(CHANGE_TEXT.wrongPasskey).toBe(EXPORT_PASSKEY_TEXT.wrongPasskey);
  });
});

describe('Cancel', () => {
  it('the click prompts this passkey only, over the `cancel` challenge the window builds; the answer goes to the vault; “Link cancelled”', async () => {
    const s = await onBanners();
    click('banner-cancel-0');
    const answer = (await s.answerIn(3)) as { passkey: { form: string; id: string } };
    const get = s.device.of('get').at(-1)!.publicKey as PublicKeyCredentialRequestOptions;
    expect(get.rpId).toBe(RP_ID);
    expect(get.userVerification).toBe('required');
    expect(get.allowCredentials!.map((c) => base64UrlEncode(new Uint8Array(c.id as ArrayBuffer)))).toEqual([s.credentialId]);
    expect(base64UrlEncode(new Uint8Array(get.challenge as ArrayBuffer))).toBe(expectedChallenge('cancel', G_IK));
    expect(answer).toEqual({ passkey: expect.objectContaining({ form: 'ordinary', id: s.credentialId }) });
    // While the vault works: the change's own words.
    await vi.waitFor(() => expect(h1()).toBe(CHANGE_TEXT.cancellingTitle));
    expect(pageText()).toContain(CHANGE_TEXT.working);
    await s.vaultSays(4, { t: 'done', banners: [] });
    await vi.waitFor(() => expect(s.page.stage).toBe('link_changed'));
    expect(h1()).toBe(CHANGE_TEXT.cancelledTitle);
    expect(document.getElementById('link-change-what')?.textContent).toBe(CHANGE_TEXT.cancelledWhat('Google account'));
    expect(document.getElementById('link-change-signin')?.textContent).toBe(CHANGE_TEXT.signInAgain);
    expect(buttons()).toEqual([['link-change-close', 'Close']]);
  });

  it('while the device’s sheet is up: the change’s heading and “Use your passkey.”; one press only', async () => {
    const d = await device();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const calls: CredentialRequestOptions[] = [];
    const slow: PasskeyCredentials = { create: (o) => d.device.create(o), get: async (o) => (calls.push(o), await held, d.device.get(o)) };
    const s = setup(slow);
    await s.vaultSays(2, doneWith(d.credentialId));
    await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
    const cancel = document.getElementById('banner-cancel-0') as HTMLButtonElement;
    cancel.click();
    cancel.click();
    expect(s.page.stage).toBe('banner_passkey');
    expect(h1()).toBe(CHANGE_TEXT.cancellingTitle);
    expect(pageText()).toContain(CHANGE_TEXT.usePasskey);
    expect(calls).toHaveLength(1);
    release();
    await s.answerIn(3);
  });

  it('a closed sheet shows the banners again with nothing written; Cancel then works', async () => {
    const s = await onBanners();
    s.device.refusals.push('NotAllowedError');
    click('banner-cancel-0');
    await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
    expect(s.api.writeRelay).not.toHaveBeenCalled();
    click('banner-cancel-0');
    await s.answerIn(3);
  });
});

describe('Remove', () => {
  it('asks first (D881) with “Confirm with your passkey first.”; “Remove it” prompts over the `unlink` challenge; “The email address was removed”', async () => {
    const s = await onBanners();
    click('banner-unlink-1');
    await vi.waitFor(() => expect(s.page.stage).toBe('banner_confirm'));
    expect(h1()).toBe(CHANGE_TEXT.confirmTitle('email address'));
    expect(document.getElementById('banner-remove-what')?.textContent).toBe(CHANGE_TEXT.confirmWhat('email address'));
    expect(document.getElementById('banner-remove-next')?.textContent).toBe(CHANGE_TEXT.later('email address'));
    expect(document.getElementById('banner-remove-check')?.textContent).toBe(CHANGE_TEXT.checkPasskey);
    expect(buttons()).toEqual([
      ['banner-remove-confirm', CHANGE_TEXT.removeButton],
      ['banner-remove-back', CHANGE_TEXT.backButton],
    ]);
    // Nothing is asked of the device before "Remove it".
    expect(s.device.of('get')).toHaveLength(0);
    click('banner-remove-confirm');
    await s.answerIn(3);
    const get = s.device.of('get').at(-1)!.publicKey as PublicKeyCredentialRequestOptions;
    expect(base64UrlEncode(new Uint8Array(get.challenge as ArrayBuffer))).toBe(expectedChallenge('unlink', E_IK));
    await vi.waitFor(() => expect(h1()).toBe(CHANGE_TEXT.removingTitle('email address')));
    await s.vaultSays(4, { t: 'done', banners: [] });
    await vi.waitFor(() => expect(s.page.stage).toBe('link_changed'));
    expect(h1()).toBe(CHANGE_TEXT.removedTitle('email address'));
    expect(pageText()).toContain(CHANGE_TEXT.removedWhat('email address'));
    // An unlink signs every device out, this one too (the contract's rule).
    expect(document.getElementById('link-change-signin')?.textContent).toBe(CHANGE_TEXT.signInAgain);
    expect(document.getElementById('link-change-advice')?.textContent).toBe(CHANGE_TEXT.notYours);
  });

  it('“Go back” and a closed sheet both show the banners again, with nothing written', async () => {
    const s = await onBanners();
    click('banner-unlink-1');
    click('banner-remove-back');
    await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
    click('banner-unlink-1');
    s.device.refusals.push('NotAllowedError');
    click('banner-remove-confirm');
    await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
    expect(s.api.writeRelay).not.toHaveBeenCalled();
  });
});

describe('what became of it', () => {
  async function stopped(code: string, which: 'banner-cancel-0' | 'banner-unlink-1' = 'banner-cancel-0') {
    const s = await onBanners();
    click(which);
    if (which === 'banner-unlink-1') click('banner-remove-confirm');
    await s.answerIn(3);
    await s.vaultSays(4, { t: 'stop', code });
    await vi.waitFor(() => expect(s.page.stage).toBe('link_changed'));
    return s;
  }

  it('another passkey answered (`passkey_mismatch`): “Wrong passkey.”, nothing changed', async () => {
    await stopped('passkey_mismatch');
    expect(h1()).toBe(CHANGE_TEXT.notCancelledTitle);
    expect(document.getElementById('link-change-what')?.textContent).toBe(`${CHANGE_TEXT.stillWaiting} ${CHANGE_TEXT.wrongPasskey}`);
    expect(document.getElementById('link-change-why')).toBeNull();
  });

  it('the vault couldn’t check the answer (`token_invalid`): “We couldn’t check it was you.”, no Google advice', async () => {
    await stopped('token_invalid', 'banner-unlink-1');
    expect(h1()).toBe(CHANGE_TEXT.notRemovedTitle('email address'));
    expect(document.getElementById('link-change-what')?.textContent).toBe(`${CHANGE_TEXT.stillOpens('email address')} ${CHANGE_TEXT.notYou}`);
    expect(document.getElementById('link-change-why')).toBeNull();
  });

  it('not shown on both providers (`unchecked`): “We couldn’t check …”, never “done”', async () => {
    await stopped('unchecked');
    expect(h1()).toBe(CHANGE_TEXT.unknownCancelledTitle);
    resetDom();
    await stopped('unchecked', 'banner-unlink-1');
    expect(h1()).toBe(CHANGE_TEXT.unknownRemovedTitle);
  });

  it('the codes: a refusal is “changed”, a removal in force or a limit “busy”', () => {
    expect(changeFailure('passkey_mismatch')).toBe('not_you');
    expect(changeFailure('unchecked')).toBe('unknown');
    expect(changeFailure('sign_in_removed')).toBe('busy');
    expect(changeFailure('link_refused')).toBe('changed');
  });

  it('the stored change may name a passkey as its proof', () => {
    expect(isBannerAction({ kind: 'cancel', provider: 'google', method: 'passkey', slot: 4, signedIn: true })).toBe(true);
    expect(isBannerAction({ kind: 'cancel', provider: 'passkey', method: 'passkey', slot: 4, signedIn: true })).toBe(false);
  });
});

describe('a passkey that can’t be asked here: nothing sent, the vault told not to wait', () => {
  it('a browser without WebAuthn, a sheet refused for a set-up fault, an offer too close to its end', async () => {
    const cases: [() => Promise<Setup>, string][] = [
      [async () => (await onBanners(null)) as Setup, 'passkey_unavailable'],
      [
        async () => {
          const s = await onBanners();
          s.device.refusals.push('SecurityError');
          return s;
        },
        'passkey_unavailable',
      ],
      [
        async () => {
          const d = await device();
          const s = setup(d.device);
          await s.vaultSays(2, { t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs: NOW + DAY, fresh: false, action: { kind: 'cancel', prove: prove(G_IK, d.credentialId, NOW + 1_000) } }] });
          await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
          return s;
        },
        'passkey_expired',
      ],
    ];
    for (const [make, code] of cases) {
      resetDom();
      const s = await make();
      click('banner-cancel-0');
      await vi.waitFor(() => expect(s.page.stage).toBe('link_changed'));
      expect(s.page.notice).toBe(code);
      expect(h1()).toBe(CHANGE_TEXT.notCancelledTitle);
      expect(document.getElementById('link-change-what')?.textContent).toBe(`${CHANGE_TEXT.stillWaiting} ${CHANGE_TEXT.busy}`);
      expect(await s.answerIn(3)).toEqual({ choice: 'keep' });
    }
  });

  it('inert where the build has no passkey (the env’s switch off): a passkey action asks the device nothing, sends no answer, tells the vault not to wait', async () => {
    const d = await device();
    const s = setup(d.device, { ...PK_ENV, passkey: undefined } as HanaEnv);
    await s.vaultSays(2, doneWith(d.credentialId));
    await vi.waitFor(() => expect(s.page.stage).toBe('banners'));
    click('banner-unlink-1');
    click('banner-remove-confirm');
    await vi.waitFor(() => expect(s.page.stage).toBe('link_changed'));
    expect(s.page.notice).toBe('passkey_unavailable');
    expect(d.device.of('get')).toHaveLength(0);
    expect(await s.answerIn(3)).toEqual({ choice: 'keep' });
  });

  it('the challenge is the one the window builds itself (linkChangeChallenge), for the button’s action only', () => {
    const p = prove(G_IK, 'AA');
    expect(base64UrlEncode(linkChangeChallenge(ENV.signer, 's1', p, 'cancel'))).toBe(expectedChallenge('cancel', G_IK));
    expect(base64UrlEncode(linkChangeChallenge(ENV.signer, 's1', p, 'unlink'))).not.toBe(expectedChallenge('cancel', G_IK));
  });
});
