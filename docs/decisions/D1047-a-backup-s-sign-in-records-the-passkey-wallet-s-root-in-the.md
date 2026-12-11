### D1047. A backup's sign-in records the passkey wallet's root in the directory
- Date 2026-12-11 · Status: **decided by the Tech Lead, 2026-12-11** (option B for backups, and the row kept for passkey-only wallets; no API behaviour changed; not merged, not deployed) · Branch: `feat/passkey-backup-signin` · Relates to D1045, D972, D314, D310, D1032
- **Decision.** When a Google or email backup of a wallet made with a passkey signs in (`POST /v1/login`), the
  wallet directory is written as for any member's sign-in: the wallet's user, the backup's row, and the passkey as
  the root row, with the passkey's `sub` (the hash of its public key, the text the path carries on chain) in clear.
  The answer carries that user's Support ID. A passkey's own `POST /v1/login` still writes no row and carries no
  Support ID (D972 choice 18). Following from the rows: Passport Home finds such a backup as a member of the passkey
  root (`member: true`) and, once the chain confirms it, shows and stops that wallet's devices, auto-approvals and
  email sharing, as for any linked sign-in. This matches the spec's lost-passkey table ("the backup opens the same
  wallet"): the backup is a full way in to the wallet.
- **Why.** The backup's email or Google identity is already in Hana's records, and Google and email wallets already
  map a person to a wallet there; support needs to find a recovered wallet by its backup.
- **Cost, accepted.** Staff, and anyone who reads a leaked copy of the database, can tie that email or Google
  account to the passkey wallet.
- **Rejected.** Option A: write no passkey root row and have Passport Home read the chain for a backup's wallet.
- **Passkey-only wallets keep their row too (the Tech Lead, 2026-12-11; closes the point found while checking).**
  The vault sends `POST /v1/wallets/record` after every sign-in, a passkey's own included, and that route reads the
  root from the session's path. So a wallet made with a passkey gets its user, its wallet rows and the passkey as
  the root row (its `sub`) at the passkey's first sign-in, with no backup at all. This is so since the vault's
  passkey sign-in (piece 6-1), and it **stays as the code does it**; the design text that said "a passkey has no
  directory row" (D972 choice 18) is corrected to match. *Why:* the row holds no email and no name; the `sub` and
  the addresses are public on chain; support finds the wallet by address; Home uses the row; and it matches option B
  for backups. *Rejected:* skipping the record for passkey-only wallets. What stays true: a passkey's own
  `/v1/login` and Home's passkey routes write no row and give no Support ID, Home reads no row for a passkey
  itself, and no name is kept for a passkey. Pinned by `wallet-directory.test.ts` "a session on a passkey's own path
  records as any other" and the vault's `passkey-backup-signin.test.ts` "the wallet record". By the code as read
  (not tested here), the link and removal routes' sync (`syncAccount`) writes the same root row when a passkey
  wallet's link changes.
- Address impact: **none**.
