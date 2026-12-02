// The shapes of the ids the console's addresses and API paths carry (D952), as plain regular expressions. Built from
// these: the server's zod schemas (rpc.ts, staff.ts, labels.ts, platform-keys.ts), the Worker's action and month
// checks (actions.ts, reports.ts, users.ts), the routes' app, guarded-change and platform-key parts (writes.ts APP,
// confirmations.ts CHANGE_ID, platform-keys.ts PLATFORM_KEY_ID, via `patternBody`), and the partner console's SPA
// (no zod in its bundle), which checks every id it reads from the address against them before it puts it in a
// request. The Worker's other route regexes (writes.ts ORG_PREFIX and its route table, csrf.ts LOGO_UPLOAD_PATH_RE)
// still spell the shapes out: apps/console/test/id-patterns.test.ts fails if any of them drifts from these. Lookup
// keys only: an id of the right shape still has to be found in the member's own org.
//
// Generated ids are a prefix + base58 (ids.ts); the org and app patterns also take the ids older rows carry
// (`org_legacy`, apps' `app_<base58>`) and stay alphanumeric.

export const ORG_ID_RE = /^org_[A-Za-z0-9]{1,64}$/u;
export const APP_ID_RE = /^app_[A-Za-z0-9]{1,64}$/u;
/** A guarded change (`gc_`) or a partner label version (`lc_`, D894): the cancel paths take either. */
export const CHANGE_ID_RE = /^(?:gc|lc)_[A-Za-z0-9]{1,64}$/u;
/** A guarded change only (`gc_`): the expedite and the guarded notice's ack never take a label version (D894). */
export const GUARDED_CHANGE_ID_RE = /^gc_[A-Za-z0-9]{1,64}$/u;
export const OWNER_GRANT_ID_RE = /^og_[A-Za-z0-9]{1,64}$/u;
/** Scope ids: "global" or the contract's "s" + base36. */
export const SCOPE_ID_RE = /^(global|s[0-9a-z]{1,32})$/u;
/** A partner label entry (D894). */
export const LABEL_ID_RE = /^pl_[A-Za-z0-9]{1,64}$/u;
/** A platform key's id: `pkc_` and the body of every console-core id (ids.ts `newId`). */
export const PLATFORM_KEY_ID_RE = /^pkc_[1-9A-HJ-NP-Za-km-z]{12,17}$/u;
/** A fresh sign-in's action (`pending_actions.id`): `act_` and the body of every console-core id. */
export const ACTION_ID_RE = /^act_[1-9A-HJ-NP-Za-km-z]{12,17}$/u;
/** A statement's month, `YYYY-MM` (UTC). */
export const STATEMENT_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/u;

/** A pattern above without its `^` and `$`, to build a longer route regex from (`patternBody(APP_ID_RE)`). */
export const patternBody = (re: RegExp): string => re.source.slice(1, -1);
