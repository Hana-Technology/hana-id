// Step 6: get_config / get_governance against the last run. Alert only, never an action (D82, D84, D85).
//   critical: an upgrade proposal (and its cancel or execution), owner or pending owner, withdrawal, watchdog,
//             updater-key, delay or console-audience change, pause and unpause (also one between two runs:
//             unpaused_at_ms), the session floor; also mpc, ckd_domain_id and state_version, which only an upgrade
//             can change; a signer code hash other than the last run's (`code_hash`, `view_account`: also new code
//             whose pending_upgrade came and went between two runs, or a full-access key's DeployContract with none;
//             run.ts pages it too when the views fail, and raises `code_hash_baseline` for a snapshot without one);
//             and the owner account's code or policy (the council DAO's members and vote rules, D81).
//             Also the owner's immediate issuer actions, which leave no pending state: `set_issuer` (the watched
//             issuer created, dropped or its iss values changed: field `issuer`) and `remove_issuer_key` (an active
//             kid gone without a pending removal of it leaving the queue: field `issuer_keys`); the same for the email
//             issuer (`email_issuer`, `email_issuer_keys`), and its signer policy (`email_signer_policy`: marked
//             self-issued, or signers or required changed by an upgrade's migrate). `unrecorded_wallets` (contract v3,
//             D135): the owner's accept_unrecorded_wallets, or an upgrade that set it. The link alarm thresholds (D200):
//             a raise (`link_thresholds` up, or a `pending_thresholds` raise appearing or changing) is critical. The exit
//             clients and pending additions (contract v4, D468; `exit_clients`, `pending_exit_clients`): a pinned expected
//             value is checked apart (run.ts `exitClients`, D493); this is the change alarm. The passkey removal wait and
//             its pending decrease (contract v7, D1013; `retire_delay_ms`, `pending_retire_delay`): a shorter wait lets a
//             stolen backup remove a user's passkey sooner. The passkey addresses and pending additions (contract v6,
//             D998; `get_passkey_config`: `passkey_origins`, `pending_passkey_origins`): where a passkey proof counts.
//   warning:  shared clients, sponsors, public registration; the link thresholds lowered, or a pending raise cancelled.
//   matured:  a scheduled delay decrease, audience or passkey-address addition coming into force as scheduled (info).
// A snapshot from before a layout, or stored by a watchdog older than these rules (no `v7Fields`), stands for what the
// layout's `migrate` gives (V7_DEFAULTS, NO_PASSKEY_ADDRESSES): a v5 snapshot judged against a v7 run raises nothing for
// the defaults, and a change made since the upgrade (also one made before this watchdog build was deployed) is
// critical, never only matured. Limit: a change that takes force and is undone between two runs (5 min) is seen only
// as far as it shows in the views; for a delay decrease or an address addition that needs governance_delay_ms under
// 5 min (dev envs); a pending change cancelled before the next run never took force.
import type { ChainSnapshot, ConfigView, GovernanceView, IssuerView, KeyChange, LinkThresholds, LinkStatsView, OwnerAccount, PasskeyConfigView, PendingClient, SelfIssuedView } from './chain.ts';
import { EMAIL_PROVIDER } from './pins.ts';

export interface StoredSnapshot {
  at: number;
  config: ConfigView;
  governance: GovernanceView;
  keyChanges: KeyChange[];
  /** Absent in a snapshot stored before the watchdog read the owner account: that run's owner becomes the baseline. */
  owner?: OwnerAccount | null;
  /** The signer account's code hash. Absent in a snapshot stored before the watchdog read it: that run's is the baseline. */
  signerCodeHash?: string;
  /** The watched issuer (Google) as `get_issuer` showed it. Absent in older snapshots: that run's issuer is the baseline. */
  issuer?: IssuerView | null;
  /** The email issuer and its signer policy. Absent in snapshots stored before the email checks: that run's is the baseline. */
  email?: { issuer: IssuerView | null; selfIssued: SelfIssuedView | null };
  /** The link thresholds (D200; null: no get_link_stats). Absent in older snapshots: that run's are the baseline. */
  linkStats?: { thresholds: LinkThresholds; pending_thresholds: LinkStatsView['pending_thresholds'] } | null;
  /**
   * `get_passkey_config()` (null: a pre-v6 contract). Absent in snapshots stored before the watchdog read it (or whose
   * reads all failed): judged as no addresses, what `migrate` gives, so addresses set since are alerted.
   */
  passkey?: PasskeyConfigView | null;
  /**
   * Stored by a watchdog that diffs the v7 fields. Absent: the snapshot's `retire_delay_ms` and `pending_retire_delay`
   * (kept because get_config is stored whole) were never judged, so they stand for V7_DEFAULTS.
   */
  v7Fields?: true;
}

