// Instant sign-in step 2 (D992) on the local stack: this browser's saved copy. A full sign-in that finished keeps the
// SHORT forms of the wallet's addresses in the vault frame's own storage; the next full sign-in of the same Google
// account from this browser shows them in Journear's card, marked "Still loading", from the sign-in's chain step until
// the key replaces them. The real vault, sign-in window, SDK and API Worker, the env's switch on.
//
// The order is fixed by state, never by a hold: at a wallet's second sign-in its on-chain records are only `on_chain`
// (not confirmed yet), so the on-chain check may show nothing: any line the card shows before the key can only be the
// saved copy's. POST /v1/login is delayed by a fixed time, as a real derivation takes (about 5.6 s on sandbox-dev),
// never held until something happened.
//
// A session is ended "as when it ran out" by deleting its stay-unlocked record from the vault frame's storage and
// loading the page again: no sign-out, so the saved copy stays (a sign-out forgets it, tested here too).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ckdKeyHash, deriveWalletAddresses, identityKeyHex } from '@hana-id/core';
import { DERIVATION_VERSION, type SavedLinesRecord } from '../../../packages/web/src/vault/record.ts';
import { SAVED_COPY_MAX_AGE_MS, SAVED_COPY_MAX_IDENTITIES, type SavedCopyBinding, openSavedCopy, sealSavedCopy } from '../../../packages/web/src/vault/saved-lines.ts';
import { API_URL, E2E_ENV, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { type App, LOGIN_ENDPOINT, VAULT_FRAME, clickAction, closeOf, errorOf, expect, launcher, newApp, okValue, openPartner, peek, pruneShares, revokeShares, runAction, shares, status, test, vaultAskKeys, vaultCopyWarningKeys, vaultFrame, vaultRecordKeys, vaultSavedCopyKeys, waitPersisted, waitReady, walletDirectory } from './fixtures.ts';
import { CONFIRM_MARGIN_MS, type Chain, type Wallet, card, cardShots, cardWords, control, delay, earlyEvents, forge, newSub, otherDevice, securityEvents, short, statesOf, vaultMarks, watchCard } from './instant-signin-steps.ts';

const DERIVE_MS = 5_000;
/** Journear's signed lookup of a wallet's records (the on-chain check's first request). */
const LOOKUP_ENDPOINT = new RegExp(`^${API_URL.replace(/[.]/gu, '\\.')}/v1/wallets/lookup$`, 'u');
const CHAINS: readonly Chain[] = ['stellar', 'evm', 'near'];
const account = (label: string) => {
  const sub = newSub();
  return { sub, label, email: `e2e-sc-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true };
};

/** The Google sign-in of an app with email, as the account at `index` of the stub's list; the window closes itself. */
async function start(page: Page, name: string, index = 0): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click(`#account-${index}`);
  return popup;
}

/** The wallet's NEAR account, from the API's directory (written in the background after the sign-in: waited for). */
async function nearOf(evm: string): Promise<string> {
  await expect.poll(async () => (await walletDirectory(evm))[0]?.wallets.some((x) => x.chain === 'near') ?? false, { timeout: 15_000, message: 'the wallet in the directory' }).toBe(true);
  return (await walletDirectory(evm))[0]!.wallets.find((x) => x.chain === 'near')!.address;
}

/** A whole sign-in, nothing delayed: the wallet (its NEAR account from the directory), with its record stored. */
async function signIn(page: Page, name: string, index = 0): Promise<Wallet> {
  const popup = await start(page, name, index);
  await closeOf(popup);
  const w = await okValue<{ stellar: string; evm: string }>(page, name);
  await waitPersisted(page, w.evm);
  return { stellar: w.stellar, evm: w.evm, near: await nearOf(w.evm) };
}

/** Runs `edit` on the vault frame's `records` store, in one transaction. */
async function inStore<A, T>(page: Page, edit: string, arg: A): Promise<T> {
  return vaultFrame(page).evaluate(
    ({ edit, arg }) =>
      new Promise<T>((resolve, reject) => {
        const open = indexedDB.open('hana-vault');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('records', 'readwrite');
          const store = tx.objectStore('records');
          let out: unknown = null;
          const bytes = (v: unknown) => Array.from(v as Uint8Array);
          if (edit === 'end-session') {
            // Everything but what outlives a session that ran out: the root pins, the saved copies, the mismatch marks.
            const keys = store.getAllKeys();
            keys.onsuccess = () => {
              for (const k of keys.result) if (!['pin|', 'own|', 'early|', 'ask|', 'copy|'].some((p) => String(k).startsWith(p))) store.delete(k);
            };
          } else if (edit === 'expire-record') {
            // The stay-signed-in record stays, with its end in the past: a browser that was shut before the session ran out.
            const keys = store.getAllKeys();
            keys.onsuccess = () => {
              for (const k of keys.result) {
                if (['pin|', 'own|', 'early|', 'near|', 'ask|', 'copy|'].some((p) => String(k).startsWith(p))) continue;
                const get = store.get(k);
                get.onsuccess = () => {
                  store.put({ ...(get.result as object), expiresAtMs: 1 }, k);
                  out = ((out as number | null) ?? 0) + 1;
                };
              }
            };
          } else if (edit === 'read') {
            const get = store.get(arg as string);
            get.onsuccess = () => {
              const v = get.result as { savedAtMs: number; salt: Uint8Array; iv: Uint8Array; ct: Uint8Array } | undefined;
              out = v ? { savedAtMs: v.savedAtMs, salt: bytes(v.salt), iv: bytes(v.iv), ct: bytes(v.ct) } : null;
            };
          } else if (edit === 'write') {
            const e = arg as { key: string; savedAtMs: number; salt: number[]; iv: number[]; ct: number[] };
            store.put({ v: 1, t: 'saved-lines', savedAtMs: e.savedAtMs, salt: Uint8Array.from(e.salt), iv: Uint8Array.from(e.iv), ct: Uint8Array.from(e.ct) }, e.key);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out as T);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { edit, arg },
  );
}

type Entry = { savedAtMs: number; salt: number[]; iv: number[]; ct: number[] };
const readEntry = (page: Page, key: string) => inStore<string, Entry | null>(page, 'read', key);
const writeEntry = (page: Page, key: string, e: Entry) => inStore<Entry & { key: string }, null>(page, 'write', { key, ...e });

/** The session ends as when it ran out (no sign-out): its record goes and the page is loaded again, signed out. */
async function sessionRanOut(page: Page, app: App): Promise<void> {
  await inStore(page, 'end-session', null);
  expect(await vaultRecordKeys(page)).toEqual([]);
  await openPartner(page, app, { unconfirmed: true });
  expect(await status(page)).toBe('logged_out');
  await watchCard(page);
}

const lineTexts = (page: Page): Promise<string[]> =>
  card(page)
    .locator('.jp-card-line')
    .evaluateAll((rs) => rs.map((r) => `${(r as HTMLElement).dataset.chain} ${r.querySelector('[aria-hidden="true"]')?.textContent ?? ''}`));
/** Every drawing of the card that had a line, as text. */
const shotsWithLines = async (page: Page): Promise<string[]> => (await cardShots(page)).filter((s) => s.split('|').length > 2);
/** Everything the partner page was told (its SDK's events), as text. */
const pageTold = (page: Page): Promise<string> => page.evaluate(() => JSON.stringify((window as any).e2e.events));

test.describe('never retried (D985)', () => {
  // What the card shows before the key, and that it never reaches the page, are ordering guards: a pass on a second
  // try is a regression.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  let app: App;
  test.beforeEach(async ({ page, google }) => {
    google.accounts = [account('SC')];
    await control('/__e2e/instant-signin', { on: true });
    app = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
    await openPartner(page, app, { unconfirmed: true });
    await watchCard(page);
  });
  test.afterEach(async () => {
    await control('/__e2e/instant-signin', { on: false });
  });

  test('a first sign-in shows words only and saves the copy; the second shows its shortened lines with the card before the key, then the key’s own; nothing of it reaches the page; another browser sees words only', async ({ page, google, context }) => {
    test.setTimeout(120_000);
    // 1. The first sign-in in this browser: nothing saved yet, so words only.
    let undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    let popup = await start(page, 'first');
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'creating');
    const first = await okValue<{ stellar: string; evm: string }>(page, 'first');
    await undelay();
    await waitPersisted(page, first.evm);
    expect(await shotsWithLines(page)).toEqual([]);
    const wallet: Wallet = { stellar: first.stellar, evm: first.evm, near: await nearOf(first.evm) };
    // The copy is written once the sign-in is done, in the background: one entry, named by no address.
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    const [key] = await vaultSavedCopyKeys(page);
    for (const a of [wallet.stellar, wallet.evm, wallet.evm.toLowerCase(), wallet.near, google.accounts[0]!.sub]) expect(key).not.toContain(a);
    // What is stored for it: nothing readable as an address, whole or short.
    const stored = (await readEntry(page, key!))!;
    const text = [stored.salt, stored.iv, stored.ct].map((b) => `${Buffer.from(b).toString('latin1')}\n${Buffer.from(b).toString('hex')}`).join('\n');
    for (const a of [wallet.stellar, wallet.evm, wallet.evm.toLowerCase(), wallet.evm.slice(2).toLowerCase(), wallet.near, ...CHAINS.map((c) => short(c, wallet[c]))]) expect(text).not.toContain(a);

    // 2. The session ends without a sign-out; the same person signs in again from this browser.
    await sessionRanOut(page, app);
    undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    popup = await start(page, 'second');
    await closeOf(popup);
    await expect(card(page).locator('.jp-card-line')).toHaveCount(3, { timeout: 15_000 });
    // The key is still seconds away: the sign-in has not resolved, and the lines are already there.
    expect((await peek(page, 'second'))?.state).toBe('pending');
    expect(await lineTexts(page)).toEqual(CHAINS.map((c) => expect.stringMatching(new RegExp(`^${c} .*${short(c, wallet[c]).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}.*Still loading$`, 'u'))));
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    // Never a whole address in the card; nothing of it to the page (it asked for unconfirmed addresses: it gets none,
    // the on-chain records are not confirmed yet and the saved copy is never sent).
    const html = await card(page).innerHTML();
    for (const a of [wallet.stellar, wallet.evm, wallet.near]) expect(html).not.toContain(a);
    expect(await earlyEvents(page)).toEqual([]);
    const told = await pageTold(page);
    for (const c of CHAINS) expect(told).not.toContain(short(c, wallet[c]));
    for (const a of [wallet.stellar, wallet.evm, wallet.near]) expect(told).not.toContain(a);
    expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
    expect(await page.evaluate(() => (window as any).e2e.hana.unconfirmedAddresses ?? null)).toBeNull();
    // The marks to measure the gain with: the copy read, let through at the chain step, drawn by the card.
    const marks = await vaultMarks(page, ['hana-early:start', 'hana-early:saved-read', 'hana-early:saved-lines', 'hana-early:card-lines']);
    for (const [name, at] of Object.entries(marks)) expect(at, name).not.toBeNull();
    expect(marks['hana-early:start']!).toBeLessThanOrEqual(marks['hana-early:saved-read']!);
    expect(marks['hana-early:saved-read']!).toBeLessThanOrEqual(marks['hana-early:saved-lines']!);
    expect(marks['hana-early:saved-lines']!).toBeLessThanOrEqual(marks['hana-early:card-lines']!);

    expect(await okValue(page, 'second')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
    await undelay();
    await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'ready|Your wallet is ready', 'hidden']);
    const ready = (await cardShots(page)).find((s) => s.startsWith('ready|'))!;
    for (const c of CHAINS) expect(ready).toContain(short(c, wallet[c]));
    expect(ready).not.toContain('Still loading');
    expect(await earlyEvents(page)).toEqual([]);
    await waitPersisted(page, wallet.evm);
    await expect.poll(async () => (await readEntry(page, key!))?.savedAtMs ?? 0, { timeout: 10_000 }).toBeGreaterThan(stored.savedAtMs);

    // 3. The same person on another browser (a new profile): nothing was saved there, so words only.
    const other = await otherDevice(context, google);
    try {
      const page2 = await other.newPage();
      await openPartner(page2, app, { unconfirmed: true });
      await watchCard(page2);
      expect(await vaultSavedCopyKeys(page2)).toEqual([]);
      const undelay2 = await delay(page2, LOGIN_ENDPOINT, DERIVE_MS);
      const popup2 = await start(page2, 'elsewhere');
      await closeOf(popup2);
      await expect(card(page2)).toHaveAttribute('data-card', 'loading');
      expect(await okValue(page2, 'elsewhere')).toMatchObject({ evm: wallet.evm });
      await undelay2();
      // (The records were confirmed by the sign-in before this one at the earliest a margin later: whatever the
      // on-chain check may show there, this browser had no saved copy to show.)
      expect(await vaultMarks(page2, ['hana-early:saved-read', 'hana-early:saved-lines'])).toEqual({ 'hana-early:saved-read': null, 'hana-early:saved-lines': null });
    } finally {
      await other.close();
    }
  });

  test('another Google account on the same browser sees nothing of the first; then each sees their own', async ({ page, google }) => {
    test.setTimeout(150_000);
    google.accounts = [account('A'), account('B')];
    const a = await signIn(page, 'a-1', 0);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    await sessionRanOut(page, app);

    // B, who never signed in here: a first sign-in's words, not one line.
    let undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    let popup = await start(page, 'b-1', 1);
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'creating');
    const b1 = await okValue<{ stellar: string; evm: string }>(page, 'b-1');
    await undelay();
    expect(b1.evm).not.toBe(a.evm);
    expect(await shotsWithLines(page)).toEqual([]);
    expect((await cardShots(page)).join('\n')).not.toContain(short('evm', a.evm));
    await waitPersisted(page, b1.evm);
    const b: Wallet = { ...b1, near: await nearOf(b1.evm) };
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(2);

    // Each again: each their own lines, never the other's.
    for (const [name, index, own, others] of [
      ['a-2', 0, a, b],
      ['b-2', 1, b, a],
    ] as const) {
      await sessionRanOut(page, app);
      undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      popup = await start(page, name, index);
      await closeOf(popup);
      await expect(card(page).locator('.jp-card-line[data-chain="evm"]')).toContainText(short('evm', own.evm), { timeout: 15_000 });
      expect((await peek(page, name))?.state).toBe('pending');
      expect(await okValue(page, name)).toMatchObject({ evm: own.evm });
      await undelay();
      const drawn = (await cardShots(page)).join('\n');
      for (const c of CHAINS) expect(drawn).not.toContain(short(c, others[c]));
      await waitPersisted(page, own.evm);
    }
  });

  test('signing out forgets the copy: the next sign-in shows words only; so does “Sign out this device” from Passport Home (the API says the share was revoked)', async ({ page }) => {
    test.setTimeout(150_000);
    const wallet = await signIn(page, 'first');
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    await runAction(page, 'out', 'logout');
    await okValue(page, 'out');
    expect(await vaultSavedCopyKeys(page)).toEqual([]);

    let undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    let popup = await start(page, 'second');
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    expect(await okValue(page, 'second')).toMatchObject({ evm: wallet.evm });
    await undelay();
    expect(await shotsWithLines(page)).toEqual([]);
    expect(await vaultMarks(page, ['hana-early:saved-lines'])).toEqual({ 'hana-early:saved-lines': null });
    await waitPersisted(page, wallet.evm);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);

    // Signed out from somewhere else: the page's next load is told so by the API, and forgets too.
    expect(await revokeShares(app)).toBeGreaterThan(0);
    await openPartner(page, app, { unconfirmed: true });
    await watchCard(page);
    await expect.poll(() => status(page), { timeout: 10_000 }).toBe('logged_out');
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toEqual([]);
    undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    popup = await start(page, 'third');
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    expect(await okValue(page, 'third')).toMatchObject({ evm: wallet.evm });
    await undelay();
    // Whatever the on-chain check showed (the records may be confirmed by now), no saved copy was read.
    expect(await vaultMarks(page, ['hana-early:saved-read', 'hana-early:saved-lines'])).toEqual({ 'hana-early:saved-read': null, 'hana-early:saved-lines': null });
  });

  // PR 277's re-check: the real vault's signed question against the real API handler. A session that ran out in this
  // browser before it next spoke to the API asks once, before its record is discarded, whether the device was signed
  // out: revoked forgets the copies; not revoked keeps them; the question itself moves nothing on the share's row.
  test('a session that ran out unseen: signed out from Passport Home meanwhile forgets the copy at the next load; not signed out keeps it; the question never moves the share', async ({ page }) => {
    test.setTimeout(150_000);
    const REVOKE = `${API_URL}/v1/vault/revoke`;
    const asked: number[] = [];
    const unlocks: string[] = [];
    page.on('request', (r) => {
      if (r.url() === REVOKE && r.method() === 'POST') asked.push((r.postDataJSON() as { counter: number }).counter);
      if (r.url() === `${API_URL}/v1/vault/unlock` && r.method() === 'POST') unlocks.push(r.url());
    });
    const wallet = await signIn(page, 'first');
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);

    // Not signed out: the record's end is in the past for this browser, the API still counts the share live.
    let rows = await shares(app);
    expect(rows.map((r) => r.revoked)).toEqual([false]);
    const counter = rows[0]!.counter;
    expect(await inStore<null, number>(page, 'expire-record', null)).toBe(1);
    let answered = page.waitForResponse((r) => r.url() === REVOKE && r.request().method() === 'POST');
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    expect((await answered).status()).toBe(409);
    expect(asked).toEqual([Number.MAX_SAFE_INTEGER]);
    expect(await vaultRecordKeys(page)).toEqual([]);
    expect(await vaultSavedCopyKeys(page)).toHaveLength(1);
    expect(await shares(app)).toMatchObject([{ revoked: false, counter }]);

    // Signed in again (a new share), then signed out from somewhere else, and the session runs out unseen.
    await watchCard(page);
    const popup = await start(page, 'second');
    await closeOf(popup);
    expect(await okValue(page, 'second')).toMatchObject({ evm: wallet.evm });
    await waitPersisted(page, wallet.evm);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    // (The first share is still live for the API: its record was discarded here, nobody revoked it.)
    rows = await shares(app);
    expect(rows.map((r) => r.revoked)).toEqual([false, false]);
    const counters = rows.map((r) => r.counter).sort();
    expect(await revokeShares(app)).toBe(2);
    expect(await inStore<null, number>(page, 'expire-record', null)).toBe(1);
    unlocks.length = 0;
    answered = page.waitForResponse((r) => r.url() === REVOKE && r.request().method() === 'POST');
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    const res = await answered;
    expect(res.status()).toBe(410);
    expect(((await res.json()) as { code: string }).code).toBe('share_revoked');
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toEqual([]);
    expect(asked).toEqual([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]);
    // An expired record is never unlocked, and the question moved no counter.
    expect(unlocks).toEqual([]);
    expect((await shares(app)).map((r) => r.counter).sort()).toEqual(counters);
    expect((await shares(app)).every((r) => r.revoked)).toBe(true);
  });

  // D996: the API's record of explicit revokes, and the vault's "ask again" entry, with the real vault and the real
  // API. The row of a share is deleted by the API's cron once the share is revoked or past its end and a day old
  // (here: `/__e2e/apps/<pk>/prune`); a browser that comes back after that is still told it was signed out.
  test('signed out from Passport Home and the share’s row pruned before this browser came back: still told "revoked", the copy forgotten; pruned without a sign-out: the copy stays; no answer at first: asked again at the next load', async ({ page }) => {
    test.setTimeout(180_000);
    const REVOKE = `${API_URL}/v1/vault/revoke`;
    const answer = () => page.waitForResponse((r) => r.url() === REVOKE && r.request().method() === 'POST');
    const again = async (name: string) => {
      await watchCard(page);
      const popup = await start(page, name);
      await closeOf(popup);
      expect(await okValue(page, name)).toMatchObject({ evm: wallet.evm });
      await waitPersisted(page, wallet.evm);
      await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    };
    const wallet = await signIn(page, 'first');
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);

    // Signed out, the row pruned, and only then the browser returns (its session ran out meanwhile).
    expect(await revokeShares(app)).toBe(1);
    expect(await pruneShares(app)).toBe(1);
    expect(await shares(app)).toEqual([]);
    expect(await inStore<null, number>(page, 'expire-record', null)).toBe(1);
    let answered = answer();
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    let res = await answered;
    expect([res.status(), ((await res.json()) as { code: string }).code]).toEqual([410, 'share_revoked']);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toEqual([]);
    await expect.poll(() => vaultAskKeys(page), { timeout: 10_000 }).toEqual([]);
    expect(await vaultRecordKeys(page)).toEqual([]);

    // Never signed out; the row pruned at its end: unknown, final. The copy stays, and nothing is kept to ask with.
    await again('second');
    expect(await pruneShares(app)).toBe(1);
    expect(await inStore<null, number>(page, 'expire-record', null)).toBe(1);
    answered = answer();
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    res = await answered;
    expect([res.status(), ((await res.json()) as { code: string }).code]).toEqual([404, 'unknown_share']);
    await expect.poll(() => vaultRecordKeys(page), { timeout: 10_000 }).toEqual([]);
    await expect.poll(() => vaultAskKeys(page), { timeout: 10_000 }).toEqual([]);
    expect(await vaultSavedCopyKeys(page)).toHaveLength(1);

    // No answer when the browser returns (the API can't be reached): the question is kept, and asked again at the
    // next load. By then the device was signed out and the row pruned.
    await again('third');
    expect(await inStore<null, number>(page, 'expire-record', null)).toBe(1);
    let tried = 0;
    await page.route(REVOKE, (route) => {
      tried += 1;
      return route.abort('failed');
    });
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    await expect.poll(() => tried, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => vaultRecordKeys(page), { timeout: 10_000 }).toEqual([]);
    await expect.poll(() => vaultAskKeys(page), { timeout: 10_000 }).toHaveLength(1);
    expect(await vaultSavedCopyKeys(page)).toHaveLength(1);
    await page.unroute(REVOKE);
    expect(await revokeShares(app)).toBe(1);
    expect(await pruneShares(app)).toBe(1);
    answered = answer();
    await openPartner(page, app, { unconfirmed: true });
    expect(await status(page)).toBe('logged_out');
    res = await answered;
    expect([res.status(), ((await res.json()) as { code: string }).code]).toEqual([410, 'share_revoked']);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toEqual([]);
    await expect.poll(() => vaultAskKeys(page), { timeout: 10_000 }).toEqual([]);
  });

  for (const [what, damage] of [
    [`older than ${SAVED_COPY_MAX_AGE_MS / 86_400_000} days`, (e: Entry): Entry => ({ ...e, savedAtMs: e.savedAtMs - SAVED_COPY_MAX_AGE_MS - 60_000 })],
    ['garbled', (e: Entry): Entry => ({ ...e, ct: e.ct.map((b, i) => (i % 3 === 0 ? b ^ 0x5a : b)) })],
  ] as const) {
    test(`an entry ${what}: no line, the sign-in as usual, and a good entry in its place afterwards`, async ({ page }) => {
      test.setTimeout(120_000);
      const wallet = await signIn(page, 'first');
      await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
      const [key] = await vaultSavedCopyKeys(page);
      await sessionRanOut(page, app);
      const bad = damage((await readEntry(page, key!))!);
      await writeEntry(page, key!, bad);

      const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      const popup = await start(page, 'second');
      await closeOf(popup);
      await expect(card(page)).toHaveAttribute('data-card', 'loading');
      expect(await okValue(page, 'second')).toMatchObject({ evm: wallet.evm });
      await undelay();
      expect(await shotsWithLines(page)).toEqual([]);
      expect(await vaultMarks(page, ['hana-early:saved-lines'])).toEqual({ 'hana-early:saved-lines': null });
      await waitPersisted(page, wallet.evm);
      await expect.poll(async () => (await readEntry(page, key!))?.savedAtMs ?? 0, { timeout: 10_000 }).toBeGreaterThan(bad.savedAtMs);
      expect((await readEntry(page, key!))!.ct).not.toEqual(bad.ct);
    });
  }

  test(`at most ${SAVED_COPY_MAX_IDENTITIES} accounts are kept: a sixth person’s sign-in pushes out the one who signed in longest ago`, async ({ page, google }) => {
    test.setTimeout(240_000);
    google.accounts = Array.from({ length: SAVED_COPY_MAX_IDENTITIES + 1 }, (_, i) => account(`P${i + 1}`));
    const keys: string[] = [];
    for (let i = 0; i < google.accounts.length; i++) {
      await signIn(page, `p-${i}`, i);
      await expect.poll(async () => (await vaultSavedCopyKeys(page)).filter((k) => !keys.includes(k)), { timeout: 10_000, message: `the copy of person ${i + 1}` }).toHaveLength(1);
      keys.push((await vaultSavedCopyKeys(page)).find((k) => !keys.includes(k))!);
      if (i < SAVED_COPY_MAX_IDENTITIES) expect(await vaultSavedCopyKeys(page)).toHaveLength(i + 1);
      if (i < google.accounts.length - 1) await sessionRanOut(page, app);
    }
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toEqual(keys.slice(1).sort());
  });

  for (const lookup of ['fails', 'answers'] as const) {
    const title =
      lookup === 'fails'
        ? 'a planted entry (someone used this browser before), the on-chain check unreachable: the card shows its short form, “Still loading”; the key replaces it; login() resolves with the true wallet; the stored entry is the right one afterwards; nothing is reported'
        : 'a planted entry, the on-chain check answering: it contradicts the entry, whose lines come down at once and are never shown as ready; login() resolves with the true wallet; the stored entry is the right one afterwards';
    test(title, async ({ page, google }) => {
      test.setTimeout(150_000);
      const wallet = await signIn(page, 'first');
      await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
      // The stay-unlocked record's key names what an entry is bound to: `<signer>|<app>|<scope>|0`.
      const [signer, appId, scopeId] = (await vaultRecordKeys(page))[0]!.split('|') as [string, string, string];
      expect([signer, appId]).toEqual([E2E_ENV.signer, app.appId]);
      const sub = google.accounts[0]!.sub;
      const binding: SavedCopyBinding = { signer, appId, scopeId, identityKey: identityKeyHex(scopeId, 'google', sub), parentOrigin: PARTNER_ORIGIN, derivationVersion: DERIVATION_VERSION, ckdKeyHash: ckdKeyHash(E2E_ENV.ckdNetworkKey) };
      const key = `own|${signer}|${appId}|${scopeId}|${binding.identityKey}`;
      expect(await vaultSavedCopyKeys(page)).toEqual([key]);

      await sessionRanOut(page, app);
      // Another wallet's addresses, sealed as the vault seals them: what anyone who can write this browser's storage and
      // knows the victim's Google account id could plant.
      const theirs = deriveWalletAddresses(new Uint8Array(32).fill(0x5c));
      const planted = (await sealSavedCopy(sub, binding, { path: `${scopeId}#google#${sub}#0`, addresses: { stellar: theirs.stellar, evm: theirs.evm, near: theirs.near } }, Date.now())) as SavedLinesRecord;
      await writeEntry(page, key, { savedAtMs: planted.savedAtMs, salt: Array.from(planted.salt), iv: Array.from(planted.iv), ct: Array.from(planted.ct) });
      // `fails`: Journear's lookup can't be reached from this page (a network state, set before the sign-in: nothing is
      // held), so the on-chain check has nothing to say and only the key can replace what the planted entry shows.
      if (lookup === 'fails') await page.route(LOOKUP_ENDPOINT, (route) => route.abort());
      // `answers`: the wallet's records are on chain (the first sign-in wrote them), so both providers can contradict.
      else await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);

      const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      const popup = await start(page, 'second');
      await closeOf(popup);
      if (lookup === 'fails') {
        const evmLine = card(page).locator('.jp-card-line[data-chain="evm"]');
        await expect(evmLine).toContainText(short('evm', theirs.evm), { timeout: 15_000 });
        await expect(evmLine).toContainText('Still loading');
        expect((await peek(page, 'second'))?.state).toBe('pending');
        // Only ever shortened, and not selectable: it cannot be copied out of the card.
        expect(await card(page).innerHTML()).not.toContain(theirs.evm);
        expect(await card(page).evaluate((b) => getComputedStyle(b).userSelect)).toBe('none');
      } else {
        await expect(card(page)).toHaveAttribute('data-card', 'loading');
      }
      const told = await pageTold(page);
      for (const a of [theirs.stellar, theirs.evm, theirs.near, ...CHAINS.map((c) => short(c, theirs[c]))]) expect(told).not.toContain(a);
      expect(await earlyEvents(page)).toEqual([]);

      // The key arrives: login() resolves with the true wallet.
      expect(await okValue(page, 'second')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await undelay();
      await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'ready|Your wallet is ready', 'hidden']);
      const shots = await cardShots(page);
      const ready = shots.filter((s) => s.startsWith('ready|'));
      expect(ready.length).toBeGreaterThan(0);
      for (const s of ready) {
        for (const c of CHAINS) {
          // `fails`: the card's lines became the key's own. `answers`: the lines came down before the key, and the
          // records (not confirmed yet) had none to show: words only.
          if (lookup === 'fails') expect(s).toContain(short(c, wallet[c]));
          expect(s).not.toContain(short(c, theirs[c]));
        }
        if (lookup === 'answers') expect(s).toBe('ready|Your wallet is ready');
      }
      // The planted lines were only ever drawn as still loading.
      for (const s of shots.filter((x) => CHAINS.some((c) => x.includes(short(c, theirs[c]))))) expect(s).toContain('Still loading');
      expect(await earlyEvents(page)).toEqual([]);
      const toldAfter = await pageTold(page);
      for (const c of CHAINS) expect(toldAfter).not.toContain(short(c, theirs[c]));
      if (lookup === 'answers') expect((await vaultMarks(page, ['hana-early:saved-lines']))['hana-early:saved-lines']).not.toBeNull();

      // Replaced quietly: the stored entry now opens to the true wallet, and nothing was reported to staff.
      await waitPersisted(page, wallet.evm);
      await expect.poll(async () => (await readEntry(page, key))?.savedAtMs ?? 0, { timeout: 10_000 }).toBeGreaterThan(planted.savedAtMs);
      const now = (await readEntry(page, key))!;
      const copy = await openSavedCopy(sub, binding, { v: 1, t: 'saved-lines', savedAtMs: now.savedAtMs, salt: Uint8Array.from(now.salt), iv: Uint8Array.from(now.iv), ct: Uint8Array.from(now.ct) }, Date.now());
      expect(copy).not.toBeNull();
      for (const c of CHAINS) {
        expect(copy!.matches(c, wallet[c]), c).toBe(true);
        expect(copy!.matches(c, theirs[c]), c).toBe(false);
      }
      expect(copy!.lines.map((l) => l.short)).toEqual(CHAINS.map((c) => short(c, wallet[c])));
      expect((await securityEvents(app.appId)).filter((e) => e.kind.includes('mismatch'))).toEqual([]);
    });
  }
});

