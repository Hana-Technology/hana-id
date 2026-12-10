### D453. CI installs the near-sandbox binary with a checksum; Playwright's browsers stay version-pinned only
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`.github/workflows/ci.yml`) · Security sweep OPER-8
- Decision: the `e2e` job downloads near-sandbox 2.13.4 (what the locked crate 0.3.16 names) with a pinned SHA-256 and
  sets `NEAR_SANDBOX_BIN_PATH`. A test ties the crate version to `Cargo.lock`, so a bump re-pins. Playwright's browsers
  have no hash to pin; they are fixed by the exact Playwright version. The sweep rated this CI integrity only.

