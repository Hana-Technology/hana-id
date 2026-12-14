### D1052. The watchdog pages the passkey removal wait and the passkey addresses
- Date 2026-12-14 · Status: **built, not merged, not deployed (the watchdog's next deploy, by the Tech Lead, puts it in force)** · Branch: `fix/watchdog-v7-fields`
- **Decision.** The watchdog's governance diff (`apps/watchdog/src/diff.ts`) pages a critical `governance_change` on the
  v7 removal wait (`retire_delay_ms`, `pending_retire_delay`, paired like the other delays: a decrease coming into
  force as scheduled is info `config_matured`) and on the v6 passkey addresses (`get_passkey_config`, newly read:
  `passkey_origins`, `pending_passkey_origins`, paired like the client lists; a read that fails, has another shape or
  is missing on a v6+ contract pages `passkey_config_unavailable` and is not diffed, never failing the run). A
  snapshot from before an upgrade, or from a watchdog older than this build (no `v7Fields` mark), stands for what
  the layout's `migrate` gives (7 days and nothing pending; no passkey address), so a v5 snapshot judged against a
  v7 run raises only `state_version` unless one of them changed since, and a change made before this build was
  deployed pages critical at its first run. `pending_updater_keys` is diffed as critical too (an older gap).
- **Why.** sandbox-dev went v5 → v7 on 2026-12-14 and the council lowered the removal wait (proposal #22) with no
  watchdog alert: a lowered wait lets a stolen backup remove a user's passkey sooner, so it must page like
  `change_delay_ms`. A new passkey address widens where existing passkeys can be asked to sign; a dropped one locks
  its users out at once.
- **Rejected.** Taking the first v7 read, or an older watchdog's v7 snapshot, as the baseline (as V4_CONFIG does for
  the exit lists): a decrease made between the upgrade and this build's first run would be missed (found in the
  security review of PR 382). Failing the whole chain read on a bad `get_passkey_config`: it would blind the cancel
  and pause steps. A warning for the passkey addresses (like shared
  clients): an address decides where passkey proofs count for every passkey wallet, closer to the console audiences.
- Address impact: **none**.
