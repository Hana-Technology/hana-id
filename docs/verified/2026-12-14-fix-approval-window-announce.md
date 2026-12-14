# Verified on 2026-12-14: `fix/approval-window-announce`

- `docs/architecture.md`: the approval window's announcer (a replaced request or consent screen said to screen readers from `#approve-announce`, its own words only, no focus moved) checked against `packages/web/src/auth/approve-page.ts` `announcementOf` and the announcer, `test/auth/approve-announce.test.ts` and `apps/e2e/tests/approval.spec.ts` in Chromium (not merged, not deployed)
