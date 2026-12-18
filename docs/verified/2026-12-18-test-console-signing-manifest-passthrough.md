# Verified on 2026-12-18: `test/console-signing-manifest-passthrough`

- `docs/operations.md`: console signing section checked against `apps/deploy-console/src/contract-run.ts` and `src/deploy.ts`: added the way out of a readable "Not sure yet" that never settles (key nonce moved elsewhere or key gone: `contract:prepare`, stop the console, remove the file) and the new test that the library gets the gate's manifest text (not merged, not deployed)
