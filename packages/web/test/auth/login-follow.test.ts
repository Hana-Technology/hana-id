// @vitest-environment happy-dom
// /login in batch 8b: the follow-up key stored with the relay key (and the email context, for the follow-up mode,
// whichever method the user picks), the Google request unchanged under second_request and the access token's first
// under token_first (the default, D270), and a link task's first
// sign-in (`hana.linkAccount`): Google with the vault's nonce, or the email step over `link_new`.
import { relayIdFor, sessionNonce } from '@hana-id/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_TEXT } from '../../src/auth/backup-text.ts';
import { readEmailContext } from '../../src/auth/email-storage.ts';
import type { GoogleEmailFlow } from '../../src/auth/google.ts';
import { EMAIL_PATH, startLoginPage } from '../../src/auth/login-page.ts';
import { LOGIN_ENTRY_PREFIX } from '../../src/auth/login-storage.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, asWindow, remoteWindow, resetDom, vaultAcks } from './helpers.ts';

const ISSUER = 'https://issuer.hana-email.test';
const EMAIL_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email` });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;
const NOW = 1_800_000_000_000;

beforeEach(() => resetDom());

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
    ...over,
  };
}

function setup(flow?: GoogleEmailFlow) {
  const win = new FakeWindow('/login', `?v=${VAULT_FRAME}`);
  const opener = remoteWindow();
  const vault = remoteWindow({ parent: opener });
  opener.frames[VAULT_FRAME] = vault;
  win.opener = asWindow(opener);
  vaultAcks(vault, win);
  const page = startLoginPage({ win, env: EMAIL_ENV, now: () => NOW, ...(flow ? { googleEmailFlow: flow } : {}) });
  return { win, vault, page };
}

describe('/login with the follow-up channel (batch 8b)', () => {
  it('stores the follow-up key with the relay key, and the email context for the follow-up mode; second_request: Google’s request stays openid-only', async () => {
    const s = setup('second_request');
    const followKey = crypto.getRandomValues(new Uint8Array(32));
    const p = params({ methods: ['google', 'email'], method: 'google', followKey: Uint8Array.from(followKey) });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    expect((await s.page.done).stage).toBe('redirecting');
    const entry = JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + p.relayId)!);
    expect(entry.f).toBe(Buffer.from(followKey).toString('base64url'));
    expect(entry.c).toBe(CLIENT_ID);
    expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context).toMatchObject({ appName: 'Partner App', clientId: CLIENT_ID });
    const url = new URL(s.win.location.assigned[0]!);
    expect(url.searchParams.get('scope')).toBe('openid');
    expect(url.searchParams.get('response_type')).toBe('id_token');
    // The message's copy of the follow-up key is zeroed once stored.
    expect((p as unknown as { followKey: Uint8Array }).followKey.every((b) => b === 0)).toBe(true);
  });

  it('the default flow (token_first, D270): the same follow-up key and email context; the access token’s request first, the nonce kept for the ID request', async () => {
    const s = setup();
    const followKey = crypto.getRandomValues(new Uint8Array(32));
    const p = params({ methods: ['google', 'email'], method: 'google', followKey: Uint8Array.from(followKey) });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    expect((await s.page.done).stage).toBe('redirecting');
    const entry = JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + p.relayId)!);
    expect(entry).toMatchObject({ f: Buffer.from(followKey).toString('base64url'), c: CLIENT_ID, tf: 1, n: p.nonce });
    expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context).toMatchObject({ appName: 'Partner App', clientId: CLIENT_ID });
    const url = new URL(s.win.location.assigned[0]!);
    expect([url.searchParams.get('response_type'), url.searchParams.get('scope'), url.searchParams.get('nonce'), url.searchParams.get('state')]).toEqual(['token', 'openid email', null, p.relayId]);
    expect((p as unknown as { followKey: Uint8Array }).followKey.every((b) => b === 0)).toBe(true);
  });

  it('a link task with Google: the vault’s nonce, the task marked on the entry', async () => {
    const s = setup();
    const nonce = 'L'.repeat(43);
    const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: { kind: 'link', provider: 'google', prove: { method: 'google', nonce, loginHint: null } } });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    await s.page.done;
    const url = new URL(s.win.location.assigned[0]!);
    expect(url.searchParams.get('nonce')).toBe(nonce);
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(JSON.parse(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + p.relayId)!).task).toBe(1);
  });

  it('a link task with email: the email step over the vault’s link_new commitment', async () => {
    const s = setup();
    const commitment = { scopeId: 's1', rootIk: 'a'.repeat(64), epoch: 0, salt: [1, 2] };
    const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: { kind: 'link', provider: 'email', prove: { method: 'email', purpose: 'link_new', commitment } } });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    await s.page.done;
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${EMAIL_PATH}#${p.relayId}`]);
    expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context.proof).toEqual({ purpose: 'link_new', commitment });
  });

  // Passkey linking piece 4 (D1065): `hana.linkAccount()` on a passkey wallet: the window says first it is a backup.
  describe('a passkey wallet’s link task (`backup: true`)', () => {
    const buttons = () => [...document.querySelectorAll('section button')].map((b) => [b.id, b.textContent]);
    const googleTask = { kind: 'link', provider: 'google', prove: { method: 'google', nonce: 'L'.repeat(43), loginHint: null }, backup: true };

    it('opens on Add a backup?: W12 as a question, W13, the one method asked for as “Add Google as backup”, and Cancel; nothing else drawn, nowhere gone yet (D1084)', async () => {
      const s = setup();
      const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: googleTask });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      expect((await s.page.done).stage).toBe('choosing');
      expect(document.querySelector('h1')?.textContent).toBe(BACKUP_TEXT.offerHeading);
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
      // The box stays the window's own for a link: "Adding a sign-in method in" (D1084 changes the title and buttons only).
      expect(document.querySelector('#backup-offer .asker')?.textContent).toMatch(/^Adding a sign-in method in /);
      expect(document.getElementById('backup-why')?.textContent).toBe('If you lose this passkey, you lose this wallet. Nobody can get it back.');
      expect(buttons()).toEqual([
        ['backup-google', 'Add Google as backup'],
        ['backup-cancel', 'Cancel'],
      ]);
      // No device-bound line (W14) and no other method: this window has no passkey answer to read it from.
      expect(document.body.textContent).not.toContain(BACKUP_TEXT.bodyDeviceBound);
      expect(document.getElementById('backup-email')).toBeNull();
      expect(s.win.location.assigned).toEqual([]);
      // Nothing is stored for the next step until a method is chosen.
      expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)).toBeNull();
    });

    it('Add Google as backup: on to Google with the vault’s nonce, under Add a backup, the backup remembered for the follow-up mode', async () => {
      const s = setup();
      const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: googleTask });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      await s.page.done;
      (document.getElementById('backup-google') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 450));
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup');
      const url = new URL(s.win.location.assigned[0]!);
      expect(url.searchParams.get('nonce')).toBe('L'.repeat(43));
      expect(url.searchParams.get('prompt')).toBe('select_account');
      expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context.backup).toEqual({ provider: 'google', at: 0 });
    });

    it('Add email as backup (“Add a backup?” above it): the email step over link_new, the backup remembered', async () => {
      const s = setup();
      const commitment = { scopeId: 's1', rootIk: 'a'.repeat(64), epoch: 0, salt: [1, 2] };
      const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: { kind: 'link', provider: 'email', prove: { method: 'email', purpose: 'link_new', commitment }, backup: true } });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      await s.page.done;
      expect(document.querySelector('h1')?.textContent).toBe('Add a backup?');
      expect(buttons()).toEqual([
        ['backup-email', 'Add email as backup'],
        ['backup-cancel', 'Cancel'],
      ]);
      (document.getElementById('backup-email') as HTMLButtonElement).click();
      expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${EMAIL_PATH}#${p.relayId}`]);
      const c = readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context;
      expect(c?.proof).toEqual({ purpose: 'link_new', commitment });
      expect(c?.backup).toEqual({ provider: 'email', at: 0 });
    });

    it('Cancel closes the window (the vault ends the link as cancelled); nothing stored, nowhere gone', async () => {
      const s = setup();
      const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: googleTask });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      await s.page.done;
      (document.getElementById('backup-cancel') as HTMLButtonElement).click();
      expect(s.win.closed).toBe(true);
      expect(s.win.location.assigned).toEqual([]);
    });

    it('a link task without the mark goes straight on, as before', async () => {
      const s = setup();
      const { backup: _b, ...plain } = googleTask;
      const p = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: plain });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      await s.page.done;
      expect(document.getElementById('backup-offer')).toBeNull();
      expect(readEmailContext(s.win.sessionStorage, p.relayId, NOW)?.context.backup).toBeUndefined();
    });
  });
});