// ---- D997: full and copyable only where this browser's saved copy and the on-chain check agree ----
//
// With HANA_SHOTS_DIR=<dir> each new state of the card is saved there as `d997-<state>.png`: the vault frame exactly as
// a partner page on a released SDK shows it (320×72 px), for the Tech Lead's wording table.
const SHOTS = process.env.HANA_SHOTS_DIR;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.locator(VAULT_FRAME).screenshot({ path: join(SHOTS, `d997-${name}.png`), animations: 'disabled' });
}
const COPY_OTHER = 'If you copied an address just now, don’t use it.';
const copyHits = (page: Page) => launcher(page).locator('button.jp-card-copy');
const copyHit = (page: Page, chain: Chain) => launcher(page).locator(`button.jp-card-copy[data-chain="${chain}"]`);
/**
 * A real tap on a card's line, as a finger or a mouse gives it: at the line's middle, on whatever lies there (`force`:
 * the transparent zone over the card takes the tap, not the line's own element).
 */
const tapLine = (page: Page, chain: Chain) => card(page).locator(`.jp-card-line[data-chain="${chain}"]`).click({ force: true });
const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** What a paste gives in the partner's page: the clipboard as the person would use it. */
async function pasted(page: Page): Promise<string> {
  await page.evaluate(() => {
    let t = document.querySelector<HTMLTextAreaElement>('#e2e-paste');
    if (!t) {
      t = document.createElement('textarea');
      t.id = 'e2e-paste';
      document.body.append(t);
    }
    t.value = '';
    t.focus();
  });
  await page.keyboard.press('ControlOrMeta+V');
  return page.evaluate(() => document.querySelector<HTMLTextAreaElement>('#e2e-paste')!.value);
}
/**
 * The card on show fits its frame unclipped: the frame is 320 × 72 px as released SDKs make it, and each part of the
 * card (the heading, each line, the button) lies wholly inside it, none cut by an edge and none over another.
 */
