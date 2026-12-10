### D963. Switching EVM gas sponsorship on (Base Sepolia, the go-live checklist's phase 4) is parked until the Tech Lead raises it; what is built stays as it is, switched off
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** ("park gas sponsorship enabling for now") ·
  Built: nothing in code · Docs: `roadmap.md` (the "Gas sponsorship on more EVM chains" row, open decision 6),
  `go-live-after-freeze.md` (a dated note, the overview's phase 4 row, phase 4's top), `operations.md` ("EVM gas
  sponsorship"), `README.md` · Relates to D831 to D852 (section "EVM gas sponsorship"), D960 (gas sponsorship left
  out of the audit) · Number note: D963 appeared on no remote branch on 2026-12-04, so this is D963.
- Decision: the step that switches gas sponsorship on for Base Sepolia (deploying the delegate contracts there, the
  relayer key, its secrets and the deploy, phase 4 of `go-live-after-freeze.md`) is **parked**: nobody starts it
  until the Tech Lead raises it again. Nothing is removed: the delegate contract, the relayer, the API's routes, the
  admin portal's pages and the checklist's steps stay as they are, and sponsorship stays switched off on every env (no
  manifest block). The choice of further EVM chains, which followed Base Sepolia, waits with it.
- No reason was given beyond "for now"; none is recorded here.
- Address impact: **none.** No contract, key, path or derivation change.

