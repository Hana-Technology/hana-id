### D594. The Home pool's first-day ledger gap is accepted: derives made before capture is on are never billed
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built: nothing
- Decision: Home derives relayed before H11 is deployed with capture on have no ledger row and are never billed to anyone. No backfill from chain.
- Why: they are testnet derives on sandbox-dev, there are few, and a backfilled event would have to guess who paid.