async function expectCardFits(page: Page): Promise<void> {
  const m = await vaultFrame(page).evaluate(() => {
    const b = document.querySelector<HTMLButtonElement>('button.jp-launcher')!;
    const parts = [...(b.firstElementChild?.children ?? [])].map((k) => {
      const r = k.getBoundingClientRect();
      return { text: (k.textContent ?? '').slice(0, 40), top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    return { frame: { w: window.innerWidth, h: window.innerHeight }, button: { scrollH: b.scrollHeight, clientH: b.clientHeight, scrollW: b.scrollWidth, clientW: b.clientWidth }, parts };
  });
  expect(m.frame).toEqual({ w: 320, h: 72 });
  expect(m.parts.length).toBeGreaterThan(0);
  // Nothing scrolls out of the button, and every part is inside the frame.
  expect(m.button.scrollH, JSON.stringify(m)).toBeLessThanOrEqual(m.button.clientH);
  expect(m.button.scrollW, JSON.stringify(m)).toBeLessThanOrEqual(m.button.clientW);
  for (const part of m.parts) {
    expect(part.top, part.text).toBeGreaterThanOrEqual(0);
    expect(part.bottom, part.text).toBeLessThanOrEqual(72);
    expect(part.left, part.text).toBeGreaterThanOrEqual(0);
    expect(part.right, part.text).toBeLessThanOrEqual(320);
  }
  // One under the other: no part is drawn over the next.
  for (let k = 1; k < m.parts.length; k++) expect(m.parts[k]!.top, m.parts[k]!.text).toBeGreaterThanOrEqual(m.parts[k - 1]!.bottom - 0.5);
}
const discardedEvents = async (app: App) => (await securityEvents(app.appId)).filter((e) => e.kind === 'early_addresses_discarded').map((e) => e.detail);

test.describe('never retried (D985): D997, the card offers the whole address for copying where both sources agree', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring (the clipboard in a cross-site frame was checked in all three, D997)');
  /** Long enough for the taps and the pastes of a test before the key (a fixed time, never a hold). */
  const KEY_MS = 12_000;

  let app: App;
  test.beforeEach(async ({ page, google }) => {
    google.accounts = [account('CP')];
    await control('/__e2e/instant-signin', { on: true });
    // An app that has NOT asked for early addresses on its page: the card's copy needs no such setting.
    app = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app, { unconfirmed: true });
    await watchCard(page);
  });
  test.afterEach(async () => {
    await control('/__e2e/instant-signin', { on: false });
  });

  /**
   * The product's way to both sources: a first sign-in (it writes the records, `on_chain`, and saves the copy), the
   * confirm's margin, a second sign-in by another session (it confirms them). Each session ends as when it ran out (no
   * sign-out: a sign-out forgets the copy). Signed out at the end, the copy kept.
   */
  async function bothSources(page: Page): Promise<Wallet> {
    const wallet = await signIn(page, 'w1');
    await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
    await page.waitForTimeout(CONFIRM_MARGIN_MS);
    await sessionRanOut(page, app);
    await signIn(page, 'w2');
    await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
    await expect.poll(() => vaultSavedCopyKeys(page), { timeout: 10_000 }).toHaveLength(1);
    await sessionRanOut(page, app);
    return wallet;
  }
  /** The next sign-in, its key `ms` away, at the moment the card offers the copy on all three lines. */
  async function offered(page: Page, name: string, ms = KEY_MS, answer?: { status: number; body: unknown }): Promise<() => Promise<void>> {
    const undelay = await delay(page, LOGIN_ENDPOINT, ms, answer);
    const popup = await start(page, name);
    await closeOf(popup);
    await expect(copyHits(page)).toHaveCount(3, { timeout: 15_000 });
    expect((await peek(page, name))?.state).toBe('pending');
    return undelay;
  }

  /** The partner's page loads again (the vault's document with it), and the new vault is ready. */
  async function reloaded(page: Page): Promise<void> {
    await page.reload();
    await waitReady(page);
  }
  /** A start that owes no warning: well after `ready`, the card is not on show. */
  async function noWarningAtStart(page: Page): Promise<void> {
    await page.waitForTimeout(1_500);
    await expect(card(page)).toBeHidden();
    await expect(launcher(page).locator('[data-card="copy-warning"]')).toHaveCount(0);
  }
  /** The owed warning at a start: the notice, alone, fitting the frame; a tap dismisses it and settles the debt. */
  async function warnedAtStart(page: Page): Promise<void> {
    await expect(card(page)).toHaveAttribute('data-card', 'copy-warning', { timeout: 15_000 });
    await expect(card(page)).toHaveText(COPY_OTHER);
    await expect(copyHits(page)).toHaveCount(0);
    await expectCardFits(page);
    expect(await vaultCopyWarningKeys(page)).toHaveLength(1);
    const pages = page.context().pages().length;
    await card(page).click();
    await expect(card(page)).toBeHidden();
    expect(page.context().pages().length).toBe(pages);
    await expect.poll(() => vaultCopyWarningKeys(page), { timeout: 10_000 }).toEqual([]);
  }

  test('both agree: each line says “Copy”; a tap puts the whole address on the clipboard and the line says “Copied”; the page is told nothing; the key’s own lines replace them; nothing is reported', async ({ page }) => {
    test.setTimeout(180_000);
    const wallet = await bothSources(page);
    const undelay = await offered(page, 'third');
    expect(await lineTexts(page)).toEqual(CHAINS.map((c) => expect.stringMatching(new RegExp(`^${c} .*${escaped(short(c, wallet[c]))}Copy$`, 'u'))));
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    await expectCardFits(page);
    await shot(page, 'copy-offered');
    // The whole address is nowhere in the frame's document: not drawn, not in an attribute.
    const html = await vaultFrame(page).evaluate(() => document.documentElement.outerHTML);
    for (const a of [wallet.stellar, wallet.evm, wallet.near]) expect(html).not.toContain(a);
    // Each line has its own named button (a keyboard, a screen reader); the three lines fit the 72 px frame.
    expect(await copyHits(page).evaluateAll((hs) => hs.map((h) => h.getAttribute('aria-label')))).toEqual(['Copy your Stellar address', 'Copy your Ethereum-style address', 'Copy your NEAR address']);
    const rows = await card(page).locator('.jp-card-line').evaluateAll((rs) => rs.map((r) => r.getBoundingClientRect().toJSON() as { top: number; bottom: number; height: number }));
    expect(rows.every((r) => r.height > 0)).toBe(true);
    expect(Math.max(...rows.map((r) => r.bottom))).toBeLessThanOrEqual(72);

    // A tap on the heading copies nothing.
    await launcher(page).locator('.jp-card-copy-zone').click({ position: { x: 160, y: 8 } });
    await expect(launcher(page).locator('.jp-card-live')).not.toContainText('copied');
    // A tap on the Ethereum-style line: exactly the wallet's whole address, as the key will give it.
    await tapLine(page, 'evm');
    await expect(card(page).locator('.jp-card-line[data-chain="evm"]')).toContainText('Copied');
    await expect(launcher(page).locator('.jp-card-live')).toHaveText('Ethereum-style address copied');
    await shot(page, 'copied');
    expect(await pasted(page)).toBe(wallet.evm);
    await tapLine(page, 'near');
    expect(await pasted(page)).toBe(wallet.near);
    // By the keyboard: the line's own button, Enter.
    await copyHit(page, 'stellar').focus();
    await page.keyboard.press('Enter');
    await expect(launcher(page).locator('.jp-card-live')).toHaveText('Stellar address copied');
    // The redrawn line's button keeps the keyboard's place.
    await expect(copyHit(page, 'stellar')).toBeFocused();
    expect(await pasted(page)).toBe(wallet.stellar);
    expect((await peek(page, 'third'))?.state).toBe('pending');

    // The partner's page: no early address (it has not opted in), nothing of the copy, no word of the control.
    expect(await earlyEvents(page)).toEqual([]);
    const told = await pageTold(page);
    for (const a of [wallet.stellar, wallet.evm, wallet.near, ...CHAINS.map((c) => short(c, wallet[c])), 'Copied', COPY_OTHER]) expect(told).not.toContain(a);
    expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
    const marks = await vaultMarks(page, ['hana-early:saved-lines', 'hana-early:agreed', 'hana-early:card-copy']);
    for (const [name, at] of Object.entries(marks)) expect(at, name).not.toBeNull();
    expect(marks['hana-early:saved-lines']!).toBeLessThanOrEqual(marks['hana-early:agreed']!);
    expect(marks['hana-early:agreed']!).toBeLessThanOrEqual(marks['hana-early:card-copy']!);

    // The key: the same addresses, its own lines, no control left, no warning ever shown, nothing reported.
    expect(await okValue(page, 'third', 30_000)).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
    await undelay();
    await expect(copyHits(page)).toHaveCount(0);
    await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'ready|Your wallet is ready', 'hidden']);
    const shots = await cardShots(page);
    expect(shots.join('\n')).not.toContain(COPY_OTHER);
    for (const c of CHAINS) expect(shots.find((x) => x.startsWith('ready|'))!).toContain(short(c, wallet[c]));
    expect(await discardedEvents(app)).toEqual([]);
    expect((await securityEvents(app.appId)).filter((e) => e.kind.includes('mismatch'))).toEqual([]);
    // The key confirmed what was offered: nothing is owed, and a reload shows no warning.
    await expect.poll(() => vaultCopyWarningKeys(page), { timeout: 10_000 }).toEqual([]);
    await reloaded(page);
    await noWarningAtStart(page);
  });

  test('the page reloads in the middle of the sign-in, the copy on offer: the next start shows the notice “If you copied an address just now, don’t use it.” until it is tapped; reloaded again: nothing', async ({ page }) => {
    test.setTimeout(180_000);
    const wallet = await bothSources(page);
    const undelay = await offered(page, 'third');
    await tapLine(page, 'evm');
    expect(await pasted(page)).toBe(wallet.evm);
    // The debt was written when the controls were drawn: a key that names the app and a random id, nothing of the wallet.
    const keys = await vaultCopyWarningKeys(page);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(new RegExp(`^copy\\|[^|]+\\|${escaped(app.appId)}\\|[^|]+\\|[0-9a-f]{32}$`, 'u'));
    for (const a of [wallet.stellar, wallet.evm, wallet.near, ...CHAINS.map((c) => short(c, wallet[c]))]) expect(keys[0]).not.toContain(a);
    // The document goes away with the sign-in still loading (the browser lets its lock go).
    await reloaded(page);
    await undelay();
    await warnedAtStart(page);
    // The page was told the notice's fixed words as the launcher's label, and no address.
    const told = await pageTold(page);
    for (const a of [wallet.stellar, wallet.evm, wallet.near, ...CHAINS.map((c) => short(c, wallet[c]))]) expect(told).not.toContain(a);
    await reloaded(page);
    await noWarningAtStart(page);
    // A closed page alone alerts nobody (it is counted).
    expect(await discardedEvents(app)).toEqual([]);
  });

  test('the sign-in fails while the copy is on offer: “Sign-in didn’t finish. Don’t use an address you copied just now.” with “Sign in again”; staff are told an address was offered and not confirmed', async ({ page }) => {
    test.setTimeout(180_000);
    await bothSources(page);
    const undelay = await offered(page, 'third', 5_000, { status: 500, body: { error: 'e2e', code: 'internal' } });
    await tapLine(page, 'evm');
    await errorOf(page, 'third', 30_000);
    await undelay();
    await expect(card(page)).toHaveAttribute('data-card', 'failed');
    await expect(card(page)).toHaveText('Sign-in didn’t finish. Don’t use an address you copied just now.Sign in again');
    await expect(copyHits(page)).toHaveCount(0);
    await expectCardFits(page);
    await shot(page, 'failed-after-copy');
    // The page is told the same fixed words as for any failure.
    expect(await pageTold(page)).not.toContain('copied');
    await expect.poll(() => discardedEvents(app), { timeout: 15_000 }).toEqual([{ chains: ['stellar', 'evm', 'near'], sentToPage: false, offeredForCopy: true, reason: 'other', supportId: expect.anything(), requestId: expect.any(String) }]);
  });

  test('a sign-out while the copy is on offer: the notice “If you copied an address just now, don’t use it.” stays until it is tapped; a tap only dismisses it; nothing is reported', async ({ page }) => {
    test.setTimeout(180_000);
    await bothSources(page);
    const undelay = await offered(page, 'third');
    await runAction(page, 'out', 'logout');
    await okValue(page, 'out');
    await expect(card(page)).toHaveAttribute('data-card', 'copy-warning');
    await expect(card(page)).toHaveText(COPY_OTHER);
    await expect(copyHits(page)).toHaveCount(0);
    await expectCardFits(page);
    await shot(page, 'notice');
    expect((await errorOf(page, 'third', 30_000)).code).toBe('login_cancelled');
    await undelay();
    // Still there after the sign-in's own end; a tap takes it away and opens nothing.
    await expect(card(page)).toHaveAttribute('data-card', 'copy-warning');
    const pages = page.context().pages().length;
    await card(page).click();
    await expect(card(page)).toBeHidden();
    expect(page.context().pages().length).toBe(pages);
    expect(await status(page)).toBe('logged_out');
    expect(await discardedEvents(app)).toEqual([]);
  });

  test('the copy and the on-chain record both name another address (a planted copy and a wrong record): it is offered, the key contradicts it, the sign-in is stopped, and the card and `login()`’s error say not to use a copied address', async ({ page, google }) => {
    test.setTimeout(180_000);
    const wallet = await bothSources(page);
    // The record, on chain and in Journear's database, names another EVM address; and this browser's copy is replaced
    // by one that names the same address (sealed as the vault seals it): both sources agree on a wrong address.
    const wrong = await forge(wallet.evm, 'evm', true);
    expect(wrong.toLowerCase()).not.toBe(wallet.evm.toLowerCase());
    const [key] = await vaultSavedCopyKeys(page);
    const [, signer, appId, scopeId] = key!.split('|') as [string, string, string, string];
    const sub = google.accounts[0]!.sub;
    const binding: SavedCopyBinding = { signer, appId, scopeId, identityKey: identityKeyHex(scopeId, 'google', sub), parentOrigin: PARTNER_ORIGIN, derivationVersion: DERIVATION_VERSION, ckdKeyHash: ckdKeyHash(E2E_ENV.ckdNetworkKey) };
    const planted = (await sealSavedCopy(sub, binding, { path: `${scopeId}#google#${sub}#0`, addresses: { stellar: wallet.stellar, evm: wrong, near: wallet.near } }, Date.now())) as SavedLinesRecord;
    await writeEntry(page, key!, { savedAtMs: planted.savedAtMs, salt: Array.from(planted.salt), iv: Array.from(planted.iv), ct: Array.from(planted.ct) });

    const undelay = await offered(page, 'third', 8_000);
    await expect(card(page).locator('.jp-card-line[data-chain="evm"]')).toContainText(short('evm', wrong));
    // The person copies it: the wrong address is on the clipboard.
    await tapLine(page, 'evm');
    expect(await pasted(page)).toBe(wrong);

    // The key arrives and contradicts it: stopped.
    expect((await errorOf(page, 'third', 30_000)).code).toBe('wallet_check_failed');
    await undelay();
    expect(((await peek(page, 'third')) as { message: string }).message).toContain(COPY_OTHER);
    await expect(card(page)).toHaveAttribute('data-card', 'stopped');
    await expect(card(page)).toHaveText('Sign-in stopped. Don’t use an address you copied just now.Sign in again');
    await expect(copyHits(page)).toHaveCount(0);
    await expectCardFits(page);
    await shot(page, 'stopped-after-copy');
    expect(await status(page)).toBe('logged_out');
    // Staff: the record withdrawn (the mismatch alert), and the offered addresses reported as not confirmed.
    await expect.poll(async () => (await securityEvents(app.appId)).map((e) => e.kind).sort(), { timeout: 15_000 }).toEqual(['early_addresses_discarded', 'fingerprint_mismatch']);
    expect(await discardedEvents(app)).toEqual([{ chains: ['stellar', 'evm', 'near'], sentToPage: false, offeredForCopy: true, reason: 'mismatch', supportId: expect.anything(), requestId: expect.any(String) }]);
    await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toContain('evm:withdrawn');
    // The page reloads (common after a refused `login()`): the warning is still owed, and the new vault shows it.
    await reloaded(page);
    await warnedAtStart(page);
    await reloaded(page);
    await noWarningAtStart(page);
  });
});

