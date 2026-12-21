# Verified on 2026-12-22: `fix/ci-web-home-devices-focus`

- `docs/operations.md`: "CI and git" gains what run 50845210786 found (the last two turn-counted waits in `packages/web/test/auth/home-devices.test.ts`, now waits for the request itself), checked against that run's job log and the test file on this branch, and by running the file with WebCrypto's thread pool kept busy (before: the focus test timed out at 5 s in 6 runs of 6; after: 30 of 30 passed) (not merged, not deployed)
