# Verified on 2026-12-21: `fix/demo-not-signed-line`

- `docs/architecture.md`: the reject-reason section's demo line checked against `apps/demo/src/errors.ts` (a signing 4001 with `rejected`, `window_closed` or `timed_out` keeps "Not signed: rejected or window closed."; one with no reason or an unknown one says "Not signed. Try again.") and `apps/demo/test/errors.test.ts`, `page.test.ts` (not merged, not deployed)
