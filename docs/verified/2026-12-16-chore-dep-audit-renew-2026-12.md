# Verified on 2026-12-16: `chore/dep-audit-renew-2026-12`

- `docs/operations.md`: "Dependency advisories" checked against `scripts/dep-audit-allow.json`, `node scripts/dep-audit.mjs` (21 advisories, 21 triaged, 0 failing), crates.io and npm for newer releases of each flagged package, and `gh api` for the repository's Dependabot alerts (turned on by the Tech Lead the same day: 204, security updates still off) (not merged, not deployed)
- `docs/security.md`: OPER-9's dated line for the 2026-12-16 re-check checked against the same audit run and the allow list; the Dependabot line checked against `gh api` (on since 2026-12-16, alerts only) (not merged, not deployed)
