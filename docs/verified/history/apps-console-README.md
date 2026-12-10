# Verification history: `apps/console/README.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-07 (branch `fix/frozen-org-note`, from `next` @ `5c3e28bb`, merged with `next` @ `c09b9e6d`, not merged, not deployed: "Phone width": an app's name wraps anywhere, D970);
- 2026-12-04 (branch `feat/longer-stay-unlocked`, from `next` @ `39678870`, not merged, not deployed: **Login & sessions**' two fields, their wording and the two exceptions to validate-on-blur, D967; nothing else re-checked);
- 2026-12-02 (branch `feat/console-scope-page-wording`, from `next` @ `b5be89ed`, after PR 184's review fixes, not merged, not deployed: the scope page is the **Wallet settings** page everywhere and a scope is "wallet settings" in what partners read; the 5-owner line; the preview's `owner` scope has an unlocked change; D955);
- 2026-12-02 (branch `feat/console-on-chain-owner-wording`, merged with `next` @ `eeaa7d25`, not merged, not deployed: the preview's `near-chain-owner` scenario, D954);
- 2026-12-02 (branch `fix/console-param-ids`, from `next` @ `519bafc7`, not merged, not deployed: "The SPA's rules" ids from the address, emailed links' wording and token, `apiPath`, `withQuery` and `ApiPath`, the error boundary, `web/src/route-ids.tsx` and `web/src/boundary.tsx` in "Layout", the preview's demo action and scope ids in their real shapes, D952);
- 2026-12-02 (branch `fix/console-react-router-advisories`, merged with `next` @ `29e19ec5` (PR 178), not merged, not deployed: `web/` on React Router 7 (`react-router` 7.18.5 in place of `react-router-dom` 6.30.6), `web/src/router.tsx`, D948);
- 2026-12-02 (branch `feat/console-legibility-users-list`, not merged, not deployed: the console's text scale and the sidebar's address wrapped, never cut, D946);
- 2026-11-26 (branch `feat/widget-frames`, after PR 162's second review: the refusal counts only addresses in force; removals never refused);
- 2026-11-26 (branch `feat/widget-frames`, not merged, not deployed: frame-only web addresses on the Web addresses (origins) tab, the `origin.add` tick box, `POST …/origins/frame-only`, the waiting list, the review and the confirmation page, the preview's widget app, D934);
- 2026-11-26 (branch `feat/owner-confirmation`, merged with `next` after PR 158: the confirmation page's back link and sign-in note and the fresh sign-in's line name the tab "Web addresses (origins)", D931);
- 2026-11-26 (branch `feat/platform-screens`: the tab and its heading "Web addresses (origins)", the Tech Lead's choice, D930);
- 2026-11-26 (branch `feat/owner-confirmation`, not merged, not deployed: the confirmation page, the removal page, `origin.confirm` on the fresh sign-in's page, the Web addresses tab's Check and confirm, the preview's `staff-proposer` scenario and pages, D931);
- 2026-11-25 (branch `feat/platform-screens`, not merged, not deployed: the platform's screens, the Web addresses tab, the Users intro's wording, phone width, the preview's platform apps and activity, D930);
- 2026-11-25 (branch `feat/app-user-linking`, not merged, not deployed: "Users": the linking view for owners, the "(all your apps)" labels, D925);
- 2026-11-25 (branch `feat/platform-keys`, from `next`, not merged, not deployed: "Layout"'s platform key files, the preview's platform keys answers and demo actions `act_demo_key_add` and `act_demo_key_confirm`, D918);
- 2026-11-25 (branch `feat/platform-actor`, not merged, not deployed: the Audit's and a waiting change's words for the `platform` actor, the preview's platform rows, D916);
- 2026-11-12 (branch `feat/journear-new-mark`, not merged, not deployed: the new mark, the lockup drawn from `@hana-id/brand`'s `LOCKUP`, outlined, D789);
- 2026-11-12 (branch `feat/journear-design-console`, not merged, not deployed: the SPA on the Journear Passport design system, "Brand" and "Patterns" below, D765: its tokens, component classes, self-hosted Archivo and IBM Plex and the Journear lockup; toasts, the save bar, setting rows, choice cards, validate on blur, the stats strip; the names users read);
- 2026-11-11 (branch `fix/console-email-login-flow`, not merged, not deployed: a fresh sign-in returns to the page that started it, D711; the Email login tab's live state, its plain wording and **Ready to execute**, the scope page's re-read at an unlock, D713; the preview's `unlocking` email state; after review: Execute's line when this app's email login is off, "any owner can execute it" on the scope page, no re-read loop on an inconsistent answer);
- 2026-11-11 (branch `docs/partner-start-here`, not merged, not deployed: the "No apps yet" page asks for the owners' Google accounts and a security contact instead of a Google client, and points testers at email sign-in, D707; "An app's page" describes the Email login page as built, correcting the 2026-11-10 note below);
- 2026-11-11 (branch `fix/console-users-table`, not merged, not deployed: the Users list in a card like every console table, its ids kept whole, its wallets shortened with a copy each, the header band's rounded corners, the preview's user detail);
- 2026-11-11 (branch `feat/designed-digests`, not merged, not deployed: "Audit": the titles and details' words from `@hana-id/console-core/audit-words`, shared with the feed digests, every code titled, a null field as "none", D704);
- 2026-11-11 (branch `fix/console-getting-started`, not merged, not deployed: "An app's page": changes in force never shown as waiting, the re-read at the next effective time, the snippet's environment, the install line's version, the Audit's details; the Users screen from the manifest; D701–D703; after review: "waiting" on the server's clock, "Unnamed app");
- 2026-11-10 (branch `feat/partner-onboarding`, not merged, not deployed: the phone-width header and tables; Origins and Signing for an owner who isn't an on-chain owner, the preview's `not-chain-owner` scenario, D652);
- 2026-11-10 (branch `fix/testing-1110`, not merged, not deployed: the app's Email login page no longer has a "Scope" row in its facts; corrected 2026-11-11: step 2 still names the scope's email client, `email:<scope id>`, and links the scope's page, see "An app's page");
- 2026-11-09 (branch `feat/email-login-9`, not merged: the app's Email login page, D444, D447);
- 2026-11-06 (branch `feat/hana-brand`: Hana's brand, its tokens, fonts and mark, "Brand" below, D426);
- 2026-11-06 (branch `fix/session-expiry-ux`: the session's end mid-task, the banner, the warning before the 12 h end, `GET /api/me` `sessionExpiresAt`, the preview's two session scenarios, D424);
- 2026-11-06 (branch `feat/console-ux-redesign`: the SPA's layout, error display and the local preview, D421).
