// AdminRpc (docs/batch-c-spec.md "RPC interfaces"): the API's entrypoint for the admin Worker, bound only by it (batch
// C8) and reachable through no route. The ConsoleRpc org methods for any org (a Hana actor: no step-up, no breaker, no
// hot-DB budget; proposals go through addOrigins / proposeChange), plus the staff-only methods: creating apps, assigning
// legacy scopes, deleting apps, every suspension bit, the security contacts, the blocking notices (pendingNotices →
// ackNotice), expedite, and the feeds. The admin Worker's crons call the feed and notice methods as a `system` actor.
//
// Built in batch C5; batch C14 adds the read-only `governance` (the `GET /v1/governance` snapshot) and `pendingUpgrades`
// (the pending-upgrades page, D86); batch C13 the retention methods `purgeAudit`, `deletedApps` and `purgeDirectory` (the
// admin Worker's monthly job only: a `system` actor, D360), with `purgeUserEvents` for migration 0013's events (readiness
// 7.17); batch C15 the Support ID lookup's hot-DB part,
// `supportLookup` and `userShares` (staff only; the admin Worker audits before it calls and reads the ledger itself, D394);
// the System status page (D425) `systemStatus` (staff only, read-only, no user data). D843 adds EVM gas sponsorship's
// relayer: its view in `systemStatus`, `evmRelayDetail` and the staff tools `evmRelayAct` (staff only): this file is
// the only one besides the relayer object and its staff module that may reach them (a source test in scripts/test).
// D915 adds `setScopeAppUserIds`: staff mark a scope as shared by several partners' apps (one way).
import {
  adminAppNamesInput,
  adminProfileNamesInput,
  adminFindUsersInput,
  adminGetUserInput,
  adminListUsersInput,
  ackNoticeInput,
  addOriginsInput,
  adminProposeChangeInput,
  adminSetSuspendedInput,
  assignScopeOrgInput,
  setScopeAppUserIdsInput,
  cancelChangeInput,
  changesSinceInput,
  createAppInput,
  createKeyInput,
  deleteAppInput,
  deletedAppsInput,
  expediteChangeInput,
  getAppInput,
  getSecurityContactsInput,
  governanceInput,
  listAppsInput,
  listChangesInput,
  listScopesInput,
  markSecurityEventNotifiedInput,
  pendingNoticesInput,
  pendingUpgradesView,
  purgeAuditInput,
  purgeDirectoryInput,
  purgeUserEventsInput,
  purgePlatformCallsInput,
  purgeUsageDaysInput,
  NEON_WAKE_MAX_SKEW_MS,
  neonAdminRunInput,
  neonPlanOf,
  neonWakeInput,
  relayerKeysInput,
  removeOriginsInput,
  frameOnlyOriginsInput,
  revokeKeyInput,
  rotateKeyInput,
  securityEventsInput,
  setLogoInput,
  setSecurityContactsInput,
  EMAIL_STATS_DAYS_DEFAULT,
  linkStatsInput,
  supportLookupInput,
  systemStatusInput,
  suspendOrgInput,
  turnOffInput,
  setMainnetDemoInput,
  updateSettingsInput,
  userSharesInput,
  evmRelayActInput,
  evmRelayDetailInput,
  ackLabelNoticeInput,
  labelControlInput,
  labelDetailInput,
  labelNoticesInput,
  labelQueueInput,
  labelStaffActInput,
  linkAuditRef,
  ackPlatformKeyConfirmNoticeInput,
  ackPlatformKeyEndNoticeInput,
  ackPlatformKeyExpiryNoticeInput,
  ackPlatformKeyNoticeInput,
  notePlatformKeyNoticeFailureInput,
  adminRevokePlatformKeyInput,
  approvePlatformKeyInput,
  listPlatformKeysInput,
  platformKeyInput,
  platformKeyNoticesInput,
  platformOrgsInput,
  registerPlatformKeyInput,
  setPlatformOrgFrozenInput,
  setPlatformOrgInput,
  platformCallsInput,
  platformQueueInput,
} from '@hana-id/console-core';
import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../env.ts';
import {
  assignScopeOrg,
  changesSince,
  createApp,
  getSecurityContacts,
  listScopes,
  markSecurityEventNotified,
  relayerPools,
  securityEvents,
  setScopeAppUserIds,
  setSecurityContacts,
} from '../changes/admin.ts';
import { getApp, listApps, listChanges } from '../changes/apps.ts';
import { createKey, revokeKey, rotateKey } from '../changes/keys.ts';
import { ackNotice, cancelChange, expediteChange, pendingNotices } from '../changes/lifecycle.ts';
import { addOrigins, frameOnlyOrigins, removeOrigins } from '../changes/origins.ts';
import { proposeSetting, setLogo, setMainnetDemo, turnOff, updateSettings } from '../changes/settings.ts';
import { sessionTtlMaxMs } from '../vault/settings.ts';
import { addGoogleOn } from '../login-methods.ts';
import { deleteApp, setSuspensionBit, suspendOrg } from '../changes/suspension.ts';
import { governanceSnapshot } from '../governance-status.ts';
import { systemStatus } from '../system-status.ts';
import { refreshSessionsFloor } from '../vault/floor.ts';
import { evmRelayerStaffAct, evmRelayerStaffDetail, evmRelayerStaffOverview } from '../evm-relayer-staff.ts';
import { adminAppNames, adminFindUsers, adminGetUser, adminListUsers, adminProfileNames } from '../directory/read.ts';
import { supportLookup, userShares } from '../directory/support.ts';
import { identitySubKey } from '../identity/signer.ts';
import { linkStats } from '../link-usage.ts';
import { deletedApps, purgeAudit, purgeDirectory, purgePlatformCalls, purgeUsageDays, purgeUserEvents } from '../changes/retention.ts';
import { runRpc } from './common.ts';
import { placedStub } from '../placement.ts';
import { log } from '../log.ts';
import { CONSOLE_LIMITER } from '../changes/guard.ts';
import { isLabelChange } from '../labels/sql.ts';
import { ackLabelNotice, labelNotices } from '../labels/lifecycle.ts';

