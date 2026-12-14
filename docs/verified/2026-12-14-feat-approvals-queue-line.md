# Verified on 2026-12-14: `feat/approvals-queue-line`

- `docs/simpler-approvals-spec.md`: "Piece 7 as built" and the title line against approve-page.ts (`QUEUE_LINE_TEXT`, `queueLineParts`, `requestHeader`, `answeredView`), approval.css and queue-line.test.ts (not merged, not deployed; switched off in every env)
- `docs/architecture.md`: the request window's header paragraph and the new section "The line for queued requests" against approve-page.ts, approval.css, schema.ts, hana-env.ts and gen-envs.ts (not merged, not deployed)
- `docs/security.md`: the Approve guard's list (the line in the first frame, outside the view, never near the buttons, no control) and the queue bullet against approve-page.ts and queue-line.test.ts (not merged, not deployed)
- `docs/operations.md`: the new section "The line for queued requests" (switch, who turns it on, the check, switching off) against schema.ts, gen-envs.ts and approvals-queue-line.spec.ts (not merged, not deployed)
- `docs/integration.md`: the sentence on "2 of 3" against approve-page.ts (switch off in every env)
- `docs/roadmap.md`: the simpler-approvals row (piece 7 built, its own switch, off; D1056) (not merged)
- `envs/README.md`: `approvalWindow.queueLine` against schema.ts and approval-window.test.ts (both keys optional, at least one; no manifest has it)
- `apps/e2e/README.md`: the new env `local-e2e-queue-line` (base + 26, in verify.mjs's port list) against stack.ts, ports.ts, build.ts, server/main.ts, browser-routes.ts and the two new specs (run in Chromium, Firefox and WebKit at base 13600)
