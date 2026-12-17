// D1088 (passkey instant sign-in, option A): instant sign-in for a passkey sign-in, on the whole stack: the partner
// page on SDK 0.8.0, the real vault and sign-in window, the Worker's own POST /v1/wallets/lookup (the passkey proof in
// the token's place), /v1/wallets/record, /v1/wallets/fingerprints and the confirm, and the mocked chain as contract v5
// with a passkey record (`/__e2e/passkeys/record`). The stack's POST /v1/login stand-in judges the passkey proof as the
// contract does (src/server/api.ts `passkeySignIn`).
//
// The same rule as Google (the Tech Lead's Q2): the first passkey sign-in writes the records (nothing to the page), a
// second, different one finds them `on_chain` and confirms them (nothing to the page), and from the third the opted-in
// page gets the unconfirmed addresses before the key, then `confirmed`. POST /v1/login is delayed by a fixed time, as a
// real derivation takes. The vault's `early` timing is in the sign-in's result, and (D1152) `earlyLead`: the lookup
// leaves beside the vault's own passkey check, one per key the ES256 signature verifies under, held until it passes.
//
// WebAuthn refuses this stack's IP-address domain, so the browser's credential call is played in the window (an init
// script, as passkey-link-account.spec.ts): it signs what the window asks for with the test passkey's key, in
// WebAuthn's own form. Everything after it is the product's.
import type { BrowserContext, Page } from '@playwright/test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { toHex } from '@hana-id/core';
import { PASSKEY_ALG_ES256, passkeyCred, passkeyKeyFromSpki, passkeyKeyId } from '@hana-id/core/passkey';
import { API_URL, AUTH_ORIGIN } from '../src/stack.ts';
import { LOGIN_ENDPOINT, clickAction, expect, newApp, okValue, openPartner, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { CONFIRM_MARGIN_MS, control, delay, earlyEvents, nameSdk, newSub, rows, short, statesOf } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the stack’s wiring, one browser is enough');
// Never retried (D985): what reaches the page before the key is a timing guard: a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

const DERIVE_MS = 5_000;
const SDK = '0.8.0';

interface Passkey {
  id: Uint8Array;
  jwk: JsonWebKey;
  key: Uint8Array;
  sub: string;
}

function newPasskey(): Passkey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { alg, key } = passkeyKeyFromSpki(Uint8Array.from(publicKey.export({ type: 'spki', format: 'der' })));
  return { id: Uint8Array.from(randomBytes(16)), jwk: privateKey.export({ format: 'jwk' }) as JsonWebKey, key, sub: toHex(passkeyKeyId(alg, key)) };
}

async function post(path: string, body: unknown): Promise<void> {
  const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
}

/** The browser's `navigator.credentials.get` in the sign-in window, played with `p` (a synced passkey's assertion). */
async function devicePasskey(context: BrowserContext, p: Passkey): Promise<void> {
  await context.addInitScript(
    ({ origin, jwk, id }) => {
      if (location.origin !== origin) return;
      const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
      const view = (v: BufferSource): Uint8Array => (v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      const der = (raw: Uint8Array): Uint8Array => {
        const int = (x: Uint8Array): number[] => {
          let i = 0;
          while (i < x.length - 1 && x[i] === 0) i++;
          const v = [...x.subarray(i)];
          return v[0]! & 0x80 ? [0, ...v] : v;
        };
        const r = int(raw.subarray(0, 32));
        const s = int(raw.subarray(32));
        return Uint8Array.from([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
      };
      const keyP = crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      const rawId = Uint8Array.from(id);
      Object.defineProperty(navigator.credentials, 'get', {
        configurable: true,
        value: async (o: CredentialRequestOptions) => {
          const pk = o.publicKey as PublicKeyCredentialRequestOptions;
          if (pk.allowCredentials && pk.allowCredentials.length && !pk.allowCredentials.some((c) => b64url(view(c.id)) === b64url(rawId))) throw new DOMException('no passkey', 'NotAllowedError');
          const clientData = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: b64url(view(pk.challenge)), origin: location.origin, crossOrigin: false }));
          const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pk.rpId ?? location.hostname)));
          const authData = Uint8Array.from([...rpIdHash, 0x1d, 0, 0, 0, 0]);
          const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientData));
          const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await keyP, Uint8Array.from([...authData, ...clientHash])));
          return {
            type: 'public-key',
            id: b64url(rawId),
            rawId: rawId.slice().buffer,
            response: { authenticatorData: authData.buffer, clientDataJSON: clientData.buffer, signature: der(raw).buffer.slice(0) },
          };
        },
      });
    },
    { origin: new URL(AUTH_ORIGIN).origin, jwk: p.jwk, id: [...p.id] },
  );
}

/** A passkey sign-in by name: the window opens on its passkey step; one click, the device signs. */
async function passkeyStart(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'passkey' });
  const popup = await popupP;
  await popup.locator('#continue-passkey').click();
  return popup;
}

/**
 * The lookups the page's vault sent: whether each carried a passkey proof, and how each ended, its HTTP status or the
 * browser's failure text. D1152: the vault sends one lookup per candidate key and, once its passkey check passes,
 * aborts the others (early-held.ts `take`), so a wrong candidate's request may end `net::ERR_ABORTED`, with no
 * response at all, when its answer had not come back by then. `ended` resolves once every request has ended.
 */
