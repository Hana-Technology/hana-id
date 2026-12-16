# Verified on 2026-12-16: `test/deploy-console-sighup-flake`

- `docs/operations.md`: the deploy console section, the wrangler reads' stop: checked against `apps/deploy-console/src/data.ts` (`onStopSignals`, `stopWranglerReads`, `killWranglerReadsNow`, the exit hook) and its tests in `apps/deploy-console/test/units.test.ts` (a second signal and an exit within the 1 s grace SIGKILL the group first; under pnpm one Ctrl-C arrives twice, so it takes the second-signal path; an exit node never sees leaves a read to end by itself) (not merged, not deployed)
