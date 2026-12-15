# Verified on 2026-12-15: `feat/sodax-reviewed-calls`

- `docs/architecture.md`: new section "Reviewed program calls" (the list, the review gate, the hub-asset table, the reading, the summary and the window behind `reviewedPrograms`) and piece B's section heading and intro, checked against `reviewed-programs.ts`, `sodax-hub-assets.ts`, `summary.ts`, `render-approval.ts`, `approve-page.ts` and their tests (not merged, not deployed)
- `docs/security.md`: new section "Reviewed program calls: what a card claims and what keeps it honest" (two-person gate, the window's own reading, exact or nothing, W7/W8, what isn't claimed, the e2e-only test-signed copy) and piece B's heading and intro, checked against the code and `packages/core/test/reviewed-programs.test.ts` (not merged, not deployed)
- `docs/operations.md`: new section "Reviewed program calls" (signing and removing an entry, switching it on for a testnet env, the check), checked against `packages/env/src/schema.ts`, `gen-envs.ts` and the reviewed list (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: section 6's new "Reviewed calls" paragraph (Base 8453 and Stellar's public network, the six hub assets), checked against `sodax-hub-assets.ts` and `packages/sodax/test/sodax-hub-assets.test.ts` (not merged, not deployed)
- `docs/simpler-approvals-spec.md`: new "Piece 6 as built, piece C" section, checked against the web and e2e tests and the screenshots (not merged, not deployed)
- `docs/roadmap.md`: the simpler-approvals row's status adds piece C, built and off, entries unsigned (not merged, not deployed)
- `docs/README.md`: the simpler-approvals spec's index line adds piece C (not merged, not deployed)
- `envs/README.md`: `approvalWindow.reviewedPrograms`, checked against the schema and `approval-window.test.ts` (not merged, not deployed)
- `apps/e2e/README.md`: new section on `local-e2e-reviewed-programs` (the test-signed copy, base + 45, the spec), checked against `src/stack.ts`, `src/build.ts`, `src/ports.ts` and the spec run in Chromium (not merged, not deployed)
