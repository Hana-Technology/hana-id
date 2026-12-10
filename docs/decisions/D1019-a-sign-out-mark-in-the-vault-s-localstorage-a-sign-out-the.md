### D1019. A sign-out mark in the vault's localStorage: a sign-out the page did not live to finish is finished by the next load
- Date 2026-12-10 · Status: **built (vault only: in force for every SDK version at the next deploy; not merged, not deployed)** · Branch: `fix/signout-reload-race`
- **Decision.** The vault's logout first sets a mark in the vault origin's localStorage (`hana.signed-out.<record key>`,
  value `1`; `SIGNED_OUT_KEY_PREFIX`, `markSignedOut` in `packages/web/src/vault/vault.ts`), in the same task the
  logout arrives in and before the stored session's delete is asked for. The mark is removed when the record is gone
  (the one-step read-and-delete, or the plain delete after it), and when a newer sign-in's record is written. A vault
  that starts and finds the mark runs the logout again before it unlocks anything: the record deleted, its share
  revoked, the app's other tabs told (`start`). While the mark stands (a record the browser will not delete and an API
  that fails) nothing is unlocked on a load. A `hana_logout` that reaches the vault while it is still starting (its
  start-up unlock can wait on the API for up to 15 s) is marked in the task it arrives in (`onPortMessage`), before
  the wait for the start: a page that goes away then leaves the mark; one that stays gets the logout after the start,
  which ends whatever the unlock brought back and removes the mark (PR 330's security review). Only in `'session'` mode with a working store; a browser that refuses
  localStorage signs out as before. Nothing in the SDK changes, and no user-facing text.
- **Why.** D949 made sign-out local first so that `await disconnect(config); location.reload()` stays signed
  out, but the delete of the stored session is asynchronous (IndexedDB), and wagmi waits only 100 ms for
  `wallet_revokePermissions`. When the browser's storage takes longer than that (another transaction ahead of the
  delete, a disk under load), the page reloads with the delete still queued, the browser drops it with the page, and
  the next load unlocks the record: signed in again after a sign-out. Found on 2026-12-10 when the full check failed
  once in Firefox at `apps/e2e/tests/evm-disconnect-reload.spec.ts` ("logged_in" after the reload) on a loaded machine.
  It is not a regression: with the vault's store held busy for 300 ms the same result comes every time in Chromium,
  Firefox and WebKit, on `next` (a4490aff) and on the commit that passed that morning (6daa88dc); without it the test
  passed 66 of 66 on `next` and 40 of 40 on 6daa88dc (Firefox), so the failing run itself was not reproduced and its
  trace was lost. localStorage is the one storage a frame can write synchronously, and the vault already uses it
  (D912), in the same partition as its IndexedDB.
- **Rejected.** (a) Leaving it as an accepted residual: a device the user signed out must not come
  back signed in. (b) A mark kept by the SDK in the partner page's storage, sent with the hello: it would also cover a
  vault frame that never ran the logout at all inside wagmi's 100 ms (a frame in another process, starved), but it
  needs an SDK release and every partner's upgrade, and puts our state in the partner's origin; that case stays a
  residual (`docs/security.md`), to be picked up only if it is ever seen. That residual, a frame that does not run the
  logout's message task within wagmi's 100 ms, is to be closed in the next SDK release with a synchronous mark on the
  page's side, replayed at the next connect. The same release closes a second one: every SDK up to 0.7.0 holds a
  request on the page until the vault's `ready` (`VaultConnection.request` awaits `ready`), so a sign-out asked for
  while the vault is starting is not posted at all before a reload, and the vault's early mark above is only reached
  by a client that posts sooner (none today). Safari, from memory and not checked: a framed origin's partitioned
  localStorage may be dropped when the browser quits while its IndexedDB stays, which would lose a pending mark.
  (c) Making `wallet_revokePermissions` hold
  wagmi longer: wagmi's 100 ms is its own. (d) Retrying the e2e test: a never-retried safety check (D985).
- Address impact: **none**.
