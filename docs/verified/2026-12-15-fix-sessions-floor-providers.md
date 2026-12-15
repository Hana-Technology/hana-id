# Verified on 2026-12-15: `fix/sessions-floor-providers`

- `docs/operations.md`: "Ending every session reaches the unlock" gains the providers the floor reads with the 2026-12-15 measurements, the `sessions_floor_provider_failed` line and a playbook for `sessions_floor_read_failed` and `sessions_floor_stale`, checked against `apps/api/src/vault/floor.ts` and `scripts/lib/admin-floor.ts`; the manifest table's sandbox-dev `apiRpcFallbacks` and fetch-ckd-key's built-in list checked against `envs/sandbox-dev.json` and `scripts/lib/ckd.ts` (D1082; not merged, not deployed)
- `docs/security.md`: "Ending every session" names the four providers, that any listed provider can raise the floor by lying, the 429 retry and the per-provider log (host only), checked against `apps/api/src/vault/floor.ts` (D1082)
- `docs/api.md`: the cron's floor job (429 retry, `sessions_floor_provider_failed` fields) and `refreshSessionsFloor` / `POST /api/sessions-floor/refresh` with `providers`, checked against `apps/api/src/vault/floor.ts`, `apps/api/src/rpc/admin.ts` and `apps/admin/src/sessions-floor.ts` (D1082)
- `docs/architecture.md`: the `apiRpcFallbacks` row says D1082 replaces `rpc.testnet.near.org` with ZAN and Intear, not deployed yet
- `envs/README.md`: sandbox-dev's `apiRpcFallbacks` (dRPC, ZAN, Intear) and why `rpc.testnet.near.org` left, checked against `envs/sandbox-dev.json` (D1082)
- `docs/integration.md`: the guestbook example's RPC is `test.rpc.fastnear.com` (`rpc.testnet.near.org` is deprecated)
- `README.md`: the two view examples use `test.rpc.fastnear.com` (`rpc.testnet.near.org` is deprecated)
