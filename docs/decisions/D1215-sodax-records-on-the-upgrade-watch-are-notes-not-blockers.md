### D1215. Sodax records on the upgrade watch are notes, not blockers
- Date 2026-12-21 · Status: **decided** (the Tech Lead, 2026-12-21) · Branch: `fix/watch-sodax-notes`
- **Decision.** Sodax, its SDK and its contracts are trusted. Journear does no security review of Sodax's code. On
  the upgrade watch (`check-reviewed-programs`), every Sodax record carries `trusted: 'sodax'` (trust is exactly that
  value). When a value of one differs from the record (an upgrade, other code, a new owner or signer, a settings
  change), the check prints it under
  "Note (trusted partner)", with the readings it carries, and exits 0 unless a blocking record also differs. It must
  not:
  1. make the check fail;
  2. block a deploy or deploy-check's `reviewed-programs` group (there it is a warning);
  3. stop the steps before a mainnet demo session;
  4. page or alert as a failure (no watchdog or cron runs the watch today).

  Everything else still blocks exactly as before: Circle (USDC), Tether (USDT), Permit2, NEAR, Journear's own
  contracts, and any non-Sodax Solana or Sui program. A record without the field fails on any difference. Only the
  comparison with the record becomes a note. On Sodax's records these still fail as before: a value that can't be read
  or comes back empty (exit 1), the providers disagreeing (exit 1), a provider that doesn't answer (exit 2), a
  network's own problem (behind, stuck, another chain), and a problem in the record file itself. A network whose only
  differences are notes counts as fully checked for the 2-day limit (D1189).

  **What this exposes, accepted:**
  1. After any change to Sodax's code, owners or settings, the approval window keeps showing the same reviewed
     reading of Sodax calls.
  2. That includes the signs of a key takeover: a lowered Safe threshold, a new signer, a new upgrade authority.
  3. Nothing switches off or alerts, and the 2-day limit doesn't catch it. The only signal is a `NOTE` line in a
     check run by hand.
  4. The exposure is limited to funds sent through Sodax calls. Journear's keys aren't touched.

  **The Tech Lead's answers (2026-12-21, on PR 663):**
  1. The approval window: accepted as above. The window keeps reading Sodax swaps and bridges after a Sodax upgrade;
     the note is shown and nothing switches off. This was decided knowing that signs of a Sodax key takeover become
     notes too, and that the exposure is limited to funds sent through Sodax calls.
  2. The Squads v4 program that Sodax's Solana multisig runs on stays blocking: it isn't Sodax's code, and it is
     frozen. Its record is `squads-v4-program`, outside the trusted Sodax list, so any change to it fails.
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
