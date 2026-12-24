// After an owner's web address was proposed: asks the admin Worker (its `NoticesNow` entrypoint, bound only where the
// manifest's `ownerOriginAdds` is `instant`) to send that notice now, not at its next 5-minute run. Only the change's id
// is passed; the admin Worker reads the rest itself. It runs after the answer (`waitUntil`) and never throws, so it can
// neither slow nor fail the add; whatever goes wrong, the 5-minute run sends the notice.
import { waitUntil } from 'cloudflare:workers';
import type { Env } from './env.ts';
import { log } from './log.ts';

/** Where the call is handed over (the tests catch it here). */
export const background = { run: (p: Promise<unknown>): void => waitUntil(p) };

export function askNoticeNow(env: Env, changeId: string, requestId: string): void {
  const admin = env.NOTICE_NOW;
  if (!admin) return;
  const failed = (err: unknown): void => log({ event: 'notice_now', requestId, outcome: 'error', code: 'notice_now_failed', error: err instanceof Error ? err.name : 'unknown' }, 'warn');
  try {
    background.run((async () => admin.sendNow({ changeId }))().then(() => undefined, failed));
  } catch (err) {
    failed(err);
  }
}
