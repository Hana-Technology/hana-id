# Verified on 2026-12-16: `feat/passkey-late-relay-outcomes`

- `docs/architecture.md`: new "A passkey relay's late outcome" checked against `passkey/relay.ts`, `passkey/late-queue.ts`, `passkey/late.ts`, `relayer-pool.ts` `opts.late`, `RelayerKey.relay`'s 7th argument and migration 0051 (not merged, not deployed)
- `docs/security.md`: "Slots nobody settles" rewritten (the two gaps of D972 T8 closed, what is still unrecorded and how it shows) and a new invariant row, checked against the same code and `test/passkey-late-outcomes.test.ts` (not merged, not deployed)
- `docs/api.md`: `passkey_late_outcomes` in the D1 schema, the minute cron's new job, the `/v1/login` refusal note and the new log events, checked against migration 0051, `passkey/late.ts`, `src/index.ts` `scheduled` and `log.ts` (not merged, not deployed)
- `docs/operations.md`: "Passkey brakes" gains the late-outcome queue (migration 0051, the deploy pin `DB:0051_passkey_late_outcomes.sql`, what to watch), checked against `apps/api/package.json` `deploy` and the code (not merged, not deployed)
- `docs/roadmap.md`: the "late relay outcomes recorded" row now says built on this branch (D1097), checked against the branch (not merged)
- `docs/passkey-spec.md`: "Before the switch goes on" line 7 gains the built note, checked against the branch (not merged)
