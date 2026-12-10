### D464. Enterprise exit: Hana is a scope owner from onboarding
- Date 2026-11-09 · Status: **decided by the user 2026-11-09**; **dropped by the user the same day (D481)**, so this entry and its note on the council are history · Applied at Enterprise onboarding · Amends D98's item 3, which
  named only a contract right
- Decision: Hana is an on-chain owner of every Enterprise scope from onboarding, and the contract says why: so users have an
  exit even if the company disappears. Hana can then propose `SetAllowShared {allow:true}` at exit.
- Options: (a) a scope owner from onboarding, with the wording; (b) D98's contract right alone.
- Why (a): enabling shared login needs on-chain owner rights, and a company that has disappeared can't grant them.
- Limits: the chain can't stop a partner removing Hana by a timelocked `SetOwners`; the wording is what forbids it. Which
  on-chain identity holds the role is open (`docs/hana-home-build-plan.md` "Still open", item 6). The wording is
  `docs/mainnet-readiness.md` 9.11.

- Note, 2026-11-09 (the user): the seat is held by the Hana governance council, not a single key.

Amends: D98
Superseded by: `docs/hana-home-h6-design.md` section 3: Dropped: no owner rights over partner scopes; the council note in D464 is history only (D481) (was: D464: Hana is an on-chain owner of every Enterprise scope from onboarding (and D98 item 3's right to enable shared login at exit))
