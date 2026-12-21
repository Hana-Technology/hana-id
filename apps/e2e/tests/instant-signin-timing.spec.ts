// Instant sign-in's timing on the local stack (D982, the spec's "Tests for B": "each run records the time from the token
// to the display"; D1009, quiet sign-in piece 3: how long the wallet loads after the window left). Report only: it
// prints and attaches the numbers and never asserts a speed, so a slow machine can't fail it (it fails only if the
// early display never comes, which instant-signin.spec.ts checks too). The numbers are the local stack's (the mocked
// chain answers at once), so they show the vault's own cost, not sandbox-dev's: the timed sign-ins on sandbox-dev are by
// hand (docs/operations.md "Instant sign-in: timing the early display").
//
// Per run, each duration on one clock, never a time compared across pages:
//   - tokenToDisplayMs: the partner page's `loginProgress` `token` → its `unconfirmedAddresses` event (the page's clock);
//   - lookupMs, checkMs, releasedMs: the vault's marks `hana-early:start` → `:looked-up` (the lookup's round trip, step 0),
//     → `:checked` and → `:released` (the vault's clock);
//   - windowLeftToWalletMs: `hana-early:window-left` → `hana-early:wallet-ready` (D1009, the vault's clock): the time
//     the page waits with no window, which the quiet card covers (nothing, or its one line for an older SDK).
// POST /v1/login is delayed by a fixed time (a real derivation's), never held until the display came.
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import { type App, LOGIN_ENDPOINT, closeOf, expect, newApp, okValue, runAction, test, vaultFrame, waitPersisted } from './fixtures.ts';
import { card, control, delay, earlyEvents, googleStart, newSub, openOldSdk, writeAndConfirm } from './instant-signin-steps.ts';

/** Off unless HANA_E2E_TIMING=1 (as the screenshot specs wait for HANA_SHOTS_DIR). Its checks (the card's "Loading your
 * wallet…", the early display, the sign-in stages, the wallet) are all made in instant-signin.spec.ts too; what it adds
 * is the timing report, so the routine check skips its four minutes.
 * `HANA_E2E_TIMING=1 pnpm --filter @hana-id/e2e e2e tests/instant-signin-timing.spec.ts`. */
const TIMING = process.env.HANA_E2E_TIMING === '1';
/** How many timed sign-ins after the records are made and confirmed. */
const RUNS = 3;
const MARKS = ['hana-early:start', 'hana-early:looked-up', 'hana-early:checked', 'hana-early:released', 'hana-early:settled', 'hana-early:window-left', 'hana-early:wallet-ready'] as const;
/** A real derivation's time (about 5.6 s on sandbox-dev), as a fixed delay. */
const DERIVE_MS = 5_000;

type Timing = { run: number; tokenToDisplayMs: number; lookupMs: number | null; checkMs: number | null; releasedMs: number | null; windowLeftToWalletMs: number | null };

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

test('instant sign-in timing, report only: from the token to the early display, per run (local stack)', async ({ page, google, browserName }, info) => {
  test.skip(!TIMING, 'HANA_E2E_TIMING=1: report only');
  test.skip(browserName !== 'chromium', 'Chromium: the numbers are read from one browser');
  test.setTimeout(240_000);
  const sub = newSub();
  google.accounts = [{ sub, label: 'TM', email: `e2e-tm-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  await control('/__e2e/instant-signin', { on: true });
  try {
    const app: App = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
    await openOldSdk(page, app, { unconfirmed: true });
    // The records the product makes: a first sign-in writes them, a second confirms them; the timed runs follow.
    await writeAndConfirm(page, 'tm');

    const timings: Timing[] = [];
    for (let run = 1; run <= RUNS; run++) {
      const from = await page.evaluate(() => (window as any).e2e.timeline.length as number);
      const earlyFrom = (await earlyEvents(page)).length;
      const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      const popup = await googleStart(page, `tm-run-${run}`);
      await closeOf(popup);
      await expect(card(page)).toHaveText('Loading your wallet…', { timeout: 15_000 });
      await expect.poll(async () => (await earlyEvents(page)).slice(earlyFrom).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      const line = await page.evaluate((n) => ((window as any).e2e.timeline as { name: string; at: number }[]).slice(n), from);
      const token = line.find((e) => e.name === 'loginProgress:token');
      const shown = line.find((e) => e.name === 'unconfirmedAddresses');
      expect(token, 'the page got the token stage').toBeTruthy();
      expect(shown, 'the page got the early display').toBeTruthy();
      const wallet = await okValue<{ evm: string }>(page, `tm-run-${run}`);
      await undelay();
      // The vault's marks of this sign-in (the latest of each name), durations on the vault's own clock.
      const marks = await vaultFrame(page).evaluate((names) => {
        const last = (n: string) => performance.getEntriesByName(n, 'mark').at(-1)?.startTime ?? null;
        return Object.fromEntries(names.map((n) => [n, last(n)]));
      }, [...MARKS]);
      const start = marks['hana-early:start'] ?? null;
      const span = (to: string): number | null => {
        const end = marks[to] ?? null;
        return start !== null && end !== null && end >= start ? Math.round(end - start) : null;
      };
      const left = marks['hana-early:window-left'] ?? null;
      const ready = marks['hana-early:wallet-ready'] ?? null;
      const windowLeftToWalletMs = left !== null && ready !== null && ready >= left ? Math.round(ready - left) : null;
      timings.push({ run, tokenToDisplayMs: Math.round(shown!.at - token!.at), lookupMs: span('hana-early:looked-up'), checkMs: span('hana-early:checked'), releasedMs: span('hana-early:released'), windowLeftToWalletMs });
      await waitPersisted(page, wallet.evm);
      await runAction(page, `tm-out-${run}`, 'logout');
      await okValue(page, `tm-out-${run}`);
    }

    const summary = {
      runs: timings,
      medianTokenToDisplayMs: median(timings.map((t) => t.tokenToDisplayMs)),
      medianWindowLeftToWalletMs: median(timings.flatMap((t) => (t.windowLeftToWalletMs === null ? [] : [t.windowLeftToWalletMs]))),
      note: 'local stack (mocked chain): the vault’s own cost, not a deployed environment’s',
    };
    // Report only: printed, attached and annotated, never compared with a limit.
    console.log(`instant sign-in timing (local stack, ${RUNS} runs): token → early display ${timings.map((t) => `${t.tokenToDisplayMs} ms`).join(', ')}; median ${summary.medianTokenToDisplayMs} ms; lookup round trip ${timings.map((t) => (t.lookupMs === null ? '?' : `${t.lookupMs} ms`)).join(', ')}; vault early check ${timings.map((t) => (t.checkMs === null ? '?' : `${t.checkMs} ms`)).join(', ')}; window left → wallet ready ${timings.map((t) => (t.windowLeftToWalletMs === null ? '?' : `${t.windowLeftToWalletMs} ms`)).join(', ')}, median ${summary.medianWindowLeftToWalletMs} ms`);
    info.annotations.push({ type: 'timing', description: `token → early display, median ${summary.medianTokenToDisplayMs} ms over ${RUNS} runs (report only)` });
    await info.attach('instant-signin-timing.json', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
    expect(timings).toHaveLength(RUNS);
  } finally {
    await control('/__e2e/instant-signin', { on: false });
  }
});
