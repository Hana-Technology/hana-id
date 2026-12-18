# Verified on 2026-12-18: `feat/solsui-mainnet-m6f-demo-core`

- `docs/architecture.md`: Checked the opt-in Solana rule (`solanaSodaxTransaction`), the decoder's `sodax` variant, the signer's option and entry gate, the whole-request reader, `reviewedCallChainOf` and the Solana own address, and the demo's branch against core and `packages/core/test/solana-sodax-demo.test.ts` (not merged, not deployed; no caller passes the option).
- `docs/security.md`: Checked the refusals (no details, details elsewhere, no hub calls, unread), the details' hash checks, the signer's receivers and live-entry requirement and the `own.solana` binding against the same tests and the mutation checks; both Solana entries still unsigned and waiting on M6h.
- `docs/program-review.md`: Checked the M6h wait's wording against the decoder option, the demo's and signer's entry gates and `NETWORK_WAITS`.
