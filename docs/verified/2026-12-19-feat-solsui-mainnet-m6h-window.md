# Verified on 2026-12-19: `feat/solsui-mainnet-m6h-window`

- `docs/architecture.md`: the window half of Solana Sodax deposits (piece M6h: the demo-only reading with its details, the fold's fee and block hash, gate 2 as the third held check, the hello saying 2 then 3, the M6h wait lifted) checked against approve-page.ts, preview/solana-deposit-check.ts, render-approval.ts and reviewed-programs.ts (not merged, not deployed)
- `docs/security.md`: the window's held check of a Solana deposit (only exact lets Approve on, a run that would fail included, `shown` authorises nothing, the hello order), the Solana USDC to Sui USDC bridge finding and the 34 mutations, checked against the code and its tests; the M6h wait's lines brought up to date (not merged, not deployed)
- `docs/operations.md`: the M6g/M6h release note gains both hello orders (L4) with a vault-by-window table and the window's gate-2 calls; the browser tests' list gains mainnet-demo-solana-deposit.spec.ts, run on SOLSUI_ENV's stack at base 31400 (not merged, not deployed)
- `docs/program-review.md`: Solana's entries no longer wait on M6h (the swap on S1), checked against reviewed-programs.ts (not merged, not deployed)
- `apps/e2e/README.md`: the Solana and Sui demo stack's paragraph names the new deposit spec (not merged, not deployed)
