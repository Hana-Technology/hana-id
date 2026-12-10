### D659. A scope id is read only from the signer's own receipts, and `owner:vote` only for the signer's scope registration
- Date 2026-11-10 · Status: decided after the security review; **confirmed by the user 2026-11-10** · Built on `feat/partner-onboarding` (`scripts/lib/near.ts` `receiptLogs`, `admin-scope.ts` `registeredScopeId`, `admin-owner.ts` `ownerVoteCmd`)
- Found (review, LOW): `owner:vote` read any `scope_registered` line in any receipt, for any owners, so a contract the call touched could make it print a scope id that isn't real.
- Decision: `sendTx` returns each receipt's executor with its logs; only receipts executed by the manifest's signer count, and only an event for exactly the owners the call named. `owner:vote` prints a scope id only when the proposal is exactly one call, the signer's `admin_register_scope`, and uses that call's owners. Tests run a foreign contract emitting a look-alike event.

