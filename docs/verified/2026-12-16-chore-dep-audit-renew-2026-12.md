# Verified on 2026-12-16: `chore/dep-audit-renew-2026-12`

- `docs/operations.md`: "Dependency advisories" checked against `scripts/dep-audit-allow.json`, `node scripts/dep-audit.mjs` (21 advisories, 21 triaged, 0 failing), crates.io and npm for newer releases of each flagged package, and `gh api` for the repository's Dependabot alerts (off, so the "on" line was corrected) (not merged, not deployed)
- `docs/security.md`: OPER-9's dated line for the 2026-12-16 re-check checked against the same audit run and the allow list; the Dependabot to-do checked against `gh api` (still off) (not merged, not deployed)
