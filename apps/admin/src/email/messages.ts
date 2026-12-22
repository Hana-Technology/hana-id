// What every email says (docs/batch-c-spec.md "Email", "Notice and cancel", "Invites and owner grants", "On-chain
// owner actions"). Builders only: who gets each message and when it is sent is notices.ts, feed.ts and watcher.ts.
// The link tokens are passed in as finished URLs; nothing here sees a key.
import { type ActorKind, type AppChange, type AuditRow, type InviteView, type LabelDiffLine, type LabelNotice, type MemberNotice, type SecurityEvent, actionLabel, detailFields, entryDetail, entryLabel, securityEventLabel } from '@hana-id/console-core';
import type { ChangeNotice } from '../env.ts';
import { log } from '../log.ts';
import { durationWords } from '@hana-id/console-core/duration-words';
import { type Block, type Design, type LogRow, type Rendered, cut, duration, oneLine, readableTime, render, rowTime } from './render.ts';

export interface MailContext {
  env: string;
  consoleOrigin: string;
  /** A non-production env's label (`[SANDBOX]`, D419), first in every subject; absent or empty on production. */
  label?: string;
  /** The env's files origin: the designed mails' logo is served there (D685); absent, the text wordmark. */
  filesOrigin?: string;
}

/**
 * The designed layout for a security notice partners receive (D700, asked for by the user; amends D674): a fixed
 * heading and preview line, never an app's, organisation's or person's name (D687's rule), and the env's hosted logo.
 */
const notice = (c: MailContext, heading: string, preheader: string): Design => ({ heading, preheader, ...(c.filesOrigin ? { filesOrigin: c.filesOrigin } : {}) });

/**
 * Who proposed a guarded change, in the notice's "Proposed by" row (the proposer's id kept after it for support). A
 * platform proposal names the organisation's platform key (D916; docs/partner-platform-spec.md A6): the one message
 * goes to the org's security contacts and to Journear's security alias, so it says "the organisation's", right for
 * both. Exhaustive, so a new proposer kind can't reach an email unnamed.
 */
const PROPOSED_BY: Readonly<Record<ChangeNotice['change']['proposedByKind'], string>> = {
  hana: 'Journear staff',
  member: 'a console member',
  system: 'the system',
  platform: "the organisation's platform key",
};

/**
 * Who made an applied change, in a notice's "Changed by" row and the digests' "By" (D704; their text part keeps the
 * code), the id kept after it.
 */
const CHANGED_BY: Readonly<Record<ActorKind, string>> = {
  hana: 'Journear staff',
  member: 'a console member',
  system: 'the system',
  link: 'an emailed link',
  platform: "the organisation's platform key",
};

/** An actor in words; a kind this build doesn't know reads as itself (a row written by a newer API). */
const byWords = (kind: string, id: string): string => `${Object.hasOwn(CHANGED_BY, kind) ? CHANGED_BY[kind as ActorKind] : kind} (${id})`;

const KIND_LABEL: Record<string, string> = { origin_add: 'a new allowed origin', policy_set: 'an auto-approve policy', raw_sign_on: 'raw signing (with approval)' };
/** Each guarded change kind in plain words (D699): the notice's subject and its "Change" row (the id kept after it for support). */
const KIND_SUBJECT: Record<string, string> = { origin_add: 'New allowed origin proposed', policy_set: 'Auto-approve policy proposed', raw_sign_on: 'Raw signing proposed' };
/**
 * D934: the row a frame-only web address adds to every email that lists it (the change notice here, the platform's and
 * the four-eyes request emails and the confirmation's notice in platform-messages.ts). Only then: any other email is
 * byte for byte the one before.
 */
export const FRAME_ONLY_ROW: readonly [string, string] = Object.freeze([
  'Where it works',
  'Only inside the app’s other web addresses (for example a widget in an iframe). Opened on its own, the wallet won’t load there.',
] as const);

const KIND_ACTION: Record<string, string> = { origin_add: 'Add an allowed origin', policy_set: 'Set an auto-approve policy', raw_sign_on: 'Turn on raw signing (with approval)' };

/** Every path in a policy where `addressArgs` is `'any'` (any address may be passed: the notice calls each out). */
export function anyAddressPaths(v: unknown, path = 'policy'): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => anyAddressPaths(x, `${path}[${i}]`));
  if (!v || typeof v !== 'object') return [];
  const out: string[] = [];
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === 'addressArgs' && (x === 'any' || (Array.isArray(x) && x.includes('any')) || (x && typeof x === 'object' && Object.values(x).includes('any')))) out.push(`${path}.${k}`);
    else out.push(...anyAddressPaths(x, `${path}.${k}`));
  }
  return out;
}