/** What the snapshot keeps of `get_link_stats()`: the thresholds, not the counts. */
export const linkThresholdsOf = (v: LinkStatsView | null): StoredSnapshot['linkStats'] => (v ? { thresholds: v.thresholds, pending_thresholds: v.pending_thresholds } : null);

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface ChainDiff {
  critical: FieldChange[];
  warning: FieldChange[];
  matured: FieldChange[];
}

const CRITICAL_CONFIG = [
  'owner',
  'mpc',
  'ckd_domain_id',
  'paused',
  'console_audiences',
  'pending_console_audiences',
  'change_delay_ms',
  'pending_change_delay',
  'issuer_key_delay_ms',
  'pending_issuer_key_delay',
  'governance_delay_ms',
  'pending_governance_delay',
  'unpaused_at_ms',
  'sessions_valid_from_ms',
  'unrecorded_wallets',
  'exit_clients',
  'pending_exit_clients',
  'retire_delay_ms',
  'pending_retire_delay',
] as const;
/** Config fields a pre-v4 contract and a pre-v4 snapshot don't have: that run's value is the baseline. */
const V4_CONFIG = new Set<string>(['exit_clients', 'pending_exit_clients']);
/** The passkey removal wait `migrate` (and a new deployment) sets: 7 days (contracts/hana-signer `DEFAULT_RETIRE_DELAY_MS`). */
export const DEFAULT_RETIRE_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Config fields contract v7 adds (D1013), with the values its `migrate` gives a pre-v7 state. A snapshot without them
 * from a pre-v7 contract stands for these: the upgrade alone raises nothing, a change made since it is alerted.
 */
const V7_DEFAULTS: Record<string, unknown> = { retire_delay_ms: DEFAULT_RETIRE_DELAY_MS, pending_retire_delay: null };
/** The passkey addresses a pre-v6 state migrates to (`migrate` adds both lists empty). */
const NO_PASSKEY_ADDRESSES: PasskeyConfigView = { origins: [], pending_origins: [] };
/** The owner account's code and DAO policy (D81). */
const CRITICAL_OWNER = [
  ['owner_code_hash', (o: OwnerAccount | null) => o?.code_hash ?? null],
  ['owner_policy', (o: OwnerAccount | null) => o?.policy ?? null],
] as const;
const WARNING_CONFIG = ['sponsors', 'shared_clients', 'pending_shared_clients', 'public_registration'] as const;
const CRITICAL_GOVERNANCE = ['state_version', 'watchdogs', 'keys_slow_until_ms', 'updater_keys', 'pending_updater_keys', 'updater_methods', 'pending_upgrade', 'pending_owner', 'pending_withdrawal'] as const;
/** Governance fields older contracts (and snapshots) don't have, with the value their absence means. */
const GOVERNANCE_ABSENT: Record<string, unknown> = { pending_updater_keys: [] };

/** Delay value / pending decrease pairs. */
const DELAYS = [
  ['change_delay_ms', 'pending_change_delay'],
  ['issuer_key_delay_ms', 'pending_issuer_key_delay'],
  ['governance_delay_ms', 'pending_governance_delay'],
  ['retire_delay_ms', 'pending_retire_delay'],
] as const;
/** In-force list / pending additions pairs. */
const LISTS = [
  ['console_audiences', 'pending_console_audiences'],
  ['shared_clients', 'pending_shared_clients'],
  ['exit_clients', 'pending_exit_clients'],
] as const;

