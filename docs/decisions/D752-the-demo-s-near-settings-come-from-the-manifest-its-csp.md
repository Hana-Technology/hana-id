### D752. The demo's NEAR settings come from the manifest; its CSP connects to the NEAR RPCs and the API, nothing else new
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12 · Built: `apps/demo/src/config.ts` (`DemoNear`, `apiUrl`, `NEAR_TESTNET_EXPLORER`), `src/csp.ts` (`connectOrigins`), `test/config.test.ts`, `test/csp.test.ts`, `apps/e2e/src/build.ts`.
- Decision: the build reads `rpc`, `rpcFallback`, `apiUrl` and `near.demoGuestbook` from `envs/<env>.json` (as it reads `vaultOrigin`), validates them (https or loopback, a `.testnet` guestbook) and bakes them into the bundle; no host is hard-coded except NearBlocks' testnet explorer, as for Stellar and EVM. The page's `connect-src` is the EVM RPC, the NEAR RPC, the NEAR fallback and the API, as origins, each once. Without `near.demoGuestbook` the card shows the account, NEP-413 and export only.
- Why: the page now calls the API itself (`relay`, `activate` run in the partner's page) and reads NEAR directly; everything else stays in the vault frame.
- Rejected: exporting the SDK's generated envs (`HANA_ENVS`) to the page (it isn't public API, and the demo already reads the manifest at build time).
- Address impact: none.

