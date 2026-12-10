### D543. `uid-erase` lists the scopes where the user has only a Home derive
- Date 2026-11-09 · Status: found while checking H3, built on `feat/hana-home-h3` (`scripts/lib/uid-erase.ts` `homeEventScopes`)
- Decision: a stranger's derive leaves a `key_exported` row (internal id, no app) and no directory row (D527). `uid-erase` already deletes it when run for that scope, because the internal id is recomputed from the identity, but it listed other scopes only from the directories, so an erasure could miss the scope. It now also reports the scopes holding such a row of these identities, by recomputing the internal id per scope, in batches of 500 ids.
- Residual: a member's Home derive in another scope is recorded under that scope's root, which this run can't compute; it is found from the directory row the derive writes. If that scope's directory sync also failed, it can be missed.

