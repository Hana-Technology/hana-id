### D894. Partner labels live in D1 as guarded changes of their own table, with a staff veto and no required review; delivered only by a fresh `GET /v1/app`, nothing rendered yet
- Date 2026-11-23 · Status: the staff veto (option 1) **decided by the Tech Lead 2026-11-23** ("go with 1"); the rest of
  the design decided while building, within D892's adopted recommendations, **to confirm** (the list at the end) ·
  Built: `apps/api/migrations/0025_partner_labels.sql`; `apps/api/src/labels/` (`sql.ts` the predicates, `store.ts`
  views and the plan read, `document.ts` parse, network rule, preview and diff, `propose.ts` ConsoleRpc's list,
  preview, propose and remove, `lifecycle.ts` notices, ack and cancels, `staff.ts` the feed, Block, Allow and the
  switches, `cron.ts` activation and lapses, `drift.ts`, `deliver.ts`); `rpc/console.ts` and `rpc/admin.ts` (the new
  methods; `cancelChange` / `cancelChangeByLink` take an `lc_` id); `handlers.ts` (`partnerLabels` in `GET /v1/app`);
  `index.ts` (the hourly job); `env.ts` `PARTNER_LABELS`; `scripts/gen-wrangler.ts`; `packages/env` (`partnerLabels`,
  `partnerLabelsProblem`); `packages/console-core/src/labels.ts` (inputs, views, `LABEL_STORE_LIMITS`), `layouts.ts`
  (`labelChangeDigest`, domain `hana-id/label-change/v1`), `ids.ts` (`lc_`, `pl_`), `types.ts` (two step-up kinds,
  three security event kinds, the RpcCode `label_invalid`), `rpc.ts` (`changeIdInput` takes `gc_` or `lc_`),
  `audit-words.ts`, `staff.ts` (two org-less staff actions); `packages/core` (the `./partner-labels` subpath,
  `previewLabelDocument`, `LABEL_STELLAR_NETWORKS`, `AppConfig.partnerLabels`); `packages/web/src/vault/partner-labels.ts`
  (the vault's type and pure check, called by nothing); `apps/console` (`actions.ts` kinds `labels.set` and
  `labels.remove`, `audit.ts`, migration `0004_label_step_ups.sql`); `apps/admin` (the staff screen, its tools, the
  notices, the blocked mail, the status tile: below); `apps/e2e` (the lane's labels and the hand-test scenarios).
- **The Tech Lead's decision (option 1, "Staff veto, no required review").** Asked whether a person at Journear must review
  each label change during its 24-hour wait, the Tech Lead chose, in their words, "go with 1", of: "1. Staff veto, no
  required review … Each label change appears in the staff feed during its 24-hour wait, showing exactly what users
  would see. If nobody objects, it goes live. If someone does, one press blocks it. … It can be tightened later with no
  rebuild. If a partner abuses it, required review can be switched on for that partner or for everyone." Their reason:
  "having to review everything is a burden on our time", and other providers (Privy and others) let apps write free text
  with no review at all. **Accepted risk:** a mildly misleading phrase that passes piece 1's text rules can go live if
  nobody looks during the wait. What bounds it: the phrase is one short object phrase in a sentence Journear builds,
  always attributed ("{App} says: …", "These are {App}'s words. Journear hasn't checked them.", piece 3); the real
  amounts, recipients and every warning still show beside it; the org's security contacts get the notice with a cancel
  link; staff get a security event when a change is proposed and when it goes live; staff can block it at any time,
  switch the org's labels off, or require review for that org or for everyone, all without a deploy.

#### Where it lives (option B of the proposal)
- **`partner_labels`**: an entry, one document's place, owned by one org in one scope (so one environment, D51), never
  moved (trigger). Removal (`removed_at`) is final; staff's entry switch is `off_at` (+ `off_version`).
- **`label_changes`**: each version of an entry's document: the TEXT exactly as proposed, its schema version
  (`journear-labels/1`), its sha256 and size, what it describes (`context_key`), the apps it is attached to (1–8, each a
  live app of that scope and org, checked by trigger at insert), the version in force when it was proposed
  (`previous_id`: the diff and piece 3's "changed on {date}"), who proposed it (the member and the API-verified step-up
  `sub`) and the lifecycle columns. What a version says and where it applies are written once (trigger); rows are kept
  60 months (trigger, as `app_changes`). No column claims the contract's code was checked: reading the code hash is
  piece 5, and the matcher still requires it equal at match time.
- **`label_controls`** (`'*'` or an org: `labels_off`, `review_required`, `version`) and **`label_control_log`**
  (append-only: every switch of every target, entries included, with the staffer and the note).
- `scopes.labels_version`: bumped by every label write in the scope (proposal, removal, cancel, block, allow, lapse): the
  compare-and-swap version and part of the step-up's nonce. `security_events` gains `label_proposed`, `label_blocked`,
  `label_live` (rebuilt as 0023 and 0024 did). Console `pending_actions.kind` gains `labels.set`, `labels.remove`
  (console migration 0004, the table rebuilt; rows live 5 minutes).
- Why a table of its own and not `guarded_changes`: that table's `app_id` is NOT NULL and its kinds are a CHECK, while a
  label version is on a scope and several apps; widening it means rebuilding the table every guarded change, origin row
  and drift query reads. The lifecycle is the same one, written for the new table: the same commit-point writes
  (`app_changes` first, `changes/cas.ts`), the same step-up check (`changes/step-up.ts`), the same notice, ack, cancel
  link, 7-day lapse and hourly job. No change to the contract, to how owners are proven (the API's step-up check,
  unchanged, with a new nonce layout for the new change) or to the vault's trust model.

#### States (a version's `state`, computed from its row, the clock and the switches)
- `proposed` (no notice yet) → `announced` (the admin Worker's notice was accepted; in force at `active_from` = the ack
  + `appChangeDelayMs`, 24 h in production, 60 s on sandbox-dev; never a waiver) → `in_force`; or, when review is
  required for its org or for everyone and no staff member allowed it, `waiting_review` once its time came.
- Ends: `cancelled` (an owner, or the emailed link, while it waits), `lapsed` (not announced within 7 days of its
  proposal, or still held for review 7 days after its time), `blocked` (staff, before or after it took effect),
  `replaced` (a newer version of the entry took effect; the hourly job then ends it), `removed` (the owner removed the
  entry). Switched off is not a state of a version: an entry is served only while no switch (its own, its org's,
  everyone's) is off; the view says which (`off`) and whether it is served now (`served`).
- In force (`labels/sql.ts` IN_FORCE): recorded `active` by the hourly job, or pending, announced, its time passed and
  no review hold. An entry's document is its newest version in force. Nothing waits for the hourly job: delivery uses the
  predicate (as origins and policies do, D701).

#### Who can do what
- **Propose** (`ConsoleRpc.proposeLabels`, through the console's step-up kind `labels.set`; no screen yet, piece 4):
  exactly who may propose an origin or a policy today, an on-chain `Owner::Oidc` of the scope, with a Google step-up the
  API verifies itself, whose nonce is `labelChangeDigest` over the signer, the scope, the entry (`""` for a new one), the
  document's sha256, the sorted apps and the scope's `labels_version`. Refused in order (writing nothing, the token not
  used): the switch off (`env_mismatch`); the parser's and text rules' problems (`label_invalid`, each "code at path:
  message", the parser's stable codes and plain messages, at most 20); a network other than the scope's environment's
  (`label_invalid`, `wrong_environment`: test scopes describe the NEAR test network or the Stellar test network, live
  scopes the main ones); piece 1's refusals of a context Journear reads itself (known tokens, reviewed contracts,
  standard methods: `journear_reads_this`, `reserved_method`); a scope not of the org; an entry not of the scope, removed,
  or switched off by staff (`forbidden`: ask Journear first); an app not a live app of the scope in the org, or listed
  twice; a version already waiting for the entry; another live entry of the scope describing the same contract; the
  limits (below); the version, the nonce, the owner, the token's single use. The same document on the same apps as the
  version in force is a no-op (`noChange`, nothing written, the token not used).
- **Preview** (`ConsoleRpc.previewLabels`): every check above but the step-up and the write; answers the preview (for
  each format: the line "{App} says: …", the sentence's parts marked whose words they are, the rows; with example
  values, built by the matcher's own renderer, `previewLabelDocument`), the sha256, the size and the version. The
  console's `labels.set` builds the step-up from it and shows it on the confirmation page.
- **Remove** (`ConsoleRpc.removeLabels`, step-up kind `labels.remove`): the same proof (the nonce over the entry and the
  version, no document), immediate: the version in force ends, a waiting one is cancelled; it only ever returns the window
  to the plain view.
- **Cancel** a waiting version: an owner (`ConsoleRpc.cancelChange`, no step-up, as for guarded changes), the emailed link
  (`cancelChangeByLink`, its token's hash: the console's `/cancel/lc_…#t=` page and `POST /api/cancel` take an `lc_`
  id, its audit row names the entry and no app, and opening the link alone changes nothing). **Staff never cancel a
  label change; they Block it** (decided after the security review, to confirm): `AdminRpc.cancelChange` and the
  admin's `POST /api/changes/:id/cancel` refuse an `lc_` id ("Staff don’t cancel request label changes. Open it on
  Partner labels and use Block this change, with a note."), so every staff stop has its note and audit row first.
  `expediteChange` and the guarded notice's `ackNotice` take a `gc_` id only.
- **Announce**: only the admin Worker's notice cron (`AdminRpc.labelNotices` → email the security alias and every
  security contact, each with the preview, the diff and the cancel link → `AdminRpc.ackLabelNotice`, `system` actor only,
  after every send was accepted). No staff expedite exists for labels.
- **Staff** (`AdminRpc`, through the admin portal; each tool recorded in the staff audit log first, no row no action, and
  applied only while the change is as the page showed it: the scope's `labels_version` and the state): **Block this
  change** (a note of 10–300 characters, required; any version proposed, announced, held or in force; one in force stops
  being served at once and any older version of the entry still in force ends with it (`end_reason`
  `blocked_successor`, shown to staff as "Ended when the newer version was blocked: neither shows"), so users then see
  the PLAIN window for those requests, never the earlier labels; final: the partner proposes again, another full wait. A
  waiting version that is cancelled or blocked never replaced anything: the version in force stays); **Allow** (only while review is required and
  the version isn't allowed yet; it lifts the hold and nothing else: its own time still applies); the switches (below).
  Staff never propose or edit a document, and nothing staff do can make a version take effect before its time
  (tested: Allow pressed before the notice or before `active_from`, review switched off while versions wait, and a
  switch turned back on after versions were blocked, replaced, cancelled or lapsed while it was off; none serves
  anything early or anything that ended).
- **Required review** (`label_controls.review_required`, for one org or for everyone, default off): a version whose time
  has come waits for Allow however long, until it lapses 7 days after its time (decided: the partner then proposes again;
  a held change neither goes live by itself nor waits forever; the partner gets a mail saying so). Switching review off
  lets a held version whose time has passed take effect at once (it went through the notice and the delay). **Review
  holds only versions due after it was turned on** (`label_controls.review_since`, after the security review): a
  version whose time had already come when review was turned on stays in force, whether or not the hourly job had
  recorded it, so the outcome never depends on the job's timing (before the fix, turning review on could put a live
  version back to waiting and bring back the older one). The hourly job re-checks the hold in its own activation and
  lapse statements, so a review switch or an Allow landing between its read and its write is never overridden.
- **Kill switches** (`AdminRpc.labelControl`): one entry, one org's labels, every partner label: off at once (the next
  `GET /v1/app` read), and back on (a separate act with its own note) only re-serves versions that passed the guarded
  path, including one whose time came while the switch was off (the staff confirmation says so); a switch never makes
  a waiting version take effect. **While an org's or everyone's switch is off, proposals are refused** (decided after
  the security review, to confirm): "Journear has switched request labels off for your organisation: ask Journear
  security before proposing new ones" (or "…off for now…"), so an org switched off for abuse can't keep mailing its
  contacts and filling the staff feed. An entry switched off refuses its own new versions likewise. Each switch writes `label_control_log` and, for an
  org's or an entry's, the org's `app_changes` (the partner sees it in its audit and the feed's digest).

#### The ledger, the feed and drift
- `app_changes` kinds: `labels.proposed`, `change.announced` and `change.cancelled` with detail `kind: 'label_set'` (the
  cron's lapses carry `reason: not_announced | not_reviewed`), `labels.activated`, `labels.blocked` (with the note and
  `wasLive`), `labels.allowed`, `labels.removed`, `labels.switched_off` / `switched_on`, `labels.review_on` / `review_off`
  (org-level). Security events: `label_proposed` (at the proposal), `label_blocked`, `label_live` (when the hourly job
  records it in force), each once per version, no document text; the feed emails them to the security alias and the org's
  contacts.
- **Drift** (`labels/drift.ts`, hourly beside `changes/drift.ts`): a `drift` event (detail `what: partner_label` and a
  `finding`) for a version in force without the `labels.proposed` row of its exact sha256 and apps or without an
  announcement no later than its `active_from` (`unannounced`: a bare D1 write that skipped the notice or the delay); a
  version in force whose text no longer hashes to its sha256 (`text_changed`; the trigger refuses an in-place edit, so
  this needs the trigger dropped too); an `allowed_at` without a staff `labels.allowed` row (`not_allowed`); a blocked
  version no longer blocked (`unblocked`); a cancelled or lapsed version back to waiting or in force (`uncancelled`,
  added after the review); a removed entry back (`not_removed`); a switch that isn't what its last log row set
  (`control`). Once per finding. An older version un-ended by hand after it was replaced (or ended with a blocked
  successor) is caught only indirectly, when its own ledger rows don't explain it. The hourly job and the drift check
  log a failure at error level (`labels_cron`, `label_drift_detection`) and are thrown like the guarded changes' (after
  the review: they were silent); before migration 0025 is applied they skip with one warning line each.
  **Retention:** a label ledger row (`labels.*`, a `change.*` row of kind `label_set`) is kept while its entry exists
  (`changes/retention.ts`), and `label_changes` rows are not purged at all yet ("kept 60 months" is a floor). **Residual, the same as today's for origins and policies** (docs/security.md):
  someone who can write D1 freely can also forge the ledger rows and the log, and then drift sees nothing.

#### Delivery (`GET /v1/app`) and the vault
- Only on the vault's own read (request `Origin` = `VAULT_ORIGIN`) and only with `PARTNER_LABELS = "on"`:
  `partnerLabels: [{id, changeId, version, sha256, text, effectiveSince, previousEffectiveSince}]`, the requesting app's
  served documents: the entry's newest version in force, the app among its attached apps, the entry's org and scope the
  app's own NOW (a scope moved to another org serves nothing of the old org's), not removed, no switch off, nothing
  proposed, announced, held, blocked, lapsed or cancelled. At most 16 entries; the org's limits keep it under 32 KiB of
  documents per app. Read from D1 on every request (no isolate cache), answered `cache-control: no-store` as every API
  answer; a failed read leaves the field out (no labels), never fails the config. Switch off: no field at all, as before.