test.describe('never retried (D985): storage the vault cannot use', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('no storage in the vault frame (blocked third-party storage, private mode): every sign-in as before, words only, no error', async ({ page, context, google }) => {
    test.setTimeout(120_000);
    google.accounts = [account('NS')];
    // IndexedDB refuses to open in the vault's frame, as a browser that blocks the vault's storage does.
    await context.addInitScript((vault) => {
      if (location.origin !== vault) return;
      IDBFactory.prototype.open = () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      };
    }, VAULT_ORIGIN);
    await control('/__e2e/instant-signin', { on: true });
    try {
      const app = await newApp({ loginMethods: 'google,email' });
      await openPartner(page, app);
      await watchCard(page);
      let evm = '';
      for (const name of ['first', 'second']) {
        const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
        const popup = await start(page, name);
        await closeOf(popup);
        const w = await okValue<{ evm: string }>(page, name);
        await undelay();
        if (evm) expect(w.evm).toBe(evm);
        evm = w.evm;
        expect(await shotsWithLines(page)).toEqual([]);
        expect(await vaultMarks(page, ['hana-early:saved-read', 'hana-early:saved-lines'])).toEqual({ 'hana-early:saved-read': null, 'hana-early:saved-lines': null });
        // Nothing can be kept, so a reload is a new sign-in (as before).
        await openPartner(page, app);
        expect(await status(page)).toBe('logged_out');
        await watchCard(page);
      }
    } finally {
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