/** `change_pending` (blocking): the change as the API stored it, the delay, and the cancel link. */
export function changePending(c: MailContext, n: ChangeNotice, o: { cancelUrl: string; delayMs: number }): Rendered {
  const ch = n.change;
  const what = KIND_LABEL[ch.kind] ?? ch.kind;
  const rows: [string, string][] = [
    ['App', `${n.app.name} (${n.app.id})`],
    ['Organisation', n.app.orgId],
    ['Scope', `${n.app.scopeId} (${n.app.environment})`],
    ['Change', `${KIND_ACTION[ch.kind] ?? ch.kind} (${ch.id})`],
  ];
  const blocks: Block[] = [{ kind: 'p', text: `Someone proposed ${what} for ${oneLine(n.app.name, 80)}. It is not in force yet.` }];
  if (ch.kind === 'origin_add' && ch.origin) {
    rows.push(['Origin', ch.origin]);
    if (ch.display && ch.display !== ch.origin) rows.push(['Shown as', ch.display]);
    if (ch.frameOnly === true) rows.push([...FRAME_ONLY_ROW]);
  }
  if (ch.kind === 'policy_set' && ch.policyId) rows.push(['Policy id', ch.policyId]);
  rows.push(['Proposed by', `${Object.hasOwn(PROPOSED_BY, ch.proposedByKind) ? PROPOSED_BY[ch.proposedByKind] : ch.proposedByKind} (${ch.proposedBy})`]);
  rows.push(['Proposed at', readableTime(ch.proposedAt)]);
  if (ch.requestCountry) rows.push(['Request country', ch.requestCountry]);
  blocks.push({ kind: 'kv', rows });
  if (ch.idn) blocks.push({ kind: 'warn', text: `This origin is an internationalised domain name. Its ASCII form is ${ch.origin ?? ''}; check that it is the domain you expect and not a lookalike.` });
  if (ch.kind === 'policy_set' && n.policy !== undefined) {
    const p = n.policy as { label?: unknown; maxConsentMs?: unknown; limits?: unknown };
    const prow: [string, string][] = [];
    if (typeof p.label === 'string') prow.push(['Label', p.label]);
    if (typeof p.maxConsentMs === 'number') prow.push(['Consent lasts up to', duration(p.maxConsentMs)]);
    if (p.limits && typeof p.limits === 'object') prow.push(['Limits', JSON.stringify(p.limits)]);
    if (prow.length) blocks.push({ kind: 'kv', rows: prow });
    const any = anyAddressPaths(n.policy);
    if (any.length) blocks.push({ kind: 'warn', text: `The policy lets any address be passed at: ${any.join(', ')}.` });
    blocks.push({ kind: 'p', text: 'The full policy (contracts, functions and limits):' }, { kind: 'pre', text: cut(JSON.stringify(n.policy, null, 2), 20_000) });
  }
  if (ch.kind === 'raw_sign_on') blocks.push({ kind: 'warn', text: 'Raw signing lets the app ask users to sign arbitrary bytes (each with the user’s approval).' });
  blocks.push(
    // A platform proposal never has a waiver (D929); notices.ts sends it as platformOriginsProposed with its real wait
    // (D930), and a staff proposal under four eyes as secondPersonOriginsProposed (D931), so this line is only ever a
    // member's, other staff's or the system's, and says nothing of a waiver otherwise.
    ch.proposedByKind === 'platform'
      ? { kind: 'p', text: 'It waits at least 24 hours after this notice. No waiver applies to it.' }
      : { kind: 'p', text: `It takes effect about ${duration(o.delayMs)} after this notice. It may take effect at once if it qualifies for a waiver: a loopback origin on a test app, or a scope that no user has used yet.` },
    { kind: 'p', text: 'If you did not expect this change, cancel it now. The page asks you to confirm; opening the link alone changes nothing.' },
    { kind: 'link', label: 'Cancel this change', url: o.cancelUrl },
    { kind: 'p', text: 'An owner can also cancel it in the console, and Journear security can cancel it from the admin console.' },
  );
  const title = KIND_SUBJECT[ch.kind] ?? 'Change proposed';
  return render(c.env, `${title} for ${oneLine(n.app.name, 60)}`, blocks, c.consoleOrigin, c.label, notice(c, title, 'A change to one of your apps is waiting. It is not in force yet, and you can cancel it.'));
}

const orgLabel = (invite: InviteView, orgName: string | undefined): string => (invite.newOrgName ? `${invite.newOrgName} (new organisation)` : orgName ? `${orgName} (${invite.orgId})` : (invite.orgId ?? 'an organisation'));

const byLabel = (kind: string, id: string): string => (kind === 'hana' ? `Journear staff (${id})` : `an owner (${id})`);

