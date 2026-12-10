### D437. The admin's Access session is set per env: default 1 h, at most 8 h, longer only in a dev env on testnet
- Date 2026-11-09 · Status: **asked for by the user 2026-11-09** (sandbox-dev's admin session set to 8 h by hand,
  which re-running `access-setup` would revert); the field and the refusal rule decided while building, confirmed by the user 2026-11-09 ·
  Built: `packages/env/src/dashboard.ts` (`admin.accessSessionDuration`, `accessSessionDurationOf`,
  `accessSessionDurationProblem`, `DEFAULT_ACCESS_SESSION_DURATION`), `scripts/lib/access-setup.ts`,
  `envs/sandbox-dev.json` (`"8h"`); tests `packages/env/src/dashboard.test.ts`, `scripts/test/access-setup.test.ts` ·
  Amends D409 ("session 1 h" on the application and the policy, everywhere) · Number note: D437 assigned by the
  brief; D436 isn't used on this branch
- Decision:
  1. **The field.** Optional `admin.accessSessionDuration` in the manifest: whole hours only, `1h` to `8h`, default
     `1h` (the schema refuses anything else; minutes aren't accepted, so what's written matches what Cloudflare
     returns and `--check` doesn't drift on a different spelling). `envs/sandbox-dev.json` sets `"8h"`.
  2. **Only sandbox-style envs.** Any value but `1h` is refused unless the env is a dev env (`isDevEnv`: `local*`,
     `sandbox*`) on testnet. Production and every other env are always 1 h (D409's "session 1 h" stands there). The
     schema enforces it, and `access-setup` checks again before any request.
  3. **`access-setup`** applies it to the application and the policy (or policies), shows it in the plan
     (`session 8h`), and `--check` reports a different session as drift, so the manifest, not a hand change, is the
     source of truth; a re-run no longer reverts the 8 h.
  4. **The console.** The Worker reads only the Access token's own `exp` (`GET /api/me` `accessExp`, D424), so an 8 h
     token works and the banner's 5-minute warning follows it; nothing assumes 1 h. `packages/oidc`'s and the email
     issuer's Access checks compare `exp` only, with no token-age limit.
- Why: sandbox is a working console, re-signing in every hour there is friction with no production risk; capping at
  8 h and refusing elsewhere keeps production's window (and D409's security reasoning) unchanged.
- Rejected: free-form durations (drift against what Cloudflare returns, and no need); a per-operator flag on
  `access-setup` (a hand change the next run would lose, and not reviewable).

Amends: D409
