### D1215. Sodax records on the upgrade watch are notes, not blockers
- Date 2026-12-21 · Status: **decided** (the Tech Lead, 2026-12-21) · Branch: `fix/watch-sodax-notes`
- **Decision.** Sodax, its SDK and its contracts are trusted. Journear does no security review of Sodax's code. On
  the upgrade watch (`check-reviewed-programs`), every Sodax record carries `trusted: 'sodax'`. When one differs from
  the record (an upgrade, other code, a new owner or signer, a settings change), the check prints it under
  "Note (trusted partner)", with the readings it carries, and exits 0 unless a blocking record also differs. It must
  not:
  1. make the check fail;
  2. block a deploy or deploy-check's `reviewed-programs` group (there it is a warning);
  3. stop the steps before a mainnet demo session;
  4. page or alert as a failure (no watchdog or cron runs the watch today).

  Everything else still blocks exactly as before: Circle (USDC), Tether (USDT), Permit2, NEAR, Journear's own
  contracts, and any non-Sodax Solana or Sui program. A record without the field fails on any difference. On Sodax's
  records, three things still fail as before: a provider that doesn't answer (exit 2), a network's own problem (behind,
  stuck, another chain), and a problem in the record file itself. A network whose only differences are notes counts as
  fully checked for the 2-day limit (D1189).
- **Why.** Sodax is the first customer (D1126) and a trusted partner. Reviewing its code, and stopping deploys and
  demo sessions whenever Sodax upgrades its own contracts, cost time and protected nothing Sodax doesn't already
  control. Trust comes from an explicit field on each record, never from the id, so a non-Sodax record (a Circle or
  Tether token sitting inside a Sodax reading, say) can't be trusted because of its name. A load-time test holds every
  `sodax-` id trusted and no other.
- **Rejected.**
  1. Dropping Sodax's records from the watch: the note still tells a person what changed, at no cost.
  2. Deciding trust from the `sodax-` prefix: one wrong id would trust someone else's program.
  3. Also making provider outages on Sodax's networks notes: not asked for. It stays blocking (exit 2) for now.
- Address impact: **none**.

Amends: D1078, D1189
