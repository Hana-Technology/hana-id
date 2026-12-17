# Verified on 2026-12-16: `test/e2e-login-close-flake`

- `docs/roadmap.md`: Test stability row: the D471 test's failure of 2026-12-16 traced to the Mac's Wi-Fi losing its address (configd's log against the trace's `net::ERR_NETWORK_CHANGED` on the callback page's scripts), reproduced by failing those loads, and the new `hostNetwork` fixture checked against the diff (not merged)
- `apps/e2e/README.md`: the paragraph on the machine's network changing mid-run checked against `src/host-network.ts`, the `hostNetwork` fixture in `tests/fixtures.ts` and `test/host-network.test.ts` (not merged)
