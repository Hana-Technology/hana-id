### D1000. Passkeys piece 2: the contract's verifier is a pure module that nothing calls; what was decided while building it
- Date 2026-12-09 · Status: **built as `passkey-spec.md` piece 2 describes; the points below decided while
  building, for review in the PR** (the first is a change to a text the TypeScript side already had) · Built (branch
  `feat/passkey-contract-p2`, not merged, not deployed): `contracts/hana-signer/src/webauthn.rs`; its tests
  `src/tests/webauthn/` (61); the differential generator and corpus `packages/core/test/passkey-diff.ts`,
  `passkey-diff.test.ts`, `vectors/passkey-diff-v1.json`; the test-only crate `contracts/webauthn-probe` and the
  sandbox tests `contracts/integration-tests/tests/webauthn.rs`; `packages/core/src/passkey/errors.ts` (one text);
  `scripts/ci-changes.mjs` (the Rust tests' new inputs), `scripts/dep-audit.mjs` and `dep-audit-allow.json` (the
  probe's lockfile), `.github/workflows/ci.yml` (the cache list) · Docs: `passkey-spec.md` ("Notes from the build of
  piece 2", the gas figures, "To confirm" 1, 2, 3, 26 and the new 27 to 30), `architecture.md` ("Passkey proofs: the
  contract's verifier"), `security.md` ("Passkey proofs in the contract"), `contract-interface.md` ("Passkey proofs:
  a module nothing calls yet", "Gas of a passkey verification"), `operations.md`, `README.md` · Relates to D964,
  D966 (the spec's decisions), D972 (the API's check and its lists of refusal texts), D998, D999.
- **Scope.** Piece 2 only: the proof's byte form, the identity rule, the two challenge forms, checks 1 to 8, the
  shared vectors, Wycheproof, the differential test. Not built: the funnel, the record, the address list, any
  state, `migrate` (piece 3).
- **Decided while building:**
  1. **`aud_invalid`'s text is "The passkey proof has an invalid aud"** on both sides (it was "Invalid aud in the
     passkey proof" in `errors.ts`). The old text contained `Invalid aud`, a refusal the contract already gives, and
     the API tells the contract's refusals apart by finding one text inside another; the spec says a passkey refusal
     must not reuse a text the contract has. No other file used the old words. A contract test now fails on any
     such clash, in either direction.
  2. **The module keeps two refusals the spec called TypeScript-only**, `record_mismatch` and `text_prefix`, because
     it is pure and is handed its record by a reader, as the TypeScript verifier is. It also refuses a record that
     is not a key of the identity rule's byte form (an RSA record with exponent 1 or 3 could be forged against),
     leaving only "on the curve" to the signature check. The contract's own storage can reach none of these.
  3. **The contract's refusal texts are the TypeScript messages, word for word**, held equal by a contract test that
     reads `errors.ts`. They are not panics yet: the module answers a result and piece 3 panics with the text.
  4. **The fuzzing harness is the spec's differential form**, a seeded generator on the TypeScript side with a
     committed corpus the Rust tests read, plus seeded properties in the crate. Not cargo-fuzz: it needs a nightly
     toolchain and new dependencies, and would test the same parser. The longer run is two commands, not yet a step
     of `pnpm verify --full` ("To confirm" 30). *(Later the same day it became one: see "After the security review"
     below.)*
  5. **The sandbox reaches the module through a test-only crate**, `contracts/webauthn-probe`, that compiles the
     same source file. The alternative, a test method on hana-signer, would have put code in the audited contract
     and made the module reachable. The probe's `Cargo.lock` holds no package or version that hana-signer's does
     not, so it brings no new crate; it joins the advisory check with the three serde_json entries hana-signer has.
  6. **No new dependency anywhere.** P-256 is the host function; the curve check uses `num-bigint`, already linked
     for RSA; the proof and the JSON are read by hand.
- **Measured** (sandbox): an ES256 sign-in's verification 1.62 Tgas, an ES256 sign-up's 4.77 (3.20 of it the curve
  check), RS256 17.1, the costliest proof 17.5, each under a budget a test holds.
- **Checked by hand** (mutation: one rule of `webauthn.rs` taken out or changed at a time, then `cargo test --locked
  webauthn`): 123 changes, 112 of them fail at least one test. The other 11 are each a rule held twice, and the
  change that takes out both holds fails a test: the proof text's base64 (the strict decoder and the comparison with
  the re-encoded text: 5 changes pass alone, the 2 that leave neither hold fail); an unknown algorithm in a proof
  (the decoder and the key rule); the RSA exponent's length (the decoder and the key rule); an unknown algorithm in a
  record (the form check and the fingerprint); the RS256 signature's length (the module and the RSA verifier it
  calls, `oidc.rs`, which this branch does not change); an RS256 record with a 64-byte signature (refused as
  `signature_invalid` by either verifier); and one change that was too weak to be a removal (a high surrogate
  followed by another escape), whose two real removals fail. One change found a missing test (a key that is not a
  string inside a nested object), which was added.
- **Found and not changed here** (each a "To confirm" item with a recommendation): the TypeScript verifier counts
  the 4,096 limit in UTF-16 units, not bytes (27); the curve check's cost (28); the API's generated list of the
  contract's refusals stops at `lib.rs`'s first `#[cfg(test)]` and so misses the refusals written after it (29).
