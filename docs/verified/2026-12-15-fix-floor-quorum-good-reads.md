# Verified on 2026-12-15: `fix/floor-quorum-good-reads`

- `docs/operations.md`: "The providers it reads" and the `sessions_floor_provider_failed` row say a request's read counts only good reads toward its settle (two, besides all providers but one answering) and keeps the row fresh 30 s after a read that stopped waiting for a provider, checked against `apps/api/src/vault/floor.ts` `readFloor` and `requestCheckedAt` (not merged, not deployed)
- `docs/security.md`: "Ending every session" says the same of the request read's settle and freshness, checked against `apps/api/src/vault/floor.ts`
- `docs/api.md`: the cron's floor job paragraph says the same of the request read, checked against `apps/api/src/vault/floor.ts`
