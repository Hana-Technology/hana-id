# Verified on 2026-12-14: `feat/removal-burst-alarm`

- `docs/security.md`: new "Removing a passkey: the burst alarm" checked against `apps/api/src/removal-alarm.ts` (counted after a relay that succeeded, disputed = actor's identity key not `retirement.requestedBy`, fixed UTC windows, one event per counter, level and window, counts only, never a refusal or pause), `packages/env/src/removal-alarm.ts` (testnet and mainnet levels, bad value read as mainnet) and the admin feed (`apps/admin/src/feed.ts`: an event with no org goes to the security alias only, no playbook link in the mail; the playbook is on the Security & monitoring view) (not merged, not deployed)
- `docs/operations.md`: new "The removal burst alarm (D1060; hot-DB migration 0049)" checked against migration 0049, the API's `deploy` script (`--require-migrations DB:0049_removal_burst_alarm.sql`), `gen-wrangler.ts` (`REMOVAL_ALARM` always written) and the log lines in `removal-alarm.ts` (not merged, not deployed)
- `docs/api.md`: "Removing a passkey" step 7 (the alarm counts after the relay, answers unchanged) checked against `apps/api/src/retire.ts` `removal()` (not merged, not deployed)
- `docs/architecture.md`: the burst alarm bullet checked against `removal-alarm.ts`, `rate-limiter.ts` `tally`/`count` and migration 0049 (not merged, not deployed)
- `docs/mainnet-readiness.md`: row 4.34 added (phase 1 API-only; phase 2 contract counter planned for the next upgrade that happens anyway), per D1060 (not merged, not deployed)
- `docs/roadmap.md`: "Passkey removal burst alarm" row added per D1060 (not merged, not deployed)
- `docs/playbooks.md`: regenerated with `passkey-removal-burst`, and `passkey-removal-disputed` step 7 corrected against `retire.ts` (the app's passkey stop applies to requests only, never to a cancel) (not merged, not deployed)
- `envs/README.md`: `removalAlarm` checked against `packages/env/src/schema.ts` and `removal-alarm.ts` `removalAlarmProblems` (not merged, not deployed)
