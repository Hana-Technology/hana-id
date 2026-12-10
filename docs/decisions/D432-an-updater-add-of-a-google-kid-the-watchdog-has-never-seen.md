### D432. An updater Add of a Google kid the watchdog has never seen waits until 18 min before it is executable
- Date 2026-11-06 · Status: **asked for by the user (D422's follow-up, `docs/mainnet-readiness.md` 7.16); the design
  proposed by the assistant, confirmed by the user 2026-11-09** · Built: `apps/watchdog/src/run.ts` (`NEW_KID_GRACE_MS`, the re-exported
  `NEW_KID_CANCEL_LEAD_MS`, `newKidDeadline`, `unseenPending`, `newKidsDueWithoutFetch`, `Run.updaterForged`),
  `apps/watchdog/src/checks.ts` (`NEW_KID_CANCEL_LEAD_MS`, alert kind `unseen_key_change`), the playbook
  `unseen-key-change`; no migration (the deadline comes from the change's own `proposed_at_ms` and
  `executable_at_ms`, the evidence from `seen_kids` and `absences`) · Amends D153 and D422 ("a kid never seen" stays forged) for Adds by the updater
- Context: D422 left one false positive. Around a rotation the API cron (3 fetches a run, any listing counts) can see
  Google's new kid from an edge that already serves it before any fetch of the watchdog does. The watchdog then has no
  `seen_kids` row for it, so two of its fetches 60 s apart that miss it made the Add `not_published`: cancelled, every
  updater key deleted, a critical page. Google's key sync then stops until the council installs a fresh updater key,
  and logins signed with the new key get `503 issuer_key_pending` meanwhile.
- Decision:
  - An Add **by the updater** of a Google kid no fetch of this watchdog has ever listed (no `seen_kids` row), missing
    from two fetches ≥ 60 s apart, stays pending until its **deadline = min(proposed + 6 h, executable − 18 min)**
    (`NEW_KID_GRACE_MS`, `NEW_KID_CANCEL_LEAD_MS`; mainnet's provisional 2 h delay gives 1 h 42 min). Meanwhile one
    `unseen_key_change` warning (Slack, email) names the deadline; a fetch that lists the kid with the same material
    confirms it (D86); one that lists other material makes it forged at once; a listing the watchdog can't confirm yet
    (no confirm power) records the kid as seen, and D422's rollout rule takes over (never cancelled, waits the delay).
  - At the deadline, still never listed: `forged_key_change` as before (cancel, delete every updater key, page), with
    `details.new_kid_deadline_ms`.
  - No grace, judged at once as before, when: the owner proposed it (it never deletes updater keys; the council can
    propose again); the watchdog can't act (no key, not a watchdog, wrong network: people then need the whole delay
    to get a council cancel through); `seen_kids` can't be read (fail safe, as D153); the run already found the updater
    forging (an updater change judged forged, or a forged active key), and such a run also ends the grace of every
    unseen Add already waiting (`details.grace_ended: updater_forged`); a delay of 18 min or less (the deadline is at or
    before the proposal: sandbox-dev's 2 min keeps the old rule).
  - A run whose Google fetch fails still judges an unseen updater Add past its deadline (or any, once the run found the
    updater forging) on what earlier fetches recorded: no `seen_kids` row and at least 2 recorded absent fetches →
    forged (`details.judged_without_fetch`). With no recorded absence it judges nothing, as before.
  - Named constants, the same on every env (no override). `NEW_KID_CANCEL_LEAD_MS` is 3·(W + T), the issuer-key
    delay's security bound `MIN_ISSUER_KEY_DELAY_MS` (D80); a test keeps them equal.
- Security trade-off (what a stolen updater key gains from the grace):
  - Never an accepted forged key. The only ways out of the grace are a cancel or a watchdog fetch of Google's JWKS
    (direct, no cache, TLS) listing the kid with the same `n`/`e`, which only Google can cause; Google's own material
    is useless without Google's private key (D153's argument). Waiting buys the attacker nothing on the key itself.
  - The cancel still lands before anyone may execute the change with D80's margin intact: the deadline is 3·(W + T)
    before `executable_at_ms`, the same three runs (two may be missed) the delay floor guarantees after a proposal,
    and a JWKS outage in those runs doesn't stop the verdict (stored evidence).
  - What it does gain: the updater key stays usable up to the grace longer (mainnet: up to 1 h 42 min instead of about
    5 min). With it the attacker can (a) propose more forged Adds: each waits the same way and is cancelled by its own
    deadline, and all of them as soon as one is judged forged; pending Adds count towards the issuer's key limit, so
    they can hold a genuine Add back for that long (DoS only); (b) propose removals of Google's live keys:
    `published_key_removal` pages critical at once and the owner cancels, unchanged (the key can do that without any
    Add); (c) execute changes already due, unchanged; (d) spend up to its 1 NEAR gas allowance per key. No path to
    derivation or to any user's key.
  - The page comes later (at the deadline, not the first run), so people have less time to step in if the watchdog's
    own cancel then fails: at least about 13 min (the deadline's run to the executable time) instead of about 2 h; the
    watchdog retries the cancel every run and pages `protective_action_failed`. The `unseen_key_change` warning at the
    start is the earlier signal, and its playbook says how to check Google's JWKS and have the council cancel early.
  - Residual false positive: a genuine new key that none of the watchdog's fetches (one every 5 min, about 20 over
    mainnet's grace) lists before the deadline is still cancelled and the updater keys deleted. A longer issuer-key
    delay gives a longer grace (up to 6 h).
- Why: D422's reasoning. Around a rotation absence is weak evidence and presence strong; the contract's delay is what
  protects users, and the grace spends only the part of it the watchdog doesn't need to cancel in time.
- Rejected: trusting the API cron's sighting (the updater is exactly what an attacker holds); a fixed grace not tied to
  `executable_at_ms` (it could let a forged key reach its executable time on a short delay); cancelling at once but
  keeping the updater keys (a stolen key would keep proposing, and the genuine key is still cancelled); applying it to
  owner proposals; more fetches per run or Google's other key endpoints during the grace (more evidence for more code:
  reconsider if the residual shows up).
- Not done: sandbox-dev (2 min delay) can't exercise the grace; seeing it there needs an `issuerKeyDelayMs` above
  18 min (a user decision: D80's fast drills).

Amends: D153, D422
