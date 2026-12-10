### D219. KMS standby and rotation: another region, the IAM policy names the active key only
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of the spec's rotation playbook and D177 for KMS
  (`docs/operations.md` "Identity token keys on AWS KMS", `scripts/lib/identity-kms.ts`, playbook
  `identity-kms-signer-compromised`)
- Decision: the standby is a separate single-region key in another region than the active key (the schema refuses the
  same region; `kms-add --role next` refuses the standby's region, so a scheduled switch keeps them apart). The key
  policy is the same on every identity key: it delegates `kms:Sign` to the signer user's IAM policy only and denies
  `Sign` to every other principal, `CreateGrant` to all, and key changes to all but the break-glass role (MFA). The
  signer user's IAM policy allows `kms:Sign` on the **active** key's ARN alone (both ARNs only during a switch) and
  denies `Sign` on any other key (`NoOtherKey`), so a leaked credential can't sign with the standby and the standby
  stays a clean recovery, as D177 keeps the testnet standby off the Worker. **Long-term credentials only** (step 7
  review, H1): `sts:GetSessionToken` needs no permission and can't be denied, and its sessions keep the user's live
  permissions (so they would gain the standby at a switch), and deactivating the access key isn't proven to end them.
  The key policy's allow and the IAM allow therefore require `Null aws:TokenIssueTime = true`, and the key policy
  denies `Sign` to any request with `aws:TokenIssueTime` (`NoSessionCredentials`); the Worker uses an `AKIA…` key.
  CloudTrail is matched by `userIdentity.arn`, never by access key id, and `GetSessionToken` by the signer user is an
  alarm. To confirm on staging in the compromise drill: a session of the signer user is refused `Sign`. The
  break-glass role is assumed with MFA (`sts:AssumeRole`), not through IAM Identity Center, and is never deleted or
  renamed (the key policies name it). A switch is: IAM policy (add the target), `kms-switch`, gen, deploy; `kms-retire` after ≥ 2 h
  (at once in an incident), then the old key is disabled and scheduled for deletion (30 days); before a switch, a
  pre-switch check signs one digest with the target key and verifies it against its published `get-public-key` file.
  `next` and `standby` are in different regions too (`next` becomes the active key). Commands: `kms-init`,
  `kms-add --role next|standby`, `kms-switch --to next|standby`, `kms-retire --key previous|standby`,
  `kms-put-aws-key`; they never call AWS.
- Why: a regional KMS outage or a region-scoped mistake leaves a key to switch to; a credential that could sign with
  both keys would make "switch to the standby" keep forged tokens valid after the switch.
- Amends the spec's "IAM user … `kms:Sign` on the identity key ARNs" (now: the active key's ARN).
- Rejected: one policy listing every identity key; key-policy edits for every switch (two places to keep in step);
  multi-region replica keys as the standby (same key material).

