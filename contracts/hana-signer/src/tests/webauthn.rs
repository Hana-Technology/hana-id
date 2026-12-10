//! Tests of `webauthn.rs`, the passkey proof verifier (docs/passkey-spec.md "What the contract verifies" and "Tests").
//!
//! The shared files under `packages/core/test/vectors/` are read at run time through the repo root, never copied:
//! the identity rule and both challenge forms (`passkey-v1.json`, pinned by its SHA-256 on both sides), the accepted
//! and refused proofs (`passkey-proof-v1.json`), Project Wycheproof's P-256 and RSA signature cases (`wycheproof/`),
//! and the differential corpus (`passkey-diff-v1.json`: inputs with the TypeScript verifier's verdicts). The
//! TypeScript verifier (`packages/core/src/passkey`) reads the same files.

// Also read by the tests of the contract around the verifier (tests/email/passkeys.rs).
pub(super) mod support;

mod client_data;
mod differential;
mod guards;
mod identity;
mod proofs;
mod properties;
mod signatures;
