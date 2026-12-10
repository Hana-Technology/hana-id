# Verification history: `docs/context.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-10 for the D979 and D983 notes' deploy state, from the deploy tags (branch `docs/deployed-round2`, docs only);
- 2026-12-09 for the vault script suspect (D994's vault line; branch `perf/vault-js-kept`, not merged, not deployed);
- 2026-12-08 for the relayer cold-start note and the relay-preflight suspect (D984; branch `perf/signin-small-savings`, from `next` @ `41f3749a`, not merged, not deployed);
- 2026-12-08 for the section "Fresh sign-ins on the deployed demo, and the NEAR providers", its D983 note (branch `perf/signin-scope-overlap`, from `next` @ `41f3749a`, not merged, not deployed; after the security review of PR 241: a failing early read is read again only if it had failed before the old code would have started it, so never slower to fail than before; the API's early reads under `waitUntil`; D983 states its amendment of D979's rule);
- 2026-12-08 for the section "Fresh sign-ins on the deployed demo, and the NEAR providers", its later measurement after D979, D980 and dRPC went live (branch `docs/instant-signin-b-design`, from `next` @ `bd5c7796`, docs only, not merged);
- 2026-12-08 for the section "Fresh sign-ins on the deployed demo, and the NEAR providers", its D979 and D980 notes (branch `perf/signin-speed-safe`, from `next` @ `934eb5a4`, not merged, not deployed);
- 2026-12-08 for that section (branch `fix/sandbox-dev-drpc-fallback`, from `next` @ `56e9aed2`, not merged: today's sign-in stages beside October's, D977);
- 2026-11-13 for the billing line and the internal documents' links, reworded before the repository went public (branch `chore/pre-public-wording`, not merged, not deployed: no behaviour change);
- 2026-11-12 for the product's name and the launcher's label (branch `feat/journear-design`, not merged, not deployed, D765);
- 2026-11-05 for "Next steps" 7 and "Before mainnet" (branch `feat/sandbox-dev-dashboard-blocks`: the admin Worker and the watchdog email through SendGrid too, D401);
- 2026-11-04 for "Google email scope spike" (branch `feat/token-first-on`: the user's spike results, the D270 gate met);
- 2026-11-04 for the claim allow-list notes (branch `fix/sessions-allow-list`: always on, `REJECT_PII_ON_SESSIONS` retired, D271);
- 2026-11-02 against `develop` @ 1c6a124 and `docs/operations.md` (branch `docs/consistency-pass`: "Next steps" and "Before mainnet", the user-mail provider, the batch B status note). The dated sections below are records of their day;
- "Next steps" is the current list.
