### D366. Nothing erasure or retention does touches what derivation depends on
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `scripts/lib/uid-erase.ts`,
  `0007_retention.sql`, `apps/api/src/changes/retention.ts` · Source: task brief; `docs/architecture.md` "Key
  derivation"
- Decision: the chain stays the source of truth for identities, accounts and paths, and nothing here writes to it; the
  directories and the ledger are indexes and history. `K_sub`, `USER_ID_KEY`, the CKD inputs and the vault's shares are
  untouched (an erasure doesn't revoke live sessions: the user can do that, and a share is keyed by `sha256(path)`, not
  by the uid). An erased user who logs in again through Hana gets the same wallets, and new rows are written; a new
  request covers those. Not an address-derivation change, so no address-freeze call-out applies.
- Why: an erasure of Hana's records must never cost a user their funds.

