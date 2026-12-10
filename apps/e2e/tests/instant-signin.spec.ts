// Instant sign-in end to end (D982 pieces 4a, 4b and 4c; D990) on the local stack: the real vault, sign-in window, SDK
// and API Worker, the mocked chain as contract v5 (`get_wallet_fingerprints` on both providers, `get_session_opened`,
// `record_wallet_fingerprints` through the relay stand-in) and the env's switch on (`/__e2e/instant-signin`). The records
// come from real sign-ins, never the seed: the first sign-in writes them (POST /v1/wallets/record makes the `pending`
// rows, the vault signs and sends POST /v1/wallets/fingerprints, the Worker relays); a second, different sign-in finds
// them only `on_chain` (nothing sent to the page) and confirms them; in the third the opted-in page gets the unconfirmed
// addresses before the key, then `confirmed`. An app without the setting gets nothing on its page.
//
// D990: the sign-in window closes itself at the chain step. D1009 (quiet sign-in piece 3): Journear's card, the vault
// frame's button, then shows one line of words for this page's SDK (older than the quiet one) and never an address,
// shortened or whole. POST /v1/login is never held until something of the early check happened: it is delayed by a
// fixed time, as a real derivation takes (about 5.6 s on sandbox-dev).
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import { type App, LOGIN_ENDPOINT, closeOf, expect, newApp, okValue, peek, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { card, cardShots, cardWords, CONFIRM_MARGIN_MS, control, delay, earlyEvents, googleStart, newSub, openOldSdk, rows, short, stages, statesOf, watchCard } from './instant-signin-steps.ts';

const DERIVE_MS = 5_000;

test.describe('never retried (D985)', () => {
  // What reaches the card and the page before the key is a timing guard: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('the env’s switch on: a first sign-in writes its records, a second confirms them, in the third the opted-in page gets the addresses before the key, then confirmed; the card shows one line of words and never an address; another app’s page nothing', async ({ page, google, context }) => {
    test.setTimeout(150_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'IS', email: `e2e-is-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    try {
      const app: App = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
      await openOldSdk(page, app, { unconfirmed: true });
      await watchCard(page);

      // 1. A first sign-in: the window closes before the key; "Loading your wallet…" in the card; nothing to the page.
      let undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      let popup = await googleStart(page, 'first');
      await closeOf(popup);
      expect((await peek(page, 'first'))?.state).toBe('pending');
      await expect(card(page)).toHaveAttribute('data-card', 'loading');
      await expect(card(page)).toHaveText('Loading your wallet…');
      const wallet = await okValue<{ stellar: string; evm: string; near?: string }>(page, 'first');
      await undelay();
      await waitPersisted(page, wallet.evm);
      expect(await earlyEvents(page)).toEqual([]);
      expect(await stages(page)).toContain('wallet_new');
      const dir = await walletDirectory(wallet.evm);
      const near = dir[0]!.wallets.find((w) => w.chain === 'near')!.address;
      // The first sign-in wrote its records, after it finished, in the background: on chain, with its session as writer.
      await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
      expect((await rows(wallet.evm)).every((r) => r.written && !r.confirmed)).toBe(true);
      await runAction(page, 'out', 'logout');
      await okValue(page, 'out');
      // The confirm needs a session opened after the records went on chain, with the API's margin for clocks.
      await page.waitForTimeout(CONFIRM_MARGIN_MS);

      // 2. A second, different sign-in: the records are only `on_chain`, so nothing is sent to the page; once the key
      //    derived the same addresses, it confirms them.
      undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      const from2 = (await cardShots(page)).length;
      popup = await googleStart(page, 'second');
      await closeOf(popup);
      await expect(card(page)).toHaveAttribute('data-card', 'loading');
      expect(await okValue(page, 'second')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await undelay();
      expect((await cardShots(page)).slice(from2).join('\n')).not.toContain(short('evm', wallet.evm));
      await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
      // Confirmed by a session that is not the writer (decision 11).
      expect((await rows(wallet.evm)).every((r) => r.confirmed && !r.confirmerIsWriter)).toBe(true);
      expect(await earlyEvents(page)).toEqual([]);
      await waitPersisted(page, wallet.evm);
      await runAction(page, 'out2', 'logout');
      await okValue(page, 'out2');

      // 3. The third sign-in: the page's unconfirmed addresses before the key; the card's one line, no address in it.
      undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      popup = await googleStart(page, 'again');
      await closeOf(popup);
      await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      await expect(card(page)).toHaveText('Loading your wallet…');
      const [start] = await earlyEvents(page);
      expect(start!.chains).toEqual({
        stellar: { address: wallet.stellar, display: short('stellar', wallet.stellar) },
        evm: { address: wallet.evm, display: short('evm', wallet.evm) },
        near: { address: near, display: short('near', near) },
      });
      expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
      expect(await okValue(page, 'again')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await undelay();
      await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
      const end = (await earlyEvents(page))[1]!;
      expect(end).toMatchObject({ attempt: start!.attempt, outcome: 'confirmed' });
      expect(await stages(page)).toContain('wallet_found');
      // Everything the card drew over the three sign-ins, in order: the one line, then hidden; no address, short or whole.
      await expect.poll(() => cardShots(page)).toEqual(['hidden', 'loading|Loading your wallet…', 'hidden', 'loading|Loading your wallet…', 'hidden', 'loading|Loading your wallet…', 'hidden']);
      expect(await cardWords(page)).toEqual(await cardShots(page));

      // 4. An app without the setting (same scope, same wallet), its page asking too: nothing on the page.
      const other = await newApp({ loginMethods: 'google,email' });
      const page2 = await context.newPage();
      await openOldSdk(page2, other, { unconfirmed: true });
      await waitPersisted(page, wallet.evm);
      undelay = await delay(page2, LOGIN_ENDPOINT, DERIVE_MS);
      popup = await googleStart(page2, 'other');
      await closeOf(popup);
      await expect(card(page2)).toHaveText('Loading your wallet…');
      expect(await okValue(page2, 'other')).toMatchObject({ evm: wallet.evm });
      await undelay();
      expect(await earlyEvents(page2)).toEqual([]);
      expect(await page2.evaluate(() => (window as any).e2e.hana.unconfirmedAddresses ?? null)).toBeNull();
    } finally {
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
