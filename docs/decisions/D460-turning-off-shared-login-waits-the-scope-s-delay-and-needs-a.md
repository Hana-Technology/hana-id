### D460. Turning off shared login waits the scope's delay and needs a remaining Google client
- Date 2026-11-09 · Status: **decided by the user 2026-11-09**; **reversed by the user the same day (D480)**, so this entry is history · Not built (batch H6) · Amends the contract's immediate
  `disable_shared_login`; carries out D98's item 4 and extends it · Source: `docs/mainnet-readiness.md` 1.14
- Decision: an owner turns shared login off through the existing `SetAllowShared {allow:false}`, so it waits the scope's
  `change_delay_ms`, and only while a Google client remains in the scope (an email client doesn't count). The change is
  checked at the proposal and again at execution. Hana Home shows a pending turn-off from `get_scope`.
- Options: (a) delay only; (b) keep it immediate; (c) delay and require a remaining Google client.
- Why (c): D98 had already chosen a delay, for D41's exit guarantee. `execute_change` already handles `allow:false`, so only
  the proposal's check changes and no state migrates. The client check closes a hole in the delay alone: `email:{scope}`
  counts in `scope.clients`, so a scope with shared login and email could otherwise end shared login with no Google client,
  stranding unlinked Google users.
- Limits: it stops a scope going email-only this way. The delay is at most 7 days and Hana never contacts users (D96),
  hence Home's notice. A partner loses its instant cut if Hana's login is compromised; Hana's pause remains.
- Not settled here: `remove_client` can still take the last Google client after a turn-off, because an email client
  satisfies its rule (`docs/hana-home-build-plan.md` "Still open", item 2).
- Contract change, no address impact.

- Note, 2026-11-09 (the user): `remove_client` can still remove the last Google client at once after a delayed turn-off; D468's exit client is the answer, so users keep access whatever the partner does.

Amends: D98
Superseded by: `docs/hana-home-h6-design.md` section 3: Dropped: it stays immediate with no remaining Google client needed; `disable_shared_login` works unchanged; `remove_client` of the last Google client keeps today's rule (D480) (was: D460: turning off shared login waits the scope's delay and needs a remaining Google client (carrying out D98 item 4))
