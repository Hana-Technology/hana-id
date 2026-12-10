### D353. Owner drift's SetOwners is built by the server from the org's owners and keeps the scope's NEAR owners
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10` (`apps/console/src/scopes.ts`
  `scopeAnswer`, `actions.ts` `buildOwnerAction`) · Source: spec "Apps, scopes and client mode" → "Owner drift"; D296
- Decision: the scope page compares the org's usable owners (role or matured grant, not disabled) with the scope's
  on-chain `Oidc` owners and lists who is missing on chain, who is on chain but not an owner in the console, and how many
  on-chain owners aren't members (no `sub` is ever answered). `SetOwners` takes no owner list from the browser: the
  server sets the scope's `Near` owners plus `Oidc{google, sub}` of each org owner (at most 5, the contract's limit).
  Every other owner action and the pending changes are decoded the same way (members by address, "a Google account
  that isn't a member" otherwise).
- Why: partners never see or type `sub`s (D296), and a list typed in the browser could add a stranger; keeping `Near`
  owners avoids a drift fix silently removing an operator account.
- Rejected: a free-form owner list; dropping `Near` owners.

