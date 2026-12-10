### D919. Each app created on a scope marked as shared gets a User ID and Support ID of its own; existing apps and every wallet address stay exactly as they are
- Date 2026-11-25 · Status: the design is the Tech Lead's D913 (point 3, questions 6 and 7) and the spec's Part B;
  **built**; the points marked "to confirm (the Tech Lead)" below were decided while building; the rule as built and
  the admin row's "Its own" text **confirmed by the Tech Lead 2026-11-26** ("ok": D928), the rest still to confirm
  (D928's list) · Relates to D127, D312,
  D346, D394, D411, D714, D909, D913, D915 · Built: `packages/core/src/identity.ts` (`appSub`, `subForApp`),
  `packages/core/scripts/gen-identity-vectors.mjs`, migration `0030_app_user_ids.sql`, `apps/api/src/{apps,identity/token,
  directory/{store,sync,record},changes/{admin,apps,views,retention}}.ts`, `scripts/lib/{uid-erase,admin-apps,admin-sql}.ts`,
  the admin portal's "User IDs" row, `docs/integration.md`'s `sub` text
- **What it does.** On a scope Journear staff marked as shared (D915), an app created from now on gets its own User ID
  (the identity token's `sub`) and Support ID for each person; two such apps give one person different IDs; an app made
  before the mark, and every app on an unmarked scope, keep exactly today's.
  - **The derivation** (core `appSub`, the spec's B2): `"u1_"` ‖ b64url(HMAC-SHA256(`IDENTITY_SUB_KEY`,
    `"hana-id/idt-app-sub/v1"` ‖ 0x00 ‖ borsh(scope_id) ‖ borsh(app_id) ‖ the 16 bytes of the scope-level `sub`)[0..16]):
    the same `u1_` format, so partners' code, `buildIdentityClaims`' check and `supportIdFromSub` keep working. Pinned
    by vectors (`identity-v1.json`'s `app_subs`, with their Support IDs) written by the independent generator
    (node:crypto only, its own Crockford encoder); the generator's existing entries came out byte-identical, and the
    test also pins three of today's `sub`s as literals.
  - **The secret input** is `IDENTITY_SUB_KEY`, the existing API Worker secret (and `.secrets/<env>/identity-sub-key`
    for the CLI), never rotated (D127). No new secret, so no storage or rotation story to add. Without it nobody can
    compute an app's ID, turn one into another, or tell two are one person's; the scope-level `sub` alone (which a
    `'scope'` app on the same scope holds) is not enough. Nothing logs it, a `sub` or an app's `sub`.
  - **The mode:** `apps.user_ids` `'scope'` / `'app'` (migration 0030), written once by `INSERT … SELECT` of the scope's
    mark in `AdminRpc.createApp`, `admin app:create` (on a D1 with 0030) and the e2e harness; triggers fix it, refuse an
    insert that contradicts the mark, and refuse a scope change for an app whose mode isn't `'scope'`. Every app that
    exists today is `'scope'`.
  - **The mint** puts `subForApp`'s value in `sub`; the email consents, the name shares, the per-account rate limit and
    Passport Home stay keyed by the scope-level User ID (B3). An unknown mode refuses the mint (`503
    config_unavailable`, logged `identity_bad_user_ids`), before the body is read.
  - **The Support ID** of `/v1/login` and `/v1/sessions` (`hana.supportId`, and the approval window's details) is the
    short form of the same app's `sub` (`sessionSupportId(env, app, root)`), so it equals `supportIdFromSub(token.sub)`
    in the partner's backend (B4). Passport Home's login keeps the scope-level code (`scopeSupportId`).
  - **`end_user_apps`** (B6, B7): after `/v1/login` (`syncAfterLogin`; a linked login's `syncAccount`) and
    `/v1/wallets/record`, one row per (person, app) for an app of a marked scope, with that app's User ID and Support
    code; nothing backfilled; nothing reads it for partners or the network yet (P7).
  - **Retention and erasure (M8):** `purgeDirectory` deletes a deleted app's rows 30 days after its deletion (tested:
    at 30 days, and not 60 s before), and a dead scope's users take theirs (`userApps` in its answer, the admin job's
    `userAppsPurged`); `uid-erase` takes `--user-id` or `--support-id` (the scope's, or one app's own) besides
    `--provider`/`--sub`, resolves it in the scope through `end_users` and `end_user_apps` to one person and their
    account root's sign-in in the wallet directory, and erases their `end_user_apps` rows with the rest.
  - **The partner guide** (L12): `integration.md`'s `sub` row, its Support ID paragraph, rule 2 ("only together with
    your `aud`"; one app with both web addresses to know one user across two of your own sites) and the Privy table.
- **Address impact: none**, and checked, not only argued. Wallets come from the on-chain path (scope, provider, the
  login's own sub, key index) and the MPC; nothing in this piece reads or writes a path, a key or a derivation input,
  and `sub` feeds no derivation anywhere (searched: `identitySub`'s and the new functions' only callers are the mint,
  the directory, Passport Home's root read, the email and name shares and the erase script; none reaches a session
  path, the CKD request, the vault's derivation or the contract). `git diff next -- contracts packages/core/src/
  derivation* packages/web/src/vault` is empty. Tests: `app-user-ids.test.ts` compares what `/v1/login` relays for one
  person on an app of before, before and after its scope is marked, and on a new `'app'` app (identical, and none of
  it names the app, its mode or a `u1_` value); `app-user-ids.spec.ts` (e2e) signs one person in on an app of before, then on two new apps of the marked scope and on
  the first again: all four give the same Stellar, EVM and NEAR addresses, equal to literals this stack derived for
  that person and scope on `next` @ e59e9c64 before the change. An existing app's `sub` and Support ID are unchanged
  across the migration (`migration-0030.test.ts`, through the API's own reads and code, and the core literals).
  What becomes final when this ships is the per-app ID's layout, which partners will store.
- **Every consumer of `sub`, found by search, in both modes:** the mint (by mode, above); `/v1/login`, `/v1/sessions`
  and the e2e stack's mocked `/v1/login` (by mode); the vault and SDK (`hana.supportId`, `IDENTITY_SUB_RE`,
  `supportIdFromSub`: same format, unchanged); the email consents and the name shares (scope-level, unchanged); Passport
  Home (`home/root.ts`, devices, revoke, profile, login: scope-level, unchanged); the wallet directory (`end_users`
  scope-level; `end_user_apps` per app); the console's Users screen and the admin's users and Support ID lookup (read
  the scope-level `end_users` only: unchanged, so they can't find an `'app'` app's codes yet, below); usage and the EVM
  sponsorship limits (keyed by the internal id `hu_`, not `sub`: unchanged); the erase script (both); the demo page's
  sample (wording true in both). Recovery and sessions don't use `sub` (they use the path and `sid`).
- **To confirm (the Tech Lead):**
  1. **The insert trigger is stricter than the spec's two triggers**: an insert whose mode isn't the mark's is refused,
     so a plain `INSERT` (the default `'scope'`) on a marked scope fails, and a replacing insert or an upsert can't
     change an existing app's mode. A database dump restores triggers after its rows (as `d1-move`'s import relies on),
     so a legitimate `'scope'` app on a marked scope still restores; untried against a remote D1 export.
  2. **A `'scope'` app on a marked scope gets `end_user_apps` rows too** (with the scope's IDs), so P7's panel can list
     every app of the scope the person used, as B6 describes; the spec's text could be read as `'app'` apps only.
  3. **Beyond the spec, `end_user_apps` is held by a trigger** (the app is on the person's scope, and that scope is
     marked) and its Support code by a CHECK of Crockford's alphabet.
  4. **The staff Support ID lookup can't find an `'app'` app's codes until P7**, and Passport Home shows the person's
     scope-level code while the partner's page and our approval window show the app's own: a person with both may read
     out either. Recommended: mark a real network's scope and create its partners' apps only once P7 is deployed;
     until then `uid-erase … --support-id <code>` (a dry run changes nothing) resolves a code by hand and prints the
     person's scope-level IDs to the operator, who holds `IDENTITY_SUB_KEY` anyway.
  5. **The erase script also takes the scope-level User ID and Support ID** (the spec says "as well as today's forms";
     today's only form was provider and sub), and refuses a Support ID several people share in the scope.
  6. **The admin portal shows the mode** on each app's page ("User IDs": "Its own: …", "The scope's: …", with a note
     that the lookup doesn't find an app's own yet); the spec's A11 doesn't list it. The console shows nothing new: its
     Users screen still lists the scope-level User ID as "User ID"; P7 relabels it "User ID (all your apps)".
  7. **An app with any mode but `'scope'` keeps its scope** (fail closed); a `'scope'` app's scope change is left to the
     older rules (no code moves an app; the spec fixes only `'app'` apps').
  8. **`HOT_DB_SCHEMA` stays 9**, as P0 left it: the API needs 0030 before it deploys (it reads `apps.user_ids` in
     every app read), and `operations.md` says so with the deploy steps and a check.
  9. ~~**The ledger's `app.created` row doesn't record the mode**~~ Done after PR 148's review (below, item 8): it
     records `userIds`; P4's create should write it the same way.
- **Found in the spec:** B7's SQL re-creates `scopes_app_user_ids_one_way`, which 0026 already has (P0): not
  re-created. B3's "the partner portal's per-app User ID" has nothing to show before P7: nothing built. B3's test
  "a token minted for an existing app before and after the migration has the same `sub`" can't run as worded (this
  build's mint reads the new column): built as the migration test through the API's own reads and code, the core
  literals and the e2e addresses pinned from `next`. A `'scope'` app's scope change isn't covered by B7 (point 7).
- **Also:** the admin portal's signing-settings rows already overflow at 390 px for long text (before this change too,
  in `before-admin-app-signing-390-*.png`): not fixed here.
- **After PR 148's review (2026-11-25)**, on the same branch. Nothing high or medium; the eight low points and notes:
  1. **An `'app'` app can't be moved by a replacing insert or a delete-then-insert.** `apps_user_ids_insert` also
     refuses an insert that would give an existing app whose mode isn't `'scope'` another scope (a REPLACE fires no
     UPDATE trigger), and a new trigger `apps_user_ids_no_delete` refuses a hard delete of such an app **and of any app
     on a marked scope** (beyond the review's ask: deleting an app of before there and inserting it again would give
     it the mode `'app'`, changing its users' IDs). Checked: no code hard-deletes an app (apps are soft-deleted; the
     only `DELETE FROM apps` are two tests on unmarked scopes and before 0030; `d1-move` imports into an empty
     database). A future rebuild of `apps` is unaffected (a DROP TABLE's implicit delete fires no trigger) but must
     re-create the four triggers. Tests in `migration-0030.test.ts`.
  2. **`end_user_apps` rewrites both IDs with every write**, as `end_users` does, and its CHECK takes any `u<digit>_`
     prefix (`GLOB 'u[1-9]_*'`), so the documented `u2_` re-key neither leaves stale IDs for people who sign in again
     nor fails the directory's batch. People who never sign in again keep the old IDs: the re-key's runbook
     (`operations.md`, "Sub key leak") now says to recompute them with `end_users.token_sub`, whose own 0011 CHECK
     still says `u1_` and needs its own migration then. Test: a re-write with another key changes both, keeps
     `first_seen_at`.
  3. **The partner guide no longer promises** that Journear's support finds an `'app'` app's Support ID: until P7, send
     the user's `sub` with it.
  4. **To confirm (the Tech Lead), for P7:** Passport Home shows the person's scope-level Support ID, the code every
     `'scope'` app on the scope and the network hold, so a person who reads it out to an `'app'` partner hands that
     partner a 40-bit join key (by their own action; the addresses match anyway). Not changed here. Recommended for P7:
     Home labels the code as Journear's own ("Your Journear Support ID: give it only to Journear or {Network}"), or its
     line explains that each site has its own.
  5. **The "proven wallets are the same on every app" test is dropped**: it fed one random key to every mint, so it
     couldn't fail on a path change, and is no longer cited as evidence. The evidence stays the relayed derivation
     inputs (API) and the addresses pinned from `next` (e2e).
  6. **`end_user_apps.app_id` references `apps(id)` with ON DELETE CASCADE**, as `name_shares` does. Thought through with
     item 1: the delete trigger makes every app that can have rows (an app of a marked scope) undeletable, so the
     cascade never removes rows while the trigger stands; it only keeps a row from naming an app that doesn't exist
     and would clean up after a future, deliberate hard delete. A soft delete cascades nothing, so the 30-day purge is
     unchanged.
  7. **The per-login write's row reads are pinned** (`app-user-ids.test.ts`): 7 on an app of a marked scope, 3 on any
     other app (the join finds no mark), the same on a repeat, with other apps and people present.
  8. **`uid-erase --support-id` reads look-alikes** as the staff lookup does (console-core `parseSupportId`: any case,
     spaces and dashes, I and L as 1, O as 0). **The `app.created` ledger row records `userIds`** (no ledger rebuild:
     `detail_json` is free JSON): `createApp`'s commit predicate now also holds the mark it read, so a mark set
     between the read and the batch commits nothing (`version_conflict`) rather than a row naming the other mode;
     `app:create` holds it in its insert (a raced mark inserts no app, and the key's insert stops the write).
  9. **To confirm (the Tech Lead):** a remote D1 export's order (rows before triggers) is untried; `operations.md`'s
     account move now starts with a rehearsal of `d1-move` on a fixture holding an app of before (`'scope'`) on a
     marked scope, before the move.
- Note 2026-11-26 (D928): **confirmed by the Tech Lead** ("ok", PR 148's screenshots): the rule as built, as put
  (each app created on a shared wallet from now on gets its own User ID and Support ID for the same person; apps of
  before keep theirs; wallet addresses unchanged; partners can still match by wallet address; the network's owners
  see one person across apps in P7) and the admin portal's row "User IDs. Its own: …" (point 6, in part). Point 4's
  gap is closed by P7 (D925), and the review's point 4 (Home's code) by D925's label, which D928 also confirms.
  **Still to confirm**: points 1, 2, 3, 5, 7 and 8, the rest of point 6, point 4's recommendation on when to mark a
  real network's scope, and the review's point 9 (D928's list).

