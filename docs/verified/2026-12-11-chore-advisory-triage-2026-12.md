# Verified on 2026-12-11: `chore/advisory-triage-2026-12`

- `docs/operations.md`: "Dependency advisories" checked against `scripts/dep-audit-allow.json` after the review of the entries due 2026-12-31 and `node scripts/dep-audit.mjs` (33 advisories, 33 triaged, 0 failing), the serde_json plan's renewal date moved to 2027-03-31; the verify lock's fresh-worktree bullet and the sandbox e2e bullets checked against `sandboxBinary` and `NEAR_SANDBOX` in `scripts/verify.mjs` (verify runs only a SHA-256-pinned near-sandbox binary) (not merged, not deployed)
- `docs/security.md`: OPER-9's dated line for the 2026-12-11 review checked against the allow list, the two changed Cargo.lock files and the audit run; OPER-8 checked against `sandboxBinary` in `scripts/verify.mjs` (not merged, not deployed)