/** Why staff can't cancel a label change (D894 after review): Block is the staff tool, with its note and audit row. */
export const STAFF_NO_LABEL_CANCEL = 'Staff don’t cancel request label changes: open it on Partner labels and use Block this change, with a note';
import { labelControl, labelControls, labelDetail, labelQueue, labelStaffAct } from '../labels/staff.ts';
import { refuse } from '../changes/cas.ts';
import {
  ackPlatformKeyConfirmNotice,
  ackPlatformKeyEndNotice,
  ackPlatformKeyExpiryNotice,
  ackPlatformKeyNotice,
  approvePlatformKey,
  cancelPlatformKey,
  getPlatformKey,
  listPlatformKeys,
  notePlatformKeyNoticeFailure,
  platformKeyNotices,
  platformOrgs,
  registerPlatformKey,
  revokePlatformKey,
  setPlatformOrg,
  setPlatformOrgFrozen,
} from '../platform/keys.ts';
import { platformCalls, platformQueue } from '../platform/activity.ts';
import { ackConfirmationNotice, armConfirmationLinks, confirmStaffOrigins, confirmationNotices, noteConfirmationNoticeFailure, startOwnerNotice } from '../changes/confirm.ts';
import { ackConfirmationNoticeInput, armConfirmationLinksInput, confirmStaffOriginsInput, confirmationNoticesInput, noteConfirmationNoticeFailureInput, startOwnerNoticeInput } from '@hana-id/console-core';
import { adminRun, noteNeonWake, storeAdminRuns } from '../usage/neon-compute.ts';
import { mainnetDemoEnv } from '../mainnet-demo-setting.ts';

const HANA = ['hana'] as const;
/** Methods the admin Worker's crons call (notices, the feed, the watcher). */
const HANA_OR_SYSTEM = ['hana', 'system'] as const;
/** The notice ack: only the cron that sent the notice (a staffer can't start a change's clock by hand). */
const SYSTEM = ['system'] as const;

export class AdminRpc extends WorkerEntrypoint<Env> {
  // ---- the ConsoleRpc org methods, for any org ----

  /** Also the watcher's (a `system` actor): a SetAllowShared notice lists the scope's active origins (C8, D282). */
  listApps(c: unknown) {
    return runRpc(this.env, 'admin.listApps', listAppsInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => ({ apps: await listApps(db, input.orgId, w.now, this.env.FILES_ORIGIN) }));
  }

  getApp(c: unknown) {
    return runRpc(this.env, 'admin.getApp', getAppInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => ({ app: await getApp(db, input.appId, input.orgId, w.now, this.env.FILES_ORIGIN, { mainnetDemo: mainnetDemoEnv(this.env), sessionTtlMaxMs: sessionTtlMaxMs(this.env), canAddGoogle: addGoogleOn(this.env) }) }));
  }

  listChanges(c: unknown) {
    return runRpc(this.env, 'admin.listChanges', listChangesInput, c, { actors: HANA }, async ({ input, db }) => ({ changes: await listChanges(db, input.orgId, input.beforeSeq, input.limit) }));
  }

