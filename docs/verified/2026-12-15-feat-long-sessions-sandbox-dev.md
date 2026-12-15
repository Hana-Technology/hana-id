# Verified on 2026-12-15: `feat/long-sessions-sandbox-dev`

- `docs/roadmap.md`: "Stay unlocked for 7 days" row: switched on for sandbox-dev (D1074), live from its next deploy, no app raised yet; next step and decision refs, against `envs/sandbox-dev.json` (not merged, not deployed)
- `docs/operations.md`: "Longer sessions (up to 7 days)": step 3 committed for sandbox-dev, what its next deploy changes (no migration, secret or contract step), the dev-env refusal, against `envs/sandbox-dev.json` and both `gen-wrangler.ts` (not merged, not deployed)
- `docs/security.md`: the 7-day sessions section and the stay-unlocked paragraph: on in sandbox-dev, refused outside local*/sandbox*, the API's figure a constant equal to the v6+ contract's `MAX_SESSION_MS`, against `apps/api/src/validate.ts` and `contracts/hana-signer/src/sessions.rs` (not merged, not deployed)
- `docs/architecture.md`: the app length range and the longest session: on in sandbox-dev only (D1074), against `envs/sandbox-dev.json` (not merged, not deployed)
- `docs/api.md`: the `LONG_SESSIONS` var rows: on in sandbox-dev, refused by `gen-wrangler` outside local*/sandbox* envs, against `apps/api/scripts/gen-wrangler.ts` (not merged, not deployed)
- `docs/integration.md`: the session limit row and a 2026-12-15 release note (up to 7 days less 10 minutes on sandbox-dev, no app changes by itself), against `apps/api/src/vault/settings.ts` and the console's `sessionTtlMaxMs` (not merged, not deployed)
- `docs/mainnet-readiness.md`: row 1.26: refused outside local*/sandbox* too, on in sandbox-dev since D1074, against `packages/env/src/schema.ts` (not merged, not deployed)
- `envs/README.md`: `longSessions`: testnet local*/sandbox* envs only, on in sandbox-dev, against `packages/env/src/schema.ts` and both generators (not merged, not deployed)
