### D657. No owner is ticked by default; the panel says on-chain ownership outlives the organisation
- Date 2026-11-10 · Status: decided after the security review; **confirmed by the user 2026-11-10** · Built on `feat/partner-onboarding` (`scopePanel`)
- Found (review, MEDIUM): the panel ticked up to five owners by default, but an on-chain owner stays one after leaving the organisation or being disabled in it; only an on-chain owner's SetOwners proposal and the scope's timelock remove them.
- Decision: nothing is ticked; a line above the owners says exactly that; the runbook's step says it too.

