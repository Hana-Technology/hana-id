### D1032. Passport Home takes a passkey: the identity gate and Home's derive (P5-c)
- Date 2026-12-11 · Status: **built, not merged, not deployed, unreachable in every env** (`PASSKEYS` is off everywhere;
  the builder's choices where the design left a detail open, for the Tech Lead's review, except point 6, the Tech
  Lead's decision of 2026-12-11; the security review of PR 349's three findings fixed: points 9, 5 and 10) · Branch: `feat/passkey-p5c-home`
  · Relates to D1028 (the design's answers), D972 (the passkey brakes, choices 8 and 18), D1021 (Home's removal cancel)
- **Decision.** `docs/passkey-spec.md` piece 6, row P5-c, built as follows.
  1. **The switch.** With `PASSKEYS` not exactly `on`, every Home route answers a passkey exactly as before: a passkey
     proof in `x-hana-home` is a malformed header (`401 invalid_home_identity`) and one in a derive's body goes to the
     token check (`401 invalid_token`). Nothing is read from the chain. A test holds the answers byte for byte.
  2. **What a Home passkey proof is.** The passkey's ordinary proof whose `aud` is exactly `hana-home`, whose nonce is
     the Home nonce (the gate) or the session nonce (the derive), and whose browser-signed web address is the
     request's own `Origin` (the auth origin), while `("passkey", "hana-home")` is on the contract's exit list in
     force. An app's `passkey:<scope_id>` proof, a registering proof and a proof made on another listed Journear
     address are refused (`not_a_home_client`, `registering_proof`, `passkey_origin_mismatch`). The address check is
     one more than the contract makes; it keeps a proof made on another Journear page from being a Home proof.
  3. **Order: the cheap checks first.** The proof's form, `aud` and nonce are read from its bytes before any chain read;
     the exit list (the cached `get_config`), the header's times and the Home key's signature come next; only then is
     the record read on both RPC providers and the proof verified. The gate takes no relay margin (it relays nothing);
     the derive does.
  4. **The derive.** Only for the same passkey Home signed in with (a token Home sign-in with a passkey body, or the
     reverse, is `403 home_account_mismatch`; the first before any read); only where the passkey already reaches a
     wallet (`opened` true, or an active member; an unread `opened` is refused too: `404 home_no_wallet`, the
     contract's `Nothing to open here`); the session key signs the passkey CKD payload; a passkey reaches Home only
     through `("passkey", "hana-home")`, never an app's or a shared client.
  5. **The brakes.** The address's block after refused passkey proofs is checked before a passkey identity is read
     from the chain on the two routes that relay (the derive and Home's removal cancel: the gate's `passkeyBrake`),
     and before the body's proof. Read-only Home routes are not held by it (it is a brake on the relayer's gas). A
     passkey derive takes an open-relay slot for the address and one from the wallet's own pool
     (`home-login:<scope>:<sha256(path)>`), not an app's: Home has no app, and no other wallet's derives can fill it.
     A verifier mismatch keeps the address's slot for an hour and logs `passkey_verifier_mismatch`; Home has no app to
     count against or stop (as Home's removal cancel, D1021). The app stop and the first-time limit don't apply.
     **A passkey derive always counts in D540's smaller daily share** (20% of `HOME_DERIVES_PER_DAY`), whether or not
     it has opened: a passkey wallet costs nothing to make, so passkeys must not be able to spend the derives every
     Google and email user's export or rescue needs that day (security review of PR 349, MEDIUM).
  6. **No name for a passkey (the Tech Lead's decision, 2026-12-11).** People who sign in only with a passkey have no
     name on Passport Home for now. `POST /v1/home/profile` and `POST /v1/home/name-sharing` refuse a passkey Home
     sign-in (`403 passkey_no_name`) before any read or write (both tables key a row by `(provider, sub)` in clear, and
     nothing stores a passkey's `sub` in clear, D972 choices 8 and 18); the read answers "no name"; piece 6-6 hides
     the name section for them. A name for passkey-only users may come later, as a design of its own.
  7. **No directory row, no Support ID** for a passkey derive (D972 choice 18); `key_exported` is written by the keyed
     user id, as for an export.
  8. **The app list's route** for a passkey is `exit` while `("passkey", "hana-home")` is listed, else `none`.
  9. **A removed passkey gets nothing of its former wallet** (security review of PR 349, HIGH). Its record stays and
     its own path is still its wallet's, so before any Home route acts on a scope for a passkey (the devices list of a
     scope, the name state for an app, the three stops, the fingerprint withdrawal, the derive), the chain is asked,
     `get_identity` on the first two RPC providers, which must agree, whether the passkey's removal in that scope is in
     force (`home/root.ts` `assertSignInKept`): `409 sign_in_removed` when it is, `503 near_unavailable` (the derive:
     `502`) when the chain can't say; the withdrawal answers its usual `{reported: true}` and does nothing. A removal
     that is only waiting changes nothing, as on chain (`assert_not_removed` refuses only one in force); one whose
     time has come by the Worker's clock counts as in force a few seconds before the chain's block says so. The list
     that needs no scope shows a passkey nothing (it has no directory row), without a chain read. Not cached.
  10. **The gate remembers a verified proof** (the review's LOW) in its isolate for at most 60 s and never past the
     proof's end, by sha256 of its text and the Origin: a hit skips the record read and the signature check only. An
     emergency removal of a passkey address then reaches a Home sign-in within about two minutes instead of one. A
     refused proof is never remembered; the derive always checks in full.
- **Why.** The design says Home takes a passkey proof for `hana-home`; these are the details it left open, each the
  stricter reading. The order spends no chain read on a proof meant elsewhere. Point 6 follows from a decided rule.
- **Rejected.** Holding read-only Home routes to the address's passkey block (it would shut a person out of reading
  their own Home for an hour over relays it costs nothing to refuse); a Home-wide open-relay pool (anyone with a
  passkey wallet could fill it for everyone); remembering a verified proof for the Home sign-in's whole life (up to 20
  minutes: an emergency removal of a passkey address would wait that long); checking the removal once in the gate
  (a removal is per scope, and the gate has none); storing a passkey's name under a hash (a design of its own, not
  this piece's); a `passkey` field in `GET /v1/home/config`
  (the page's piece, 6-6, says what it needs).
- Address impact: **none**. No path or key derivation is touched; no contract change.
