// Instant sign-in's timing on the local stack (D982, the spec's "Tests for B": "each run records the time from the token
// to the display"). Report only: it prints and attaches the numbers and never asserts a speed, so a slow machine can't
// fail it (it fails only if the early display never comes, which instant-signin.spec.ts checks too). The numbers are
// the local stack's (the mocked chain answers at once), so they show the vault's own cost, not sandbox-dev's: the five
// timed sign-ins on sandbox-dev are by hand (docs/operations.md "Instant sign-in: timing the early display").
//
// Per run, each duration on one clock, never a time compared across pages:
//   - tokenToDisplayMs: the partner page's `loginProgress` `token` → its `unconfirmedAddresses` event (the page's clock);
//   - lookupMs, checkMs, releasedMs: the vault's marks `hana-early:start` → `:looked-up` (the lookup's round trip, step 0),
//     → `:checked` and → `:released` (the vault's clock).
// POST /v1/login is held until the display came, as a real derivation's seconds would let it come first; nothing
// before the display waits on the hold.
import { type App, closeOf, expect, newApp, okValue, openPartner, runAction, test, vaultFrame, waitPersisted } from './fixtures.ts';
import { control, earlyEvents, googleStart, holdLogin, newSub, writeAndConfirm } from './instant-signin-steps.ts';

/** How many timed sign-ins after the records are made and confirmed. */
const RUNS = 3;
const MARKS = ['hana-early:start', 'hana-early:looked-up', 'hana-early:checked', 'hana-early:released', 'hana-early:settled'] as const;

type Timing = { run: number; tokenToDisplayMs: number; lookupMs: number | null; checkMs: number | null; releasedMs: number | null };

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

test('instant sign-in timing, report only: from the token to the early display, per run (local stack)', async ({ page, google, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Chromium: the numbers are read from one browser');
  test.setTimeout(240_000);
  const sub = newSub();
  google.accounts = [{ sub, label: 'TM', email: `e2e-tm-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  await control('/__e2e/instant-signin', { on: true });
  try {
    const app: App = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
    await openPartner(page, app, { unconfirmed: true });
    // The records the product makes: a first sign-in writes them, a second confirms them; the timed runs follow.
    await writeAndConfirm(page, 'tm');

    const timings: Timing[] = [];
    for (let run = 1; run <= RUNS; run++) {
      const from = await page.evaluate(() => (window as any).e2e.timeline.length as number);
      const earlyFrom = (await earlyEvents(page)).length;
      const hold = await holdLogin(page);
      const popup = await googleStart(page, `tm-run-${run}`);
      await hold.held;
      await expect.poll(async () => (await earlyEvents(page)).slice(earlyFrom).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      const line = await page.evaluate((n) => ((window as any).e2e.timeline as { name: string; at: number }[]).slice(n), from);
      const token = line.find((e) => e.name === 'loginProgress:token');
      const shown = line.find((e) => e.name === 'unconfirmedAddresses');
      expect(token, 'the page got the token stage').toBeTruthy();
      expect(shown, 'the page got the early display').toBeTruthy();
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
      timings.push({ run, tokenToDisplayMs: Math.round(shown!.at - token!.at), lookupMs: span('hana-early:looked-up'), checkMs: span('hana-early:checked'), releasedMs: span('hana-early:released') });

      await hold.release();
      await closeOf(popup);
      const wallet = await okValue<{ evm: string }>(page, `tm-run-${run}`);
      await waitPersisted(page, wallet.evm);
      await runAction(page, `tm-out-${run}`, 'logout');
      await okValue(page, `tm-out-${run}`);
    }

    const summary = {
      runs: timings,
      medianTokenToDisplayMs: median(timings.map((t) => t.tokenToDisplayMs)),
      note: 'local stack (mocked chain): the vault’s own cost, not a deployed environment’s',
    };
    // Report only: printed, attached and annotated, never compared with a limit.
    console.log(`instant sign-in timing (local stack, ${RUNS} runs): token → early display ${timings.map((t) => `${t.tokenToDisplayMs} ms`).join(', ')}; median ${summary.medianTokenToDisplayMs} ms; lookup round trip ${timings.map((t) => (t.lookupMs === null ? '?' : `${t.lookupMs} ms`)).join(', ')}; vault early check ${timings.map((t) => (t.checkMs === null ? '?' : `${t.checkMs} ms`)).join(', ')}`);
    info.annotations.push({ type: 'timing', description: `token → early display, median ${summary.medianTokenToDisplayMs} ms over ${RUNS} runs (report only)` });
    await info.attach('instant-signin-timing.json', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
    expect(timings).toHaveLength(RUNS);
  } finally {
    await control('/__e2e/instant-signin', { on: false });
  }
});
