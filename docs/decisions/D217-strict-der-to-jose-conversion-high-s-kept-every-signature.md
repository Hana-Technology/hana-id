### D217. Strict DER to JOSE conversion, high-S kept, every signature verified before it is answered
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of the spec's "Signing" bullet and "Tests" ("DER → JOSE
  conversion, high-S and short-`r` cases, refusal when the self-verify fails") (`derToJose` in
  `apps/api/src/identity/kms.ts`)
- Decision: KMS's `ECDSA-Sig-Value` is accepted only as strict DER: one SEQUENCE with a short-form length equal to the
  rest of the input (≤ 72 bytes), two INTEGERs of 1–33 content bytes each, minimal (a leading `0x00` only before a byte
  with its high bit set), non-negative, in `[1, n − 1]` for P-256, nothing after `s`. Each value is left-padded to 32
  bytes (`r ‖ s`, 64 bytes, RFC 7518 §3.4). High-S signatures are kept (JOSE doesn't require low-S, WebCrypto
  verifies both). The answer must name the configured key ARN and `ECDSA_SHA_256`, its base64 must be canonical, and
  the 64-byte result is verified with the manifest's public key for the active kid before the token is returned.
  Tested against frozen node:crypto vectors (32-byte, high-bit, high-S, short `r`, short `s`), 27 malformed encodings,
  thousands of signatures from an independent encoder, and a fake KMS that signs with a real P-256 key.
- Why: a lenient parser accepts several encodings of one signature and hides wiring faults; the self-check catches what
  parsing can't (a wrong ARN, a key whose public half isn't the published one).
- Rejected: normalizing to low-S (pointless for JOSE); trusting KMS's answer without the self-check.

