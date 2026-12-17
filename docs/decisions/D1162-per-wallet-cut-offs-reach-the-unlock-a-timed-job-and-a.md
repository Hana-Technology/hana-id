### D1162. Per-wallet cut-offs reach the unlock: a timed job and a background check
- Date 2026-12-17 · Status: **accepted (the Tech Lead, 2026-12-17, through hana-id-decisions, all A)**; part A built on `feat/cutoff-shares-on-removal` (migration 0059), part B on `feat/cutoff-background-check`; neither merged or deployed · Branch: `feat/cutoff-shares-on-removal` · Relates to D1013, D1077, D1082, D1141
- **Decision.** Since contract layout v7 the contract cuts off a wallet's sessions on its own (retire.rs
  `session_cut_off`: a session opened before a passkey's removal took force, or at or before an unlink on that
  wallet), but the API ended the wallet's vault shares only when it relayed the change itself, so a browser could stay
  unlocked until its share's own end (23 h 50 min, or 7 days on a raised app). The four answers, all (A):
  1. **Build both parts**, before passkey removal is reachable by users on any env, no contract change.
     **Part A** (a timed job): when the API relays a `retire_root` that succeeded it writes the removal's due time to
     D1 (migration 0059, `passkey_removals`, one row per wallet). A cron job (D1141's backlog, the late outcomes'
     minutes but :05, at most 2 rows a run, worst case 8 calls with four endpoints) reads `get_account` once when a
     removal comes due; in force, it ends the wallet's shares opened before the moment it took force
     (`revokeAccountShares` with that bound), and a share opened after it (a backup's sign-in) is kept; one in force but
     not yet recorded on chain keeps its row, read again hourly, as an unpause can send it back to waiting (PR 538's review). Still waiting,
     no removal (cancelled), or no answer: nothing ends; a failed read tries again a minute on. Covers the lost-passkey
     case exactly: a device signed in during the 7-day wait. **Part B** (a background check): after an unlock or wake
     has answered, the API reads `get_session` for the share's session behind the answer; a well-formed `null` ends
     the share, a failed read does nothing. Covers unlinks and removals sent straight to the contract and a failed
     revoke.
  2. **Part B's cut-off refuses the next unlock** (the second after the cut-off), not the first: the check runs
     behind the answer, so sign-in speed is untouched.
  3. **Raising sandbox-dev apps above 23 h 50 min goes one app at a time**, starting with the Sodax demo, as
     `docs/operations.md` step 4 says. An operator step, not code.
  4. **One timed drill of the "end every session" lever on sandbox-dev**, at a quiet time, timed against the claimed
     about 1 minute. Its steps are prepared separately; it signs every sandbox-dev user out once and needs both council
     votes.
- **Why.** The removal is the owner's lever against a lost device, and a device that signed in during the wait kept
  opening the wallet after the removal took force. Only the server refusing `K_s` binds a stolen profile (the vault
  runs on the thief's machine), as D1077 found for the owner's floor. Both parts are off the request path, so sign-in
  stays instant, and they are cheap while nothing depends on them. A timed job makes the main case exact; the
  background check catches the cases the API never hears of.
- **Rejected.** (1B) part A only: leaves direct contract calls and a failed revoke as documented limits; (1C) accept as
  a documented limit until mainnet readiness. (2B) refuse the first unlock: every returning page load would wait for
  a chain read (about 0.3 s, up to 1.5 s, "try again" when the chain can't be read). (3B) move every sandbox-dev app to
  7 days at once. (4B) no drill, rely on the tests: an emergency lever never pulled against the deployed API.
- **Limit.** Whoever already got `K_s` on a device they control has the wallet key; this binds only a profile that has
  not unlocked since the cut-off. A lying RPC provider can sign one wallet's devices out once (D1082's class), or hide
  the removal and leave the shares to their own end (as before).
- Address impact: **none**. No path, key or derivation is touched; no contract change.
