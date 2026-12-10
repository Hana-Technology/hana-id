### D196. Manifest `emailIssuer` as `identityToken`; the standby key stays off the Worker; init uploads nothing
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (built) · Source: build of the spec's "Issuer configuration", "Signing key"
  and "Migration" ("the signing keys (primary, standby) as Worker secrets"); D173, D177
- Decision: `emailIssuer: {iss, cloudflare: {workerName, d1Name}, signer: {kind: "worker-secret", activeKid} | {kind:
  "aws-kms", awsRegion, keys: {primary: {kid, arn}, standby: {kid, arn}}}, publicKeys, from, sender: "sendgrid" |
  "outbox", dailySendBudget?, access?, sendgridWebhookPublicKey?}`. The JWKS is `publicKeys` alone (kid = RFC 7638
  thumbprint, checked by the schema; 2048–4096-bit RSA, e = 65537, one modulus once). The schema and `gen` refuse
  `worker-secret` off testnet and `outbox` outside `local*`; `gen` also refuses `aws-kms` until batch 10. The
  standby key is published and posted on chain but **kept off the Worker**
  (`.secrets/<env>/email-issuer-signing-key-standby.json`, to move offline), overriding the spec's "primary, standby
  as Worker secrets": a leak of the Worker's secrets then doesn't reach it, and switching to it is a real recovery.
  `scripts/email-issuer.ts init` writes the files and the block and uploads nothing; `put` (run by the user) uploads
  the active key and the three HMAC keys (and the SendGrid key when its file exists), values on wrangler's stdin.
- Why: one place that decides what the issuer publishes; the same model as the identity token's keys, for the same
  reason (D177).
- Left for later: a `switch` / `retire` command for email keys (a key change is also a 72 h owner proposal and a pin
  change, so it belongs with batch 10's rotation tooling).

