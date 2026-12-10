### D157. Disposable-domain list: one pinned upstream commit, parents match, updated by PR
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); merged · Source: build of
  `docs/email-login-spec.md` "Rate limits and abuse" (Q10, D123)
- Decision: `packages/email/src/disposable-domains.ts` vendors `disposable_email_blocklist.conf` of
  `github.com/disposable-email-domains/disposable-email-domains` (CC0 1.0) byte for byte at commit
  `e4f0910adf5ab418dc998a1d8e6c15906ca04864` (2026-10-23, 9927 domains), its sha256 checked by a test. A domain is
  blocked when it **or any parent** is listed (upstream lists registrable domains and asks implementers to match
  subdomains). The guard keeps `gmail.com`, `googlemail.com` and `google.com` (and their parents) off the list, in the
  test and in `scripts/update-disposable-domains.mjs`, which is the only way to update it (a reviewed PR, an upstream
  commit at least 7 days old, as the workspace's `minimumReleaseAge`).
- Why: exact-match only would let `anything.<disposable>` through; a fresh upstream commit is unreviewed third-party
  data that decides who may log in.
- Rejected: exact match only; fetching the list at runtime.

