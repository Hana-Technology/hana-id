### D155. Attached gas for the email-login calls covers 4096-bit keys
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); measured in batch 2, the API sets the values in build-plan
  batch 6 · Source: email-login build plan batch 2, the spec's "Gas and storage"; batch 2 review (L3)
- Decision: attach 250 Tgas to `create_session_and_derive` with a `link_jwt` (the spec said 150), 250 to
  `link_identity` (spec: 100), and 150 to `cancel_link` and `unlink_identity` (the spec gives no value). Measured in the
  sandbox (`docs/contract-interface.md` "Gas of the email login calls"): one RS256 verification costs ≈ 17–18 Tgas at
  2048 bits and ≈ 67 at 4096, the largest modulus `set_issuer_key` accepts. A linked login needs ≈ 59 Tgas at 2048
  bits and ≈ 156 at 4096 (two verifications plus the MPC's 20); `link_identity` burns 37.2 / 134.6; `cancel_link` and
  `unlink_identity` 19.8 / 68.5. The values cover the 4096-bit worst case with ≥ 1.6 times the need.
- Also: at 4096 bits the plain logins outgrow the API's current values (`create_session` 68.8 burnt against 50
  attached; `create_session_and_derive` ≈ 89 needed of 100). Batch 6 raises them (100 and 150) unless the issuer keys
  are kept at 2048 bits (below).
- Why: unused gas is refunded and the prepaid amount only counts against the relayer key's allowance while the call
  runs, so a high value costs nothing; a low one fails logins the moment an issuer (Google, or Hana's email key)
  rotates to a larger key, which the contract allows.
- Alternative for the user: cap self-issued (email) keys at 2048 bits in a later contract version (Hana chooses that
  key size: the spec's KMS keys are `RSA_2048`), and keep the gas values for Google's 2048-bit keys with a check in
  the watchdog. Not done here: no contract change in this batch.
- Rejected: the spec's 150 for the linked login (fails with 4096-bit keys); 100 for `link_identity` (likewise).
- Built in batch 6 (`feat/email-login-6`, `apps/api/src/gas.ts`): `create_session` 100, `create_session_and_derive`
  150, a linked login 250, `link_identity` 250, `cancel_link` and `unlink_identity` 150 (D232).