/** JSON with sorted object keys, so equal values compare equal. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

const same = (a: unknown, b: unknown) => stable(a) === stable(b);
const sortedSet = (pairs: unknown[]) => stable([...new Set(pairs.map(stable))].sort());

/** What a first run (no previous snapshot) alerts on: anything already pending, or a paused contract. */
function emptyBaseline(cur: ChainSnapshot): StoredSnapshot {
  return {
    at: 0,
    config: {
      ...cur.config,
      paused: false,
      pending_change_delay: null,
      pending_issuer_key_delay: null,
      pending_governance_delay: null,
      pending_console_audiences: [],
      ...(cur.config.pending_exit_clients ? { pending_exit_clients: [] } : {}),
      ...(cur.config.retire_delay_ms !== undefined ? { pending_retire_delay: null } : {}),
    },
    governance: { ...cur.governance, pending_upgrade: null, pending_owner: null, pending_withdrawal: null, ...(cur.governance.pending_updater_keys ? { pending_updater_keys: [] } : {}) },
    keyChanges: [],
    owner: cur.owner,
    signerCodeHash: cur.signerCodeHash ?? undefined,
    issuer: cur.issuer,
    email: { issuer: cur.email.issuer, selfIssued: cur.email.selfIssued },
    linkStats: cur.linkStats ? { thresholds: cur.linkStats.thresholds, pending_thresholds: null } : null,
    passkey: cur.passkey ? { origins: cur.passkey.origins, pending_origins: [] } : null,
    v7Fields: true,
  };
}

/**
 * The snapshot as judged: the v7 fields of a snapshot that never judged them (pre-v7, or an older watchdog's) are what
 * the v7 `migrate` gives, wherever the current contract has them.
 */
function withV7Defaults(prev: StoredSnapshot, cur: ChainSnapshot): StoredSnapshot {
  const pc = prev.config as unknown as Record<string, unknown>;
  const cc = cur.config as unknown as Record<string, unknown>;
  const config = { ...pc };
  for (const [f, v] of Object.entries(V7_DEFAULTS)) if (cc[f] !== undefined && (pc[f] === undefined || !prev.v7Fields)) config[f] = v;
  return { ...prev, config: config as unknown as ConfigView };
}

/**
 * The passkey addresses (contract v6, D998): an address in force is where a passkey proof opens wallets, so every
 * change is critical (an addition waits `governance_delay_ms` in `pending_passkey_origins`, a removal is immediate and
 * locks that address's users out); a pending addition coming into force as scheduled is info.
 */
function passkeyChanges(prev: StoredSnapshot, cur: ChainSnapshot, now: number, out: ChainDiff): void {
  if (cur.passkeyProblem) return; // not judged this run (`passkey_config_unavailable`); the last good read is kept
  const before = prev.passkey ?? NO_PASSKEY_ADDRESSES;
  const after = cur.passkey ?? NO_PASSKEY_ADDRESSES;
  const due = before.pending_origins.filter((p) => p.effective_at_ms <= now);
  if (due.length) {
    const expectedList = sortedSet([...before.origins, ...due.map((p) => [p.rp_id, p.origin])]);
    const expectedPending = sortedSet(before.pending_origins.filter((p) => p.effective_at_ms > now));
    if (sortedSet(after.origins) === expectedList && sortedSet(after.pending_origins) === expectedPending) {
      out.matured.push({ field: 'passkey_origins', before: before.origins, after: after.origins });
      return;
    }
  }
  if (sortedSet(before.origins) !== sortedSet(after.origins)) out.critical.push({ field: 'passkey_origins', before: before.origins, after: after.origins });
  if (sortedSet(before.pending_origins) !== sortedSet(after.pending_origins)) out.critical.push({ field: 'pending_passkey_origins', before: before.pending_origins, after: after.pending_origins });
}

