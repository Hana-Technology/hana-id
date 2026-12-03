// The staff directory's daily alert mail (D951, after the security review): the email the staff member's own
// `staff-dir:` limiter object sends the security alias from its alarm once their reads of the user directory pass
// DIRECTORY_DAILY_ALERT_AFTER in a UTC day. Sent by the issuer itself, so the alert depends on no later read and no
// other Worker: claimed in the object's storage the moment the day passes the number, then tried from the alarm until
// the provider accepts it (rate-limiter.ts `directoryAlerts`, limits.ts DIRECTORY_ALERT_DELIVERY).
//
// The mail names the staff member (Journear's own address, an Access identity), the day and the count; never a user's
// address, a sub, a search term or a row. `kind: 'alert'`, so SendGrid sends it whatever its suppression lists say
// (D401), as the issuer's other alerts.
import { BRAND } from '@hana-id/brand';
import type { Env } from './env.ts';
import { OutboxSender } from './outbox.ts';
import type { EmailSender, MailMessage } from './sender.ts';
import { SendGridSender } from './sendgrid.ts';

/** What the mail says: who, which UTC day (`YYYY-MM-DD`), how many so far, and the numbers in force. */
export interface DirectoryAlertFacts {
  staff: string;
  day: string;
  count: number;
  alertAfter: number;
  limit: number;
  /** The look-ups allowed in the same window (D951's call limit). */
  calls: number;
  windowMinutes: number;
  /** When it is sent (ms). */
  at: number;
}

/** The sender the env names (deps.ts `senderFor`'s choice, without the request deps): SendGrid, or the local outbox. */
export function directoryAlertSender(env: Env): EmailSender {
  if (env.EMAIL_SENDER === 'outbox') return new OutboxSender(env.OUTBOX);
  return new SendGridSender(env.SENDGRID_API_KEY, env.MAIL_FROM);
}

/** The wait after the `attempts`-th failed try: `first`, doubling, at most `max`. */
export function directoryAlertBackoffMs(attempts: number, first: number, max: number): number {
  return Math.min(max, first * 2 ** Math.max(0, Math.min(attempts - 1, 30)));
}

/** Thousands grouped with a space, as the consoles write them (2 000). */
const grouped = (v: number): string => String(Math.trunc(v)).replace(/\B(?=(\d{3})+(?!\d))/gu, ' ');
/** One line, at most `max` characters: nothing in it can start a header or a new paragraph. */
const oneLine = (s: string, max: number): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim().slice(0, max);
const esc = (s: string): string => s.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

/** The alert mail to `to` (the security alias), as text and a plain HTML part of the same words. */
export function directoryAlertMail(f: DirectoryAlertFacts, envName: string, to: string): MailMessage {
  const staff = oneLine(f.staff, 120);
  const env = oneLine(envName, 64);
  const subject = `[${BRAND.product} ${env}] ${staff} has read over ${grouped(f.alertAfter)} user records today`;
  const warn = `${staff} has read ${grouped(f.count)} user records today (${f.day}, UTC) in the admin console: more than ${grouped(f.alertAfter)}, the number that sends this email. Their reads were not stopped. This email is a heads-up, not a block.`;
  const rows: [string, string][] = [
    ['Staff member', staff],
    ['Records read today', `${grouped(f.count)} so far (when this email was sent)`],
    ['This email is sent after', `${grouped(f.alertAfter)} records in one UTC day, once a day per staff member`],
    ['Still allowed', `up to ${grouped(f.limit)} records and ${grouped(f.calls)} look-ups every ${f.windowMinutes} minutes`],
    ['Environment', env],
    ['Sent at', new Date(f.at).toISOString().replace(/\.\d{3}Z$/u, 'Z')],
  ];
  const what = 'What to do: ask them, not by email, whether this was their own support work. Reading this many records in a day is unusual.';
  // After PR 183's review: removing someone from the Access policy doesn't end a sign-in they already have, so the mail
  // points at the runbook's steps that do (docs/operations.md), by name.
  const stolen = `If it wasn’t them, or you can’t reach them soon, stop their access now: follow “Stopping a staff member’s access at once” in docs/operations.md. Removing them from the Access policy alone doesn’t end a sign-in they already have. Until their access is stopped, they can keep reading, up to ${grouped(f.limit)} records and ${grouped(f.calls)} look-ups every ${f.windowMinutes} minutes.`;
  const width = Math.max(...rows.map(([k]) => k.length)) + 1;
  const text = [`WARNING: ${warn}`, '', ...rows.map(([k, v]) => `${`${k}:`.padEnd(width + 1)}${v}`), '', what, '', stolen].join('\n');
  const html = [
    `<p><strong>Warning:</strong> ${esc(warn)}</p>`,
    `<table>${rows.map(([k, v]) => `<tr><th align="left">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`,
    `<p>${esc(what)}</p>`,
    `<p>${esc(stolen)}</p>`,
  ].join('');
  return { to, subject, text, html, kind: 'alert' };
}
