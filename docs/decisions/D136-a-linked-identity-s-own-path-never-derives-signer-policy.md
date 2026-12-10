### D136. A linked identity's own path never derives; signer-policy keys are checked like any key
- Date 2026-10-30 · Status: built (`feat/email-login-1`), from the review (LOW-1, LOW-2, info)
- Decision:
  - `derive_key` (and the derive half of `create_session_and_derive`) refuses a session whose path identity is a
    member of an account, pending or active (`Sign-in method is linked to an account`): a session an identity opened
    on its own path before it joined can't make a second wallet.
  - `set_signer_policy` (a governed upgrade's `migrate` only) checks every new key with `set_issuer_key`'s rules
    (leading zeros stripped, 2048–4096 bits, odd exponent other than 1), so a zero-padded copy of hana's modulus can't
    pass as a co-signer's key.
  - `set_signer_policy` takes `overlap`: `true` (adding a signer) keeps the 10-minute overlap and leaves dropped
    signers' keys until the owner removes them (they can't count once it ends; `get_issuer_keys` still lists them);
    `false` (replacing a compromised signer) opens no overlap and removes the dropped signers' keys at once.
- Why: each closes a path the review reproduced; none changes an address.

