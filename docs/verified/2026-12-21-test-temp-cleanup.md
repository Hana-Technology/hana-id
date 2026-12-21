# Verified on 2026-12-21: `test/temp-cleanup`

- `docs/operations.md`: the new "sandbox tests' temp files stay in one folder" bullet checked against `sandboxTmp` and `cargoTest` in `scripts/verify.mjs` (TMPDIR on every sandbox `cargo test --no-fail-fast` and its rerun), the near-sandbox 0.4.2 crate's `near-sandbox-port{port}.lock` in `std::env::temp_dir()` with no removal, `scripts/test/temp.ts` and `apps/deploy-console/test/temp.ts` (not merged, not deployed)
