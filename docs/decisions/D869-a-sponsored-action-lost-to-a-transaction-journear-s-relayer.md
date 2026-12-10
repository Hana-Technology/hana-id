### D869. A sponsored action lost to a transaction Journear's relayer didn't send is not charged to the partner
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18** (the Tech Lead's words: "go with your recommendation:
  not charged"); the review amendments below to confirm; answering the open question of D843's review (item 18) · Built (not deployed): `apps/api/src/evm/
  sponsor-settle.ts` (`settleNotCharged`; `settleAsCharge` keeps `lost` only; the window names shared with
  `sponsor.ts`), tests `apps/api/test/evm-sponsor.test.ts` ("D869: …"), `evm-sponsor-relayer.test.ts` (the real relayer's
  own detection, staff closing the slot, the reconciler). Current state: `docs/api.md` (the reconciler, the billing
  records, the monthly view), `docs/operations.md` ("Watching it", "Billing records"), `docs/security.md` (the billing
  records). Amends D852 (billing records) and D847 (the reconciler's `consumed_elsewhere`).
- When a relayer slot is used up by a transaction Journear's relayer did not send (`consumed_elsewhere`: the relayer
  stops on it, staff close the slot, the reconciler reads the relayer's `closed` verdict) and the user's action in it is
  lost, the partner is not charged: the send row settles at 0 (`consumed_elsewhere`), the amount set aside goes back to
  the app's and the env's day budgets, and the user's and the app's and the env's day counts, the user's attempts and
  the failure slot are given back (none of it was the user's or the partner's doing). Once: the row moves only from the
  status it was read in, so only one settlement moves it, and that one knows what was already returned: a `rejected`
  row's counts were settled at its rejection (given back then for a cause not the user's, kept for the user's own
  `request` cause), so only its money comes back (found in the automated review of this change: returning them again
  would have eaten into other actions' counts the same day; tests for every prior status and two settlements at once).
  The row is final: no later receipt, mined verdict or correction moves it (they act on open, or settled-at-head, rows
  only).
- The billing record is kept: outcome `consumed_elsewhere`, `settled_wei` 0, no cost figures (`total_cost_wei` NULL), in
  D1 `evm_sponsor_billing` and mirrored to `usage.evm_sponsored_txs`; the monthly view groups it apart (its count is
  Journear's own losses; a billing job summing `settled_wei` never bills it). `evm_relay_nonce_taken` says
  `charged: false`.
- Schema: the existing outcome `consumed_elsewhere` is used only for this case and now means "not charged". After the
  PR's review (below) three in-place edits to migrations that are applied nowhere yet: `0022_evm_sponsor.sql` and
  `migrations-usage/0009_evm_sponsored.sql` allow a correction with no transaction when its outcome is
  `consumed_elsewhere` (`tx_hash IS NULL AND corrects IS NOT NULL AND outcome = 'consumed_elsewhere' AND record_key =
  'fix:' || send_id`, the ledger's with `LIKE 'fix:%'`); `0022` and `0023_near_relay_billing.sql` add the security event
  kind `evm_relay_closed_slot_mined` to their `security_events.kind` lists.
- Amended after its review (2026-11-18, to confirm): (L1) a row settled from a receipt at head, then reorged out, whose
  slot staff then closed (the relayer's verdict `closed` `consumed_elsewhere`) is corrected by the reorg check to not
  charged: the row `consumed_elsewhere` at 0 and a correction record `fix:<send>` at 0 with no transaction superseding
  the first (never an edit), in one D1 batch guarded on the status read and `confirmed_at IS NULL` (two runs at once:
  one moves it); the money it was charged and the counts it kept come back once (the failure slot only when it wasn't
  `executed`, which freed it already; nothing more for a rejected row). (L2) a mistaken close: for 7 days the cron's
  lowest-priority step reads the closed row's own persisted hashes (4 rows, 8 hashes a run) and writes
  `evm_relay_closed_slot_mined` once per row if one mined (playbook `evm-relay-closed-slot-mined`); it never charges.
  Tests for every open prior status (`sending`, `sent`, `timeout`, `unknown`) and the in-flight place freed, the
  ledger round trip of a NULL-cost record and the monthly view with it (PGlite).
- Known, negligible: counts are un-hit in the windows of the row's creation time, so an action whose attempt was
  counted just before UTC midnight and whose row was created just after decrements the next day's attempts count.
- Rejected: charging the reservation (the code before: the partner paid for a loss caused by Journear's own key); a new
  outcome value such as `not_charged_relayer_fault` (a schema change in two migrations for a meaning the existing,
  single-purpose outcome already carries); keeping the reservation as a "loss amount" (the other sender's spend from
  the relayer wallet isn't known, and a billing job could mistake it for a cost).
- Address impact: none.

