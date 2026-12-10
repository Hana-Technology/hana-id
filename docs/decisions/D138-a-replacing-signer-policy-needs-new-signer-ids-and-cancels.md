### D138. A replacing signer policy needs new signer ids and cancels dropped signers' pending keys
- Date 2026-10-30 · Status: built (`feat/email-login-1-r2`), from the second review (N3)
- Decision: in `set_signer_policy` with `overlap = false`, new keys may only go to signer ids the previous policy
  didn't list (`A replacing policy adds keys only for new signer ids`); in either mode, pending `AddForSigner`
  changes of signers that leave the policy are cancelled (event `issuer_key_change_cancelled`, `by` = the contract).
- Why: a replacing upgrade that kept the id `cosign` with a new key left the compromised old `cosign` key counting
  (keys were dropped by signer id only); and a dropped signer's owner-posted pending key would revive, executable by
  anyone, if a later upgrade listed the id again.
- Rejected: an explicit list of kids to remove (the owner can already remove any key at once with
  `remove_issuer_key`; a new id makes the replacement visible in the policy itself).