/** `member_invite`, to the invitee: the link (its token in the fragment, so it never reaches a server log). */
export function inviteLink(c: MailContext, invite: InviteView, o: { orgName?: string; inviteUrl: string }): Rendered {
  const subject = `You're invited to ${oneLine(invite.newOrgName ?? o.orgName ?? 'an organisation', 60)} on Journear Passport`;
  const org = orgLabel(invite, o.orgName);
  // Who invited, by role only (D672): the invitee learns no staff address or member id.
  const by = invite.createdByKind === 'hana' ? 'Journear staff' : 'an owner of the organisation';
  // What accepting does (docs/integration.md "Members"): an owner invited to an existing organisation is a viewer
  // until its owner grant matures; a new organisation's first owner is its owner at once.
  const does = invite.newOrgName
    ? 'Accepting creates the organisation in the console, with you as its first owner. Owners change apps, keys and members.'
    : invite.role === 'owner'
      ? 'Accepting adds you to the organisation. Owners change apps, keys and members; if it already has an owner, you are a viewer (who sees everything and changes nothing) until a waiting period ends, and its owners are told and can cancel it.'
      : 'Accepting adds you to the organisation as a viewer: viewers see its apps and settings and change nothing.';
  return render(
    c.env,
    subject,
    [
      { kind: 'p', text: `You have been invited to join ${org} in the Journear Passport partner console as ${invite.role === 'owner' ? 'an owner' : 'a viewer'}, by ${by}.` },
      { kind: 'p', text: does },
      { kind: 'p', text: `Sign in with the Google account of this address. The invitation expires on ${readableTime(invite.expiresAt)}.` },
      { kind: 'link', label: 'Accept the invitation', url: o.inviteUrl },
      { kind: 'p', text: 'The link works once, for this address only. If you were not expecting this, ignore this email.' },
    ],
    c.consoleOrigin,
    c.label,
    { heading: subject, ...(c.filesOrigin ? { filesOrigin: c.filesOrigin } : {}), preheader: `Join ${oneLine(invite.newOrgName ?? o.orgName ?? 'an organisation', 60)} in the Journear Passport partner console. The invitation expires on ${readableTime(invite.expiresAt)}.` },
  );
}

/** `member_invite`, the notice to every owner, the security contacts and the alias. */
export function inviteNotice(c: MailContext, invite: InviteView, o: { orgName?: string }): Rendered {
  return render(
    c.env,
    `New ${invite.role} invited to ${oneLine(invite.newOrgName ?? o.orgName ?? invite.orgId ?? 'an organisation', 60)}`,
    [
      { kind: 'p', text: `A ${invite.role} was invited to ${orgLabel(invite, o.orgName)} in the Journear Passport partner console.` },
      {
        kind: 'kv',
        rows: [
          ['Invited', invite.email],
          ['Role', invite.role],
          ['Invited by', byLabel(invite.createdByKind, invite.createdBy)],
          ['Invited at', readableTime(invite.createdAt)],
          ['Expires', readableTime(invite.expiresAt)],
          ['Invite', invite.id],
        ],
      },
      { kind: 'p', text: 'If this is unexpected, an owner can revoke the invite in the console (Members), or ask Journear security to revoke it.' },
    ],
    c.consoleOrigin,
    c.label,
    notice(c, `A new ${invite.role === 'owner' ? 'owner' : 'viewer'} was invited`, 'Someone was invited to your organisation in the Journear Passport partner console.'),
  );
}

/** `owner_grant`: to every owner, the contacts and the alias, with the cancel link. */
export function ownerGrantNotice(c: MailContext, n: MemberNotice, o: { orgName?: string; cancelUrl: string; delayMs: number }): Rendered {
  const g = n.grant!;
  const who = n.invite?.email ?? n.member?.email ?? g.userId ?? 'a member';
  const when = n.invite ? `${duration(o.delayMs)} after they accept the invitation` : `${duration(o.delayMs)} after this notice`;
  return render(
    c.env,
    `Owner rights requested in ${oneLine(o.orgName ?? g.orgId, 60)}`,
    [
      { kind: 'p', text: `${who} is to become an owner of ${o.orgName ? `${o.orgName} (${g.orgId})` : g.orgId}. Until then they are a viewer.` },
      {
        kind: 'kv',
        rows: [
          ['Becomes owner', when],
          ['Granted by', byLabel(g.grantedByKind, g.grantedBy)],
          ['Requested at', readableTime(g.createdAt)],
          ['Grant', g.id],
        ],
      },
      { kind: 'p', text: 'If this is unexpected, cancel it. The page asks you to confirm; opening the link alone changes nothing. Cancelling leaves the person a viewer.' },
      { kind: 'link', label: 'Cancel the owner grant', url: o.cancelUrl },
      { kind: 'p', text: 'Any owner can also cancel it in the console, and Journear security from the admin console.' },
    ],
    c.consoleOrigin,
    c.label,
    notice(c, 'Owner rights requested', 'Someone is to become an owner of your organisation. You can cancel it.'),
  );
}

/**
 * The notice that an app's login methods changed (D444 as amended): already in force, so it says what changed, on which
 * app, and how to undo it. To the alias and the org's security contacts, from the feed's walk of `app_changes`.
 */