const capsOf = (l: LinkThresholds | null | undefined) => (l ? { per_scope_per_hour: l.per_scope_per_hour, total_per_hour: l.total_per_hour } : null);
const above = (a: LinkThresholds, b: LinkThresholds | null) => !b || a.per_scope_per_hour > b.per_scope_per_hour || a.total_per_hour > b.total_per_hour;

/**
 * The link alarm thresholds (D200). Raising is the dangerous direction (more links per hour before an alarm): thresholds that
 * went up (or appeared, with the view) and a pending raise appearing or changing are critical; lowering, or a pending
 * raise cancelled, is a warning; a pending raise coming into force as scheduled is info.
 */
function linkThresholdChanges(prev: StoredSnapshot, cur: ChainSnapshot, now: number, out: ChainDiff): void {
  if (prev.linkStats === undefined) return;
  const pl = capsOf(prev.linkStats?.thresholds);
  const cl = capsOf(cur.linkStats?.thresholds);
  const pp = prev.linkStats?.pending_thresholds ?? null;
  const cp = cur.linkStats?.pending_thresholds ?? null;
  const matured = pp !== null && pp.effective_at_ms <= now && cp === null && same(capsOf(pp), cl);
  if (matured) {
    out.matured.push({ field: 'link_thresholds', before: pl, after: cl });
    return;
  }
  if (!same(pl, cl)) (cl && above(cl, pl) ? out.critical : !cl ? out.critical : out.warning).push({ field: 'link_thresholds', before: pl, after: cl });
  if (!same(pp, cp)) (cp && above(cp, cl) ? out.critical : out.warning).push({ field: 'pending_thresholds', before: pp, after: cp });
}

/**
 * Issuer changes the owner makes at once, without a pending state the watchdog would otherwise see: `set_issuer`
 * (provider and iss values) and `remove_issuer_key` (active kids that disappeared although no pending removal of them
 * left the queue since the last run; a removal that executed or was confirmed is reported by the queue check).
 */
function issuerChanges(field: string, provider: string, before: IssuerView | null, after: IssuerView | null, prev: StoredSnapshot, cur: ChainSnapshot): FieldChange[] {
  const out: FieldChange[] = [];
  const shape = (i: IssuerView | null | undefined) => (i ? { provider: i.provider, iss_values: i.iss_values } : null);
  if (!same(shape(before), shape(after))) out.push({ field, before: shape(before), after: shape(after) });
  const now = new Set(after?.kids ?? []);
  const stillQueued = new Set(cur.keyChanges.map((c) => c.id));
  const explained = new Set(prev.keyChanges.filter((c) => c.op === 'Remove' && c.provider === provider && !stillQueued.has(c.id)).map((c) => c.kid));
  const removed = (before?.kids ?? []).filter((k) => !now.has(k) && !explained.has(k));
  if (after && removed.length) out.push({ field: `${field}_keys`, before: before?.kids ?? [], after: after.kids });
  return out;
}

/** The signer policy without its kids (they change as keys execute, which the queue check reports). */
const policyShape = (si: SelfIssuedView | null | undefined) => (si ? { signers: si.signers.map((s) => s.id), required: si.required, overlap_until_ms: si.overlap_until_ms ?? null } : null);

