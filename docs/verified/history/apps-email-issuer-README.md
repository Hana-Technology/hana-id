# Verification history: `apps/email-issuer/README.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-10 (branch `docs/deployed-round2`, docs only: live on sandbox-dev since 2026-11-03, from the deploy record; nothing else re-checked);
- 2026-12-09 (branch `feat/signin-no-email-wait`, not merged, not deployed: `google-match` with `link: false` answers the decision and the sealed address only, prepares no code challenge, and logs `late_match_disagrees` at warn level for a `case_a`, D995; `test/google-match.test.ts` "link: false");
- 2026-12-03 (branch `feat/staff-directory-rate-limit`, after the review of 8959e05b, not merged, not deployed: narrow directory reads through pinned indexes (`USER_EMAILS_INDEX`), their plans checked in `test/directory-rpc.test.ts`, the broad-search refusal's words, D951);
- 2026-12-03 (branch `feat/staff-directory-rate-limit`, the Tech Lead's option a, not merged, not deployed: the broad-search limit, the list's later pages index-backed, the measured cost per kind of search in `test/directory-rpc.test.ts`, D951);
- 2026-12-02 (branch `feat/staff-directory-rate-limit`, after PR 183's review, not merged, not deployed: the look-up limit, the window on the object's own clock (`LIMITER_TRUST_CALLER_CLOCK` for the tests only), one state row per call, the "still trying" count, D951);
- 2026-12-02 (branch `feat/staff-directory-rate-limit`, from `next`, not merged, not deployed: `DirectoryRpc`'s read limit and `readCount`, the daily alert sent by the limiter object from its alarm, `src/directory-alert.ts`, D951);
- 2026-11-26 (branch `feat/owner-confirmation`, after PR 159's third review: `run deploy` describes the shared wrapper's checks, D931);
- 2026-11-18 (branch `feat/email-support-pages`, not merged, not deployed: the support pages' presses `unlock` and `confirm`, `src/support-link.ts`, D866);
- 2026-11-13 (branch `chore/judging-week-limits`, not merged, not deployed: `limits.ts`'s testnet-only `EMAIL_TIGHTER_LIMITS` and `EMAIL_APP_SHARES`, `test/env-overrides.test.ts`, D793);
- 2026-11-12 (branch `feat/journear-design-email`, not merged, not deployed: the mails' names, the HTML footer's anti-phishing line, the alerts' subject prefix and the Home error messages in the new names, the Journear look and logo, D765);
- 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: `FILES_ORIGIN` and the logo, fixed headings, the app-name rule in mails, D685–D687);
- 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: designed HTML mails, `ENV_LABEL` and `NEAR_NETWORK`, D670–D675);
- 2026-11-09 (branch `fix/batch-9-review`, not merged: the webhook dedupe, the source check, D446 amended);
- 2026-11-09 (branch `feat/email-login-9`, not merged: the counters and `ConsoleIssuerRpc`, D446, D447);
- 2026-11-09 (branch `feat/email-sharing-2`: `IDENTITY_SEAL_KEY`, `sealedEmail`, D438, brought up to date with `develop`);
- 2026-11-06 (branch `feat/issuer-readonly-rpc`: the `API` → `IssuerRpc` binding instead of `APP_DB`, `gen` without `--app-d1-id`, the tests' auxiliary API Worker, D434);
- 2026-11-06 (branch `feat/email-sharing`: `IDENTITY_SEAL_KEY`, `sealedEmail`, D438);
- 2026-11-05 (branch `feat/deploy-check-all-workers`: `run deploy` is the shared wrapper, D406);
- 2026-11-05 (branch `feat/batch-c-15-screen`: `DirectoryRpc.get`'s `purpose`, D399);
- 2026-11-05 (branch `feat/batch-c-8b`: `DirectoryRpc`, migration 0003, the `ADMIN_*` vars, D388–D392);
- 2026-11-05 (branch `feat/deploy-build-check`: `GET /v1/email/health`, `scripts/deploy.ts`, D384);
- 2026-11-04 (branch `fix/dev-email-limits`: dev envs' limit set, D340, `test/dev-limits.test.ts`; every other test runs under production's, its harness env names `t-…` not being dev names);
- 2026-11-04 (branch `fix/user-emails-review`: the directory's order-safe upserts, D269);
- 2026-11-04 (branch `feat/google-token-first`: `google-record`, google-match's directory write, D269, D270).
