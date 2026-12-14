### D1050. SDK 0.8.0: the release with passkey sign-in
- Date 2026-12-14 · Status: **prepared for the Tech Lead's review; not merged, not tagged, no tarballs sent, nothing published** · Branch: `release/sdk-0.8.0`
- **Decision.** The four packages (`@hana-id/core`, `web`, `react`, `sodax`) become 0.8.0 in one release commit
  (`sdk-version 0.8.0`), the release whose SDK takes a passkey: `login({ method: 'passkey' })`, `passkeyRemoval` in
  `hana.account()`, `'passkey'` as a provider and a `loginProgress` stage, the types `HanaAccount`,
  `PasskeyRemoval` and `LoginMethod` (passkey piece 6-3, PR 356). The vault offers passkeys only to an SDK of
  `PASSKEY_SDK_MIN` (`'0.8.0'`, unchanged) or later, so this is the first release on which passkeys can work.
  1. **The other SDK minimums are unchanged**: `QUIET_SIGNIN_SDK_MIN` `'0.7.0'`, `APPROVAL_WAIT_SDK_MIN` and
     `UNCONFIRMED_SDK_MIN` `'0.6.0'`. A page on 0.8.0 is above all of them.
  2. **The release notes** (`integration.md` section 2) turn the "Next release" section into the 0.8.0 entry, with
     what Journear Passport's side changed since 0.7.0 for every SDK (the linked-account speed-up D1043, a sign-out
     ending a loading sign-in D1026; no approval window changed) and an upgrade list. They say plainly that passkeys
     are off until Journear switches them on for the partner's environment and app.
  3. **Passkeys stay off everywhere.** No manifest has the `passkey` block; the contract's v7, the API's
     `PASSKEYS`, the app's scope client and `login_methods` (piece 7's switch) are still to come
     (`passkey-spec.md` 6.8). A page on 0.8.0 behaves as on 0.7.0 until then, and the demo's passkey button stays
     hidden on every deployed demo.
  4. **Tests.** The specs that need an older SDK name 0.7.0 in their hello (`nameSdk`); those that need a passkey page
     name 0.8.0, which is now also the stack's own. The stack's own SDK passing the gate means the e2e demo app (which
     lists `passkey`) is offered a passkey in every demo sign-in, beside Google and email.
  5. **Still to do by people after the merge** (`operations.md` "Releasing the SDK packages"): the COOP canary, the
     deploy, the tag `sdk-v0.8.0` on the deployed `develop` commit (D1024), the tarballs with `SHA256SUMS`, and the
     sample partner app moved to them.
- **Why.** Passkey sign-in is built behind the version gate, and no page can reach it until an SDK names 0.8.0.
- **Rejected.** Lowering `PASSKEY_SDK_MIN` to 0.7.0: a 0.7.0 page refuses a whole account answer naming a passkey,
  so its users' `hana.account()` would fail. Waiting with the release until passkeys are switched on: partners get
  the SDK in time to test, and nothing changes for their users while passkeys are off.
- Address impact: **none**.
