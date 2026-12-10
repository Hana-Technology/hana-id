### D422. A Google key is added on any sighting and removed only after a day of absence: the rollout hysteresis
- Date 2026-11-06 · Status: **proposed by the assistant, approved by the user 2026-11-06** · Built: `apps/api/src/
  issuer-keys.ts` (`JWKS_FETCHES_PER_RUN`, `REMOVE_AFTER_MISSING_MS`, `KEEP_AFTER_LAST_TOKEN_MS`, `recentTokenKids`),
  `apps/api/src/key-observations.ts` (`last_token_ms`, `TOKEN_SIGHTING_EVERY_MS`), API migration
  `0012_issuer_key_last_token.sql`; `apps/watchdog/src/run.ts` (`retiredAddDue`, `removalConfirmable`, their constants,
  `STALE_ACTIVE_KID_MS` 27 h), watchdog migration `0002_absence_fetches.sql`; the playbooks `retired-key-change`,
  `key-sync-stalled`, `updater-key-stolen`; docs/mainnet-readiness.md row 7.16 · Amends D153 (when an updater Add of
  a kid Google listed within 24 h is "retired"), the JWKS cron's removal grace (55 min, `docs/governance-spec.md`
  "Rotation and logins" step 4) and the watchdog's early confirmation of a Remove (two fetches 60 s apart) · Number
  note: first written as D420, renumbered D422 at merge (the admin and partner console redesigns took D420 and
  D421 first); API migration 0012 is this branch's, so the unmerged D411 branch (`feat/email-sharing`, its own 0012)
  renumbers on merge
- Context: sandbox-dev, 2026-11-03..05: Google's JWKS listed the new kid `9e7b714e…` on some fetches and not others for
  about two days (its frontends answer from different caches, each up to ~6 h old). The API cron added a kid on first
  sighting and proposed its removal after 55 min of misses (about 4 fetches); the watchdog treated two misses 60 s
  apart as "not published": it cancelled the cron's Adds as retired (D153) and confirmed its Removes, even 6 min after
  flagging that Google still published the key (#34). The kid was added and removed 4 times and 7 more Adds were
  cancelled; ~20 alerts. No login was affected (no token had used the kid yet). On mainnet the same loop would leave
  a key Google already signs with off chain for the 60-min re-propose hold + 15 min + the issuer-key delay
  (≥ 18 min, provisionally 2 h): 1.5–3.5 h of failed Google logins signed with it.
- Decision (seeing a kid is strong evidence, one miss is weak; a key left on chain a day longer is harmless, one
  removed early breaks logins):
  - **API cron:** 3 JWKS fetches a run; a kid any of them lists is published (Adds as before, on first sighting); a
    kid is missing only on a run whose 3 fetches all succeeded and none listed it; a removal is proposed after 24 h
    missing from every such run (a run that lists it restarts the 24 h; an incomplete run neither starts, resets nor
    completes it) and never, nor executed, for a kid that signed a verified token in the last 24 h (`last_token_ms`,
    written at most every 10 min per isolate); a matured Remove is executed only by a complete run.
  - **Watchdog:** an updater Add of a kid it saw with the same material within 24 h (D153's window) is cancelled as
    retired only when the kid was first seen over 7 days ago, last listed over 6 h ago, and missed by at least 3
    fetches in a row over at least 30 min; otherwise it stays pending (a rollout: confirmed once a fetch lists it, or
    executed by the API cron if its own fetches list it). A Remove is confirmed early only after at least 3 fetches in a
    row over at least 10 min missed the kid and none of its fetches listed it for 24 h; else it waits out the delay. A
    removal of a kid the current fetch lists stays a critical `published_key_removal` (alert only). `stale_active_key`
    warns after 27 h (the cron's 24 h + 3 h), not 3 h. Everything forged stays forged (D82, D153): a kid never seen,
    other key material, a kid last seen over 24 h ago, owner proposals.
  - Thresholds are named constants, the same on every env (no override).
- Why: during a rollout absence is noise and presence is signal; the contract still checks the key material, so a
  kid kept longer costs nothing, and Google stops signing with a key before it stops publishing it.
- Trade-offs: a key Google truly retired stays on chain up to ~1 day longer (plus the delay). A brand-new kid the API
  sees before the watchdog ever does is still judged forged by the watchdog if two of its fetches 60 s apart miss it
  (cancel + updater keys deleted, D82): unchanged here, a follow-up (readiness row 7.16), built as D432.
- Rejected: only lengthening the 55 min (the watchdog's two-fetch rule would still undo Adds); caching Google's JWKS
  on our side (hides rotations); letting env manifests tune the thresholds (mainnet must not go below them).


Amends: D153
Superseded by: `apps/watchdog/src/run.ts` `newKidDeadline`: It waits until min(proposed + 6 h, executable − 18 min) with an `unseen_key_change` warning, confirmed if a fetch lists it; forged at the deadline, at once when the watchdog can't act, the owner proposed it, the run found the updater forging, or the delay is ≤ 18 min (D432) (was: D153, D422: an updater Add of a Google kid the watchdog never saw listed is forged once two fetches 60 s apart miss it (cancel, every updater key deleted))