- The vault: `AppConfig.partnerLabels` is typed unknown; `verifyDeliveredLabels` (pure) re-hashes each text, requires the
  schema version this build knows, re-parses with the vault's own copy of core's parser and text rules, requires the
  env's network, drops an entry named twice, a malformed one and anything over the cap; a dropped document means the
  plain view. NOTHING CALLS IT YET: piece 3 renders labels and must hold each to a read under a freshness window like
  `POLICY_FRESH_MS` (D62), so a switch or a block reaches users within seconds and a failed read means no labels.
- `@hana-id/core/partner-labels` is imported by exactly two sources outside core, the API's `labels/document.ts` and the
  vault's helper (core's dormancy test now asserts exactly that, and that core's root entry still doesn't export it).

#### Limits (`LABEL_STORE_LIMITS`, to confirm)
- A document 16 KiB (core's `LABEL_LIMITS`); attached to at most 8 apps; an org holds at most 16 entries (not removed);
  an org's documents in force or waiting at most 64 KiB together; the documents attached to one app at most 32 KiB
  together (what its `GET /v1/app` can carry); at most 10 proposals per org in a rolling 24 hours (the org-wide limits
  are checked again inside the proposal's own write, so concurrent proposals in different scopes can't pass them; the
  per-app one is serialised by the scope's version, an app being in one scope); one waiting version
  per entry; one live entry per contract per scope. A staff note 10–300 characters, one line of plain text (no
  control, direction or invisible character). The lapses: 7 days. The
  staff feed: every waiting version, and those proposed or decided in the last 14 days, at most 200. Drift: at most 100
  findings per check and run, 500 versions re-hashed per run. ConsoleRpc costs (hot-DB statements): list 2, preview 1,
  propose 7, remove 6.

#### What each attacker can and cannot do
| Attacker | Can | Cannot |
|---|---|---|
| A hijacked partner console account (a member's session; or an owner's Google account too) | With an owner's Google account: propose labels, which reach users only after the notice to the org's security contacts (with a cancel link), the full delay and the staff feed's wait, in the partner's voice; remove labels (back to the plain view). With a session alone: cancel a waiting change, preview, list. | Propose or remove without an on-chain owner's step-up for exactly that change (the API verifies the token itself); act before the notice and the delay; speak as Journear or claim safety (piece 1's text rules); change amounts or recipients (the window shows the request's own values, piece 3); remove or lower a warning (D892 recommendation 4); reach another org's apps (entries are the org's, per scope, checked at write and at every read); survive a staff block or switch. |
| A hijacked partner page (XSS, a bad dependency) | Send forged requests, as today. | Change any label (they come only from D1 through the console's guarded path); make the vault read labels other than the API's for its own app; forged requests match nothing, or fail a declared constraint (piece 1's matcher). |
| A D1 compromise (or a buggy script with D1 write) | Write any document and mark it in force, skipping the notice, the delay and the staff veto; clear a block or a switch. | Escape drift detection without also forging `app_changes` and `label_control_log` rows (the same residual as origins and policies today); get past the vault's own parser and text rules (they, not the re-hash, bound what can be shown: the attacker writes the hash too, so the re-hash only catches corruption); make the window drop a warning or show values that aren't the request's. |
| A malicious staff member | Block changes and switch labels off (a denial: users see the plain view; the partner is told of a block by email, an org's or entry's switch is in its audit); Allow a held change; turn a switch back on. Every act is in the staff audit log first, with the staffer and the note, and the API's ledger. | Propose, edit or expedite a document (no such staff method exists); make a version take effect before its time or without its notice; make a switch-on serve a version that didn't pass the guarded path. |

#### Rejected
- Reusing `guarded_changes` (above). Storing the parsed document (the server stores the text and the schema version, and
  every reader re-parses with its own parser, D892's versioning rule). Required review by default (the Tech Lead's option
  1). A staff proposal or expedite path for labels (nothing in the threat model needs it; staff only ever turn labels
  off). An "Unblock" for a blocked change (blocked is final; the partner proposes again and waits again). A waiver
  (`no_session`, `loopback`) for label changes. Serving labels on every `GET /v1/app` read, or from the isolate cache
  (only the vault needs them; a switch must reach the next read).
- Address impact: none (nothing signed, decoded or derived changes; nothing is rendered yet).

#### To confirm (with the Tech Lead), as the security review framed them
1. The limits above. 2. The two names: staff say "partner labels", partners read "request labels"; each screen and mail
that uses one explains it once ("the words the approval window shows your users for your app’s requests"; the staff
screen: "…(partners call them request labels)"). 3. A change held for review lapses 7 days after its time (the partner
is mailed). 4. Block is final, no unblock: a mistaken block costs the partner a new proposal and another full wait; the
expected handling is to tell the partner (reply to the blocked mail) and, if it must go live sooner, there is no staff
shortcut by design. 5. Staff Block only, never cancel (decided after the review). 6. Proposals refused while the org's
or everyone's labels are switched off (decided after the review; only an entry switch refused one before). 7. The
staff- and partner-facing sentences (below). 7. The audit titles and security event titles in
`packages/console-core/src/audit-words.ts` ("Request labels proposed", "Request labels blocked by Journear", "Request
labels now shown to users", "Request labels proposed: shown to users after the wait unless Journear blocks them", …).

#### The sentences (from the code, to confirm)
- **Partner notice** (`apps/admin/src/email/messages.ts` `labelsProposed`; to the security alias and every security
  contact): subject "Request labels proposed for {app}"; heading "Request labels proposed", lead "New words for your
  app’s requests are waiting. They are not live yet, and you can cancel them."; body "Someone with owner rights in your
  organisation proposed request labels for {apps}: the words the approval window will show your users for your app’s
  requests, in your app’s name. Unless someone cancels them, they go live {24 hours} after this email. Journear may
  block them if they would mislead users." With staff review on for the org: "…in your app’s name. Journear reviews
  them first: they go live only after Journear allows them, at the earliest {24 hours} after this email, unless someone
  cancels them. If Journear hasn’t allowed them within 7 days of that time, they lapse and nothing changes."; the rows
  Apps, Organisation (its name and id), Scope, Describes, "Change: Set request labels
  ({lc_…})", Proposed at; "What users would see (example values):" each line and its rows; "What changes:" each changed
  line (or "Nothing users see changes: every line stays as it is now."); the button "Cancel this change"; "If you did not
  expect this change, cancel it. The page asks you to confirm; opening the link alone changes nothing. An owner can also
  cancel it in the console."
- **Blocked mail** (`labelsBlocked`, the feed's own mail for a `labels.blocked` row; the `label_blocked` security event
  then goes to the security alias only, so the partner gets one message): subject "Journear blocked a change to request
  labels for {app}"; "Journear blocked a change to the request labels of {apps} ({lc_…}): the words the approval window
  shows your users for your app’s requests. Your users will never see it." (in force: "Your users see the plain approval
  window for these requests from now, without your earlier labels either."; in force while Journear had them switched
  off: "Your users weren’t seeing it: Journear had already switched these labels off. When they are switched back on,
  neither these nor your earlier labels will show.");
- **Lapse mail** (`labelsLapsed`, for a change held for review that lapsed): subject "A change to request labels lapsed
  for {app}"; "A change to the request labels of {apps} ({lc_…}), the words the approval window shows your users for
  your app’s requests, lapsed: Journear didn’t allow it within 7 days of its time, so your users never see it. Nothing
  else changed." and "To try again, change the labels in the console. To ask why it wasn’t allowed, reply to this email
  or write to your Journear contact."; "Journear’s note: “{note}”"; "To ask why, reply to this
  email or write to your Journear contact. To try again, change the labels in the console; the new change waits {24
  hours} again."
- **The console's cancel page** for an `lc_` link: "Cancel this change to request labels", "This cancels the change to
  your app’s request labels announced in the email (the words the approval window would show your users). It never
  takes effect. You don’t need to sign in."
- **The staff screen** (`apps/admin/public/app.js`, "Partner labels" under Security): subtitle "The words partners write
  for the approval window, shown to their users as “{App} says: …”. Every change waits its time after the partner’s
  security contacts are emailed. Nothing is needed for it to go live; block one that would mislead users."; panels
  "Waiting" (soonest live first), "Decided in the last 14 days", "Switches"; on a change, "What users would see (example
  values)", "Compared with what users see now", "Staff tools". States: "Waiting for the notice email", "Goes live {time}",
  "Waiting for a staff Allow", "Live", "Blocked by staff", "Cancelled by the partner", "Lapsed", "Replaced by a newer
  change", "Removed by the partner". Tools: "Block this change" (note label "Why (the partner is sent this note; it is
  kept in the audit log)"; confirm "Block this change? Users will never see it, and the partner is told Journear blocked
  it." or, in force, "Block this change? Users stop seeing it at once, and the partner is told Journear blocked it.");
  "Allow" (confirm "Allow this change? It goes live at its time, or at once if its time has passed."); "Switch these
  labels off" (confirm "Switch these labels off? Users of these apps see the plain approval window, without the
  partner’s words, until staff turn them back on.") and "Turn these labels back on" ("…A version that passed its wait
  shows again, including one whose time came while switched off; a change still waiting keeps waiting."; the org's and
  everyone's say the same of versions); "Switch every partner label off" / "Turn every partner label back on"; "Require review for
  everyone" / "Turn review off for everyone"; one organisation's four switches by its id. A stale page: "This change moved
  since you opened the page (someone may have acted, or it went live). Nothing was done. Reload the page and look again."
  Every staff sentence passes the portal's plain-words checks (`test-spa/labels.test.ts`, D853, D879).
- **Feed and notices**: "Partner label changes waiting" with the count and a link. **System status**: the tile "Partner
  labels" (group Partners): OK with no switch off; a warning "Partner labels are switched off {for everyone | for N
  organisations}; N sets of partner labels are switched off", with "{who} see the plain approval window, without the
  partner’s words. To turn a switch back on, open Partner labels."; review on is a detail line; Unknown when the API
  can't be read or is older.

#### For piece 3 (requirements recorded after the security review, not built now)
- Labels are used only from a fresh read, as policies are (`POLICY_FRESH_MS`, 10 s): a switch or a block reaches users
  within seconds, and a failed read means no labels.
- When two delivered entries describe the same contract (the server refuses it; a D1 write could make it), drop both.
- App names can be renamed at once, outside the 24 h wait, while staff reviewed the preview under the old name: decide
  in piece 3 whether an `app.renamed` of an app with labels is flagged in the staff feed (or holds its labels).
- `label_live` can arrive up to an hour after a label actually goes live (the hourly job records it; delivery uses the
  predicate): say so on the staff screen, or record it at the first served read, in piece 3.
- Each screen and mail that names "partner labels" or "request labels" explains the name once (checked now for the
  staff screen, the Feed and notices panel, the notice, the blocked and lapse mails and the cancel page).
- Test note (optional now): run the partner-labels e2e in its own lane, or add a lane action that drains the feed with a
  capturing sender after label scenarios, then restore the strict "Caught up" check in `admin-portal.spec.ts` (loosened
  to `expectFeedsRead` in this branch; reviewed as legitimate); that would also cover the blocked mail end to end.
- Note, 2026-11-23 (D896, built in piece 3 and amended after PR 123's review): the freshness window, the duplicate
  drop and the `app.renamed` recommendation are in D896. **For piece 4** (recorded by that review): the console's
  preview must warn a partner that declaring a payment format turns every payment, and every value-moving classic
  operation, to an account outside its address book red in its users' windows.
- Note, 2026-11-23: piece 4 is D899 (the console's Request labels tab, its warnings and review; `listLabels` and
  `previewLabels` gained read-only fields).