export function loginMethodsChanged(c: MailContext, r: AppChange, o: { appName?: string; sharesWallet?: boolean; undoUrl: string }): Rendered {
  const on = String(r.detail.loginMethods).split(',').includes('email');
  // Email alone: what changed is Google, and email can't be turned off again.
  const emailOnly = r.detail.loginMethods === 'email';
  const what = emailOnly ? 'Google sign-in turned off' : `Email login turned ${on ? 'on' : 'off'}`;
  const app = o.appName ? `${oneLine(o.appName, 80)} (${r.appId ?? ''})` : (r.appId ?? 'an app');
  return render(
    c.env,
    `${what} for ${o.appName ? oneLine(o.appName, 60) : (r.appId ?? 'an app')}`,
    [
      { kind: 'p', text: `${emailOnly ? 'Google sign-in was turned off' : `Email login was turned ${on ? 'on' : 'off'}`} for ${app}. This is already in force: this setting has no waiting period.` },
      {
        kind: 'kv',
        rows: [
          ['App', app],
          ['Organisation', r.orgId],
          ...(r.scopeId ? ([['Scope', r.scopeId]] as [string, string][]) : []),
          ['Login methods now', String(r.detail.loginMethods)],
          ['Changed by', byWords(r.actorKind, r.actorId)],
          ['Changed at', readableTime(r.at)],
        ],
      },
      ...(emailOnly
        ? ([{ kind: 'p', text: 'Users sign in with email only. If you did not expect this, contact Journear.' }] as Block[])
        : on
        ? ([
            { kind: 'p', text: 'Users of this app can sign in with email once the scope’s email client is on chain. If the scope already has that client, they can do so now.' },
            // Apps that share a wallet change together, so the owner can't turn email off for this one.
            o.sharesWallet
              ? { kind: 'p', text: 'Several of your apps share this wallet: to stop email sign-in, suspend the app or ask Journear.' }
              : { kind: 'p', text: 'If you did not expect this, turn it off now: any owner can do so on the app’s Email login page in the console. It takes effect at once and needs no fresh sign-in. Journear security can also turn it off.' },
          ] as Block[])
        : ([{ kind: 'p', text: 'New sign-ins with email for this app stop at once. If you did not expect this, an owner can turn it on again on the app’s Email login page in the console, or ask Journear security.' }] as Block[])),
      { kind: 'link', label: 'Open the app’s Email login page', url: o.undoUrl },
    ],
    c.consoleOrigin,
    c.label,
    notice(c, what, 'An app’s sign-in methods changed. This is already in force.'),
  );
}

// ---- request labels (D894; staff call them partner labels) ----

/** A wait in words for a partner (console-core, shared with the partner console's Request labels tab, D899). */
export { durationWords };

