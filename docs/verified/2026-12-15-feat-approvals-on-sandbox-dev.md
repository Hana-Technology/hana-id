# Verified on 2026-12-15: `feat/approvals-on-sandbox-dev`

- `envs/README.md`: "approvalWindow": `simplerConsent` and `queueLine` on in sandbox-dev's manifest, no other; `rejectMainOnRed` in none (D1070), against envs/sandbox-dev.json and packages/env's approval-window.test.ts (not merged, not deployed)
- `docs/operations.md`: the sections "The shorter automatic-approvals window" and "The line for queued requests" (status, who turned it on, live from sandbox-dev's next page deploy) and "Reject first on red windows" (still off, kept off by D1070) against envs/sandbox-dev.json and gen-envs.ts; "What sandbox-dev runs" not touched (not merged, not deployed)
- `docs/architecture.md`: the three sections' headings and switch paragraphs and the automatic-approvals paragraph against envs/sandbox-dev.json, schema.ts and the regenerated envs.generated.ts (`simplerConsent` and `queueLine` in sandbox-dev's constants, no `rejectMainOnRed`) (not merged, not deployed)
- `docs/security.md`: the reject-first, queue-line and shorter-consent bullets' switch state against envs/sandbox-dev.json (not merged, not deployed)
- `docs/integration.md`: the "2 of 3" sentence and the automatic-approvals window's sentence: on in sandbox-dev, off in every other environment; the "Approve anyway" sentence unchanged (off everywhere) (not merged, not deployed)
- `docs/roadmap.md`: the simpler-approvals row (pieces 5 and 7 on in sandbox-dev's manifest, piece 3 off until piece 6, D1070; next: the deploy, piece 6) (not merged)
- `docs/README.md`: the simpler-approvals-spec row's status (not merged)
- `apps/e2e/README.md`: the three switched-on envs' first sentence (simpler consent and queue line: sandbox-dev's manifest only; reject-first: off in every env; the e2e env keeps all three off) against apps/e2e/src/stack.ts
