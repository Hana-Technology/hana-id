# Verified on 2026-12-11: `feat/passkey-signup-link`

- `docs/architecture.md`: "The backup chosen at sign-up in the contract" (new) and the two passkey contract sections' lines on links checked against `links.rs` `signup_link` and `sessions.rs` `open_session`/`create_session_and_derive` (not merged, not deployed)
- `docs/security.md`: "The backup chosen at sign-up in the contract" (new) checked against `signup_link`, its unit tests in `src/tests/email/passkeys/signup.rs` and the sandbox test; the removal section's line on the sign-up backup updated (not merged, not deployed)
- `docs/contract-interface.md`: `create_session_and_derive` with a passkey proof and a `link_jwt`, the passkey order of checks and payloads, "The backup chosen at sign-up" (new) with its sandbox gas, and the v7 "Not in this layout" line, checked against the code (not merged, not deployed)
- `docs/passkey-spec.md`: the status line, "A backup chosen at sign-up" (dated note) and To confirm 22 (the sign-up half answered) checked against the contract and `packages/core/src/links.ts` `signupBackupNonce` with the vectors `passkey-signup-backup-v1.json` (not merged, not deployed)