function lookups(page: Page): { sent: { passkey: boolean }[]; ended: () => Promise<(number | string)[]> } {
  const sent: { passkey: boolean }[] = [];
  const ends: Promise<number | string>[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().endsWith('/v1/wallets/lookup')) return;
    try {
      sent.push({ passkey: String((JSON.parse(req.postData() ?? '{}') as { jwt?: unknown }).jwt).startsWith('passkey:') });
    } catch {
      sent.push({ passkey: false });
    }
    // `response()` waits for the response, or resolves null once the request failed.
    ends.push(req.response().then((res) => (res ? res.status() : (req.failure()?.errorText ?? 'failed'))));
  });
  return { sent, ended: () => Promise.all(ends) };
}

test('a passkey wallet: the first sign-in writes its records, a second confirms them, in the third the opted-in page gets the addresses before the key, then confirmed', async ({ page, context }) => {
  test.setTimeout(180_000);
  const scopeId = `pkis${newSub().slice(0, 12)}`;
  const app = await newApp({ scopeId, loginMethods: 'google,email,passkey', earlyAddresses: true });
  const passkey = newPasskey();
  await post('/__e2e/passkeys/record', { cred: toHex(passkeyCred(passkey.id)), keyId: passkey.sub, alg: PASSKEY_ALG_ES256, key: toHex(passkey.key) });
  await devicePasskey(context, passkey);
  await control('/__e2e/instant-signin', { on: true });
  try {
    await nameSdk(page, SDK);
    await openPartner(page, app, { unconfirmed: true });
    const { sent, ended } = lookups(page);

    // 1. The first sign-in: no record yet, nothing to the page; the records are written after it, in the background.
    let undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    await passkeyStart(page, 'first');
    const wallet = await okValue<{ stellar: string; evm: string }>(page, 'first', 60_000);
    await undelay();
    await waitPersisted(page, wallet.evm);
    expect(await earlyEvents(page)).toEqual([]);
    const dir = await walletDirectory(wallet.evm);
    const near = dir[0]!.wallets.find((w) => w.chain === 'near')!.address;
    await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
    expect((await rows(wallet.evm)).every((r) => r.written && !r.confirmed)).toBe(true);
    await runAction(page, 'out1', 'logout');
    await okValue(page, 'out1');
    await page.waitForTimeout(CONFIRM_MARGIN_MS);

    // 2. A second sign-in: the records only `on_chain`, nothing to the page; once the key matched, they're confirmed.
    undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    await passkeyStart(page, 'second');
    expect(await okValue(page, 'second', 60_000)).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
    await undelay();
    await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
    expect((await rows(wallet.evm)).every((r) => r.confirmed && !r.confirmerIsWriter)).toBe(true);
    expect(await earlyEvents(page)).toEqual([]);
    await waitPersisted(page, wallet.evm);
    await runAction(page, 'out2', 'logout');
    await okValue(page, 'out2');

    // 3. The third: the page's unconfirmed addresses before the key, then `confirmed`; the `early` timing.
    undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const from = Date.now();
    await passkeyStart(page, 'again');
    await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name), { timeout: 20_000, intervals: [50] }).toEqual(['unconfirmedAddresses']);
    const earlyAt = Date.now() - from;
    const [start] = await earlyEvents(page);
    expect(start!.chains).toEqual({
      stellar: { address: wallet.stellar, display: short('stellar', wallet.stellar) },
      evm: { address: wallet.evm, display: short('evm', wallet.evm) },
      near: { address: near, display: short('near', near) },
    });
    expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
    const third = await okValue<{ stellar: string; evm: string }>(page, 'again', 60_000);
    expect(third).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
    // Well before the key: the early part does not wait for the derivation (here DERIVE_MS; about 0.5 s on this stack).
    expect(earlyAt).toBeLessThan(DERIVE_MS);
    await undelay();
    await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    expect((await earlyEvents(page))[1]).toMatchObject({ attempt: start!.attempt, outcome: 'confirmed' });
    // The vault's timings: `early`, and D1152's `earlyLead` (the held lookup left before the passkey check ended).
    const timings = await page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number> | undefined);
    expect(timings?.early).toBeGreaterThanOrEqual(0);
    expect(timings?.earlyLead).toBeGreaterThanOrEqual(0);
    // Every lookup carried a passkey proof (D1152: one per candidate key, at most two a sign-in; a candidate whose
    // request had not left when the check passed is never sent).
    expect(sent.every((x) => x.passkey)).toBe(true);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent.length).toBeLessThanOrEqual(6);
    // Every lookup that was answered answered 200, the wrong candidate's included (`{known: false}`, not 409). A wrong
    // candidate still in flight when the check passed was aborted (no response), by design; the kept one, one a
    // sign-in, was always answered.
    const ends = await ended();
    expect(ends.length).toBe(sent.length);
    expect(ends.every((e) => e === 200 || e === 'net::ERR_ABORTED'), ends.join(', ')).toBe(true);
    expect(ends.filter((e) => e === 200).length).toBeGreaterThanOrEqual(3);
  } finally {
    await control('/__e2e/instant-signin', { on: false });
  }
});
