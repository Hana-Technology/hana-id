// After an owner's web address was proposed: asks the admin Worker (its `NoticesNow` entrypoint, bound only where the
// manifest's `ownerOriginAdds` is `instant`) to send that notice now, not at its next 5-minute run. Only the change's id
// is passed; the admin Worker reads the rest itself. It runs after the answer (`waitUntil`) and never throws, so it can
// neither slow nor fail the add; whatever goes wrong, the 5-minute run sends the notice.
import type { Env } from './env.ts';
import type { RequestInfo } from './links.ts';
import { log } from './log.ts';

export function askNoticeNow(env: Env, info: Pick<RequestInfo, 'requestId' | 'waitUntil'>, changeId: string): void {
  const admin = env.NOTICE_NOW;
  if (!admin || !info.waitUntil || changeId === '') return;
  const failed = (err: unknown): void => log({ event: 'notice_now', requestId: info.requestId, outcome: 'error', code: 'notice_now_failed', error: err instanceof Error ? err.name : 'unknown' }, 'warn');
  try {
    info.waitUntil((async () => admin.sendNow({ changeId }))().then(() => undefined, failed));
  } catch (err) {
    failed(err);
  }
}