  removeOrigins(c: unknown) {
    return runRpc(this.env, 'admin.removeOrigins', removeOriginsInput, c, { actors: HANA }, ({ input, db, w }) => removeOrigins(db, w, input));
  }

  /** D934: staff set web addresses to work only inside the app's other web addresses, at once (a tightening). */
  frameOnlyOrigins(c: unknown) {
    return runRpc(this.env, 'admin.frameOnlyOrigins', frameOnlyOriginsInput, c, { actors: HANA }, ({ input, db, w }) => frameOnlyOrigins(db, w, input));
  }

  turnOff(c: unknown) {
    return runRpc(this.env, 'admin.turnOff', turnOffInput, c, { actors: HANA }, ({ input, db, w }) => turnOff(db, this.env, w, input));
  }

  /** The mainnet demo exception to D39 (D428): Hana staff only, a test app in a dev testnet env only. */
  setMainnetDemo(c: unknown) {
    return runRpc(this.env, 'admin.setMainnetDemo', setMainnetDemoInput, c, { actors: HANA }, ({ input, db, w }) => setMainnetDemo(db, this.env, w, input));
  }

  updateSettings(c: unknown) {
    return runRpc(this.env, 'admin.updateSettings', updateSettingsInput, c, { actors: HANA }, ({ input, db, w }) => updateSettings(db, this.env, w, input));
  }

  setLogo(c: unknown) {
    return runRpc(this.env, 'admin.setLogo', setLogoInput, c, { actors: HANA }, ({ input, db, w }) => setLogo(db, w, input));
  }

  /** A guarded change only. Staff never cancel a partner label version (`lc_`, D894): they Block it, with a note. */
  cancelChange(c: unknown) {
    return runRpc(this.env, 'admin.cancelChange', cancelChangeInput, c, { actors: HANA }, async ({ input, db, w }) => {
      if (isLabelChange(input.changeId)) refuse('forbidden', STAFF_NO_LABEL_CANCEL);
      return cancelChange(db, w, input);
    });
  }

  createKey(c: unknown) {
    return runRpc(this.env, 'admin.createKey', createKeyInput, c, { actors: HANA }, ({ input, db, w }) => createKey(db, w, input));
  }

  rotateKey(c: unknown) {
    return runRpc(this.env, 'admin.rotateKey', rotateKeyInput, c, { actors: HANA }, ({ input, db, w }) => rotateKey(db, w, input));
  }

  revokeKey(c: unknown) {
    return runRpc(this.env, 'admin.revokeKey', revokeKeyInput, c, { actors: HANA }, ({ input, db, w }) => revokeKey(db, w, input));
  }

  // ---- staff only ----

  createApp(c: unknown) {
    return runRpc(this.env, 'admin.createApp', createAppInput, c, { actors: HANA }, ({ input, db, w }) => createApp(db, this.env, w, input));
  }

  assignScopeOrg(c: unknown) {
    return runRpc(this.env, 'admin.assignScopeOrg', assignScopeOrgInput, c, { actors: HANA }, ({ input, db, w }) => assignScopeOrg(db, this.env, w, input));
  }

  /** D915: marks a scope as shared by several partners' apps (one way); refused while any of its apps has a policy. */
  setScopeAppUserIds(c: unknown) {
    return runRpc(this.env, 'admin.setScopeAppUserIds', setScopeAppUserIdsInput, c, { actors: HANA }, ({ input, db, w }) => setScopeAppUserIds(db, w, input));
  }

  deleteApp(c: unknown) {
    return runRpc(this.env, 'admin.deleteApp', deleteAppInput, c, { actors: HANA }, ({ input, db, w }) => deleteApp(db, w, input));
  }

  /** Any bit, set or cleared (Hana may clear bit 4 after a malicious mass suspension); works with the console down. */
  setSuspended(c: unknown) {
    return runRpc(this.env, 'admin.setSuspended', adminSetSuspendedInput, c, { actors: HANA }, ({ input, db, w }) =>
      setSuspensionBit(db, w, { orgId: null, ...input }).then(({ suspendedBy }) => ({ suspendedBy })),
    );
  }

  suspendOrg(c: unknown) {
    return runRpc(this.env, 'admin.suspendOrg', suspendOrgInput, c, { actors: HANA }, ({ input, db, w }) => suspendOrg(db, w, input));
  }

  /** Staff proposals: the full delay and the blocking notice; refused for appChangeDelayMs after a scope assignment. */
  addOrigins(c: unknown) {
    return runRpc(this.env, 'admin.addOrigins', addOriginsInput, c, { actors: HANA }, ({ input, db, w }) => addOrigins(db, this.env, w, input));
  }

