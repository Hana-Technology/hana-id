# Verified on 2026-12-14: `feat/approvals-simpler-consent`

- `docs/architecture.md`: new section "The shorter automatic-approvals window" and a sentence each in the auto-approve paragraph and the console preview, checked against render-consent.ts (simpleRows, technicalRows, SIMPLER_CONSENT_TEXT), approve-page.ts (showConsent), render-approval.ts (detailsSection), css/approval.css, gen-envs.ts and packages/env's schema (not merged, not deployed)
- `docs/security.md`: the auto-approve policy section gains the shorter consent window (what stays in view, what is folded, "Tokens: No limit" and the fact behind it in match.ts, the fold's place and scroll anchoring); the guard's list sentence on the consent window's notes and fold, checked against render-consent.ts, approve-page.ts and consent-fold.test.ts (not merged, not deployed)
- `docs/operations.md`: new section "The shorter automatic-approvals window" (the switch, who turns it on, how to check and switch off), checked against packages/env's schema and gen-envs.ts (not merged, not deployed)
- `docs/integration.md`: one sentence in section 9 on the shorter window, coming later and switched off, answers unchanged (not merged, not deployed)
- `envs/README.md`: `approvalWindow` gains `simplerConsent` (both keys optional, at least one), checked against packages/env's schema and gen-envs.ts; no manifest has it (not merged, not deployed)
- `docs/simpler-approvals-spec.md`: title line, row 5 of section 4 and "Piece 5 as built", checked against the code and the Tech Lead's answers of 2026-12-14 (D1058) (not merged, not deployed)
- `docs/roadmap.md`: the simpler approvals row: piece 5 built, switched off; a token limit in policies named as separate work (not merged, not deployed)
- `apps/e2e/README.md`: new section on the `local-e2e-simpler-consent` envs and the consent-fold specs, checked against stack.ts, ports.ts, build.ts, server/main.ts and browser-routes.ts (not merged, not deployed)
- `apps/console/README.md`: the consent preview stays on today's view (no env constants in the console build), checked against ConsentView.tsx and c10.test.tsx (not merged, not deployed)