/** Names as a sentence lists them: "A", "A and B", "A, B and C". */
export const nameList = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** A label diff line in words (the partner's text as it is, one line each). */
const diffWords = (d: LabelDiffLine): string =>
  d.change === 'added' ? `Added: ${oneLine(d.after ?? '', 300)}` : d.change === 'removed' ? `Removed: ${oneLine(d.before ?? '', 300)}` : `Changed: ${oneLine(d.before ?? '', 300)} → ${oneLine(d.after ?? '', 300)}`;

/**
 * `label_pending` (blocking, D894): a proposed set of request labels, what users would see (the preview's example
 * values), what changes against what users see now, the wait, and the cancel link. Every partner text (app names, the
 * lines, the rows' labels and values) is one line, unlinked (a list item or a paragraph, never a table key).
 */
export function labelsProposed(c: MailContext, n: LabelNotice, o: { cancelUrl: string; delayMs: number; orgName?: string | undefined }): Rendered {
  const ch = n.change;
  const names = ch.apps.map((a) => oneLine(a.name ?? a.id, 80));
  const first = names[0] ?? (n.preview ? oneLine(n.preview.appName, 80) : 'your app');
  const wait = durationWords(o.delayMs);
  // With staff review on for the org (or everyone), they go live only once Journear allows them (D894 after review).
  const when = ch.reviewRequired
    ? `Journear reviews them first: they go live only after Journear allows them, at the earliest ${wait} after this email, unless someone cancels them. If Journear hasn’t allowed them within 7 days of that time, they lapse and nothing changes.`
    : `Unless someone cancels them, they go live ${wait} after this email. Journear may block them if they would mislead users.`;
  const blocks: Block[] = [
    {
      kind: 'p',
      text: `Someone with owner rights in your organisation proposed request labels for ${names.length ? nameList(names) : first}: the words the approval window will show your users for your app’s requests, in your app’s name. ${when}`,
    },
    {
      kind: 'kv',
      rows: [
        ['Apps', ch.apps.map((a) => (a.name ? `${a.name} (${a.id})` : a.id)).join(', ')],
        ['Organisation', o.orgName ? `${oneLine(o.orgName, 80)} (${ch.orgId})` : ch.orgId],
        ['Scope', `${ch.scopeId} (${ch.environment})`],
        ...(n.preview?.context ? ([['Describes', n.preview.context]] as [string, string][]) : []),
        ['Change', `Set request labels (${ch.id})`],
        ['Proposed at', readableTime(ch.proposedAt)],
      ],
    },
  ];
  if (n.preview && n.preview.formats.length) {
    blocks.push({ kind: 'p', text: 'What users would see (example values):' });
    for (const f of n.preview.formats) {
      blocks.push({ kind: 'p', text: oneLine(f.line, 300) });
      if (f.fields.length) blocks.push({ kind: 'list', items: f.fields.map((x) => `${oneLine(x.label, 120)}: ${oneLine(x.value, 200)}`) });
    }
    // Every listed account's name and account whole: the lines show one example account only.
    const accounts = Array.isArray(n.preview.accounts) ? n.preview.accounts : [];
    if (accounts.length) blocks.push({ kind: 'p', text: 'The accounts and the names users can be shown for them:' }, { kind: 'list', items: accounts.map((a) => oneLine(a, 200)) });
  } else blocks.push({ kind: 'p', text: 'What users would see can’t be shown in this email. An owner can read the labels in the console.' });
  const changed = n.diff.filter((d) => d.change !== 'same');
  blocks.push({ kind: 'p', text: 'What changes:' }, changed.length ? { kind: 'list', items: changed.map(diffWords) } : { kind: 'p', text: 'Nothing users see changes: every line stays as it is now.' });
  blocks.push(
    { kind: 'link', label: 'Cancel this change', url: o.cancelUrl },
    { kind: 'p', text: 'If you did not expect this change, cancel it. The page asks you to confirm; opening the link alone changes nothing. An owner can also cancel it in the console.' },
  );
  return render(c.env, `Request labels proposed for ${oneLine(first, 60)}`, blocks, c.consoleOrigin, c.label, notice(c, 'Request labels proposed', 'New words for your app’s requests are waiting. They are not live yet, and you can cancel them.'));
}

/**
 * Journear blocked a change to request labels (D894): from the feed's walk of `app_changes` (`labels.blocked`), to the
 * alias and the org's security contacts. `apps`: the change's app names (AdminRpc.labelDetail), or null when they
 * couldn't be read (then "your app"). Says what is true now: never seen; or seen until now and now neither these nor
 * the earlier labels show (a live block ends the older versions too); or already switched off by Journear. Then the
 * staff note, and how to ask or try again.
 */
export function labelsBlocked(c: MailContext, r: AppChange, o: { apps: string[] | null; delayMs: number }): Rendered {
  const id = typeof r.detail.changeId === 'string' ? oneLine(r.detail.changeId, 80) : 'a change';
  const wasLive = r.detail.wasLive === true;
  const offBy = typeof r.detail.offBy === 'string' ? r.detail.offBy : null;
  const note = typeof r.detail.note === 'string' ? oneLine(r.detail.note, 300) : '';
  const names = o.apps && o.apps.length ? o.apps.map((n) => oneLine(n, 80)) : null;
  const at = rowTime(r.at);
  const now = !wasLive
    ? 'Your users will never see it.'
    : offBy
      ? 'Your users weren’t seeing it: Journear had already switched these labels off. When they are switched back on, neither these nor your earlier labels will show.'
      : 'Your users see the plain approval window for these requests from now, without your earlier labels either.';
  const blocks: Block[] = [
    { kind: 'p', text: `Journear blocked a change to the request labels of ${names ? nameList(names) : 'your app'} (${id}): the words the approval window shows your users for your app’s requests. ${now}` },
    ...(note ? ([{ kind: 'p', text: `Journear’s note: “${note}”` }] as Block[]) : []),
    { kind: 'p', text: `To ask why, reply to this email or write to your Journear contact. To try again, change the labels in the console; the new change waits ${durationWords(o.delayMs)} again.` },
    {
      kind: 'kv',
      rows: [
        ['Organisation', r.orgId],
        ...(r.scopeId ? ([['Scope', r.scopeId]] as [string, string][]) : []),
        ['Change', id],
        ['Blocked at', at.valid ? readableTime(r.at) : at.text],
      ],
    },
  ];
  return render(c.env, `Journear blocked a change to request labels for ${names ? oneLine(names[0]!, 60) : 'your app'}`, blocks, c.consoleOrigin, c.label, notice(c, 'Journear blocked a change to request labels', 'A change to your app’s request labels was blocked by Journear.'));
}

/**
 * A change held for Journear's review lapsed (D894 after review): from the feed's walk (`change.cancelled`, kind
 * `label_set`, reason `not_reviewed`), to the alias and the org's contacts, so the partner learns it never went live.
 */
export function labelsLapsed(c: MailContext, r: AppChange, o: { apps: string[] | null }): Rendered {
  const id = typeof r.detail.changeId === 'string' ? oneLine(r.detail.changeId, 80) : 'a change';
  const names = o.apps && o.apps.length ? o.apps.map((n) => oneLine(n, 80)) : null;
  const at = rowTime(r.at);
  const blocks: Block[] = [
    { kind: 'p', text: `A change to the request labels of ${names ? nameList(names) : 'your app'} (${id}), the words the approval window shows your users for your app’s requests, lapsed: Journear didn’t allow it within 7 days of its time, so your users never see it. Nothing else changed.` },
    { kind: 'p', text: 'To try again, change the labels in the console. To ask why it wasn’t allowed, reply to this email or write to your Journear contact.' },
    { kind: 'kv', rows: [['Organisation', r.orgId], ...(r.scopeId ? ([['Scope', r.scopeId]] as [string, string][]) : []), ['Change', id], ['Lapsed at', at.valid ? readableTime(r.at) : at.text]] },
  ];
  return render(c.env, `A change to request labels lapsed for ${names ? oneLine(names[0]!, 60) : 'your app'}`, blocks, c.consoleOrigin, c.label, notice(c, 'A change to request labels lapsed', 'A change to your app’s request labels waited for Journear’s review and lapsed.'));
}

// ---- the feed (best effort, after the fact) ----

/** A row's details for the text part: its JSON, at most 400 characters; one that can't be read says so (never a throw). */
const detailText = (d: Record<string, unknown>): string => {
  let s: string | undefined;
  try {
    s = JSON.stringify(d);
  } catch {
    return '(details unreadable)';
  }
  return s === undefined || s === '{}' ? '' : cut(s, 400);
};


/** A row's time in both forms: `text` for the text part (the exact ISO time), `words` for the HTML part. */
interface RowTime {
  text: string;
  words: string;
}

/**
 * Each row's time (D704). The text part keeps the exact ISO time (D697: a digest is a log, its times copied into tickets
 * and compared with logs); the HTML part reads it as the notices do ("11 November 2026, 05:01 UTC", seconds dropped),
 * chosen by the user 2026-11-11. One that isn't a valid time is shown raw and flagged in both parts, and logged at error
 * level (the source, the org and a count; never the value), so it can't hold back the rest of the digest or its
 * source's cursor.
 */
function rowTimes(source: string, orgId: string | null, ms: unknown[]): RowTime[] {
  const out = ms.map((m) => {
    const t = rowTime(m);
    return { valid: t.valid, text: t.text, words: t.valid ? readableTime(m as number) : t.text };
  });
  const bad = out.filter((t) => !t.valid).length;
  if (bad) log({ event: 'digest_bad_time', step: source, ...(orgId ? { orgId } : {}), count: bad }, 'error');
  return out.map(({ text, words }) => ({ text, words }));
}

/** A time inside a row's details, in words; one that isn't a valid time as its raw value (never a throw). */
const detailTime = (ms: number): string => {
  const t = rowTime(ms);
  return t.valid ? readableTime(ms) : String(ms);
};

/**
 * A row's details for the HTML part (D704), as the console's Audit page reads them (D703 as amended by D704,
 * `@hana-id/console-core` `detailFields`: times as dates, null as "none", yes and no, lists and objects as plain text, a
 * string holding a separator quoted, keys in words), at most 400 characters, a cut one ending "…". Should the words
 * fail, the text part's JSON stands in, so a row can never stop its digest.
 */
const detailWords = (d: Record<string, unknown>): string => {
  try {
    return oneLine(detailFields(d, detailTime).join(' · '), 400);
  } catch {
    return detailText(d);
  }
};

/** An audit row's outcome in words; an unknown one as itself. */
const outcomeWords = (o: string): string => (o === 'ok' ? 'succeeded' : o === 'failed' ? 'failed' : o);

/**
 * The designed layout for a feed digest (D704, asked for by the user; amends D700): a fixed heading and preview line,
 * never an organisation's or app's name, the hosted logo; no button (the digests link nowhere).
 */
const digestDesign = (c: MailContext, heading: string, preheader: string): Design => notice(c, heading, preheader);

/** Where a digest's app changes and console rows can also be read (for rows its HTML part leaves out, D704). */
const AUDIT_PAGE = "the console's Audit page";

// How each digest row reads (D704, the plain words chosen by the user 2026-11-11): the text part's one line keeps the
// codes, the ISO time and the JSON (support matches on them); the HTML part has the action in words (the same titles
// as the console's Audit page, `@hana-id/console-core` audit-words.ts) with its code under it, the time in words, and
// the details in words.
const isPasskeyStop = (kind: string): boolean => kind === 'passkey.stop_set' || kind === 'passkey.stop_cleared';
const changeRow = (r: AppChange, time: RowTime): LogRow => ({
  line: `${time.text} ${r.kind}${r.appId ? ` on ${r.appId}` : ''} by ${r.actorKind} ${r.actorId}${detailText(r.detail) ? ` ${detailText(r.detail)}` : ''}`,
  // D1005: only a staff passkey stop reads as its whole sentence here (`entryLabel`), its reason then left out of
  // the details; every other kind keeps the title it had (`actionLabel`).
  title: isPasskeyStop(r.kind) ? entryLabel(r.kind, r.detail) : actionLabel(r.kind),
  code: r.kind,
  fields: [['When', time.words], ['By', byWords(r.actorKind, r.actorId)], ...(r.appId ? ([['App', r.appId]] as [string, string][]) : [])],
  ...(detailWords(isPasskeyStop(r.kind) ? entryDetail(r.kind, r.detail) : r.detail) ? { detail: detailWords(isPasskeyStop(r.kind) ? entryDetail(r.kind, r.detail) : r.detail) } : {}),
});

const auditLogRow = (r: AuditRow, time: RowTime): LogRow => ({
  line: `${time.text} ${r.action}${r.target ? ` ${r.target}` : ''} by ${r.actorKind} ${r.actorId} (${r.outcome})${detailText(r.details) ? ` ${detailText(r.details)}` : ''}`,
  title: actionLabel(r.action),
  code: r.action,
  fields: [['When', time.words], ['By', byWords(r.actorKind, r.actorId)], ...(r.target ? ([['About', r.target]] as [string, string][]) : []), ['Outcome', outcomeWords(r.outcome)]],
  ...(detailWords(r.details) ? { detail: detailWords(r.details) } : {}),
});

const eventRow = (e: SecurityEvent, time: RowTime): LogRow => ({
  line: `${time.text} ${e.kind} (${e.id})${e.appId ? ` app ${e.appId}` : ''}${e.scopeId ? ` scope ${e.scopeId}` : ''} ${detailText(e.detail)}`,
  title: securityEventLabel(e.kind),
  code: `${e.kind} · ${e.id}`,
  fields: [['When', time.words], ...(e.appId ? ([['App', e.appId]] as [string, string][]) : []), ...(e.scopeId ? ([['Scope', e.scopeId]] as [string, string][]) : [])],
  ...(detailWords(e.detail) ? { detail: detailWords(e.detail) } : {}),
});

/** One digest per org and source: the rows, oldest first. */
export function changesDigest(c: MailContext, orgId: string, rows: AppChange[]): Rendered {
  const times = rowTimes('app_changes', orgId, rows.map((r) => r.at));
  return render(
    c.env,
    `${rows.length} app change${rows.length === 1 ? '' : 's'} in ${orgId}`,
    [
      { kind: 'p', text: `${rows.length === 1 ? '1 change was' : `${rows.length} changes were`} made to the apps of ${orgId}. ${rows.length === 1 ? 'It is' : 'They are'} already in force or done; nothing here needs an answer unless you didn't expect it.` },
      { kind: 'rows', items: rows.map((r, i) => changeRow(r, times[i]!)), elsewhere: AUDIT_PAGE },
      { kind: 'p', text: 'If one is unexpected, an owner can undo it in the console, or ask Journear security.' },
    ],
    c.consoleOrigin,
    c.label,
    digestDesign(c, rows.length === 1 ? 'A change to your apps' : 'Changes to your apps', 'Changes made to your apps in the Journear Passport partner console. They are already in force or done.'),
  );
}

export function auditDigest(c: MailContext, orgId: string | null, rows: AuditRow[]): Rendered {
  const times = rowTimes('audit_log', orgId, rows.map((r) => r.at));
  return render(
    c.env,
    `${rows.length} console event${rows.length === 1 ? '' : 's'}${orgId ? ` in ${orgId}` : ''}`,
    [
      { kind: 'p', text: `${rows.length} console event${rows.length === 1 ? '' : 's'}: members, invites and organisation settings changed${orgId ? ` in ${orgId}` : ''}:` },
      { kind: 'rows', items: rows.map((r, i) => auditLogRow(r, times[i]!)), elsewhere: AUDIT_PAGE },
    ],
    c.consoleOrigin,
    c.label,
    digestDesign(c, 'Console activity', 'Members, invites and organisation settings changed in the Journear Passport partner console.'),
  );
}

export function securityDigest(c: MailContext, orgId: string | null, events: SecurityEvent[]): Rendered {
  const times = rowTimes('security_events', orgId, events.map((e) => e.detectedAt));
  return render(
    c.env,
    `Security event${events.length === 1 ? '' : 's'}: ${[...new Set(events.map((e) => e.kind))].join(', ')}${orgId ? ` in ${orgId}` : ''}`,
    [
      { kind: 'p', text: `The API recorded ${events.length === 1 ? 'this security event' : `these ${events.length} security events`}:` },
      // Security events aren't on the console's Audit page: Journear security has them.
      { kind: 'rows', items: events.map((e, i) => eventRow(e, times[i]!)), elsewhere: 'ask Journear security (reply to this email)' },
      // To the org's contacts and the alias (the alias alone without an org): words for both, no internal path (D704).
      { kind: 'p', text: 'Journear security receives every security event too and has a recovery playbook for each kind. To ask about one, reply to this email or write to your Journear contact.' },
    ],
    c.consoleOrigin,
    c.label,
    digestDesign(c, events.length === 1 ? 'A security event was recorded' : 'Security events were recorded', 'The Journear Passport API recorded security events.'),
  );
}

// ---- the on-chain watcher ----

/**
 * JSON with every object's keys sorted, so two values that differ only in key order compare equal. The watcher's
 * snapshot comes back from Postgres `jsonb`, which reorders keys (`{"sub","provider"}`), while the chain answers
 * `{"provider","sub"}`: compared with plain JSON.stringify, a sign-in owner looked removed and added on every run.
 */
export const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)))
      : x,
  );

