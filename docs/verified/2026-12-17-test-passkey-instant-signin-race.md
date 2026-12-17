# Verified on 2026-12-17: `test/passkey-instant-signin-race`

- `docs/architecture.md`: the passkey held lookup (D1152, "aborts the others") checked against `packages/web/src/vault/early-held.ts` `take` and the e2e trace of the failing run (the wrong candidate ended `net::ERR_ABORTED`, no response); unchanged, the test now counts that end; e2e only, not deployed
