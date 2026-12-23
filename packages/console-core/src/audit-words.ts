// Audit rows in words, shared by the console's Audit page (D703) and the admin's feed digests (D704), so a partner
// reads the same title for the same code in both. Nothing is hidden: an unknown code reads as its own words, unknown
// detail keys stay recognisable, and callers keep the code itself beside the words for support.
import type { SECURITY_EVENT_KINDS } from './types.ts';

/**
 * Every `app_changes.kind` the API writes (D704): `CommitRow.kind` and the cron's ledger rows in apps/api are typed by
 * it, so a new kind is added here first, and a test then wants its title.
 */
export const APP_CHANGE_KINDS = [
  'app.created',
  'app.deleted',
  'app.renamed',
  'app.logo_set',
  'app.logo_removed',
  'change.announced',
  'change.cancelled',
  'change.expedited',
  'email.off',
  'key.created',
  'key.revoked',
  'key.rotated',
  'migration.baseline',
  'org.security_contacts',
  'origin.activated',
  'origin.proposed',
  'origin.removed',
  // D934: web addresses set to work only inside the app's other web addresses (a tightening, at once).
  'origin.frame_only',
  // D931: web addresses a second person confirmed (one row per confirmation, listing them).
  'origin.confirmed',
  'policy.activated',
  'policy.ended',
  'policy.pending_dropped',
  'policy.proposed',
  'policy.removed',
  'raw_sign.activated',
  'raw_sign.off',
  'raw_sign.proposed',
  'scope.assigned',
  // D915: a scope marked as shared by several partners' apps (one way).
  'scope.app_user_ids',
  'settings.changed',
  'suspension.set',
  'suspension.cleared',
  'suspension.org_set',
  'suspension.org_cleared',
  'mainnet_demo.on',
  'mainnet_demo.off',
  // D982: instant sign-in's per-app switch (decision 12's first layer).
  'early_addresses.on',
  'early_addresses.off',
  // D894: partner labels (their announcement and cancels are `change.announced` / `change.cancelled`, kind `label_set`).
  'labels.proposed',
  'labels.removed',
  'labels.activated',
  'labels.blocked',
  'labels.allowed',
  'labels.switched_off',
  'labels.switched_on',
  'labels.review_on',
  'labels.review_off',
  // D918: a platform key's life and the org's platform switch (org-level rows, no app). A key's waiting web addresses
  // cancelled with it are one `change.cancelled` row (its `reason` says why).
  'platform.key_proposed',
  'platform.key_accepted',
  'platform.key_announced',
  'platform.key_confirmed',
  'platform.key_cancelled',
  'platform.key_active',
  'platform.key_revoked',
  'platform.key_expired',
  'platform.org_switch',
  'platform.org_frozen',
  // D1005: Journear staff stopped or cleared an app's passkey sign-in by hand (scripts `passkey:stop:set` and
  // `passkey:stop:clear`; `detail_json` is `{ reason }`, staff's own words, which the partner reads).
  'passkey.stop_set',
  'passkey.stop_cleared',
  // D1069: Journear staff turned passkey sign-in on or off for an app (scripts `app:settings <app> --passkey on|off`;
  // `detail_json` is `{ loginMethods, reason }`, the column's new value and staff's own words, which the partner reads).
  'passkey.login_on',
  'passkey.login_off',
  'passkey.demo_scope_override',
] as const;
export type AppChangeKind = (typeof APP_CHANGE_KINDS)[number];

/**
 * What a partner reads when Journear staff stop an app's passkey sign-in by hand, and when they clear the stop (D1005,
 * wording A, chosen by the Tech Lead 2026-12-10), each followed by "Reason: <reason>": `passkeyStopWords` is the
 * whole sentence, and `entryLabel` gives it for a row (the console's Audit page and the feed digest).
 */
export const PASSKEY_STOP_SET_WORDS = 'Journear paused passkey sign-in for this app. Other ways to sign in still work.';
export const PASSKEY_STOP_CLEARED_WORDS = 'Journear turned passkey sign-in back on for this app.';

