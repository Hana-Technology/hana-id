# Verified on 2026-12-22: `fix/ci-webkit-stamps`

- `apps/stamps/README.md`: no launcher notice while a slot shows Continue for a waiting approval, against `src/app.ts` and `test/app.test.ts`, and in the e2e stamps spec in the three browsers (not merged, not deployed)
- `apps/stamps/UI-CONTRACT.md`: the `continue` state comes without a launcher notice, against `src/app.ts` (not merged, not deployed)
- `docs/operations.md`: "CI and git", why the Signature stamp's Continue opened no window on Linux WebKit, against the traces of runs 50826122783 and 50966119484 (not merged, not deployed)
