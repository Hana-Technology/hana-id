### D596. With usage capture off the nonce check records baselines and raises no alert; deploy-check requires capture on a production network (review M3)
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`apps/api/src/changes/admin.ts` `relayerPools`, `apps/admin/src/nonce-check.ts`, `status.ts` tile `nonce-check`, `ops.nonce_checks.reason` in Neon 0008, `scripts/lib/deploy-check.ts`) · Amends D323 and D591
- Found by the review: with capture off, any day a relayer key's nonce moved ended in a `nonce_unexplained` email, for Home keys after this batch and already for session and owner keys.
- Decision: `AdminRpc.relayerKeys` also answers `capture` (the API has `USAGE_DB`). While it is false the check still reads each key but records its nonce as explained with reason `capture_off` and alerts nobody; System status shows "Relayer nonce check: not measured". The first check after capture is back on is a fresh baseline (`capture_on`), because the nonces that moved meanwhile have no rows and never will; from the next check D323's rules apply. An API that doesn't send the flag is judged as before.
- `deploy-check`: the API's `GET /v1/health` now says `usageCapture`. On a production network (anything but testnet) capture off, or an API that doesn't say, fails the check; on testnet it is a note.
- Limit: while capture is off the check sees nothing, by design, so a relayer key used outside the API goes unnoticed by it. The watchdog's allowance and balance alerts still apply. That is why a production env can't pass deploy-check without capture.


Amends: D323, D591
