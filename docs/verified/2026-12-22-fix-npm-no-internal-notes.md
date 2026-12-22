# Verified on 2026-12-22: `fix/npm-no-internal-notes`

- `docs/operations.md`: "Releasing the SDK packages", how the build works and the check, against `scripts/lib/sdk-build.ts` (`publishedJs`), `scripts/lib/pack-check.ts` (`internalWordingProblems`, `ALLOWED_WORDING`), the four `tsconfig.build.json` files and packed tarballs (not merged, nothing published)
- `docs/integration.md`: the install section's line on what the packages hold: ESM and declarations, no source maps from 0.10.0
- `LICENSING.md`: the near/mpc row against `packages/core/src/ckd.ts`, core's README and the packed `dist/ckd.js`
- `docs/mainnet-demo-and-key-export-spec.md`: the Solana and Sui USDC row against D1175 point 3 (both checked against Circle's page on 2026-12-18)
