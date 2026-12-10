### D749. The public-repo checklist lists personal data and internal docs as the user's decisions; nothing changed
- Date 2026-11-11, refreshed 2026-11-13 · Status: **decided while building, confirmed by the user 2026-11-12;
  2026-11-13: the Tech Lead flips the repository public "towards the end, but not now"** · Built:
  `docs/hackathon-public-checklist.md`
- Decision: before the repository goes public, the checklist has the secrets scan over every branch (run separately on
  2026-11-13; its outcome is a placeholder until the report is in), the branches, pull requests and CI logs that
  become public, the personal data found (file and line, re-run on `develop` @ 35bc103e), the internal docs that
  describe open security items, the GitHub settings, the tags, the licence, every placeholder, and keeping the hosted
  demo up and within its email and relay limits through judging (the real values from the code and the manifest). The
  branch changes none of them.
- Why: each is a trade-off only the Tech Lead can make (privacy, candour, history rewrites); the checklist makes them
  visible before the flip, when they are still cheap.
- Address impact: none.

