### D215. The KMS signer in the manifest: keys by role with their ARNs, credentials as Worker secrets of one IAM user
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of the spec's "D1 schema, manifest and secrets" and "Where
  the key lives" (`packages/env/src/identity.ts`, `apps/api/scripts/gen-wrangler.ts`, `apps/api/src/identity/signers.ts`)
- Decision: `identityToken.signer` is `{kind: "aws-kms", credentials: {kind: "worker-secret", iamUser}, keys: {active:
  {kid, arn}, standby?: {kid, arn}, next?: …, previous?: …}}`. Each key carries its own single-region ARN (no
  `mrk-` key, no alias) and its region is the ARN's; there is no `awsRegion` field. The schema also requires: one key
  per role (distinct kids and ARNs), every published key in a role and every role's key published, every key in one
  AWS account, and the standby in another region than the active key (D219). `standby` is optional only for the
  window between a switch to it and the new standby's `kms-add`. `gen` writes `IDENTITY_SIGNER` (`worker-secret` or
  `aws-kms`), `IDENTITY_ACTIVE_KID` and, for KMS, `IDENTITY_KMS_KEY_ARN` = the active key's ARN only. The credentials
  are the IAM user's long-term access key as two Worker secrets (`IDENTITY_AWS_ACCESS_KEY_ID`,
  `IDENTITY_AWS_SECRET_ACCESS_KEY`), set together by `identity-key kms-put-aws-key` (one `wrangler secret bulk` from
  `aws iam create-access-key`'s JSON, checked for the manifest's user, `Active`, `AKIA…`). A Worker without
  `IDENTITY_SIGNER` (configured before step 7) keeps the Worker-secret signer unless it has `IDENTITY_KMS_KEY_ARN` (a
  half-applied config: refused, `signer_kind_missing`); an unknown kind, a missing ARN or missing
  credentials refuse every mint (`503 identity_signer_unavailable`), and a KMS Worker never falls back to a
  Worker-secret key. The kind is `aws-kms`, as the spec and the email issuer name it, not `kms`.
- Why: the spec's standby lives in a second region, which one `awsRegion` can't express; ARNs pin the exact key (an
  alias can be repointed outside the manifest, a multi-region replica isn't an independent key). Only the active ARN on
  the Worker keeps a switch a reviewed manifest change. `credentials` names how the Worker authenticates so a later
  mechanism (a role through a broker) is a new kind, not a silent change. Workers can't assume an IAM role without
  another long-lived secret (the spec).
- Amends the spec's manifest sketch (`keys: {active, standby, next?, previous?}` as kids, `awsRegion`).
- Rejected: one region for all keys; ARNs of every role on the Worker; temporary (`ASIA…`) credentials (they need a
  session token and a refresher the Worker doesn't have).

