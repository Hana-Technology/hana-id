# Verified on 2026-12-17: `feat/sodax-solana-sui-entry-points`

- `docs/architecture.md`: the components row for `@hana-id/sodax` and a status row for the `/solana` and `/sui` entry points, the register helper and the `@mysten/sui` optional peer, checked against `packages/sodax/src/{solana,sui,sui-peer,wallet-standard}.ts`, `packages/sodax/package.json` and `test/entries.test.ts` (sodax suite and typecheck pass; `pnpm run pack:check` passes with the two entries importing in a project without `@mysten/sui`) (not merged, not deployed)
- `docs/integration.md`: section 2's `@hana-id/sodax` row (the optional `@mysten/sui` peer) and section 11's "Solana and Sui (coming)" item, checked against the same files and the packed tarball's `exports` (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: section 6's "Solana and Sui in the add-on" paragraph and the Solana and Sui rows of the kit table, checked against the same files and D1130, D1133 (not merged, not deployed)
- `packages/sodax/README.md`: the "Solana and Sui (coming)" section, checked against `packages/sodax/package.json` and `src/solana.ts`, `src/sui.ts` (not merged, not deployed)
