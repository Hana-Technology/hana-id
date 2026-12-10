### D65. Optional `rpcFallback` for the vault's NEAR reads (Q9)
- Date 2026-10-28 · Status: in force (`packages/env/src/schema.ts`, `packages/web/src/near-call.ts`) ·
  Source: `docs/batch-b-spec.md` Q9
- Decision: the manifest may name a second https NEAR RPC. The vault and the export window read from it only when the
  primary errors or times out (8 s), for `get_session` re-syncs, registry views and tx polling; each read's answer
  comes from one endpoint, never a mix. It joins `rpc` in the pages' CSP.
- Amended 2026-10-28 (decided for the user): sandbox-dev's `rpcFallback` is
  `https://rpc.testnet.near.org` (probed: 200, ~3.5 s); the primary stays `test.rpc.fastnear.com`. Takes effect on the
  next `gen`, page build and deploy.
- 2026-12-08 (D977, the Tech Lead): sandbox-dev's `rpcFallback` becomes `https://near-testnet.drpc.org` (dRPC): the
  value above answered every read in 3.2 to 3.7 s, and every check that reads both providers waited for it. Takes
  effect at the next `deploy:env sandbox-dev`; not deployed yet.


Superseded by: `envs/sandbox-dev.json`: `rpcFallback` `https://near-testnet.drpc.org` (dRPC); `apiRpcFallbacks` dRPC, then `rpc.testnet.near.org` last: the old second provider took 3.2 to 3.7 s a read, and every both-provider check waited for it (D977, the Tech Lead 2026-12-08) (was: D65 and D435 (sandbox-dev's values): `rpcFallback` `https://rpc.testnet.near.org`; `apiRpcFallbacks` `rpc.testnet.near.org`, then `near-testnet.drpc.org`)
