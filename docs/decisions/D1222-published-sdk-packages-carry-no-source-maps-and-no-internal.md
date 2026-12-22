### D1222. Published SDK packages carry no source maps and no internal notes
- Date 2026-12-22 · Status: **built, for the Tech Lead's review** · Branch: `fix/npm-no-internal-notes`
- **Decision.** The published JavaScript of `@hana-id/core`, `web`, `react` and `sodax` has no comments except licence
  notices and bundler annotations, and the packages ship no source maps. The `.d.ts` files keep their JSDoc, which
  holds facts only: a note about our process goes in a plain `//` comment beside it, which tsc leaves out of
  declarations. `pack:check` refuses a tarball that names staff, a decision or PR number, a sign-off or a plan in any file.
  No export was renamed: `PROGRAM_SIGNER` keeps its value, a name included, and the other exported names stay (the Tech
  Lead, 2026-12-22).
- **Why.** The sources record who checked what and when, and `docs/security.md` and the sign-off process rely on
  that, but it means nothing to a partner. `tsc` copied it into the JavaScript and, whole, into the maps' inlined
  sources.
- **Rejected.** rewriting the notes in the sources (the record would go); maps without the source text (bundlers warn
  about sources they can't find, and the JavaScript is unminified, so stack traces already read well); tsc's
  `removeComments` (it also drops the JSDoc, `@__PURE__` and all licence notices but a leading `/*!`).
- Address impact: **none**.

Amends: D71
