# Verified on 2026-12-21: `test/temp-cleanup`

- `docs/operations.md`: the new "sandbox tests' temp files stay in one folder" bullet checked against `sandboxTmp`, `ensureSandboxTmp` and `cargoTest` in `scripts/verify.mjs` (the per-user `~/.cache/hana-id/near-sandbox-tmp`, 0700, real folder owned by the user; TMPDIR on every sandbox `cargo test --no-fail-fast` and its rerun), the near-sandbox 0.4.2 crate's `near-sandbox-port{port}.lock` in `std::env::temp_dir()` with no removal, `scripts/test/temp.ts` and `apps/deploy-console/test/temp.ts` (not merged, not deployed)
