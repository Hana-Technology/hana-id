### D1189. Sodax upgrade watch: switch a network's reviewed calls off after 2 days without a full check
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18); built on `feat/watch-three-providers`** · Branch: `feat/watch-three-providers`
- **Decision.** 
  1. After more than 2 days in a row with no full check on a network, that network's reviewed calls are switched off
     until a full check passes again.
  2. The switch stays a person's step (`approvalWindow.reviewedPrograms` to `false` in every env's manifest, then a
     pages deploy: today's only switch, which covers every network). Nothing writes to a remote system by itself.
  3. The check keeps the time of each network's last full pass in this checkout (`.watch/`, gitignored, not a secret),
     written only when that network fully passes. When a network's last full pass is more than 2 days old and this run
     didn't fully pass it, the check prints `SWITCH OFF NOW: <network> …` with the step. Its exit code stays what it
     would be (1 or 2). With no record yet for a network it says nothing about the limit.
- **For now, one switch for every network (the Tech Lead, 2026-12-18).** The switch is the global
  `approvalWindow.reviewedPrograms: false` plus a pages deploy, so a limit passed on one network turns off every
  network's reviewed calls. A per-network switch gets built later, when more than one network's reviewed calls are
  live.
- **Why.** A provider down for days leaves a network checked by one provider or none, so a real change there could go
  unseen while the reviewed calls stay on.
- **Rejected.** 7 days: too long for programs that can be upgraded at any time. No limit: an outage would leave the
  calls on unchecked for as long as it lasts.
- Address impact: **none**.
