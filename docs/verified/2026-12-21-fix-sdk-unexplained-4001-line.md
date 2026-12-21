# Verified on 2026-12-21: `fix/sdk-unexplained-4001-line`

- `docs/integration.md`: the 0.10.0 note and section 13's `data.reason` paragraph checked against `packages/web/src/client/user-messages.ts` (a 4001 with no known reason says "Not signed. Try again."; the three known reasons keep their line) and its tests (not merged, not deployed)