export const ownerText = (o: unknown): string => {
  const v = o as { Near?: { account_id?: unknown }; Oidc?: { provider?: unknown; sub?: unknown } } | null;
  if (v?.Near && typeof v.Near.account_id === 'string') return `NEAR account ${v.Near.account_id}`;
  if (v?.Oidc && typeof v.Oidc.provider === 'string' && typeof v.Oidc.sub === 'string') return `${v.Oidc.provider} sign-in ${v.Oidc.sub}`;
  return cut(JSON.stringify(o), 200);
};

export interface PendingOnChain {
  scopeId: string;
  orgId: string;
  changeId: number;
  change: unknown;
  unlockAtMs: number;
  /** The scope's owners now, to show which owners a SetOwners adds. */
  currentOwners: unknown[];
  /** SetAllowShared: the scope's apps' active origins (every one of them could then take shared-client logins). */
  activeOrigins?: string[];
}

export function onChainPending(c: MailContext, p: PendingOnChain): Rendered {
  const ch = p.change as { SetOwners?: { owners?: unknown[] }; AddClient?: { provider?: unknown; aud?: unknown }; SetAllowShared?: { allow?: unknown } } | null;
  const blocks: Block[] = [];
  let what = 'a change';
  if (ch?.SetOwners && Array.isArray(ch.SetOwners.owners)) {
    what = 'new owners';
    const now = new Set(p.currentOwners.map((o) => JSON.stringify(o)));
    const added = ch.SetOwners.owners.filter((o) => !now.has(JSON.stringify(o)));
    blocks.push({ kind: 'p', text: `A proposal on chain replaces the owners of scope ${p.scopeId} with:` }, { kind: 'list', items: ch.SetOwners.owners.map((o) => `${ownerText(o)}${now.has(JSON.stringify(o)) ? '' : ' (NEW)'}`) });
    if (added.some((o) => (o as { Oidc?: unknown }).Oidc)) blocks.push({ kind: 'warn', text: `It adds a sign-in owner: ${added.filter((o) => (o as { Oidc?: unknown }).Oidc).map(ownerText).join(', ')}. That identity could then propose changes for this scope.` });
  } else if (ch?.AddClient) {
    what = 'a new client';
    blocks.push({ kind: 'p', text: `A proposal on chain adds a login client to scope ${p.scopeId}:` }, { kind: 'kv', rows: [['Provider', String(ch.AddClient.provider)], ['Client id', String(ch.AddClient.aud)]] });
  } else if (ch?.SetAllowShared) {
    what = 'shared login';
    blocks.push({ kind: 'p', text: `A proposal on chain turns on shared login (Journear's shared Google client) for scope ${p.scopeId}.` });
    if (p.activeOrigins) blocks.push({ kind: 'p', text: p.activeOrigins.length ? 'These origins are active on the scope’s apps and would accept shared-client logins:' : 'No origin is active on the scope’s apps.' }, ...(p.activeOrigins.length ? [{ kind: 'list' as const, items: p.activeOrigins }] : []));
  } else {
    blocks.push({ kind: 'pre', text: cut(JSON.stringify(p.change, null, 2), 5000) });
  }
  blocks.unshift({ kind: 'kv', rows: [['Scope', `${p.scopeId} (${p.orgId})`], ['Change', String(p.changeId)], ['Can execute from', readableTime(p.unlockAtMs)]] });
  blocks.push({ kind: 'p', text: `Any on-chain owner of the scope can cancel it before then, on its wallet settings page in the partner console, or ask Journear security. If you made this proposal, no action is needed.` });
  return render(c.env, `On-chain proposal for ${p.scopeId}: ${what}`, blocks, c.consoleOrigin, c.label, notice(c, 'A change to your scope was proposed on chain', 'An on-chain proposal for your scope is waiting. It can be cancelled before it executes.'));
}

