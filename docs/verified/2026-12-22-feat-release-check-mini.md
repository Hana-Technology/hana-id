# Verified on 2026-12-22: `feat/release-check-mini`

- `docs/operations.md`: "The full check on the Mac mini" against `scripts/verify-mini.mjs` and `scripts/release-check-runner.mjs` (the commands, the exit codes and messages, the lock and its marker, each reason a record is refused, what crosses, picking a run up, contract hashes and the user name); "The verify record" on `ranOn`; the deploy steps that name `verify --full` (tests in `scripts/test/verify-mini.test.ts`; no full pass on the Mini yet: two trials failed, one on the user name in the contract bytes and one on a moved folder; not merged, nothing deployed)
- `docs/security.md`: the reviewed NEAR rebuild's note, against builds of the guestbook contract on the laptop and the Mini: another user name gives other bytes, and the deployed hash once the cargo folder's path is rewritten
- `docs/mainnet-readiness.md`: row 3.3 says why the pinned build image is needed for others to check a deployed contract
