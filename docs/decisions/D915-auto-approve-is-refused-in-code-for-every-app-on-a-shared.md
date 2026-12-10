### D915. Auto-approve is refused in code for every app on a shared scope and every platform-created app; staff mark a scope as shared, one way
- Date 2026-11-25 · Status: **the rule decided by the Tech Lead 2026-11-25** (open question N4 of the spec, answered
  "yes": auto-approve refused in code for every app on a shared scope); built as the spec's P0 row; the points marked
  "to confirm" below were decided while building; the shared-wallet words of the console and the admin portal, test
  scopes only and the one-way mark **confirmed by the Tech Lead 2026-11-26** ("ok": D928), the rest still to confirm
  (D928's list) · Relates to D39, D51, D428, D708, D894, D909, D913 · Built:
  `apps/api/migrations/0026_shared_scope_rules.sql`, `apps/api/src/changes/{admin,apps,settings,drift,views}.ts`,
  `apps/api/src/rpc/admin.ts`, `packages/console-core/src/shared-scope.ts`, `scripts/lib/admin-settings.ts`,
  `apps/console/src/actions.ts`, the console's Signing and Overview tabs, the admin Worker's route and app page
- **Why.** On a scope several partners share (D909), one wallet per person serves every partner's site. A policy one
  partner set would let that partner's site sign, without asking, from the wallet every other partner's site also uses.
  Until now that was a rule kept by hand (`sodax-sdk-integration.md` section 4).
- **Built:**
  - Migration **0026** (API D1; the next free number on `next`): `scopes.app_user_ids` 0/1 (default 0) and
    `apps.created_by_kind` `'hana'`/`'platform'` (default `'hana'`; console-core `APP_CREATOR_KINDS`). Every existing
    row keeps every value (tested). Nothing writes `'platform'` until the platform API (P4); the per-app User IDs that
    will also read the flag are P6.
  - `AdminRpc.setScopeAppUserIds({orgId, scopeId})` → `{changed}`: staff only; one way (no off in the input; already
    marked is no write); `conflict` while any app of the scope has a policy in force, waiting in its columns or proposed
    (an open `policy_set`), in the plan read and the commit predicate; another org's scope `not_found`; one ledger row
    `scope.app_user_ids` ("Scope marked as a shared wallet") listing the scope's apps. The admin Worker's
    `POST /api/scopes/:scope/app-user-ids` calls it from the app page.
  - `proposeChange` in AdminRpc and ConsoleRpc refuses a `policy_set` for an app on a marked scope or created by the
    platform: `policy_invalid`, "Auto-approve is off for apps that share a wallet", before the policy is validated,
    and again in the commit predicate (a scope marked between the read and the write commits nothing:
    `version_conflict`). The console's `policy.set` action refuses it before any sign-in. `admin app:settings` refuses
    a new `--auto-approve` policy in its plan and in its write guard. `--auto-approve off`, `turnOff` and raw signing
    are untouched.
  - The hourly drift check reports any policy, waiting policy or open `policy_set` on such an app (not deleted) as a
    `drift` event `what: 'shared_wallet_policy'` (`source` `policy`, `policy_pending` or `change`), once per finding,
    even when a forged announced change explains it to the other checks.
  - `getApp` answers `sharedScope`, `createdByKind` and `sharedWallet`. The console's Signing tab shows "Auto-approve is
    off for apps that share a wallet. This app uses the same wallet as other apps, so users approve every request
    themselves." instead of the editor, and its Overview stops suggesting a policy; the admin portal's app page shows the
    same words in the policy row with no proposal form, and a "Shared wallet" row (the mark, or "Mark the scope as
    shared" behind a confirmation). "Remove the policy" stays wherever a policy is found.
  - Tests: refused through each of the three paths (AdminRpc, ConsoleRpc with a valid step-up, `app:settings`) for a
    marked scope and for a platform-created app; an unmarked app unchanged on each; the mark refused with a proposed,
    a waiting and an in-force policy, and allowed once removed; both commit predicates (a race injected between the
    read and the batch; the policy predicate of `proposeChange` and the CLI's guard were each removed once to see their tests fail); the drift finding for bare D1 writes
    and for a forged announced change; the migration (defaults, rows unchanged, triggers, CHECK = `APP_CREATOR_KINDS`);
    the console and admin screens hiding the editor; the admin route through the real API.
- **To confirm (the Tech Lead):**
  1. **Database triggers as a backstop**, beyond the spec: migration 0026 refuses un-marking a scope, marking one while
     an app of it has a policy, and any change of `created_by_kind`, whatever writes it. Not added: a trigger refusing
     a policy on a marked app, so a bare D1 write is reported by drift as the spec says rather than blocked.
  2. **A deleted app doesn't hold the mark back**, and drift skips deleted apps as it always has: a deleted app serves
     nothing, can't come back, and can't be turned off (every write on it is `not_found`), so counting its stored
     policy would block the scope for good.
  3. **Raw signing is not refused on a marked scope.** The spec's P0 names auto-approve only. Test scopes already refuse
     raw signing (D39); on a future live shared scope a staff or owner proposal would still go through. Recommend
     refusing it there too when a live shared scope is opened (N2). **After PR 145's review (item 3): only test scopes can
     be marked for now, so this can't arise yet.**
  4. **The vault doesn't refuse to serve a policy found on such an app**: drift reports it within the hour and the kill
     switch removes it. Refusing it in `GET /v1/app` as well would close that hour; not built, as the spec puts the
     bare-write case on drift. **Superseded after PR 145's review (below, item 2): built; no longer to confirm.**
  5. **`admin app:settings` refuses any new policy on a hot D1 without migration 0026** (it can't check the rule
     there); `off` and the other settings still work.
  6. **Where staff mark a scope:** the admin portal has no scope page, so the control is a "Shared wallet" row on each
     app's page (A11 says "on the scope"). ~~It is offered for live scopes too.~~ After PR 145's review: test scopes
     only (item 3).
  7. **The console's scope line of A11** ("Shared wallet: apps here get their own user IDs, and auto-approve is off")
     is not shown: the per-app User ID half isn't true until P6. The console says it on the app's Signing and Overview
     tabs only.
  8. **The drift event's title** stays the kind's "App setting in force without a notice", which reads oddly for a
     policy that did have a notice; a kind of its own needs `security_events` rebuilt, which piece P1 is doing
     anyway. Recommend adding `shared_wallet_policy` as a kind there.
  9. **Operations:** Sodax's scope must be marked before its first partner app; until a scope is marked, only
     platform-created apps are covered.
- **Found in the spec:** A7's SQL puts `apps.partner_bit_by` under a "P0:" comment, but the P0 row and the build plan
  give who holds the partner bit to P4 (L4): left to P4. A11's scope line promises per-app User IDs (P6) and the admin
  portal has no scope page (above). "Refused while a policy is in force or waiting" was read as including a proposed,
  not yet announced policy.
- Address impact: **none.** No key, path or address derivation changes; no contract call. The two columns are
  off-chain settings.
- **After PR 145's review (2026-11-25)**, on the same branch:
  1. **Migration 0027 must re-create `scopes_app_user_ids_no_policy` word for word.** The trigger reads
     `guarded_changes`, which P1's 0027 drops and renames; the P1 builder drops this trigger before its `DROP TABLE` and
     creates it again after the renames, with exactly the SQL in `0026_shared_scope_rules.sql` (unchanged since the
     review; keep it so). P1's migration test should compare the two by `sqlite_schema`.
  2. **The vault never serves a policy for an app that shares a wallet** (`apps/api/src/vault/settings.ts`:
     `getSettingsRow` joins the app's scope, `effectiveSettings` returns no policy when the scope is marked, its row is
     missing or the creator isn't `hana`, with an error line `auto_approve_policy_shared_wallet` naming only the app and
     why). That covers every reader: `GET /v1/app`, the vault page, consent registration (`policy_not_in_force`, nothing
     recorded), the share checks and the identity token (which read only the session settings). One more D1 row per
     `GET /v1/app` (the scope's), so the read's budget in `home-devices.test.ts` is 12 and 15 rows.
  3. **Test scopes only, for now.** `setScopeAppUserIds` refuses a live scope (`env_mismatch`, "Only a test scope can be
     marked as shared for now: a live shared scope needs its own security review first") in its read and its commit
     predicate; the admin route refuses it before calling the API (it reads the org's apps); a trigger refuses it in D1;
     the admin page doesn't offer it and says why. **To confirm (the Tech Lead):** when a live shared scope opens (N2,
     D914), raw signing must be refused for its apps in the same commit check as the policy, and the mark refused while
     raw signing is on or waiting.
  4. **The one-way mark holds against a direct write**: triggers refuse a replacing insert or an upsert that would
     leave a marked scope unmarked, and deleting a marked scope (checked: no code deletes or replaces scope rows:
     `deleteApp` leaves the scope, `d1-move` imports only into an empty database, the e2e harness uses `INSERT OR IGNORE`
     on scopes it never marks). Drift counts a scope as marked also when the append-only ledger has its
     `scope.app_user_ids` row, and reports a scope whose latest mark isn't in its column (`shared_scope_unmarked`); the
     retention purge keeps every such ledger row (D364).
  5. **Drift's shared-wallet finding can't go quiet**: its id is per app, source and `settings_version` (or change id),
     so a policy forged again after the kill switch (which bumps the version) is reported again; findings already
     recorded are left out of the read, in a fixed order, so over 100 standing findings never crowd out a new one.
  6. **A network's scope can be marked before its first partner app**: `createApp`'s `appUserIds` (AdminRpc; the admin
     route takes it too) and `admin app:create --shared-wallet` create the scope marked, in the same write as its first
     row, with the mark's own ledger row (request id `<id>:mark`); test scopes only; on an existing scope it must already
     be marked. The order is in `operations.md`. The admin portal's create form has no checkbox for it yet (the CLI and
     the RPC have it). **To confirm (the Tech Lead):** whether staff want that checkbox.
  7. **Fail closed on unexpected values**: `autoApproveRefused` counts any creator but `hana`, `sharedWallet` and the
     vault any scope flag that isn't 0 (a missing scope row included), drift a missing scope row and any creator but
     `hana`, and the commit predicates and the CLI's guard a missing scope row, as sharing a wallet.
  - Also: a test for an app created on an already-marked scope; the CLI's column check reads `sqlite_master` (as the
    0014 check does) instead of a pragma function, untried against a remote D1 until its first use (`operations.md`
    says how to try it); the mark's confirmation in the admin portal lists the scope's apps.
- **Changed by D916 (2026-11-25, branch `feat/platform-actor`, after this piece merged):** point 1 is done (0027 drops
  and re-creates the trigger; the 0027 test asks `sqlite_schema` for every trigger and view that names the rebuilt
  tables and compares every trigger in the schema by its SQL; 0026's own test checks the trigger still refuses the
  mark after 0027). The two drift findings are security events of their own kinds from 0027 on: `shared_wallet_policy`
  ("Auto-approve found on an app that shares a wallet") and `shared_scope_unmarked` ("A shared wallet’s mark was
  removed by hand"), each with a playbook; before 0027 they stay `drift` events with the same detail.
- Note 2026-11-26 (D928): **confirmed by the Tech Lead** ("ok", PR 145's screenshots): the console's Signing tab
  message, the admin portal's policy row ("Auto-approve is off for apps that share a wallet: every signature asks the
  user.") and its "Shared wallet" row's two texts; only a test scope can be marked for now (after PR 145's review, item
  3); the mark is one way. Point 8 is closed by D916 (the kinds of their own, whose two titles D928 also confirms).
  **Still to confirm**: points 1, 2, 5, 7 and 9, point 6's placement (the control on each app's page, there being no
  scope page), the raw-signing rule for a live shared scope (point 3 and the review's item 3) and the create form's
  checkbox (the review's item 6): D928's list.

