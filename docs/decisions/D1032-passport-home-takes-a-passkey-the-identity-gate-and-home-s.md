### D1032. Passport Home takes a passkey: the identity gate and Home's derive (P5-c)
- Date 2026-12-11 · Status: **built, not merged, not deployed, unreachable in every env** (`PASSKEYS` is off everywhere;
  the builder's choices where the design left a detail open, for the Tech Lead's review) · Branch: `feat/passkey-p5c-home`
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
  6. **No name for a passkey.** `POST /v1/home/profile` and `POST /v1/home/name-sharing` refuse a passkey Home
     sign-in (`403 passkey_no_name`) before any read or write: both tables key a row by `(provider, sub)` in clear, and
     nothing stores a passkey's `sub` in clear (D972 choices 8 and 18). The read answers "no name".
  7. **No directory row, no Support ID** for a passkey derive (D972 choice 18); `key_exported` is written by the keyed
     user id, as for an export.
  8. **The app list's route** for a passkey is `exit` while `("passkey", "hana-home")` is listed, else `none`.
- **Why.** The design says Home takes a passkey proof for `hana-home`; these are the details it left open, each the
  stricter reading. The order spends no chain read on a proof meant elsewhere. Point 6 follows from a decided rule.
- **Rejected.** Holding read-only Home routes to the address's passkey block (it would shut a person out of reading
  their own Home for an hour over relays it costs nothing to refuse); a Home-wide open-relay pool (anyone with a
  passkey wallet could fill it for everyone); a cache of agreed records for the gate (records never change, so it
  would be safe, but every Home call reads them for now, as `POST /v1/login` does; revisit if Home is slow); storing a
  passkey's name under a hash (a design of its own, not this piece's); a `passkey` field in `GET /v1/home/config`
  (the page's piece, 6-6, says what it needs).
- Address impact: **none**. No path or key derivation is touched; no contract change.
