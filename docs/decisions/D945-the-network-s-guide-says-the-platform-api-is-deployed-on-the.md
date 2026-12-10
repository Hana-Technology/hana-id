### D945. The network's guide says the platform API is deployed on the test setup (sandbox-dev) and not switched on for any organisation, in place of "not deployed in any environment"
- Date 2026-12-02 · Status: **built** (branch `fix/flaky-tests-1201`, PR 172, not merged; a docs change, nothing
  deployed) · **Approved by the Tech Lead 2026-12-02** ("ok") · Follows D940 (its "Still to do" left the guide's
  sentence for the Tech Lead to word) · Relates to D932 (the guide), D943 (the gate before any switch-on) · Built:
  `docs/platform-guide.md` (the "Not available yet" box, the `sandbox-dev` values paragraph in section 2, the Last
  verified line), `packages/core/test/integration-doc.test.ts` (the pinned sentence), `docs/README.md` (the guide's row)
- **What changed.** The guide said the platform API was "**not deployed** in any environment", and that its
  `sandbox-dev` values were for when it is deployed there. That stopped being true with the 2026-12-01 deploy of
  sandbox-dev (D940): the platform API's routes run there, with the platform switch off for every organisation. The
  box now says "It is **deployed** on the test setup (`sandbox-dev`), but it is **not switched on** for any
  organisation"; section 2 says the API "is deployed there but not switched on for any organisation: Journear confirms
  the values when it switches it on for you". The test pins both phrases and refuses "not deployed" anywhere in the
  guide.
- **Not changed.** The box still opens "Not available yet": nothing says a partner can use the platform API. Switching
  it on for any organisation still waits for D943's gate, including the owed live check that a caller can't choose
  `cf-connecting-ip`. sandbox-dev runs `develop` @ `0db0232781b3`, from before D943 was merged, so the Worker's own
  per-IP limit the guide describes (section 8) is not deployed yet; that is one more reason the switch stays off.
- Address impact: **none.** Docs and a doc test; no contract, key, path or derivation change.

