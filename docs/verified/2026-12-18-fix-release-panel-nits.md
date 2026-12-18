# Verified on 2026-12-18: `fix/release-panel-nits`

- `docs/operations.md`: "The Release panel" checked against apps/deploy-console/src/release-panel.ts and public/render.js: the `--head` read uses `--limit 100`; the stamp counts (skipped, passed only on a retry, failed in an earlier run) are the real ones while each Details list shows at most 5; a PR whose base isn't develop shows no full-check line
