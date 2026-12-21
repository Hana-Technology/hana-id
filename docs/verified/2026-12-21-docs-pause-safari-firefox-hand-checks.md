# Verified on 2026-12-21: `docs/pause-safari-firefox-hand-checks`

- `docs/operations.md`: "What sandbox-dev runs" owed list (R1 now Chrome only; the Firefox, Safari/WebKit, approval-reload and "Try again" hand checks moved to a "Paused until mainnet preparation" line) and "EVM transaction preview", "Check after the deploy" (by hand in Chrome only) updated for D1205; the e2e suite's three browsers checked against `apps/e2e/playwright.config.ts` (unchanged); not deployed
- `docs/mainnet-readiness.md`: row 6.10 added for the paused Safari and Firefox hand checks (D1205), so they return with mainnet preparation
- `docs/system-overview.md`: the readiness totals recounted for row 6.10 (169 rows, 78 not built)
- `docs/roadmap.md`: the "Mainnet preparation" row's count recounted for row 6.10 (169 rows)
