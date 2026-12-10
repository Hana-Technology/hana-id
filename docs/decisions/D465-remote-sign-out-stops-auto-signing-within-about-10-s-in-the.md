### D465. Remote sign-out stops auto-signing within about 10 s, in the vault's existing read
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batches H4, H5) · Amends D55 for auto-signing;
  sets the speed of D98's item 9 · "No new polling" amended by D680 (2026-11-10): every app's vault now reads its share about once a minute
- Decision: a revoked share stops auto-signing within about 10 s. It's checked in the vault's existing 10-second read
  (`GET /v1/app`, D62). No new polling.
- Options: (a) the existing read; (b) leave it to the next touch, unlock or idle (D55); (c) a new poll.
- Why (a): without it a revoked share keeps auto-signing until its next touch, and the read is already made before every
  auto-sign.
- Limit: only auto-signing stops this fast. A request that needs the user's approval reaches the popup until the tab's next
  unlock, touch or idle.


Amends: D55
Superseded by: `packages/web/src/vault/vault.ts` (`armStatusRead`, `shareConfirmed`): Every app's vault reads its share about once a minute while the tab is shown (D680, D681), and an approval signature or a cached identity token needs a fresh answer (D682, D692; built on `feat/signout-reach`) (was: D465: "No new polling"; D662: an app without a policy ends a signed-out tab only at a touch (within about 10 minutes of use), an unlock or a reload)