export interface ScopeState {
  owners: unknown[];
  clients: [string, string][];
  allowShared: boolean;
}

export function onChainChanged(c: MailContext, scopeId: string, orgId: string, before: ScopeState, after: ScopeState): Rendered {
  const set = (l: unknown[]) => new Set(l.map((x) => stableJson(x)));
  const diff = (a: unknown[], b: unknown[]) => {
    const sa = set(a);
    const sb = set(b);
    return { added: b.filter((x) => !sa.has(stableJson(x))), removed: a.filter((x) => !sb.has(stableJson(x))) };
  };
  const o = diff(before.owners, after.owners);
  const cl = diff(before.clients, after.clients);
  const items: string[] = [
    ...o.added.map((x) => `owner added: ${ownerText(x)}`),
    ...o.removed.map((x) => `owner removed: ${ownerText(x)}`),
    ...cl.added.map((x) => `client added: ${(x as string[]).join(' ')}`),
    ...cl.removed.map((x) => `client removed: ${(x as string[]).join(' ')}`),
  ];
  if (before.allowShared !== after.allowShared) items.push(`shared login ${after.allowShared ? 'turned on' : 'turned off'}`);
  return render(
    c.env,
    `Scope ${scopeId} changed on chain`,
    [
      { kind: 'p', text: `The on-chain state of scope ${scopeId} (${orgId}) changed since the last check:` },
      { kind: 'list', items },
      { kind: 'p', text: 'This covers executed proposals and immediate owner actions (remove_client, disable_shared_login), whether or not they were sent through the console. If one is unexpected, contact Journear security.' },
    ],
    c.consoleOrigin,
    c.label,
    notice(c, 'Your scope changed on chain', 'The on-chain state of your scope changed since the last check.'),
  );
}
