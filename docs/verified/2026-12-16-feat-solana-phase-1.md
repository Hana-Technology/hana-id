# Verified on 2026-12-16: `feat/solana-phase-1`

- `docs/architecture.md`: Key derivation's Solana tuple, vectors and guard, the tier table's `solana_signTransaction`, the new "Solana requests" section and the key export's Solana form checked against `packages/core/src/{derivation,addresses,export,approval,protocol}.ts`, `solana/`, `decode/`, `packages/web/src/vault/{vault,signing,solana}.ts`, `client/solana.ts`, `auth/{export-page,render-approval}.ts`, `apps/api/src/vault/page.ts` (not merged, not deployed)
- `docs/security.md`: the chain-key row, the Browser section's Solana bullet (own key, the one signed shape, every refusal, the devnet check on every provider, the one-provider residual) and the vault page's CSP checked against the same code and its tests (not merged, not deployed)
- `docs/integration.md`: the new "Solana (off for now)" section, `exportKey('solana')` and the Solana export form checked against `packages/web/src/client/solana.ts`, `client.ts` and the vault's refusals, its sample type-checked by `pack:check` (`guide-solana.ts`) (not merged, not deployed)
- `docs/roadmap.md`: the "More chains" row's Solana phase 1 status and what it waits on, per D1098 (not merged)
- `envs/README.md`: the new `solana` block checked against `packages/env/src/solana.ts`, `packages/web/scripts/gen-envs.ts` and `apps/api/scripts/gen-wrangler.ts` (not merged, not deployed)
