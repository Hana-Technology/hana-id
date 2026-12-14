// Runs once per Playwright run, after the webServer is up: fails the run unless the stack listening on this run's
// ports is this checkout's, built from the code as it is now (src/fingerprint.ts). Outside CI Playwright reuses a
// running stack, which may be another worktree's or this one's from before an edit.
import { runClockOffsetMs } from '../src/clock-offset.ts';
import { stackFingerprint } from '../src/fingerprint.ts';
import { API_URL, portBase } from '../src/stack.ts';

export default async function globalSetup(): Promise<void> {
  const body = await fetch(`${API_URL}/__e2e/health`)
    .then((res) => res.json() as Promise<{ fingerprint?: unknown; clockOffsetMs?: unknown } | null>)
    .catch(() => null);
  if (body?.fingerprint !== stackFingerprint()) {
    throw new Error(
      `The server on ${API_URL} is not this checkout's current e2e stack (another worktree's, an unrelated server, or ` +
        'this stack started before an edit). Stop it (the stack is `node --import tsx src/server/main.ts`, or `pnpm serve`), ' +
        `or run on other ports: HANA_E2E_PORT_BASE=<base> (now ${portBase()}; the stack uses base … base + 50).`,
    );
  }
  // A run on a fake date (HANA_E2E_FAKE_DATE, src/clock-offset.ts) needs a stack started on the same one.
  if (body?.clockOffsetMs !== runClockOffsetMs()) {
    throw new Error(`The stack on ${API_URL} runs on another clock (offset ${String(body?.clockOffsetMs)} ms, this run ${runClockOffsetMs()} ms): stop it and run again.`);
  }
  // D982 piece 7: the counted instant sign-in switch starts each run at 0 and off (src/server/switch-holders.ts).
  const reset = await fetch(`${API_URL}/__e2e/instant-signin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset: true }) });
  if (!reset.ok) throw new Error(`resetting the instant sign-in switch failed: ${reset.status}`);
}
