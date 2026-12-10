### D311. The wallet record: ECDSA and Ed25519 over a `hana-id/wallet-record/v1` statement, the identity proof's scheme
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`packages/core/src/wallet-record.ts`, `test/wallet-record.test.ts`) · Source: D310 point 3, D179
- Decision: each address is proven by its own key over
  `"hana-id/wallet-record/v1" ‖ 0x00 ‖ borsh(env) ‖ borsh(signer) ‖ borsh(app_id) ‖ borsh(scope_id) ‖ borsh(path) ‖
  borsh(chain) ‖ borsh(address) ‖ session_pk(32) ‖ u64le(issued_at_ms)`: Stellar, Ed25519 over the statement itself;
  EVM, secp256k1 ECDSA (RFC 6979, low s, `r ‖ s ‖ v`) over `sha256(statement)`, the identity wallet proof's scheme
  (D127). The prefix starts with `hana-id`, so the vault's D179 raw refusal covers it with no new rule, and the 0x00
  ends it, so no other Hana message is a statement. The app id is in it too, beside what D310 lists.
- Why it is never another signature (argued in the module's header, each point tested): Stellar transactions, Soroban
  auth entries and SEP-53 sign a 32-byte hash and Ed25519 binds the exact message, which is always longer; EVM
  transactions, EIP-191 and EIP-712 sign a keccak256 digest, ours is a sha256 digest (a cross-hash second preimage);
  the approval flow's non-raw kinds sign those same hashes; a raw Stellar request starting `hana-id` is refused before
  any popup (D179).
- Accepted residual (D179's, by construction): a raw EVM request is any 32-byte digest, and every ECDSA proof is a
  signature over one. The vault refuses its own session's record digest (D317), but a user who approves a raw EVM
  signature over a digest an attacker computed for the attacker's own session can let the attacker list that EVM
  address under the attacker's own user. That user approval already authorizes any transaction from the key (the popup's
  red warning); raw signing is off by default, a guarded change, never auto-approved and refused for test apps; the row
  is only ever under the attacker's own user; an address under more than one user is shown so (`sharedWith`, the CLI's
  warning).
- Rejected: a BIP-340 Schnorr signature with the EVM key for a strict "never" (no ECDSA raw signature is a Schnorr one):
  using one secp256k1 key for ECDSA and Schnorr has no proof of joint security, and Bitcoin's designers advise keeping
  them apart with a hardened derivation step (bitcoin-dev, P. Wuille), so it would trade a bounded bookkeeping residual
  for an unproven risk to the funds key; a separate record key (a new derivation tuple: it proves nothing about the
  wallet's own key); a session-key signature alone (it proves the session, not the address).
- **Amended 2026-11-04 (security review finding, MEDIUM; branch `feat/user-id-identity-sub`): a session-key signature
  is now required too.** The chain-key proofs alone don't tie an address to the path: the API can't derive addresses,
  and a session public key is public (`get_session`), so anyone could sign a statement with their own Stellar or EVM
  key naming a victim's live session key and path, pass the session check, and have their address listed as the
  victim's wallet (a wrong payout address for a partner that trusts the list). The vault now also signs, with the
  session's non-extractable WebCrypto key, `"hana-id/wallet-record-session/v1" ‖ 0x00 ‖ borsh(env) ‖ borsh(signer) ‖
  borsh(app_id) ‖ borsh(scope_id) ‖ borsh(path) ‖ session_pk(32) ‖ u64le(issued_at_ms) ‖ sha256("hana-id/wallet-record-
  proofs/v1" ‖ 0x00 ‖ for stellar then evm: borsh(chain) ‖ borsh(address) ‖ borsh(Vec<u8> signature))` (Ed25519 over
  the message itself; core `walletRecordSessionMessage`, `signWalletRecordSession`, `verifyWalletRecordSession`, zip215
  off). It covers every field of the body and the env, signer, app and scope the API supplies. It is never another
  session-key signature, nor another one it: the session key signs only the contract's `"hana-id-session-v1:"`
  messages, the vault share actions' `"hana-id-vault-v1:"` and the identity token's `"hana-id-identity-v1:"`, fixed
  layouts the vault builds itself (it never signs caller-chosen bytes with that key); this domain differs from each in
  its first 8 bytes and none is a prefix of another, and Ed25519 binds the exact message (tested in
  `packages/core/test/wallet-record.test.ts`). The chain-key proofs stay: the session signature proves the vault, the
  chain-key ones that it holds those keys. D311's raw-EVM residual is unchanged (the attacker still needs its own
  session's key, so the row stays under its own user).


Amends: D313
