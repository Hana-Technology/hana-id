### D200. Link volume: a contract counter with hourly alarm thresholds, replacing the indexer scan
- Date 2026-11-02 · Status: confirmed by the user: count and alarm, no refusal (option A, after review H1/H2);
  contract and watchdog built; the watchdog deployed on sandbox-dev 2026-11-02 (it skips the check on the v2
  contract), the contract not deployed (it comes with v3) · Source: batch 5 review (the FastNear scan reads about 13
  logins per run at about 75 KB each, so it falls behind and pages on ordinary traffic); the link-cap review (H1, H2)
- Threat, stated as it is (review H1): with a stolen email signing key alone (1-of-1 at launch) a thief can log
  into every email-rooted wallet, log into every Google-rooted wallet that already has an email member, and link their own Google account into victims' email
  wallets (case A, one Google account per victim and scope). Since D133 a link also needs the session key's signature,
  so the key alone can't join an email identity to someone else's Google wallet. Only the last of the three makes new
  links. The defence against a stolen key is its custody (KMS, a second signer, D121); the counter only detects bursts.
- Decision: the contract counts every new link, immediate or pending (the combined login with a `link_jwt`, cases A
  and B, and `link_identity`; not cancels, unlinks or lazy activations), in fixed UTC-hour windows, per scope and in
  total, and **never refuses a link**. When a count is at or above its threshold after a link, the window records it
  (`flagged_scopes`, `total_threshold_reached`) and the first crossing per window emits `link_threshold_reached`.
  Defaults 50 per scope and 500 in total per hour, changed by the owner (council) with `set_link_thresholds`: a
  lowering applies at once, a raise only after `governance_delay_ms` (a raised threshold could hide an attack). A view
  (`get_link_stats`) reports the current and previous hours; the watchdog reads it each run and alerts when a
  threshold is reached, and on a scheduled raise. The FastNear indexer scan (D192) is removed.
- Window boundary (review L1): the windows are fixed hours, so a burst that straddles a boundary is split between two
  windows and each half may stay under a threshold; the view keeps the previous hour so the watchdog can add them.
- Why: exact, on chain, no third party or data budget, cheap (≈ 0.3 Tgas per link) while v3 isn't deployed.
- Rejected: a refusing cap (option A+, built first). It bounded little (H1: the takeovers it was meant to brake need
  more than the key), and anyone could burn it (H2: one Google account and one email looping `link_identity` and
  `cancel_link`) and lock real users out of linking logins for the hour.
- Built (contract, branch `feat/link-cap`): `get_link_stats`, `set_link_thresholds`, events `link_threshold_reached`
  and `link_thresholds_set` (`docs/contract-interface.md` "Link volume: the hourly counter"). The view's `previous` is
  `null` when the previous hour had no links; its `total_threshold_reached` also reads the thresholds in force, so a
  lowered threshold shows at once. Per-scope counts are deleted lazily (each counted link deletes up to 4 older than
  the previous hour). `set_link_thresholds` and the other v3 owner methods are on the API's never-relay list.
- Built (watchdog, branch `feat/email-login-5`): the view is read with the chain snapshot, before the run is recorded
  and its lock released; `link_threshold_reached` (critical, per flagged scope and for the total, keyed by window,
  current and previous hour; alert only, the links went through), `link_volume_high` (warning, current total ≥ half
  `total_per_hour`), `link_stats_unavailable` (warning: `missing` with an email issuer on chain, `malformed`, or
  `read_failed`; open threshold alerts stay open while the view can't be read); a threshold raise (`link_thresholds`,
  `pending_thresholds`) is a critical governance change, lowering a warning; playbook `link-volume`. The read is
  isolated: a malformed or failing view marks only the link check, never the snapshot, so a shape mismatch after an
  upgrade can't blind the Google and email cancels and pauses.
- Not built: nothing on the contract or watchdog side. The watchdog is deployed (batch 5, 2026-11-02); the contract
  goes out with v3.

