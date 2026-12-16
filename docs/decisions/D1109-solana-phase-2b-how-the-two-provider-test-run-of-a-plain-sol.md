### D1109. Solana phase 2b: how the two-provider test run of a plain SOL send is built
- Date 2026-12-16 · Status: **build choices (Claude, under D1104); the Tech Lead may revisit any point in review** ·
  Branch: `feat/solana-test-run` · Continues D1104 (points 5 to 7)
- **Decision.**
  1. **The switch.** The manifest's `solana.preview` (`{rpc, rpcFallback}`, beside the vault's `rpc`/`rpcFallback`)
     turns the test run on; no checked-in manifest has it. The build carries it as `HanaEnv.solanaPreview` (not in
     `HanaEnv.solana`: the vault never calls these providers) and the auth Worker's `EVM_PREVIEW_ORIGINS` carries
     its origins beside the EVM preview's (one sorted list), so only `/approve`'s `connect-src` names them. Its URLs
     may have a path of at most two plain lowercase words (letters and single hyphens, no digits, at most 12
     characters each: OnFinality's `/public`), never a query or credentials.
  2. **Row 7.24's rule is in the manifest check now**: outside `local*`/`sandbox*` envs `solana.rpcFallback` is
     required, and the two must be different registrable domains. Solana stays devnet and dev-env only, so today
     this is a rule for later.
  3. **Per provider**: devnet's genesis hash once per window page (below), `getMultipleAccounts([from, to])`, then
     `simulateTransaction` (`sigVerify: false`, `replaceRecentBlockhash: false`, both accounts asked back,
     `minContextSlot` the read's slot), commitment `confirmed`. Calls to one provider never overlap and start at
     least 1.2 s apart (OnFinality's limit is one request a second, its CORS preflight counted); one failed call is
     tried once more. The two providers run side by side. An answer over the transport's cap is its own kind of
     unavailable (`too_large`), not a broken provider, and is not tried again. Pre-balances, when given, must be
     exactly one per account key of the message (three).
     **Genesis once per page, not every run**: the window page asks each provider once and keeps the answer for the
     requests it shows after (a queue). The endpoints are fixed by the build, the check is about which cluster that
     endpoint serves, and a provider that would switch clusters between two requests could as well lie at the first
     check; asking again on every run would spend OnFinality's one-a-second, 1,000-a-day budget for nothing. The test
     run backs nothing (the vault's own check asks the genesis hash on every request), so this is enough here; a test
     run that gates signing would ask it every run.
  4. **The agreement rule** (`agreeSolanaReads`, core `solana-preview/agree.ts`): either provider unavailable (or the
     two more than 32 slots apart) gives unavailable; one says it fails and the other not gives disagree; both fail
     gives would-fail (for want of funds only when both name the same funds error); both succeed and every watched
     account (lamports, owner, data, executable) matches before and after, with the simulation's own pre-balances and
     fee, gives the run; any other difference is asked once more at the larger slot of the four, then disagree. One
     answer alone is never shown.
  5. **What the window shows**: nothing for a match, while running, or when unavailable (no quiet line, no loading
     line); the red "more leaving" line with one SOL row for anything but the card's exact change (the sender's
     balance exactly −amount −fee and the recipient's exactly +amount, from the simulation's own pre-balances; either
     account's owner, data or executable flag changing), in either direction; the amber would-fail line (its SOL wording for funds);
     the amber "didn't agree" line on disagree (from the plan's table; the brief named only the first two). Every
     line is an existing string. The run has 10 s.
  6. **Approve is never held by the first run.** Its re-check (only after a run that answered more than 10 s ago; a
     would-fail already on show is not stopped twice) is one simulation per provider within 3 s, with the existing
     "Checking it again before you approve…" line; only both now failing stops the press (would-fail, "This changed…"), and the next press goes
     through.
  7. **Strict answers**: lamports past 2^53 are malformed (JSON can't carry them exactly), as is a non-null
     `replacementBlockhash` or a simulation slot below the read's. Rent is never a constant.
  8. **The probe** (`scripts/solana-provider-probe.ts`) also sends a preflight and a POST back to back, as a
     browser does, and reports what happens, without failing on it: OnFinality refuses that POST (429), so the
     window's first call there uses its one retry (the preflight is then cached for 600 s).
  9. **Silencing is a known gap, written down** (security review of PR 466): any page in the user's browser can spend
     OnFinality's keyless one-a-second limit on the same IP, so the window's call and its retry both get 429 and the
     run goes silent (unavailable). Accepted while the run backs nothing beyond a plain SOL send whose card already
     says exactly what moves; mainnet-readiness row 7.27 says it must not be silenceable this way before it backs
     more. Silent on unavailable was confirmed by the Tech Lead on 2026-12-16 (relayed via the hana-id-decisions
     session: "show nothing, as on EVM, test networks only").
  10. **The vault's own devnet check asks each of its providers one call after the other** (genesis first; nothing
     more of a provider that isn't devnet), not both calls at once.
- **Why.** OnFinality answers two calls sent at once with 429. The read-only probe (2026-12-16) showed both
  providers agree on a quiet pair of accounts, and that busy accounts (validators paying vote fees every slot) make
  honest providers differ: hence the retry at one slot and the simulation's own pre-balances. Silent by default keeps
  the window as it is for the normal case (D1104 point 7).
- **Rejected.** A quiet "couldn't check" line (noise for a check that backs nothing on sandbox-dev). Holding Approve
  for the first run (D1104: never held). Showing one provider's answer alone. New wording for disagree (an existing
  line fits). Putting the test run's providers in the vault's CSP.
- Address impact: **none**.
