// `NoticesNow`: this Worker's only entrypoint, bound by the console alone (its `NOTICE_NOW` binding, where the manifest's
// `ownerOriginAdds` is `instant`). After an owner adds a web address, the console calls `sendNow` with the change's id,
// so the notice goes out in seconds instead of at the next 5-minute run (crons.ts), which stays the backup.
//
// The caller decides nothing: the id is the only input, and everything about the notice (whether there is one, its
// words, its recipients, its links) is read again from the API and the console, as the cron reads it. The API lets only
// one sender at a time send a request's notice, this way at most once a request, and within limits per org and in all
// (AdminRpc.startOwnerNotice), so neither a repeated call nor one that overlaps the cron emails anyone twice. It answers
// nothing and never throws: the caller learns neither whether the change exists nor whether an email went out.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { GUARDED_CHANGE_ID_RE } from '@hana-id/console-core';
import { outbound } from './email/sender.ts';
import type { Env } from './env.ts';
import { errorName, log } from './log.ts';
import { Budget, RUN_BUDGET } from './mail.ts';
import { runOwnerNoticeNow } from './notices.ts';

/**
 * Service-binding calls one call may make: it runs inside the console's own request, and one request has at most 32
 * Worker invocations in all, the sign-in's before it included. A larger add is finished by the cron.
 */
export const NOW_RPC_BUDGET = 20;

export async function sendNoticeNow(env: Env, input: unknown): Promise<void> {
  const changeId = input !== null && typeof input === 'object' ? (input as { changeId?: unknown }).changeId : undefined;
  if (typeof changeId !== 'string' || !GUARDED_CHANGE_ID_RE.test(changeId)) return;
  try {
    const r = await runOwnerNoticeNow(env, outbound.email(env), new Budget(RUN_BUDGET, NOW_RPC_BUDGET), changeId);
    log({ event: 'notice', step: 'change_pending_now', target: changeId, outcome: 'ok', count: r.acked, failed: r.failed });
  } catch (err) {
    log({ event: 'notice', step: 'change_pending_now', target: changeId, outcome: 'error', error: errorName(err) }, 'warn');
  }
}

export class NoticesNow extends WorkerEntrypoint<Env> {
  async sendNow(input: unknown): Promise<void> {
    await sendNoticeNow(this.env, input);
  }
}