  proposeChange(c: unknown) {
    return runRpc(this.env, 'admin.proposeChange', adminProposeChangeInput, c, { actors: HANA }, async ({ input, db, w }) => {
      const { change } = await proposeSetting(db, this.env, w, input);
      return { change };
    });
  }

  expediteChange(c: unknown) {
    return runRpc(this.env, 'admin.expediteChange', expediteChangeInput, c, { actors: HANA }, ({ input, db, w }) => expediteChange(db, w, input));
  }

  /**
   * D931 (four eyes, D917): a second staff member confirms web addresses another staff member added to a
   * platform-created app or a shared wallet (another Access subject and email, with a reason): in force at once. Never
   * a platform proposal (only an owner confirms those, in the partner portal).
   */
  confirmStaffOrigins(c: unknown) {
    return runRpc(this.env, 'admin.confirmStaffOrigins', confirmStaffOriginsInput, c, { actors: HANA }, ({ input, db, w }) => confirmStaffOrigins(db, this.env, w, input));
  }

  /** D931: the confirmations whose notice (with its removal links) hasn't gone out, for the notice cron. */
  confirmationNotices(c: unknown) {
    return runRpc(this.env, 'admin.confirmationNotices', confirmationNoticesInput, c, { actors: HANA_OR_SYSTEM }, ({ input, db, w }) => confirmationNotices(db, input.limit, w.now));
  }

  /** D931 (after PR 159's review): only the notice cron, before the first send: the removal links' hashes (7 days), once. */
  armConfirmationLinks(c: unknown) {
    return runRpc(this.env, 'admin.armConfirmationLinks', armConfirmationLinksInput, c, { actors: SYSTEM }, ({ input, db, w }) => armConfirmationLinks(db, w, input));
  }