export type PasskeyStopKind = 'passkey.stop_set' | 'passkey.stop_cleared';

/** The whole sentence a partner reads for a staff passkey stop or its clearing, the reason as staff typed it. */
export function passkeyStopWords(kind: PasskeyStopKind, reason: string): string {
  return `${kind === 'passkey.stop_set' ? PASSKEY_STOP_SET_WORDS : PASSKEY_STOP_CLEARED_WORDS} Reason: ${reason}`;
}

/**
 * A title for every code the audit can hold (D704): the API's app-change kinds (`APP_CHANGE_KINDS`), the console's
 * audit actions (apps/console `AUDIT_DETAIL_KEYS`; a test there wants a title for each) and the kinds the admin SPA's
 * `LOG_KIND` names (that SPA has no build step and keeps a copy; a test holds the copy to these words). A code missing
 * here still reads as its own words (`key.created` → "Key created"), so nothing is hidden.
 */
export const ACTION_TITLES: Readonly<Record<string, string>> = {
  // Apps.
  'app.created': 'App created',
  'app.deleted': 'App deleted',
  'app.renamed': 'App renamed',
  'app.logo_set': 'App logo set',
  'app.logo_removed': 'App logo removed',
  'app.settings_changed': 'Settings changed',
  'app.turned_off': 'App setting turned off',
  'app.suspended': 'App suspended',
  'app.resumed': 'Suspension lifted',
  'settings.changed': 'Settings changed',
  'email.off': 'Email login turned off',
  // The short titles (the staff SPA, and a row that has no reason); a partner reads `entryLabel`'s whole sentence.
  'passkey.stop_set': 'Passkey sign-in paused by Journear',
  'passkey.stop_cleared': 'Passkey sign-in turned back on by Journear',
  'passkey.login_on': 'Passkey sign-in turned on by Journear',
  'passkey.login_off': 'Passkey sign-in turned off by Journear',
  'passkey.demo_scope_override': 'Passkeys allowed for the public demo by Journear',
  'suspension.set': 'App suspended',
  'suspension.cleared': 'Suspension lifted',
  'suspension.org_set': 'All apps suspended',
  'suspension.org_cleared': 'Suspension of all apps lifted',
  'mainnet_demo.on': 'Mainnet demo turned on',
  'mainnet_demo.off': 'Mainnet demo turned off',
  'early_addresses.on': 'Early addresses turned on',
  'early_addresses.off': 'Early addresses turned off',
  // Guarded changes.
  'change.proposed': 'Change proposed',
  'change.announced': 'Change announced by email',
  'change.cancelled': 'Change cancelled',
  'change.expedited': 'Change put in force early',
  'change.link_cancel': 'Change cancelled from an emailed link',
  'origin.proposed': 'Web address asked for',
  'origin.confirmed': 'Web addresses confirmed',
  'origin.activated': 'Web address working',
  'origin.removed': 'Web address removed',
  'origin.frame_only': 'Web address set to work only inside your other pages',
  'origins.removed': 'Web addresses removed',
  'origin.link_remove': 'Web address removed from an emailed link',
  'policy.proposed': 'Policy proposed',
  'policy.activated': 'Policy in force',
  'policy.ended': 'Policy ended',
  'policy.pending_dropped': 'Waiting policy dropped',
  'policy.removed': 'Policy removed',
  'raw_sign.proposed': 'Raw signing proposed',
  'raw_sign.activated': 'Raw signing in force',
  'raw_sign.off': 'Raw signing turned off',
  // Request labels (D894; staff call them partner labels).
  'labels.proposed': 'Request labels proposed',
  'labels.removed': 'Request labels removed',
  'labels.activated': 'Request labels in force',
  'labels.blocked': 'Request labels blocked by Journear',
  'labels.allowed': 'Request labels allowed by Journear',
  'labels.switched_off': 'Request labels switched off by Journear',
  'labels.switched_on': 'Request labels switched back on by Journear',
  'labels.review_on': 'Journear review of request labels turned on',
  'labels.review_off': 'Journear review of request labels turned off',
  // Keys.
  'key.created': 'Key created',
  'key.revoked': 'Key revoked',
  'key.rotated': 'Key rotated',
  // The organisation and its scopes.
  'org.security_contacts': 'Security contacts replaced',
  'org.policy': 'Organisation policy changed',
  'org.frozen': 'Organisation frozen',
  'org.unfrozen': 'Organisation unfrozen',
  // D955: partners read a scope as "wallet settings".
  'scope.assigned': 'Wallet settings moved to this organisation',
  'scope.app_user_ids': 'Wallet settings marked as a shared wallet',
  // Platform keys (D918): a network's backend's keys, and Journear's switch for the organisation.
  'platform.key_proposed': 'Platform key registered',
  'platform.key_accepted': 'Platform key accepted',
  'platform.key_announced': 'Platform key announced by email',
  'platform.key_confirmed': 'Platform key confirmed',
  'platform.key_cancelled': 'Platform key cancelled',
  'platform.key_active': 'Platform key in force',
  'platform.key_revoked': 'Platform key stopped',
  'platform.key_expired': 'Platform key expired',
  'platform.org_switch': 'Platform keys switched on or off by Journear',
  'platform.org_frozen': 'Platform keys frozen with the organisation',
  'platform_key.proposed': 'Platform key registered',
  'platform_key.accepted': 'Platform key accepted',
  'platform_key.confirmed': 'Platform key confirmed',
  'platform_key.cancelled': 'Platform key cancelled',
  'platform_key.revoked': 'Platform key stopped',
  'platform_key.link_cancel': 'Platform key cancelled from an emailed link',
  'platform_key.link_revoke': 'Platform key stopped from an emailed link',
  'migration.baseline': 'Migration baseline recorded',
  'owner_action.relayed': 'On-chain owner action sent',
  'owner_action.executed': 'On-chain owner action executed',
  // Members and invites.
  'invite.issued': 'Invite sent',
  'invite.revoked': 'Invite revoked',
  'invite.notified': 'Invite notice emailed',
  'invite.expired': 'Invite expired',
  'invite.accepted': 'Invite accepted',
  'owner_grant.created': 'Owner rights requested',
  'owner_grant.notified': 'Owner rights notice emailed',
  'owner_grant.cancelled': 'Owner rights request cancelled',
  'member.added': 'Member added',
  'member.role': 'Member role changed',
  'member.removed': 'Member removed',
  'member.owner_granted': 'Member became an owner',
  'user.disabled': 'User disabled',
  'user.enabled': 'User enabled',
  // Sign-in.
  'session.signed_in': 'Signed in',
  'session.signed_out': 'Signed out',
  'signin.refused': 'Sign-in refused',
  'step_up.failed': 'Fresh sign-in failed',
  // Hana staff.
  'statement.issued': 'Statement issued',
  'ledger.exported': 'Ledger exported',
  'rate.overridden': 'Rate overridden',
  'support.lookup': 'Support ID looked up',
  'users.find': 'Wallet directory searched',
  'users.link_view': 'Person looked up across your apps',
  'evm_relay.staff_action': 'Gas sponsorship tool used',
  'evm_relay.staff_result': 'Gas sponsorship tool result',
  'labels.staff_action': 'Partner labels tool used',
  'labels.staff_result': 'Partner labels tool result',
  // D1077: staff's "refresh now" after the owner ended every session.
  'sessions_floor.refresh': 'Sessions end time read again by staff',
  'sessions_floor.refresh_result': 'Sessions end time refresh result',
};

