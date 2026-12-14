# Verified on 2026-12-14: `chore/advisory-review-2026-12`

- `docs/roadmap.md`: Test stability row's advisory-triage sentence checked against `scripts/dep-audit-allow.json` (no entry due on or before 2026-12-31: 2027-02-28 for RUSTSEC-2026-0382, 2027-03-31 for the other 12) and `node scripts/dep-audit.mjs` (21 advisories, 21 triaged, 0 failing) (not merged, not deployed)
- `docs/operations.md`: "Dependency advisories" checked against the same allow list and audit run: unchanged, still current (not merged, not deployed)
