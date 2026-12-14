### D1021. Removing a passkey: the API's part, the notices and the staff command
- Date 2026-12-10 · Status: **built, not merged, not deployed, unreachable in every env** (the builder's choices where
  the design left a detail open; the mail wording of point 12 was approved by the Tech Lead on 2026-12-10; the
  security review of PR 332 is done, its findings 2 and 6 fixed here and the rest recorded below)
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
     the provider refuses it. A request on chain is told apart by its own `requested_at_ms`, never by the epoch: a
     notice sent when a `retire-root` code is issued does not stand in for the notice of the request itself
     (security review of PR 332, finding 2: otherwise an email sign-in's holder asks for a code, the others find
     nothing to stop, and the removal made later at the same epoch is silent). A notice counts against the mailbox
     owners' own budget pool, not the general one.
  7. **Limits beyond the design's "existing link limits":** requests for one wallet 3 an hour and 6 a day. Requests
     across one app only raise a log alarm (`passkey_removals_high`). **A cancel shares nothing a request or another
     wallet can fill** (the review's finding 6): its own window per wallet (20 a minute, 200 a day; since D1022 a count per waiting removal and epoch) in place of the
     account's shared link-change window; not held by the app's staff stop of passkey relays; a passkey proof's
     open-relay slot from the wallet's own pool, not the app's. Kept for a cancel by passkey, because they protect
     the relayer and are the caller's own address's only: the address's block after refused passkey proofs and the
     address's open-relay slots. `docs/api.md` lists everything that can still refuse a cancel.
  8. **The ledger.** A request is recorded as `link_unlink`, a cancel as `link_cancel`, Home's cancel as
     `home_link_cancel`: no new ledger kind, so no ledger migration.
  9. **After a relay** the account's vault shares are ended in every app of the scope, as after every link change.
  10. **A cut-off session.** On a v7 contract, `unknown_session` carries `sessionKeyInUse: true` when the chain has no
      live session for the key and the key is still taken. Two new codes: `409 session_cut_off`, `409 sign_in_removed`.
  11. **The staff command** is `admin <env> passkey:removal:show --scope <scope id> --key <the passkey's key id>`.
      `--key` is the passkey's `sub` (the 64 hex characters in the wallet's path), not an identity key: the contract
      has no view that takes an identity key.
  12. **The mail's other words, chosen: approved by the Tech Lead on 2026-12-10 as built.** The notice's subject and
      heading: "A passkey is being removed from your wallet". The button: "Keep this passkey". A time, when the
      wait is under a day: "17 December, 14:05 UTC". The code mail for cancelling a removal keeps the existing
      `link_change` wording. Tests pin each string. **Still open:** where the button leads (Passport Home today;
      row 4.33 below).
- **Recorded by the security review of PR 332 (2026-12-10), not fixed here; each blocks mainnet
  (`docs/mainnet-readiness.md`):**
  - **The notice can be skipped entirely (4.30; high for mainnet).** A stolen Google account, or a passkey's own
    proof, can call `retire_root` on the contract directly: the API never sees it and nobody is mailed. Needed: a
    watcher of the chain's `root_retiring` events that calls the issuer's notice route.
  - **One try, no retry (4.31).** A failed send, an empty budget, or a request not final on both providers within
    about 4.5 s leaves only a log line. Needed: a queue or a scheduled retry until the removal is no longer waiting.
  - **Who gets nothing (4.32).** Google sign-ins, the passkey itself, and email sign-ins not seen since the issuer's
    migration 0006. Needed: every sign-in surface shows a waiting removal, and Google members get a mail.
  - **The mail's button leads where an email-only reader can't act (4.33).** It opens Passport Home, whose cancel
    takes the passkey's proof only. **Open choice for the Tech Lead:** let Home's cancel accept the email member's
    token, or point the button at the app's window. Not changed here.
- **Why.** The safest reading where the design was silent: nothing reachable until the contract can do it; the
  notice decided by the chain and not by a caller; no address or `sub` leaving the issuer; no user-facing sentence
  used without the Tech Lead's word (point 12).
- **Rejected.** A named entrypoint on the issuer for the notice (the API deploys before the issuer, so the next
  deploy of every env would fail). A public, signed HTTP call from the API to the issuer (a new shared secret, and
  sandbox-dev's Workers can't call each other over workers.dev). Reading the member's address in the API (the API
  must never hold it). New ledger kinds (a ledger migration that must be applied before the API, for no report that
  needs them yet). A new security-event kind for many removals (the table's kind list is a constraint: a rebuild of a
  live table for an alarm a log line gives).
- Address impact: **none**.