/** An action or change code in words: its title from `ACTION_TITLES`, else its own words (`some_new.kind` → "Some new kind"). */
/**
 * D930: a row's title with its details: an owner's take-over of the backend's suspension (`app.suspended` in the
 * console's log, `suspension.set` in the API's, each with `takenOver`) keeps its code but reads as what it was.
 */
export function entryLabel(code: string, detail: Record<string, unknown> | undefined): string {
  if ((code === 'app.suspended' || code === 'suspension.set') && detail?.takenOver === true) return 'Suspension taken over from your backend';
  // D1005: a staff passkey stop reads as one sentence with its reason (a row without a reason keeps its short title).
  if ((code === 'passkey.stop_set' || code === 'passkey.stop_cleared') && typeof detail?.reason === 'string' && detail.reason) return passkeyStopWords(code, detail.reason);
  return actionLabel(code);
}

/**
 * A row's details less what its label already says (D1005): a staff passkey stop's `reason` is in `entryLabel`'s
 * sentence, so it is not repeated beside it. Every other row, and a stop row without a usable reason, as it is.
 */
export function entryDetail(code: string, detail: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!detail) return {};
  if ((code === 'passkey.stop_set' || code === 'passkey.stop_cleared') && typeof detail.reason === 'string' && detail.reason) {
    const { reason: _said, ...rest } = detail;
    return rest;
  }
  return detail;
}

