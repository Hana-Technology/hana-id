### D1211. Merge batches: up to six PRs, with a quick pre-check
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21)** · Branch: `docs/d1211-bigger-batches`
- **Decision.** Amends D1200 point 5 (the merge queue):
  1. **Batch size.** Reviewed PRs are batched into one standard check once **6** are ready (was 3) or the oldest has
     waited 60 minutes, whichever comes first. Docs-only PRs ride along with any batch and don't count toward the 6.
  2. **Pre-check before the full run.** Every pair of the batch's branches, and each against `next`, is merged in
     memory (`git merge-tree`) before the batch starts; a pair that clashes waits for the following batch rather than
     failing this one. The standard check itself stops at its first failed step (typecheck about 1 minute in, unit
     tests about 5), so a failing batch costs minutes, not the full run.
  3. **On a failure**, as D1200 point 8: drop the PR the failing test points to and re-run the rest straight away.
  4. Batches run on the Mac mini (D1200 point 1); the laptop only when the mini can't be reached, and then the Tech
     Lead is told and asked to check the mini.
- **Why.** Since the mini took over (a full check there is about 14 minutes, against 28 on the laptop), the cost of a
  run is the mini's time, not the laptop's CPU, and the queue regularly has five or six reviewed PRs at once. Larger
  batches halve the number of full runs. The risk of a larger batch is that one failure holds back every PR in it; on
  2026-12-21, 3 of 6 batches failed, all on interactions between branches (a merge clash, a type missing after a
  merge, a test left stale by a merge), which the clash pre-check and the early stop make cheap.
- **Rejected.** Keeping 3 (more full runs than the queue needs now the mini is free); no limit (one slip would hold
  back the whole queue, and finding the culprit in a big batch takes longer). The proposal the Tech Lead approved
  included a separate quick run of typecheck and the changed packages' unit tests before the full check; on building
  it, the standard check turned out to stop at its first failed step already (a failed typecheck ended a batch at 42
  seconds, failed unit tests at 5m40s, before the browser tests), so the separate run would only repeat that and add
  about a minute; it was left out, and the Tech Lead told.
- Address impact: **none**.

Amends: D1200
