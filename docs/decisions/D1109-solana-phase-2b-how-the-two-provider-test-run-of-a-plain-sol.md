### D1109. Solana phase 2b: how the two-provider test run of a plain SOL send is built
- Date 2026-12-16 · Status: **build choices (Claude, under D1104); the Tech Lead may revisit any point in review** ·
  Branch: `feat/solana-test-run` · Continues D1104 (points 5 to 7)
- **Decision.**
  1. **The switch.** The manifest's `solana.preview` (`{rpc, rpcFallback}`, beside the vault's `rpc`/`rpcFallback`)
     turns the test run on; no checked-in manifest has it. The build carries it as `HanaEnv.solanaPreview` (not in
     `HanaEnv.solana`: the vault never calls these providers) and the auth Worker's `EVM_PREVIEW_ORIGINS` carries
     its origins beside the EVM preview's (one sorted list), so only `/approve`'s `connect-src` names them. Its URLs
     may have a path of at most two short plain segments (OnFinality's `/public`), never a query or credentials.
  2. **Row 7.24's rule is in the manifest check now**: outside `local*`/`sandbox*` envs `solana.rpcFallback` is
     required, and the two must be different registrable domains. Solana stays devnet and dev-env only, so today
     this is a rule for later.
  3. **Per provider**: devnet's genesis hash once per window page, `getMultipleAccounts([from, to])`, then
     `simulateTransaction` (`sigVerify: false`, `replaceRecentBlockhash: false`, both accounts asked back,
     `minContextSlot` the read's slot), commitment `confirmed`. Calls to one provider never overlap and start at
     least 1.2 s apart (OnFinality's limit is one request a second, its CORS preflight counted); one failed call is
     tried once more. The two providers run side by side.
  4. **The agreement rule** (`agreeSolanaReads`, core `solana-preview/agree.ts`): either provider unavailable (or the
     two more than 32 slots apart) gives unavailable; one says it fails and the other not gives disagree; both fail
     gives would-fail (for want of funds only when both name the same funds error); both succeed and every watched
     account (lamports, owner, data, executable) matches before and after, with the simulation's own pre-balances and
     fee, gives the run; any other difference is asked once more at the larger slot of the four, then disagree. One
     answer alone is never shown.
  5. **What the window shows**: nothing for a match, while running, or when unavailable (no quiet line, no loading
     line); the red "more leaving" line with one SOL row when the sender would lose more than the amount and the fee,
     or an account's owner, data or executable flag changes; the amber would-fail line (its SOL wording for funds);
     the amber "didn't agree" line on disagree (from the plan's table; the brief named only the first two). Every
     line is an existing string. The run has 10 s.
  6. **Approve is never held by the first run.** Its re-check (only after a run that answered more than 10 s ago; a
     would-fail already on show is not stopped twice) is one simulation per provider within 3 s, with the existing "Checking it again before
     you approve…" line; only both now failing stops the press (would-fail, "This changed…"), and the next press goes
     through.
  7. **Strict answers**: lamports past 2^53 are malformed (JSON can't carry them exactly), as is a non-null
     `replacementBlockhash` or a simulation slot below the read's. Rent is never a constant.
  8. **The vault's own devnet check asks each of its providers one call after the other** (genesis first; nothing
     more of a provider that isn't devnet), not both calls at once.
- **Why.** OnFinality answers two calls sent at once with 429. The read-only probe (2026-12-16) showed both
  providers agree on a quiet pair of accounts, and that busy accounts (validators paying vote fees every slot) make
  honest providers differ: hence the retry at one slot and the simulation's own pre-balances. Silent by default keeps
  the window as it is for the normal case (D1104 point 7).
- **Rejected.** A quiet "couldn't check" line (noise for a check that backs nothing on sandbox-dev). Holding Approve
  for the first run (D1104: never held). Showing one provider's answer alone. New wording for disagree (an existing
  line fits). Putting the test run's providers in the vault's CSP.
- Address impact: **none**.