export function actionLabel(code: string): string {
  const title = Object.hasOwn(ACTION_TITLES, code) ? ACTION_TITLES[code] : undefined;
  if (title) return title;
  const words = code.replace(/[._]+/gu, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : code;
}

/** The security events' kinds in words (D704). */
export const SECURITY_EVENT_TITLES: Readonly<Record<(typeof SECURITY_EVENT_KINDS)[number], string>> = {
  drift: 'App setting in force without a notice',
  breaker: 'Too many destructive changes in an hour',
  owner_cap: 'On-chain owner action limit reached',
  owner_allowance_low: 'Owner action allowance running low',
  home_budget_high: 'Passport Home daily budget running high',
  near_relay_budget_high: 'NEAR relay daily budget running high',
  near_relay_balance_low: 'NEAR relay account running low',
  evm_relay_budget_high: "Gas sponsorship: today's budget is nearly used up",
  evm_relay_balance_low: 'Gas sponsorship: the relayer wallet is running low',
  evm_relay_stuck: 'Gas sponsorship: paused or slow, needs a look',
  evm_relay_receipt_odd: 'Gas sponsorship: a payment looked wrong and was counted at the most it could cost',
  evm_billing_late: 'Gas sponsorship: a billing record is late',
  near_billing_late: 'NEAR relay: a billing record is late',
  neon_compute_high: 'The usage database’s free monthly allowance is running low',
  evm_relay_nonce_taken: 'Gas sponsorship: a payment slot was used by another transaction',
  evm_relay_closed_slot_mined: 'Gas sponsorship: a slot staff closed went through after all',
  evm_relay_auto_resumed: 'Gas sponsorship: restarted by itself after the relayer wallet was refilled',
  label_proposed: 'Request labels proposed: shown to users after the wait unless Journear blocks them',
  label_blocked: 'Request labels blocked by Journear',
  label_live: 'Request labels now shown to users',
  // D916: written by the platform API and the linking view once they are built (docs/partner-platform-spec.md A5, B6).
  platform_quota: 'Platform key: a limit was reached',
  platform_auth_failures: 'Platform key: many failed requests in a minute',
  link_lookup_volume: 'Many look-ups of one person across apps',
  // D915's drift findings, kinds of their own since migration 0027 (D916): written by the hourly drift check.
  shared_wallet_policy: 'Auto-approve found on an app that shares a wallet',
  shared_scope_unmarked: 'A shared wallet’s mark was removed by hand',
  // D967: Passport Home found a wallet's own address differs from Journear's record (migration 0037).
  home_address_mismatch: 'Passport Home: a wallet’s address differs from Journear’s record',
  // D972: the passkey brakes at POST /v1/login (migration 0039).
  passkey_first_time_high: 'Passkeys: many new passkey sign-ups for one app',
  passkey_verifier_mismatch: 'Passkeys: the contract refused a sign-in the API had accepted',
  // D982: instant sign-in's records and lookups (migration 0040).
  fingerprint_mismatch: 'Instant sign-in: a sign-in found a wallet record that its key disagrees with',
  fingerprint_conflict: 'Instant sign-in: the chain holds a different record than Journear’s',
  fingerprint_withdrawals_held: 'Instant sign-in: many records reported wrong; later reports held (in a scope, or in every scope) or the feature switched off (the environment)',
  lookup_budget_exhausted: 'Instant sign-in: the early check’s budget ran out',
  // D997: also a whole address Journear's card offered for copying (`offeredForCopy`), with no page involved.
  early_addresses_discarded: 'Instant sign-in: early addresses were shown or offered and then not confirmed',
  // D982, the alerts piece (migration 0041).
  fingerprint_record_unverified: 'Instant sign-in: a wallet record Journear served doesn’t match the one on chain',
  fingerprint_write_volume: 'Instant sign-in: many more wallet records written in an hour than usual',
  // D1060: the passkey removal burst alarm (migration 0049).
  passkey_removal_burst: 'Passkeys: many passkey removals asked, or cancelled by another sign-in, across the environment',
  // D1077: the owner's "end every session" time raised, and the vault's sign-ins from before it ended (migration 0050).
  sessions_floor_raised: 'Every session ended by the owner: sign-ins from before it were signed out',
  // D1132: the per-app usage report's hourly copy has not run well for 6 hours (migration 0054).
  usage_rollup_stale: 'The usage report copy has not updated for 6 hours',
  // The check before a new wallet, one wallet per person (migration 0062).
  one_wallet: 'The one-wallet check needs a look',
};

/** A security event's kind in words; an unknown kind reads as its own words. */
export const securityEventLabel = (kind: string): string => (Object.hasOwn(SECURITY_EVENT_TITLES, kind) ? SECURITY_EVENT_TITLES[kind as keyof typeof SECURITY_EVENT_TITLES] : actionLabel(kind));

/** A detail key in words: `activeFrom` → "active from", `scope_id` → "scope id". Unknown keys stay recognisable. */
export const keyLabel = (k: string): string => k.replace(/_/gu, ' ').replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase();

/**
 * A time in ms under a key that names one (`…At`, `…From`, `…Until`, `…Start` such as the breaker's and owner cap's
 * `windowStart`, and a statement's `asOf`): shown as a date.
 */
const isTime = (k: string, v: unknown): v is number => typeof v === 'number' && (/(At|From|Until|Start)$/u.test(k) || k === 'asOf') && v > 1e12;

/** How deep a detail value is read; deeper parts show as "…" (D704: a hostile or broken value can't recurse without end). */
export const DETAIL_DEPTH = 8;

/** The separators a detail line is built with; a string holding one is quoted, so a value can't pose as another field. */
const SEPARATOR = /( · |, |; |: )/u;

/**
 * One detail value as plain text: times as dates (`time`, the caller's form: the browser's local time on the console,
 * UTC in an email), null as "none" (D704: a field cleared to null is a change worth seeing, such as a Google client
 * removed), yes or no, lists joined, an object as its fields, a string holding a separator quoted; undefined gives null
 * and the field is left out (JSON never holds it). Nothing else is dropped; below `DETAIL_DEPTH` levels, "…".
 */
export function detailValue(k: string, v: unknown, time: (ms: number) => string, depth = 0): string | null {
  if (v === undefined) return null;
  if (depth > DETAIL_DEPTH) return '…';
  if (v === null) return 'none';
  if (isTime(k, v)) return time(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return SEPARATOR.test(v) ? JSON.stringify(v) : v;
  if (Array.isArray(v)) {
    const items = v.map((x) => detailValue(k, x, time, depth + 1)).filter((x): x is string => x !== null);
    return items.length ? items.join('; ') : 'none';
  }
  if (typeof v === 'object') {
    const fields = detailFields(v as Record<string, unknown>, time, depth + 1);
    return fields.length ? fields.join(', ') : 'none';
  }
  return JSON.stringify(v) ?? null;
}

/** An object's fields as "label: value"; only undefined ones left out. */
export const detailFields = (d: Record<string, unknown>, time: (ms: number) => string, depth = 0): string[] =>
  Object.entries(d).flatMap(([k, v]) => {
    const text = detailValue(k, v, time, depth);
    return text === null ? [] : [`${keyLabel(k)}: ${text}`];
  });
