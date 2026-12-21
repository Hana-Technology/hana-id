# Verified on 2026-12-21: `fix/ci-on-github-2`

- `docs/operations.md`: "CI and git" gains what the next hosted runs found (the admin 5 s loop, the first-screen check still failing on Linux, Node 22's ArrayBuffer binding in the local stack's D1, the admin staff-page test teardown), checked against runs 50768105740 and 50775722849's failed logs, the four admin e2e specs run under Node 22.23.4 (failing before the fix, passing after), and apps/admin/test-spa/boot.ts, apps/admin/test-spa/evm-relay.test.ts, apps/e2e/src/server/d1.ts on this branch (not merged, not deployed)