export function diffChain(prevIn: StoredSnapshot | null, cur: ChainSnapshot, now: number, self: { paused: boolean; deletedUpdaterKeys: string[] }): ChainDiff {
  const prev = withV7Defaults(prevIn ?? emptyBaseline(cur), cur);
  const out: ChainDiff = { critical: [], warning: [], matured: [] };
  const handled = new Set<string>();
  const pc = prev.config as unknown as Record<string, unknown>;
  const cc = cur.config as unknown as Record<string, unknown>;

  // Scheduled changes coming into force as scheduled are info, not alarms.
  for (const [value, pending] of DELAYS) {
    const p = prev.config[pending];
    if (p && p.effective_at_ms <= now && cur.config[value] === p.change_delay_ms && cur.config[pending] === null && prev.config[value] !== cur.config[value]) {
      out.matured.push({ field: value, before: prev.config[value], after: cur.config[value] });
      handled.add(value).add(pending);
    }
  }
  for (const [list, pending] of LISTS) {
    const before = (prev.config[list] ?? []) as [string, string][];
    const pend: PendingClient[] = (prev.config[pending] ?? []) as PendingClient[];
    const matured = pend.filter((p) => p.effective_at_ms <= now);
    if (matured.length === 0) continue;
    const expectedList = sortedSet([...before, ...matured.map((p) => [p.provider, p.aud])]);
    const expectedPending = sortedSet(pend.filter((p) => p.effective_at_ms > now));
    if (sortedSet((cur.config[list] ?? []) as unknown[]) === expectedList && sortedSet((cur.config[pending] ?? []) as unknown[]) === expectedPending) {
      out.matured.push({ field: list, before, after: cur.config[list] });
      handled.add(list).add(pending);
    }
  }

  // The watchdog's own pause and updater-key deletions were alerted when it made them.
  if (self.paused && prev.config.paused === false && cur.config.paused === true) handled.add('paused');
  const expectedKeys = prev.governance.updater_keys.filter((k) => !self.deletedUpdaterKeys.includes(k));
  if (self.deletedUpdaterKeys.length && same([...expectedKeys].sort(), [...cur.governance.updater_keys].sort())) handled.add('updater_keys');

  for (const f of CRITICAL_CONFIG) if (!handled.has(f) && !(pc[f] === undefined && V4_CONFIG.has(f)) && !same(pc[f], cc[f])) out.critical.push({ field: f, before: pc[f], after: cc[f] });
  const pg = prev.governance as unknown as Record<string, unknown>;
  const cg = cur.governance as unknown as Record<string, unknown>;
  for (const f of CRITICAL_GOVERNANCE) {
    const before = pg[f] === undefined ? GOVERNANCE_ABSENT[f] : pg[f];
    const after = cg[f] === undefined ? GOVERNANCE_ABSENT[f] : cg[f];
    if (!handled.has(f) && !same(before, after)) out.critical.push({ field: f, before, after });
  }
  // New code on the signer, whatever led to it: a pending_upgrade proposed and executed between two runs (a dev env's
  // governance delay under 5 min) leaves state_version and pending_upgrade as they were, and so does a DeployContract
  // signed with a full-access key, which never makes one.
  // An unread hash (null) compares nothing: the next run that reads it compares with the stored one.
  if (prev.signerCodeHash !== undefined && cur.signerCodeHash !== null && prev.signerCodeHash !== cur.signerCodeHash) out.critical.push({ field: 'code_hash', before: prev.signerCodeHash, after: cur.signerCodeHash });
  // A ChangePolicy, AddMember or RemoveMember on the council DAO (or new DAO code) changes who acts as the owner.
  if (prev.owner !== undefined) {
    for (const [field, pick] of CRITICAL_OWNER) {
      const before = pick(prev.owner);
      const after = pick(cur.owner);
      if (!same(before, after)) out.critical.push({ field, before, after });
    }
  }
  if (prev.issuer !== undefined) out.critical.push(...issuerChanges('issuer', prev.issuer?.provider ?? cur.issuer?.provider ?? 'google', prev.issuer, cur.issuer, prev, cur));
  if (prev.email !== undefined) {
    out.critical.push(...issuerChanges('email_issuer', EMAIL_PROVIDER, prev.email.issuer, cur.email.issuer, prev, cur));
    const before = policyShape(prev.email.selfIssued);
    const after = policyShape(cur.email.selfIssued);
    if (!same(before, after)) out.critical.push({ field: 'email_signer_policy', before, after });
  }
  linkThresholdChanges(prev, cur, now, out);
  passkeyChanges(prev, cur, now, out);
  for (const f of WARNING_CONFIG) if (!handled.has(f) && !same(pc[f], cc[f])) out.warning.push({ field: f, before: pc[f], after: cc[f] });
  return out;
}
