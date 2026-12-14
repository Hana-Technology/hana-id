# Verified on 2026-12-14: `feat/approvals-reject-first`

- `docs/architecture.md`: new section "Reject" first on red windows, checked against approve-page.ts (buttons, decideForm), render-approval.ts and render-consent.ts (markRed, data-red, red-reason), window-preview.ts (danger), gen-envs.ts and packages/env's schema (not merged, not deployed)
- `docs/security.md`: the Approve guard's list gains "Reject" first on red windows (fixed places, fail closed, one way, keys, description), checked against approve-page.ts and reject-first.test.ts (not merged, not deployed)
- `docs/operations.md`: new section "Reject first on red windows" (the switch, who turns it on, how to check and switch off), checked against packages/env's schema and gen-envs.ts (not merged, not deployed)
- `docs/integration.md`: one sentence on the buttons of a red window, coming later and switched off, partners' answers unchanged (not merged, not deployed)
- `envs/README.md`: new entry `approvalWindow`, checked against packages/env's schema and gen-envs.ts; no manifest has it (not merged, not deployed)
- `docs/simpler-approvals-spec.md`: title line and "Piece 3 as built", checked against the code and the Tech Lead's answers of 2026-12-14 (not merged, not deployed)
- `docs/roadmap.md`: the simpler approvals row: piece 3 built, switched off until piece 6 (not merged, not deployed)
- `apps/e2e/README.md`: new section on the `local-e2e-reject-first` env and its specs, checked against stack.ts, ports.ts, build.ts, server/main.ts and browser-routes.ts (not merged, not deployed)
