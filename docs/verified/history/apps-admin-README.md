# Verification history: `apps/admin/README.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-10 (branch `docs/deployed-round2`, docs only: live on sandbox-dev since M4, from the deploy record; nothing else re-checked);
- 2026-12-03 (branch `feat/staff-directory-rate-limit`, after the review of 8959e05b, not merged, not deployed: the broad-search wording (a filter alone, a support reference, each Next page), both end times on Your account, the unknown limit's title, D951);
- 2026-12-03 (branch `feat/staff-directory-rate-limit`, the Tech Lead's option a, not merged, not deployed: the broad-search limit's refusal words, title and `limitKind`, Your account's third count, the search box's hint, the preview's broad-search states, D951);
- 2026-12-02 (branch `feat/staff-directory-rate-limit`, after PR 183's review, not merged, not deployed: the look-up limit's refusal words and `limitKind`, Your account's two counts, the time said once on the Users screen, the "still trying" Alerts label, the preview's call states, D951);
- 2026-12-02 (branch `feat/staff-directory-rate-limit`, from `next`, not merged, not deployed: the read limit of 300 in any 5 minutes, the daily alert now the issuer's (its two Alerts labels), Your account, D951);
- 2026-12-02 (branch `feat/console-legibility-users-list`, not merged, not deployed: the Users screen lists everyone 25 a page on opening, D947; the console's text scale, D946);
- 2026-11-26 (branch `feat/widget-frames`, not merged, not deployed: frame-only web addresses on the app page, the add form's tick box, Make it frame-only and its route, the queue's mark, the emails' "Where it works" row, D934);
- 2026-11-26 (branch `feat/owner-confirmation`, after PR 159's third review: the confirmation notice retried for 7 days, `notice_not_sent`, the queue's notice states, D931);
- 2026-11-26 (branch `feat/owner-confirmation`, not merged, not deployed: the owners and the Confirm link in the change emails, the four-eyes staff emails, the confirmation's notice, the Platform queue's two new sections and the staff confirm route, D931);
- 2026-11-25 (branch `feat/platform-screens`, not merged, not deployed: the platform's panel, Activity and Platform queue, the app's platform marks, the mainnet demo's shared-wallet warning, one email per platform request, the preview's platform data, D930);
- 2026-11-25 (branch `feat/app-user-linking`, not merged, not deployed: the Support ID lookup's per-app codes, "Matched" and "This person on each app", the User IDs row's words, D925);
- 2026-11-25 (branch `feat/platform-keys`, from `next`, not merged, not deployed: the org page's Platform keys panel, the platform key notices and the freeze mirror's check, the preview's `/api/orgs/:org/platform`, D918);
- 2026-11-25 (branch `chore/tidy-1125`, from `next`, not merged, not deployed: the Signing settings rows stacked at phone width, `design.test.ts`, D922);
- 2026-11-23 (branch `feat/partner-labels-storage`, not merged, not deployed: "Partner labels", D894: the screen, its tools and switches, the label notice, the blocked mail, the System status tile, the Feed and notices count, the preview set);
- 2026-11-23 (branch `feat/evm-relayer-auto-resume`, from `next`, not merged, not deployed: the Gas sponsorship tile's pause for money that restarts by itself, its Check again (`GET /api/status?fresh=1`, at most once per 10 s), the old-reading note, the preview's new scenarios, D890);
- 2026-11-19 (branch `feat/admin-gas-sponsorship-wording`, from `next`, not merged, not deployed: the System status row and the preview's "Gas sponsorship" page at `/gas-sponsorship/84532`, D879);
- 2026-11-19 (branch `test/e2e-admin-portal`, not merged, not deployed: Security & monitoring's security events in words with their playbooks; the waiting-transactions row of a slot used by someone else's transaction; the portal in the local e2e stack, D873);
- 2026-11-19 (branch `fix/neon-compute-wakeups`, after review: the partial-month tile; from `next`, not merged, not deployed: the Neon compute tile, the ledger and 5-minute tiles with `usage.neonPlan` and `admin.opsEveryMinutes`, the page's Hyperdrive call, D872);
- 2026-11-18 (branch `feat/admin-evm-sponsor`, from `next`, not merged, not deployed: the Free network fees tile in the checks table and the preview's fee scenarios, D843);
- 2026-11-12 (branch `feat/admin-near-relay-tile`, not merged, not deployed, after its security review: the NEAR relay row's Unknown for an unparsable balance, a malformed missing key counted);
- 2026-11-12 (branch `feat/admin-near-relay-tile`, not merged, not deployed: the NEAR relay tile in the checks table, the budget's note, the preview's relay scenarios, D784–D786);
- 2026-11-12 (branch `feat/journear-new-mark`, not merged, not deployed: the new mark in the nav's white lockup, synced by `sync-brand`, outlined, D789);
- 2026-11-12 (branch `feat/journear-design-admin`, not merged, not deployed: the SPA on the Journear Passport design system and names, "Design", `sync-brand` with `components.css` and the lockup, `test-spa/design.test.ts`, the usage report's columns lined up with their headers, D765);
- 2026-11-12 (branch `feat/journear-design-email`, not merged, not deployed: the mails' names and the subject prefix, the Journear look from `@hana-id/brand/email`, D765);
- 2026-11-11 (branch `feat/designed-digests`, not merged, not deployed: the feed's digests designed, the `rows` block and `rowTime`, D704; after review: the row count, the HTML budget, `cut`, the error-level log; the rows in plain words);
- 2026-11-11 (branch `feat/admin-pending-invites`, not merged, not deployed: the Organisations page's "Pending invites" panel, `GET /api/invites/new-orgs`, `test-spa/pending-invites.test.ts`, D696; after the dry run: "Create an app" refreshes the Apps table in place, the Invites panel's Revoke on open invites only, `passkeys_required`'s words, readable times in email sentences, `test-spa/onboarding.test.ts`, D697; the gate's words for a network that keeps it, D698; the designed partner security notices, D699, D700);
- 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: the invite's logo and unlinked paragraphs, D685, D687);
- 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: the invite's designed HTML part, D672, D674);
- 2026-11-10 (branch `feat/partner-onboarding`, not merged, not deployed: "Register a scope for this organisation", the staff "Propose origins" help, `ux.test.ts`'s `scope:register` rule changed, D651, D652);
- 2026-11-10 (branch `fix/testing-1110`, not merged, not deployed: an alert's "Details and deliveries" shows the latest result per channel above the last 20 rows, D570);
- 2026-11-09 (branch `feat/email-login-9`, not merged: the Email login screens, D446, D448);
- 2026-11-09 (branch `chore/status-access-followups`: System status's NEAR RPC tile, one line per endpoint the API can use, the calls per load and the preview's `critical`, D435's note; the Access session's length, D437);
- 2026-11-06 (branch `feat/user-events-retention`: the Users detail and Support ID lookup's events kept 24 months and their empty state, the Retention screen's user events rows, D433);
- 2026-11-06 (branch `feat/hana-brand`: "Brand", the SPA in Hana's brand, `public/fonts`, `sync-brand`, the amended source check, D426);
- 2026-11-06 (branch `feat/admin-system-status`: the System status page, its checks, budget and preview scenarios, D425);
- 2026-11-06 (branch `fix/session-expiry-ux`: the sign-in's end said as such, Try again, the warning before `exp`, `GET /api/me` `accessExp`, `/signed-in`, the preview's `PREVIEW_SESSION_MIN`, `session.test.ts`, D424);
- 2026-11-06 (branch `feat/admin-ux-redesign`: the grouped nav and screens, "UI principles", the local preview, `ux.test.ts`, D420);
- 2026-11-05 (branch `feat/sandbox-dev-dashboard-blocks`: email through SendGrid, D401);
- 2026-11-05 (branch `feat/deploy-check-all-workers`: `run deploy`, stamped with the build id, read by `deploy-check` from the deployed version, D406);
- 2026-11-05 (branch `feat/batch-c-15-screen`: the Support ID lookup screen, `src/support.ts`'s email join, the SPA tests, D399);
- 2026-11-05 (branch `feat/batch-c-8b`: written with the Users screen, D388–D392).
