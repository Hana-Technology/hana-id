### D1019. Removing a passkey: the API's part, the notices and the staff command
- Date 2026-12-10 · Status: **built, not merged, not deployed, unreachable in every env** (the builder's choices where
  the design left a detail open; each is for the Tech Lead to confirm or change, and a security review follows)
  · Branch: `feat/passkey-removal-api` (stacked on `feat/passkey-removal-contract`, PR 322)
- **Decision.** The API part of `docs/passkey-spec.md` "Removing a passkey: the design of its own piece", section 6,
  with section 7's read-only command and playbook, built as follows.
  1. **Routes.** `POST /v1/link/retire` and `POST /v1/link/retire/cancel` (body exactly `{jwt, epoch, salt}`; the
     app's key; Journear's vault and sign-in pages only) and `POST /v1/home/link/retire/cancel` (`{jwt, epoch, salt,
     scopeId}`; any live Passport Home sign-in; the passkey's ordinary proof only). Home has no route that asks.
  2. **Off below layout v7.** The three paths exist only with `PASSKEYS` on and `retire_delay_ms` in `get_config`.
     Otherwise the router answers its own `404 not_found` for every method, as before the routes were written. The
     issuer refuses the two new `link_change` actions with the answer an unknown action has always had, and its
     notice route is an unknown path.
  3. **The relayer.** `retire_root` and `cancel_retire_root` join the session pool's method list (150 Tgas each, as
     `cancel_link`). A key's methods can't be edited, so each env's session keys are replaced by the next deploy's
     key step, as when `record_wallet_fingerprints` was added.
  4. **The notice's way from the API to the issuer** is a service binding to the issuer's own Worker (`EMAIL_ISSUER`),
     calling `POST /v1/email/removal-notice {scopeId, rootSub}`. The route answers no request that carries a client
     address or an `Origin`, takes no address and no member, and decides who is told from the chain alone, read from
     two providers that must agree. The binding is written only with `gen --issuer-binding`; no deploy command passes
     it. It goes on with passkey sign-in.
  5. **How the issuer finds an address.** The chain lists members by identity key, never by `sub`, so the issuer
     keeps which identity key an email `sub` is in a scope (`email_identity_keys`, its migration 0006), written when
     that address verifies a code for the scope. An email sign-in that has not signed in since the migration gets no
     notice (logged as `unknown_address`).
  6. **One notice per wallet, sign-in and request** (`removal_notices`), claimed before the send and given back when
     the provider refuses it. A notice counts against the mailbox owners' own budget pool, not the general one.
  7. **Limits beyond the design's "existing link limits":** requests for one wallet 3 an hour and 6 a day; cancels
     never counted there. Requests across one app only raise a log alarm (`passkey_removals_high`).
  8. **The ledger.** A request is recorded as `link_unlink`, a cancel as `link_cancel`, Home's cancel as
     `home_link_cancel`: no new ledger kind, so no ledger migration.
  9. **After a relay** the account's vault shares are ended in every app of the scope, as after every link change.
  10. **A cut-off session.** On a v7 contract, `unknown_session` carries `sessionKeyInUse: true` when the chain has no
      live session for the key and the key is still taken. Two new codes: `409 session_cut_off`, `409 sign_in_removed`.
  11. **The staff command** is `admin <env> passkey:removal:show --scope <scope id> --key <the passkey's key id>`.
      `--key` is the passkey's `sub` (the 64 hex characters in the wallet's path), not an identity key: the contract
      has no view that takes an identity key.
  12. **Words not in D1017**, kept as close to it as possible and marked for the Tech Lead: the notice's subject and
      heading "A passkey is being removed from your wallet"; the button's label "Keep this passkey" (D1017 line 4)
      and its target, Passport Home; "UTC" after a time; the code mail for cancelling a removal keeps today's
      `link_change` wording, because no line was chosen for it.
- **Why.** The safest reading where the design was silent: nothing reachable until the contract can do it; the
  notice decided by the chain and not by a caller; no address or `sub` leaving the issuer; no user-facing sentence
  invented where one was not chosen.
- **Rejected.** A named entrypoint on the issuer for the notice (the API deploys before the issuer, so the next
  deploy of every env would fail). A public, signed HTTP call from the API to the issuer (a new shared secret, and
  sandbox-dev's Workers can't call each other over workers.dev). Reading the member's address in the API (the API
  must never hold it). New ledger kinds (a ledger migration that must be applied before the API, for no report that
  needs them yet). A new security-event kind for many removals (the table's kind list is a constraint: a rebuild of a
  live table for an alarm a log line gives).
- Address impact: **none**.
