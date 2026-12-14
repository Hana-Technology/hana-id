### D1060. Passkey removal burst alarm: the API counts relayed removals now, a contract counter later
- Date 2026-12-14 · Status: **decided by the Tech Lead 2026-12-14; phase 1 (API count) built, not merged, not deployed; phase 2 (contract counter) planned for the next contract upgrade that happens anyway** · Branch: `feat/removal-burst-alarm`
- **Decision.**
  1. **Data source now: the API's own relay count.** The API counts, env-wide, every passkey removal request
     (`retire_root`) and every cancel (`cancel_retire_root`) it actually relayed (after a relay that succeeded, or one
     whose outcome is unknown; a refusal, a relay certainly not executed and a contract refusal count nothing), and writes a `passkey_removal_burst` security event when a
     level is crossed, once per level, window and window start. No contract change. A cancel is **disputed** when
     the sign-in that cancels (its identity key) is not the one that asked (`retirement.requestedBy`).
  2. **Data source for mainnet: a contract counter** (`removal_stats` totals and a `get_removal_stats` view, state
     layout v8) read by the watchdog, added in the next contract upgrade that is happening anyway: never an upgrade
     run only for this. Not built now; a planned item for that upgrade (`docs/roadmap.md`,
     `docs/mainnet-readiness.md`).
  3. **Levels, per env in the manifest** (`removalAlarm`, written to the API as the var `REMOVAL_ALARM`; provisional until real traffic exists; counted in fixed UTC windows: the clock hour, the UTC day, the limiter's 7-day week, each judged on a sliding
     estimate with the previous window, so a burst split by a window's edge is not halved). Testnet
     (sandbox envs): requests warn at 10 in an hour or 30 in 24 h, alarm at 30 in an hour or 100 in 24 h; disputed cancels warn
     at 3 and alarm at 10 in 24 h. The day warning (30 in 24 h) is the Tech Lead's addition of 2026-12-14, after the
     first version; no week level on testnet. Mainnet (the defaults on any other network, and what the API reads a bad value as): requests warn at 5 an hour or 20 in
     24 h, alarm at 20 an hour, 50 in 24 h or 150 in 7 days; disputed cancels warn at 2 and alarm at 5 in 24 h.
     Plain cancels are counted and shown in the event, with no level of their own. On testnet the event goes by
     the existing security-event email (the admin feed, to the security alias only: the count has no org; verified in `apps/admin/src/feed.ts` and its test, the mail carries the kind's title and counts, the playbook link is on the admin's Security & monitoring view), not a page; paging comes with phase 2.
  4. **Never an automatic pause.** A pause also stops every `cancel_retire_root`, so it takes away the owners'
     defence; after the unpause each waiting removal waits at least the link wait again. A pause is the council's
     call; the playbook `passkey-removal-burst` says so.
  5. **The alarm says when it can't count** (security review of PR 390): a limiter or event-write failure writes one
     `passkey_removal_burst` event with `counter: unavailable` an hour at most, to the security alias.
- **Why.** v7 has no countable removal data (no counter, no aggregate view, `retired` not enumerable), and the API
  only logged per-app crossings that nobody was alerted to. The API count is small, needs no governed upgrade, and
  fits partners testing on testnet first. Its blind spot is stated: a removal sent straight to the contract (a
  Google token or the passkey's own proof, the attacker's own gas) is not seen, so it is a testnet answer; the
  contract counter is the only complete source the watchdog can read with its existing two-RPC cross-check.
  Disputed cancels are the sharpest signal (an honest removal is almost never cancelled by another sign-in, and an
  attacker can't suppress the victims' cancels), so their levels are low.
- **Rejected.** A contract change now (a governed upgrade and a security review for a testnet alarm). Reading chain
  events through an indexer or a block scan (a new dependency, over a Worker's subrequest limits and D417's free
  tier; it is row 4.30's watcher). `view_state` enumeration of `retired` (public RPCs refuse it past a small state
  size, it shows no cancels, not a stable interface). A level on plain cancels (a cancel is the owner defending and
  can't exceed the requests). A watchdog page in phase 1 through an API route (ties the watchdog to the API it is
  meant to be independent of; phase 2 replaces it). An automatic pause (above). Levels on chain for phase 2 (the
  manifest, as the exit alarm: no owner setter, no governance-delay surface).
- Address impact: **none**.
