### D216. KMS `Sign` with `MessageType = DIGEST`: the Worker hashes, AWS sees 32 bytes
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of the spec's "Signing" bullet (`apps/api/src/identity/kms.ts`)
- Decision: the adapter computes `sha256(header ‖ "." ‖ payload)` itself and calls `Sign` with `MessageType: DIGEST`,
  `SigningAlgorithm: ECDSA_SHA_256`; the IAM and key policies require both values (`kms:MessageType`,
  `kms:SigningAlgorithm`).
- Why: the token's claims (`sub`, `sid`, wallet addresses, later the email) never leave Cloudflare, whereas `RAW` sends
  the whole signing input to AWS; the request has a fixed size whatever the token's (`RAW` caps the message at 4096
  bytes); the self-check verifies the same bytes the Worker hashed. It matches the email issuer's adapter (RSA,
  `DIGEST`). `DIGEST` gives a credential holder no more than `RAW` would: either way it can sign any token it likes.
- Rejected: `RAW` (claims at AWS, a size limit, no gain in what a leaked credential can do).

