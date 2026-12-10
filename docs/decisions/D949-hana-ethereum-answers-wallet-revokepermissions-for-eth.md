### D949. `hana.ethereum` answers `wallet_revokePermissions` for `eth_accounts` (wagmi's disconnect) with `hana.logout()`: a disconnect from a site signs the user out of Journear Passport for that site, on EVM as on Stellar, and the next connect is a real sign-in with Google's account chooser
- Date 2026-12-02 · Status: **built** (branch `feat/evm-disconnect-signs-out`, from `next`, not merged, not deployed;
  SDK 0.5.1) · **Decided by the Tech Lead 2026-12-02** ("yes" to the recommendation; after PR 177's review, the
  local-first logout and the 0.5.1 version, below) · Relates to D936 (one EIP-6963 entry per environment; its guide bullet "wagmi reconnects even
  after the user's Disconnect" is rewritten), D99 (popups in the click), D923 (Sodax's kit) · Built:
  `packages/web/src/client/ethereum.ts` (`wallet_revokePermissions`, the host's `logout`), `client.ts` (wires
  `hana.logout()`), tests in `packages/web/test/client/ethereum.test.ts`, `eip6963-lifecycle.test.ts` (real wagmi),
  `packages/react/test/eip6963-remount.test.tsx`,
  `packages/sodax/test/helpers.ts`, `apps/e2e/tests/interfaces.spec.ts` (+ `apps/e2e/partner/app.ts`); the vault's
  local-first logout in `packages/web/src/vault/vault.ts` (`logout`, `revokeAfterLogout`) and `vault/api.ts`
  (`revoke`'s signal and keepalive), tests in `packages/web/test/vault/persistence.test.ts` and
  `apps/e2e/tests/evm-disconnect-reload.spec.ts`; SDK 0.5.1 (`scripts/sdk-version.ts`); docs `integration.md` (0.5.1's
  notes and upgrade steps, sections 3, 4 and 8), `architecture.md` ("Revoke and logout"), `security.md` (invariants),
  `sodax-sdk-integration.md` (summary), `packages/web/README.md`
- **The problem** (the Tech Lead, 2026-12-02, in the Sodax wallet-kit demo): connected on EVM, pressed the widget's
  Disconnect, pressed Connect, and was connected again at once with the same account, with no way to pick another.
  Our SWK module's `disconnect()` is `hana.logout()`, but (found in review, read in source) Sodax's kit 2.3.0 never
  calls it: its Stellar connector's `disconnect()` is empty, so a Stellar-only Disconnect there doesn't sign out either
  (`sodax-sdk-integration.md`, "Disconnect, chain by chain"). On EVM wagmi's
  disconnect forgot the connection locally only: our provider answered `wallet_revokePermissions` with 4200, the
  session stayed, and the next `eth_requestAccounts` answered silently.
- **What wagmi does** (read in source, `@wagmi/core` 2.20.3 under the sample's wagmi 2.16.9, and 3.6.5 in
  `apps/e2e`, the same code): the `injected` connector, which wagmi also makes for every EIP-6963 announcement
  (`createConfig`'s `providerDetailToConnector`, `shimDisconnect` on by default), sends
  `wallet_revokePermissions` with `[{ eth_accounts: {} }]` on **every** `disconnect()`, for any wallet, without
  probing support, inside a 100 ms timeout, and swallows any error or timeout (a request still running carries on).
  Then it sets its own "disconnected" mark. Its `connect()` first asks `wallet_requestPermissions` and takes any error
  but 4001 and -32002 as "not supported", then calls `eth_requestAccounts`. It never calls `wallet_getPermissions`.
  Sodax's `useXDisconnect` (`@sodax/wallet-sdk-react` 2.3.0, EVM) calls wagmi's `disconnect(config, { connector })`
  for each connection (10 s deadline each). The method is MetaMask's MIP-2 (not in EIP-2255, which has only
  `wallet_getPermissions` and `wallet_requestPermissions`); MetaMask's OpenRPC spec: params one object of permission
  names, result `null`, no errors listed.
- **Decision.** `wallet_revokePermissions` whose one param names `eth_accounts` calls the client's `hana.logout()`
  (the same call: same vault request, same events, every tab of the app on this device) and returns `null`. Strict
  params: exactly `[object]`, at least one non-empty name, each mapped to an object (its contents, MIP-2 caveats,
  ignored); anything else -32602 and nothing signed out. Names without `eth_accounts` revoke nothing (Journear
  Passport gives a site no other permission) and return `null`. Nothing of the request reaches the vault. No popup.
  - Already signed out in this tab: the same `logout()` call, `null`, no event here. The vault's logout still runs in
    full: it revokes and deletes a stored session if one is there (a newer sign-in from another tab of the app) and
    broadcasts `logout`, so the app's other tabs on this device end their sessions, as `hana.logout()` does.
  - Twice at once: one `logout()`; both get its outcome.
  - `eth_accounts` and `eth_requestAccounts` made while any logout of the client runs (`hana.logout()`, the SWK
    module's `disconnect()`, a revoke; the client tracks them) wait for it, at most 5 s (`SIGN_OUT_WAIT_MS`), then
    answer as usual, so a stalled network can't hang them. A connect right after a disconnect is so a new sign-in,
    never the old session (its window then can't open in the click; the vault's launcher is the fallback, as after any
    await).
  - A sign-in window open: it ends as on `hana.logout()` (the vault ends its pending login: `eth_requestAccounts`
    rejects 4001 `login_cancelled`). An approval window open: it closes and the request rejects 4900, exactly as on a
    logout from another tab (both run the vault's `endSession`, which cancels the approvals). A logout from another
    tab doesn't end a sign-in pending in this tab; a disconnect here does, chosen because the user asked to be
    disconnected and a sign-in finishing after it would undo that.
  - Destroyed client or turned-off entry: 4900, nothing signed out (also while a sign-out runs: it and the waiting
    account requests reject 4900).
  - Events unchanged from logout: `accountsChanged []` and no `disconnect`, as the guide promises.
  - The session is one for every chain: an EVM disconnect ends Stellar and NEAR too (the guide's 0.5.1 notes and
    upgrade step 2 say so; with wagmi, keeping the user signed in means not calling `disconnect` at all).
  - `EthereumHost.logout` (the provider's constructor argument; `HanaEthereumProvider` is exported) is optional:
    without it the revoke is 4200. Chosen over a required member so the promise that every change to the types is
    an addition still holds; `signingOut` is optional too.
- **Accepted side effect** (the Tech Lead): the sign-out applies to that site in every tab, as `logout()` already does.
- **Logout is local first** (found in PR 177's review, **decided by the Tech Lead 2026-12-02**: the reviewer's
  preferred fix). The sign-out wasn't durable if the page went away right after wagmi's disconnect returned (it waits
  100 ms): the vault's `logout()` revoked the shares on the API first (under the per-app lock, with no timeout) and
  only then deleted the stored session, ended this tab's session and broadcast, so a reload in between could leave
  the stored session (the next connect silent again; reproduced in Chromium with the revoke delayed 2 s), other tabs
  stayed signed in and an open approval window kept working until the revoke returned. Now, in order: the pending
  sign-in or link is aborted and a share being made cancelled; the session ends at once (PRK zeroed, approvals and an
  export ended); under the per-app lock, with no network call, the record is read (another session's share and
  session key kept for its revoke), deleted, and `logout` broadcast; the reply; then the shares are revoked on the API,
  detached and best effort, at most 15 s (`LOGOUT_REVOKE_TIMEOUT_MS`), sent with `keepalive` (a request already sent
  finished after a reload in Chromium and Firefox in the e2e test; WebKit dropped it). Each property and where it
  holds: `security.md`'s logout invariant. This changes `await hana.logout()` for every caller and every SDK version
  (the vault is Journear Passport's): it resolves once the device is signed out, before the API answers; a share whose
  revoke fails dies at its idle limit and opens nothing without the record. The provider's 5 s wait stays as a bound;
  it is normally a few milliseconds now.
- **After PR 177's second review** (2026-12-02; the order and each property are in `security.md`'s logout
  invariant):
  - *An unlock a logout overtakes is never adopted* (found by the reviewer, also on `next`: a dormant session waking
    for a request, or another tab's reload-unlock, adopted after the logout replied). A logout epoch moves on at this
    tab's `logout()` and at a `logout` broadcast; `unlock` notes it at the start and checks it after the lock and
    before adopting; if it moved, `K_s` and PRK are zeroed, nothing is adopted, the woken request ends 4900, and the
    share just unlocked is revoked. Login completion was already safe (its sign-in is aborted first); a broadcast now
    aborts a sign-in or link pending in another tab too.
  - *The delete no longer waits for the lock* (option (a) of the review, chosen because it removes the wait instead
    of bounding it, and stays small): `RecordStore.take` reads and deletes in one transaction, and every write over an
    existing record goes through `RecordStore.update`, which writes only over the same session's record in the same
    transaction (the unlock's and the touch's counter, consents, identity proofs, the sealed address). A login's new
    record is still a plain write under the lock, after its job's cancelled check; the logout takes the record again
    under the lock after the reply for a tab that missed the broadcast. The NEAR mark is per session and harmless if
    left.
  - *No clean success with the record intact*: a Web Locks failure no longer matters; if the browser refuses the
    delete, the reply waits for the revokes (15 s), and if they fail too the logout fails with
    `storage_unavailable`, `data.reason: 'logout_incomplete'` (an existing code, so every SDK version reads it; a
    plain `userMessage` for it).
  - *The revoke is sent before the reply*: signed and sent with `keepalive`, not awaited.
  - *A tab that missed the broadcast* (frozen, back/forward cache) re-reads the record when shown or restored, before
    a key request and before an identity token, and ends if it is gone; touches follow approved signatures only, so
    it can't slide the share's idle time.
  - *Residuals, accepted and stated in `security.md` and the guide:* such a tab never shown or used again keeps PRK
    in memory until its in-memory idle limit; a deleted record may stay on disk until the browser compacts its
    storage (with the revoke lost, a later disk copy inside the idle window could use it); Passport Home lists the
    session as active until the idle limit when the revoke is lost; the 15 s limit is soft in hidden tabs and an API
    slower than that leaves the share to its idle limit; a hung logout makes account requests wait up to 5 s.
- **After PR 177's third review** (2026-12-02):
  - *The record check ends a session whose record is another session's*, not only a missing one (found by the
    reviewer: a tab that missed a logout and the sign-in after it, with the logout's revoke lost, could still sign).
    It ends `signed_out` (as for a newer sign-in), a dormant session too, before its wake, and revokes its own old
    share (detached, never the record's). It is skipped while this tab's own share and record are being made, and a
    session's share is set only once its record is written, so its own sign-in never trips it.
  - *A late logout answer keeps a newer sign-in*: the client counts sign-ins and clears nothing if one finished while
    `hana_logout` was being answered (the slow path waits up to 15 s).
  - *A failed one-step read-and-delete* falls back to a plain read, then a plain delete, so another session's record
    is still revoked; one written between the two is left to its idle limit (it opens nothing without its record).
  - *The unlock's three lockless deletes* (an unreadable or unusable record, a key or approval that fails to open) are
    now conditional in one transaction (`RecordStore.deleteIf`): only the record they read, never a newer sign-in.
  - Tests (`persistence.test.ts`; eight fail without the fix they test): the missed logout-then-sign-in, live and
    dormant; no false end during this tab's own sign-in; a newer sign-in's record written over a stale tab's (now
    ended before it signs, `signed_out`); the plain-read fallback; the four unlock deletes against a sign-in written
    meanwhile; `deleteIf` itself. The test of an unlock that a logout overtakes in a tab that missed the broadcast now
    holds the revoke back, so it fails without `update`'s same-session check. Client (`login.test.ts`): a login
    finished during a slow logout answer is kept.
- **Version 0.5.1** (**decided by the Tech Lead 2026-12-02**): builds labelled 0.5.0 were already handed around
  internally, and Sodax is about to receive files, so this change ships as 0.5.1 and no two different 0.5.0 builds
  exist. 0.5.0's release notes are back to what 0.5.0 builds do; 0.5.1's notes carry the disconnect, the bounded wait
  and the local-first logout, with their own upgrade steps.
- **Left out.** `wallet_requestPermissions` and `wallet_getPermissions` stay 4200: wagmi's connect goes on to
  `eth_requestAccounts` after the 4200, and wagmi never asks `wallet_getPermissions`; a permissions model with nothing
  to grant but the account would add surface for no behaviour.
- **Sample repository.** Its vendored tarballs predate this and must be repacked as 0.5.1 (a later step, not on this
  branch).
- **Tests.** Unit: the cases above, through `hana.ethereum` and the EIP-6963 entry, with event equality against
  `hana.logout()`; real wagmi (`eip6963-lifecycle.test.ts`): disconnect then connect is a logout then a login (the three
  wagmi tests previously expected a silent reconnect), and the same in `packages/react/test/eip6963-remount.test.tsx`
  (real React and wagmi, also run on React 18); a logout slower than wagmi's 100 ms still completes and wagmi stays
  disconnected; the bounded wait (5 s) and a direct `hana.logout()` or SWK module disconnect holding account requests;
  a host without `logout` (4200). e2e also: a Disconnect in one tab signs the site's other tab out (a `disconnect`
  without a reason there), deletes the stored session and revokes the shares. e2e (`interfaces.spec.ts`, real `@wagmi/core` in three
  browsers): Disconnect signs out with no window and no `disconnect` event, wagmi shows disconnected, and Connect
  opens the sign-in window (WebKit: the launcher); Disconnect with an approval window open closes it (4900); SWK 2.x's
  disconnect still signs out (unchanged). SWK 1.9.x's own `disconnect()` only forgets the address (read in source):
  the guide says so. Local-first logout: vault unit tests (`persistence.test.ts`, "logout is local first": the reply
  before the API answers, with the record deleted, PRK zeroed and other tabs ended; another tab's approval window
  ended first; a sign-in in another tab stored while the revoke is in flight, so the lock isn't held across it; a
  failing and a never-answering revoke, the latter given up at its deadline, logging nothing; two logouts at once; a
  pending sign-in that can't complete after; five of these failed against the old order); after the second review
  (`persistence.test.ts`, "logout overtakes unlocks" and "the record store"): a dormant wake overtaken by a logout
  (4900, no window, not adopted, share revoked), another tab's held unlock on load (the logout replies with the record
  gone, a reload is logged out, that tab ends logged out), the same for a tab that missed the broadcast (its counter
  write finds nothing), a sign-in in another tab cancelled, the revoke already sent at the reply, broken Web Locks,
  a refused delete (the reply waits for the revoke) and a refused delete with a failing API (`logout_incomplete`,
  nothing logged), a tab that missed the broadcast ending before signing, before an identity token, when shown and
  when restored; `update` and `take` themselves (eight of these failed against the previous commit); e2e
  (`evm-disconnect-reload.spec.ts`, three browsers): disconnect then an immediate reload, with the revoke answered and
  held back, is logged out with no stored session and the next connect opens the sign-in window; an approval window
  in another tab closes before the API answers; a failing revoke leaves the device signed out and nothing sensitive
  in the console.
- Address impact: **none.** No contract, key, path or derivation change: the provider calls the existing logout,
  and the vault's logout only reorders its local steps and its revoke call.