  /** D931: only the notice cron, after every send was accepted (the links armed before). */
  ackConfirmationNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackConfirmationNotice', ackConfirmationNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackConfirmationNotice(db, w, input));
  }

  /** D931 (after PR 159's reviews): only the notice cron: a run failed; retried later, until 7 days after the confirmation. */
  noteConfirmationNoticeFailure(c: unknown) {
    return runRpc(this.env, 'admin.noteConfirmationNoticeFailure', noteConfirmationNoticeFailureInput, c, { actors: SYSTEM }, ({ input, db, w }) => noteConfirmationNoticeFailure(db, w, input));
  }

  pendingNotices(c: unknown) {
    return runRpc(this.env, 'admin.pendingNotices', pendingNoticesInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db }) => ({ notices: await pendingNotices(db, input.limit, this.env, input.changeId, input.exceptOrgs) }));
  }

  /** Only the admin Worker, before the first email of web addresses an owner added: claims the send, stores the remove links' hashes. */
  startOwnerNotice(c: unknown) {
    return runRpc(this.env, 'admin.startOwnerNotice', startOwnerNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => startOwnerNotice(db, this.env, w, input));
  }

  /** Called only by the admin Worker (its notice cron, or a notice sent right after an add), after the email provider accepted every send; starts the clock. */
  ackNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackNotice', ackNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackNotice(db, this.env, w, input));
  }

  // ---- partner labels (D894): their blocking notices, the staff feed and tools, the switches ----

  /** The label versions proposed and not yet announced, each with its preview and its diff (the notice cron's page). */
  labelNotices(c: unknown) {
    return runRpc(this.env, 'admin.labelNotices', labelNoticesInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => ({ notices: await labelNotices(db, input.limit, w.now) }));
  }

  /** Called only by the admin Worker's notice cron, after the email provider accepted every send; starts the clock. */
  ackLabelNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackLabelNotice', ackLabelNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackLabelNotice(db, this.env, w, input));
  }

  /** The staff feed: every label change waiting (for its whole wait) and those decided lately, with the switches. */
  labelQueue(c: unknown) {
    return runRpc(this.env, 'admin.labelQueue', labelQueueInput, c, { actors: HANA }, ({ input, db, w }) => labelQueue(db, input.days ?? 14, w.now));
  }

  /** Read-only; also the feed's (`system`: the blocked mail names the apps). */
  labelDetail(c: unknown) {
    return runRpc(this.env, 'admin.labelDetail', labelDetailInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => ({ item: await labelDetail(db, input.changeId, w.now) }));
  }

  /** The switches alone (the System status page's indicator). Also the feed's (`system`). */
  labelControls(c: unknown) {
    return runRpc(this.env, 'admin.labelControls', systemStatusInput, c, { actors: HANA_OR_SYSTEM }, async ({ db }) => ({ controls: await labelControls(db) }));
  }

  /** "Block this change" or "Allow", as the staffer, only while the change is as the page showed it. */
  labelStaffAct(c: unknown) {
    return runRpc(this.env, 'admin.labelStaffAct', labelStaffActInput, c, { actors: HANA }, ({ input, db, w }) => labelStaffAct(db, w, input));
  }

  /** A switch: off or back on (an entry, an org, everyone), or review required (an org, everyone). */
  labelControl(c: unknown) {
    return runRpc(this.env, 'admin.labelControl', labelControlInput, c, { actors: HANA }, ({ input, db, w }) => labelControl(db, w, input));
  }

  // ---- platform keys (D918): staff's registration (held until an owner accepts it or a second staff member approves
  // it), revocation and cancel, the org's switch and the freeze mirror, and the notices' page and acks ----

  listPlatformKeys(c: unknown) {
    return runRpc(this.env, 'admin.listPlatformKeys', listPlatformKeysInput, c, { actors: HANA_OR_SYSTEM }, ({ input, db, w }) => listPlatformKeys(db, input.orgId, w.now, true));
  }

  getPlatformKey(c: unknown) {
    return runRpc(this.env, 'admin.getPlatformKey', platformKeyInput, c, { actors: HANA }, async ({ input, db, w }) => ({ key: await getPlatformKey(db, input.orgId, input.keyId, w.now, true) }));
  }

  /** After checking the key's thumbprint with the network out of band (the reason says how): `awaiting_acceptance`. */
  registerPlatformKey(c: unknown) {
    return runRpc(this.env, 'admin.registerPlatformKey', registerPlatformKeyInput, c, { actors: HANA }, ({ input, db, w }) =>
      registerPlatformKey(db, this.env, w, { orgId: input.orgId, scopeIds: input.scopeIds, label: input.label, publicKey: input.publicKey, by: { kind: 'hana', reason: input.reason } }),
    );
  }

  /** A second staff member, never the one who registered it. */
  approvePlatformKey(c: unknown) {
    return runRpc(this.env, 'admin.approvePlatformKey', approvePlatformKeyInput, c, { actors: HANA }, ({ input, db, w }) => approvePlatformKey(db, w, input));
  }

  revokePlatformKey(c: unknown) {
    return runRpc(this.env, 'admin.revokePlatformKey', adminRevokePlatformKeyInput, c, { actors: HANA }, ({ input, db, w }) => revokePlatformKey(db, w, input));
  }

  cancelPlatformKey(c: unknown) {
    return runRpc(this.env, 'admin.cancelPlatformKey', platformKeyInput, c, { actors: HANA }, ({ input, db, w }) => cancelPlatformKey(db, w, input));
  }

  /** The org's platform switch; turning it on needs every key in force or waiting reviewed (L5). */
  setPlatformOrg(c: unknown) {
    return runRpc(this.env, 'admin.setPlatformOrg', setPlatformOrgInput, c, { actors: HANA }, async ({ input, db, w }) => {
      const r = await setPlatformOrg(db, w, input);
      // D935 (L2): switched off, the org leaves the limiter's count of orgs using kill switches (best effort: else it
      // drops out within the minute).
      if (!input.enabled && r.changed) {
        try {
          await placedStub(this.env, this.env.RATE_LIMITER, CONSOLE_LIMITER).platformForgetOrg(input.orgId);
        } catch {
          log({ event: 'platform', outcome: 'error', code: 'kill_orgs_forget_failed', orgId: input.orgId }, 'error');
        }
      }
      return r;
    });
  }

  /** The admin Worker's mirror of a console freeze (staff's route, and its hourly reconciliation as `system`). */
  setPlatformOrgFrozen(c: unknown) {
    return runRpc(this.env, 'admin.setPlatformOrgFrozen', setPlatformOrgFrozenInput, c, { actors: HANA_OR_SYSTEM }, ({ input, db, w }) => setPlatformOrgFrozen(db, w, input));
  }

  /** D930: one page of an org's platform calls, with the caller's network prefix (staff only). */
  platformCalls(c: unknown) {
    return runRpc(this.env, 'admin.platformCalls', platformCallsInput, c, { actors: HANA }, ({ input, db }) => platformCalls(db, input, true));
  }

  /** D930: the platform queue: every waiting web address a platform key proposed and every waiting platform key, across orgs. */
  platformQueue(c: unknown) {
    return runRpc(this.env, 'admin.platformQueue', platformQueueInput, c, { actors: HANA }, ({ input, db, w }) => platformQueue(db, w.now, input.limit));
  }

  platformOrgs(c: unknown) {
    return runRpc(this.env, 'admin.platformOrgs', platformOrgsInput, c, { actors: HANA_OR_SYSTEM }, ({ input, db }) => platformOrgs(db, input.limit, input.cursor));
  }

  platformKeyNotices(c: unknown) {
    return runRpc(this.env, 'admin.platformKeyNotices', platformKeyNoticesInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => ({ notices: await platformKeyNotices(db, this.env, input.limit, w.now) }));
  }

  /** Only the notice cron, after every send was accepted: starts the key's wait (or puts an accepted staff key in force). */
  ackPlatformKeyNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackPlatformKeyNotice', ackPlatformKeyNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackPlatformKeyNotice(db, this.env, w, input));
  }

  /** The notice cron: a notice's sends failed; it is retried later, after every other (answers the failures in a row). */
  notePlatformKeyNoticeFailure(c: unknown) {
    return runRpc(this.env, 'admin.notePlatformKeyNoticeFailure', notePlatformKeyNoticeFailureInput, c, { actors: SYSTEM }, ({ input, db, w }) => notePlatformKeyNoticeFailure(db, w, input));
  }

  ackPlatformKeyConfirmNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackPlatformKeyConfirmNotice', ackPlatformKeyConfirmNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackPlatformKeyConfirmNotice(db, w, input));
  }

  ackPlatformKeyEndNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackPlatformKeyEndNotice', ackPlatformKeyEndNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackPlatformKeyEndNotice(db, w, input));
  }

  ackPlatformKeyExpiryNotice(c: unknown) {
    return runRpc(this.env, 'admin.ackPlatformKeyExpiryNotice', ackPlatformKeyExpiryNoticeInput, c, { actors: SYSTEM }, ({ input, db, w }) => ackPlatformKeyExpiryNotice(db, w, input));
  }

  setSecurityContacts(c: unknown) {
    return runRpc(this.env, 'admin.setSecurityContacts', setSecurityContactsInput, c, { actors: HANA }, ({ input, db, w }) => setSecurityContacts(db, w, input));
  }

  getSecurityContacts(c: unknown) {
    return runRpc(this.env, 'admin.getSecurityContacts', getSecurityContactsInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db }) => ({ emails: await getSecurityContacts(db, input.orgId) }));
  }

  listScopes(c: unknown) {
    return runRpc(this.env, 'admin.listScopes', listScopesInput, c, { actors: HANA_OR_SYSTEM }, ({ input, db }) => listScopes(db, input.cursor, input.limit));
  }

  changesSince(c: unknown) {
    return runRpc(this.env, 'admin.changesSince', changesSinceInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db }) => ({ changes: await changesSince(db, input.seq, input.limit) }));
  }

  securityEvents(c: unknown) {
    return runRpc(this.env, 'admin.securityEvents', securityEventsInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db }) => ({ events: await securityEvents(db, input.unnotifiedOnly, input.limit) }));
  }

  markSecurityEventNotified(c: unknown) {
    return runRpc(this.env, 'admin.markSecurityEventNotified', markSecurityEventNotifiedInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, db, w }) => {
      await markSecurityEventNotified(db, input.ids, w.now);
      return {};
    });
  }

  /** Public keys only: never a secret. */
  relayerKeys(c: unknown) {
    return runRpc(this.env, 'admin.relayerKeys', relayerKeysInput, c, { actors: HANA_OR_SYSTEM }, async () => relayerPools(this.env));
  }

  /**
   * D872: the admin Worker had the usage ledger open from `startMs` to `endMs` (a cron run, a staff page): noted as a
   * wake-up for the month's Neon compute estimate, with the run's records for the System status page. Only with
   * NEON_PLAN (`noted: false` without it, nothing written). No user data: times, counts, the runs' own JSON.
   */
  neonWake(c: unknown) {
    return runRpc(this.env, 'admin.neonWake', neonWakeInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, w }) => {
      if (!neonPlanOf(this.env.NEON_PLAN)) return { noted: false };
      // A report from far off this clock is a bug or a forgery: it would move a month's windows (D872 after review).
      if (Math.abs(input.startMs - w.now) > NEON_WAKE_MAX_SKEW_MS) refuse('bad_request', 'startMs is more than an hour from now');
      for (const r of input.runs ?? []) {
        try {
          JSON.parse(r.value);
        } catch {
          refuse('bad_request', `runs: ${r.key} is not JSON`);
        }
      }
      await noteNeonWake(this.env, input.startMs, input.endMs, w.now);
      await storeAdminRuns(this.env, input.runs ?? [], w.now);
      return { noted: true };
    });
  }

  /**
   * D872 (after review): one admin run's last record as `neonWake` stored it, so the 5-minute run can tell, without
   * Neon, whether the quarter-hour's feed and watcher ran (a catch-up otherwise). `{run: null}` without one.
   */
  neonAdminRun(c: unknown) {
    return runRpc(this.env, 'admin.neonAdminRun', neonAdminRunInput, c, { actors: HANA_OR_SYSTEM }, async ({ input }) => ({ run: await adminRun(this.env, input.key) }));
  }

  // ---- governance (batch C14, D83, D86): read-only, the snapshot GET /v1/governance serves ----

  /** The whole snapshot, for the "Security & monitoring" view: staff only. */
  governance(c: unknown) {
    return runRpc(this.env, 'admin.governance', governanceInput, c, { actors: HANA }, async () => ({ governance: await governanceSnapshot(this.env) }));
  }

  /** The pending-upgrades page's view (the same one ConsoleRpc.pendingUpgrades gives partners). */
  pendingUpgrades(c: unknown) {
    return runRpc(this.env, 'admin.pendingUpgrades', governanceInput, c, { actors: HANA }, async () => ({ pendingUpgrades: pendingUpgradesView(await governanceSnapshot(this.env)) }));
  }

  /**
   * The admin console's System status page (D425): the build, a timed hot-DB probe, the Google-key sync's last runs,
   * the blocking-notice backlog, the pools' public keys and the governance snapshot, in one call. Staff only, read-only,
   * no user data.
   */
  systemStatus(c: unknown) {
    return runRpc(this.env, 'admin.systemStatus', systemStatusInput, c, { actors: HANA }, ({ db }) => systemStatus(this.env, db, () => evmRelayerStaffOverview(this.env)));
  }

  /**
   * D1077, staff's "refresh now": the API reads the owner's "end every session" floor from the chain at once (every
   * provider, highest good read wins) and sweeps after a raise, as its 1-minute cron does. It takes no value and can't
   * set, keep or lower anything: it only makes the API read the chain. Staff only.
   */
  refreshSessionsFloor(c: unknown) {
    return runRpc(this.env, 'admin.refreshSessionsFloor', systemStatusInput, c, { actors: HANA }, async () => {
      const r = await refreshSessionsFloor(this.env);
      return { floor: { floorMs: r.floorMs, checkedAt: r.checkedAt, goodReads: r.good, failedReads: r.failed, providers: r.providers, sharesEnded: r.sweep?.ended ?? 0, sweepDone: r.sweep ? r.sweep.done : null } };
    });
  }

  // ---- EVM gas sponsorship's relayer (D843, D851): staff only; the admin Worker audits each tool call before and after ----

  /** One sponsored chain: its view, every transaction the relayer holds (slots, hashes, apps) and its last 50 staff actions. */
  evmRelayDetail(c: unknown) {
    return runRpc(this.env, 'admin.evmRelayDetail', evmRelayDetailInput, c, { actors: HANA }, async ({ input }) => ({ detail: await evmRelayerStaffDetail(this.env, this.env.DB, input.chainId) }));
  }

  /** The relayer's staff tools' version (D843): the admin Worker asks before a tool's audit row (an older API lacks this method). */
  evmRelayVersion(c: unknown) {
    return runRpc(this.env, 'admin.evmRelayVersion', systemStatusInput, c, { actors: HANA }, async () => ({ version: 1 }));
  }

  /**
   * One staff tool (resume, cancel, close, fill, adopt_nonce) as the staffer (their email is the relayer's `who`), only
   * while the relayer still shows what the page did (`seen`, else version_conflict). The relayer's refusal is the answer.
   */
  evmRelayAct(c: unknown) {
    return runRpc(this.env, 'admin.evmRelayAct', evmRelayActInput, c, { actors: HANA }, async ({ input }) => {
      if (input.actor.kind !== 'hana') throw new Error('unreachable: a hana actor only');
      return { result: await evmRelayerStaffAct(this.env, input, input.actor.email) };
    });
  }

  // ---- retention (batch C13, D90): the admin Worker's monthly job only ----

  /** app_changes and guarded_changes rows older than min(before, 60 months ago), `limit` of each at most (D364). */
  purgeAudit(c: unknown) {
    return runRpc(this.env, 'admin.purgeAudit', purgeAuditInput, c, { actors: SYSTEM }, ({ input, db }) => purgeAudit(db, input));
  }

  /** Apps deleted at or before min(before, 30 days ago), for the ledger's app_users purge; paged by `next`. */
  deletedApps(c: unknown) {
    return runRpc(this.env, 'admin.deletedApps', deletedAppsInput, c, { actors: SYSTEM }, ({ input, db, w }) => deletedApps(db, input, w.now));
  }

  /** The wallet directory of scopes whose every app was deleted 30 days ago or more (D363). */
  purgeDirectory(c: unknown) {
    return runRpc(this.env, 'admin.purgeDirectory', purgeDirectoryInput, c, { actors: SYSTEM }, ({ input, db, w }) => purgeDirectory(db, input, w.now));
  }

  /** user_events past min(before, 24 months ago), and those of scopes left without apps (purgeDirectory's rule). */
  purgeUserEvents(c: unknown) {
    return runRpc(this.env, 'admin.purgeUserEvents', purgeUserEventsInput, c, { actors: SYSTEM }, ({ input, db, w }) => purgeUserEvents(db, input, w.now));
  }

  /** D927: the platform API's call log past min(before, 13 months ago). */
  purgePlatformCalls(c: unknown) {
    return runRpc(this.env, 'admin.purgePlatformCalls', purgePlatformCallsInput, c, { actors: SYSTEM }, ({ input, db }) => purgePlatformCalls(db, input));
  }

  /** D1132: the per-app usage roll-up past min(before, 25 months ago), and its rows of apps deleted 30 days ago or more. */
  purgeUsageDays(c: unknown) {
    return runRpc(this.env, 'admin.purgeUsageDays', purgeUsageDaysInput, c, { actors: SYSTEM }, ({ input, db }) => purgeUsageDays(db, input));
  }

  // ---- end users and their wallets (D310, D315, D346; staff only: the internal id, subs and identity keys included,
  // no email) ----

  /** Newest first by last seen, for one org, one scope or all; `nextCursor` while more remain. */
  listUsers(c: unknown) {
    return runRpc(this.env, 'admin.listUsers', adminListUsersInput, c, { actors: HANA }, ({ input, db, w }) => adminListUsers(db, input, w.now));
  }

  /** By `userId` (`u1_…`) or `internalId` (`hu_…`), exactly one. */
  getUser(c: unknown) {
    return runRpc(this.env, 'admin.getUser', adminGetUserInput, c, { actors: HANA }, async ({ input, db, w }) => ({ user: await adminGetUser(db, input, w.now) }));
  }

  /** By wallet address, User ID, internal id, Support ID or sub (`provider` makes it a sub search). */
  findUsers(c: unknown) {
    return runRpc(this.env, 'admin.findUsers', adminFindUsersInput, c, { actors: HANA }, ({ input, db, w }) => adminFindUsers(db, input, w.now));
  }

  /** The Users screen's app labels (C8b): names, orgs, scopes and environments of up to 50 app ids, deleted ones too. */
  appNames(c: unknown) {
    return runRpc(this.env, 'admin.appNames', adminAppNamesInput, c, { actors: HANA }, async ({ input, db }) => ({ apps: await adminAppNames(db, input.appIds) }));
  }

  /** The Users screen's names (D714): the Hana Home names of up to 50 sign-in identities; ones with no name left out. */
  profileNames(c: unknown) {
    return runRpc(this.env, 'admin.profileNames', adminProfileNamesInput, c, { actors: HANA }, async ({ input, db }) => ({ names: await adminProfileNames(db, input.identities) }));
  }

  // ---- the links view (build plan batch 9, D445) ----

  /** Link counts per app and day, for the newest `days` (14 by default): counts only, no user data. */
  linkStats(c: unknown) {
    return runRpc(this.env, 'admin.linkStats', linkStatsInput, c, { actors: HANA_OR_SYSTEM }, async ({ input, w }) => ({ rows: await linkStats(this.env.DB, input.days ?? EMAIL_STATS_DAYS_DEFAULT, input.appId, w.now) }));
  }

  // ---- the Support ID lookup (batch C15; D96, D144, D276 as amended by D346, D394): staff only, read only ----

  /**
   * Every user a Support ID (any case, `HANA-` and dashes optional), User ID or internal id names, each with its scope's
   * apps, its vault shares that haven't expired and the apps' changes over `days` (30 by default). No ledger rows: the
   * admin Worker and the CLI read those as usage_admin.
   */
  supportLookup(c: unknown) {
    // D925: each match's console-audit reference, so staff find the network owners' look-ups of that person.
    const subKey = identitySubKey(this.env);
    const auditRef = typeof subKey === 'string' ? undefined : (userId: string) => linkAuditRef(subKey, userId);
    return runRpc(this.env, 'admin.supportLookup', supportLookupInput, c, { actors: HANA }, ({ input, db, w }) => supportLookup(db, input, w.now, auditRef));
  }

  /** The vault shares of one path in one app that haven't expired (no share id, key or counter). */
  userShares(c: unknown) {
    return runRpc(this.env, 'admin.userShares', userSharesInput, c, { actors: HANA }, ({ input, db, w }) => userShares(db, input, w.now));
  }
}
