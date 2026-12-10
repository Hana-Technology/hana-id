### D590. Settlement holds a Home derive to the Home pool, and every other event to the other pools
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`apps/admin/src/settlement.ts` `poolMatches`, `ledger.ts` `settlementQueue`) · Extends D321's check 2
- Decision: besides D321's three checks (a unique transaction; a pool key; the transaction at FINAL signed by the relayer account with that key at that nonce, to the signer contract), a `home_login` event must carry a key of the Home pool, and no other event may carry one. A mismatch is `signer_mismatch` with `wrongPool` in the alert, refused without a chain read, never billed.
- Why: the API relays Home derives from the Home pool only and nothing else from it. An event that crosses the pools wasn't written by the relay it claims, which is the case D321 exists for (a leaked writer credential attaching a real transaction to an org).
- Consequence: an API from before this batch lists no Home keys, so a Home event settled against it is refused, not billed. Deploy the API before the admin Worker.


Amends: D321