- **After the security review of PR 287** (2026-12-09, at `b2e5f70f`: ready to merge, three lows; the changes are
  additive, tests, comments and docs, and no rule of the module changed):
  1. *A test gap closed on both sides:* a surrogate escape next to the raw character whose half it would be
     (`"\uD83D😀"`, `"😀\uDE00"`, in a value and in a key) is refused by both scanners and is now in the contract's
     table and in the generator.
  2. *A fourth place where the two verifiers name a different fault,* now listed and in the corpus: an ordinary
     proof whose record is an ES256 key on no point of the curve, filed under its own fingerprint. TypeScript:
     `record_mismatch`; the contract: `signature_invalid` (it checks a record's bytes and leaves the curve to the
     signature check, which costs nothing more; the curve check would cost 3.2 TGas on every sign-in). The
     contract's own storage cannot hold such a record. The differential test lets exactly this pass and requires the
     corpus to hold it. The corpus was regenerated (the generator's lists changed), under the next seed whose corpus
     meets the corpus test's bars (0x0d200).
  3. *`Verified.cred` says on the field itself* that it is never evidence of which passkey signed.
  4. *The list of what piece 3 must do that the module cannot* is in `passkey-spec.md` under that name (thirteen
     points, from the review).
  5. *"To confirm" 27 to 30:* the builder and the reviewer recommend the same; recorded as proceeding unless the
     Tech Lead objects (told 2026-12-09): the TypeScript side counts UTF-8 bytes in piece 5's next part (27); the
     on-curve check is kept (28); the generator of the contract's refusal list is fixed now in a branch of its own
     (`fix/signer-panics-scan`) and piece 3 writes `PASSKEY_VERIFIER_PANICS` from `Refusal::message`, both before
     the `PASSKEYS` switch goes on (29); cargo-fuzz as a separate non-shipping crate before the audit freeze (30).
  6. *The longer differential run is a step of `pnpm verify --full`* (`passkey-diff`, in the contract's lane after
     its builds; `PASSKEY_DIFF` in `scripts/verify.mjs`): the TypeScript generator writes 40,000 inputs under seed 1
     into hana-signer's `target/`, and the contract's differential test, named in full with `--exact`, reads them.
     About 70 seconds on a busy machine (30 to write, 40 to compare). A test in `scripts/test/verify.test.ts` fails
     if the Rust test is renamed, since `cargo test <name> -- --exact` passes having run nothing.
- 2026-12-09 (branch `feat/passkey-p5-next`, not merged; piece 5's second part): **"To confirm" 27 is done.** The
  TypeScript verifier counts the proof text's 4,096 limit in UTF-8 bytes (`passkeyProofBytes` in
  `packages/core/src/passkey/proof.ts`), as the contract's `proof_bytes` does, and before every other check. The
  third place where the two verifiers named a different fault is gone. The constant is renamed
  `PASSKEY_PROOF_MAX_BYTES` (was `…_MAX_CHARS`; only a test used it). A text over the limit in UTF-16 units is over
  it in bytes, so it is refused without being encoded; a lone surrogate counts as the 3 bytes it would be sent as.
  The shared vectors are unchanged. The corpus was written again **under the same seed**: the rule beside
  `DIFF_SEED` moves the seed when the generator changes, and here only the verifier did, so the inputs are byte for
  byte the same and 4 verdicts changed (`text_base64` → `text_too_long`); the rule's text now says so. The API's
  outer check of a proof's shape (`isPasskeyProofShape` in `apps/api/src/validate.ts`) needed no change: its
  pattern admits only ASCII, where characters are bytes. **Left for piece 3**, because this part did not touch the
  contract's tree: `differential.rs` still has the arm that let the old difference pass (`TextTooLong` against
  `text_base64`); no input reaches it now, and it should be deleted so that a return of the difference fails the
  contract's test as well as the TypeScript corpus test, which already fails on it. **Address impact: none** (a
  refusal's name for a text that both sides refuse; no accepted proof, path or key changes).
- **ADDRESS IMPACT: NONE.** No existing function of the contract is changed (the only edits to existing contract
  files are one `mod` line in `lib.rs` and one in `tests.rs`); nothing calls the new module (a unit test fails if
  any file names it); the built wasm holds nothing of the module (three builds at one path with `cargo near build
  non-reproducible-wasm --no-abi`, 626,599 bytes each: this branch's wasm is byte for byte the wasm of `e8e075f7`,
  the commit it started from, with four comment lines put where `lib.rs` now declares the module, sha256
  `d04e2a9df9a17aea5ba91741938f0a27629bc578bd0d32c95b938c32f71177d0`; against `e8e075f7` unedited, sha256
  `60635be7c334d153be222c66e5917a16d74819606b3a1a8c3fa10de95cf23a99`, 23 bytes differ, each the line number of a
  panic location in `lib.rs`, 4 higher); no state, layout, path or derivation is touched. The identity rule in the module becomes an
  address input for passkey users only when piece 3 lets the contract accept a passkey proof, and it is the rule
  D966 decision 3 fixed, pinned by the same vector file and hash as the TypeScript side.

