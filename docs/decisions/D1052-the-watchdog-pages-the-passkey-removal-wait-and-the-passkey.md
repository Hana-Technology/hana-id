### D1052. The watchdog pages the passkey removal wait and the passkey addresses
- Date 2026-12-14 · Status: **built, not merged, not deployed (the watchdog's next deploy, by the Tech Lead, puts it in force)** · Branch: `fix/watchdog-v7-fields`
- **Decision.** The watchdog's governance diff (`apps/watchdog/src/diff.ts`) pages a critical `governance_change` on the
  v7 removal wait (`retire_delay_ms`, `pending_retire_delay`, paired like the other delays: a decrease coming into
  force as scheduled is info `config_matured`) and on the v6 passkey addresses (`get_passkey_config`, newly read:
  `passkey_origins`, `pending_passkey_origins`, paired like the client lists). A snapshot from before an upgrade
  stands for what that layout's `migrate` gives (7 days and nothing pending; no passkey address), so a v5 snapshot
  judged against a v7 run raises only `state_version` unless one of them changed since.
- **Why.** sandbox-dev went v5 → v7 on 2026-12-14 and the council lowered the removal wait (proposal #22) with no
  watchdog alert: a lowered wait lets a stolen backup remove a user's passkey sooner, so it must page like
  `change_delay_ms`. A new passkey address widens where existing passkeys can be asked to sign; a dropped one locks
  its users out at once.
- **Rejected.** Taking the first v7 read as the baseline (as V4_CONFIG does for the exit lists): a decrease made
  between the last v5 run and the first v7 run would be missed. A warning for the passkey addresses (like shared
  clients): an address decides where passkey proofs count for every passkey wallet, closer to the console audiences.
- Address impact: **none**.
