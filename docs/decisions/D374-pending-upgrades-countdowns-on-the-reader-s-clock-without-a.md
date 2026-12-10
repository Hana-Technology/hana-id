### D374. Pending upgrades: countdowns on the reader's clock without a reload; "not a published release" as an alert
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `web/src/pages/Upgrades.tsx`, `web/src/lib.tsx`
  (`useNow`, `countdown`) · Source: D86 Q11, D333, governance-spec "Alerts"
- Decision:
  - The page shows the signer and env, when the chain was read, the governance delay, the pause state (an alert), and
    each pending item: the upgrade (code hash, proposed, takes effect), an owner transfer, a withdrawal (exact NEAR from
    yocto), shorter delays (now → becomes) and new console audiences. With a published release: its version, source
    commit, reproducible-build command and the diff command to the release before it ("the first published release"
    when there is none). Without one: **Not a published release** as an alert, telling partners to treat the upgrade as
    unexplained and ask Hana.
  - Countdowns are `atMs − now` on the reader's clock, re-rendered every 30 s; the view itself is read once (a "read
    the chain again" button, and "Try again" after an error such as `503 near_unavailable`). An item past its time, or
    one the view marks `due`, says it can be executed or accepted now.
  - Everything shown is contract-wide and public on chain; the page carries nothing of the org or its users.
- Why: a countdown that only moves on reload misleads; re-reading the chain every 30 s would spend the org's budget for
  no new information (the timelocks don't move).
- Rejected: polling the route; showing the raw yoctoNEAR amount only.

