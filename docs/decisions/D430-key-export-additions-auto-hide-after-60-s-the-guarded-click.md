### D430. Key export additions: auto-hide after 60 s, the guarded click, plain warnings, a `key_exported` event
- Date 2026-11-06 · Status: the feature **decided by the user 2026-11-06** ("an option to let the user export their
  private key just in case anything goes wrong i.e. testnet MPC issues etc that causes fund lost cause derivation was
  no longer possible"); the mechanics **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Built: `packages/web/src/auth/export-page.ts`
  (`EXPORT_SHOW_MS`, `EXPORT_WARNING`, the guard), `auth/approve-guard.ts` (`guardInputOf`), `apps/api/src/login.ts`
  (`exportChain`), `src/mainnet-demo.ts` (`recordKeyExport`), `src/directory/read.ts` (`withEvents`), the admin
  console's events table · Extends D40, D41, D59, D111, D268
- Decision:
  1. Export already existed (D40, D59, D111, D258, D268): the launcher inside the vault frame opens a top-level window
     on the auth origin that signs in again (Google `max_age=0`, or an email code), derives one chain key itself and
     shows it behind a typed confirmation. No SDK method returns a key; no message carries one.
  2. **Auto-hide**: a shown key hides again 60 s after Show (besides blur, a hidden tab and pagehide); the 5-minute
     erase (D111) is unchanged.
  3. **The guarded click**: Continue, Show key and Copy key are behind the approval popup's guard (1 s after the
     screen and the window's focus, an arming move or Tab, a click that starts after it, D113's keyboard dwell).
  4. **Warnings**: "Anyone with this key controls your funds … Hana can't recover it … Never paste it into a
     website", on the first and the confirm screens.
  5. **`key_exported`**: recorded by the API when the export window's `/v1/login` succeeds (server-side, so no page can
     skip it), with the user's internal id, the app, the chain (`exportChain`, the window's label; null from an older
     window) and the time; no key, token or path. Staff see it on the Users detail and the Support ID lookup.
- Not done: an "account view" in Hana's own UI (Hana has none; the launcher is the entry, D59; a Hana account page is
  Hana Home's, D40).


Amends: D111, D268
Superseded by: `apps/api/src/changes/retention.ts`, `scripts/lib/uid-erase.ts`: 24 months and no longer than the scope's directory, in the monthly job (`AdminRpc.purgeUserEvents`); `uid-erase` deletes them by internal id and by each wallet address (D433) (was: `user_events` outside C13's purge and `uid-erase`, an erasure request deleting its rows by hand (D430, readiness 7.17))
