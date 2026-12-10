### D468. A permanent exit client: the contract always accepts Hana Home's client, whatever a partner does
- Date 2026-11-09 · Status: **decided by the user 2026-11-09**; the mechanics are designed in batch H6 and reviewed there (`docs/hana-home-h6-design.md`, D480–D488; amended by D482 and D483 for who changes the list and how fast, D487 for the event)
- Context: access to a user's key depends on a client list the partner controls. D460's delay doesn't protect a user who
  isn't watching, because Hana doesn't contact users (D96), and after a delayed turn-off `remove_client` can still remove
  the last Google client at once. The user asked for a way for users to keep access to their funds whatever the partner does.
- Decision: the contract keeps a council-set list of exit clients (Hana Home's Google client and an email equivalent),
  changed only by the council under a timelock, and accepts them for every scope regardless of that scope's `clients` and
  `allow_shared`. A partner can't remove them or opt out. Each use emits an on-chain event the partner and the watchdog can
  see. It is a contract change in batch H6 and changes no path or key: Google's `sub` is the same across clients, so an
  exit client reaches the same wallet.
- Trade-offs: a compromised Hana Home page could reach users of every scope who sign in there, including partners who
  turned off shared login, so a partner can't fully exclude Hana. Hana still never holds a key: it takes the user's own
  sign-in, and the key exists only in their browser. Enterprises must be told (readiness 9.12); the external audit covers it.
- Rejected: a delay and a Home notice only (only helps users who look in time); pressing users to export or link a backup
  at signup (no guarantee); partner terms only (a legal remedy after the loss).
- Open for H6: whether D460's "needs a remaining Google client" and D464's owner seat are still needed once this exists. Settled 2026-11-09: neither is (D480, D481).

Superseded by: `docs/hana-home-h6-design.md` sections 1, 2: Additions wait `governance_delay_ms` (D482); removals are immediate and retired forever (D483); one event per session and an hourly alert-only counter (D487) (was: D468: the exit client list changed only by the council under a timelock; each use emits an event)
