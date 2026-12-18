# Verified on 2026-12-18: `fix/watch-sui-grpc-unavailable`

- `docs/operations.md`: "Sodax upgrade watch" (the exit-2 row of the three outcomes, now naming Sui's gRPC status 8
  and 14 after one retry; the Sui paragraph under it: 8 or 14 as the call's own status twice is a provider down,
  asked once more after a 2 s pause within the call's 10 s, any other status or a value inside an answer that only
  looks like a status stays exit 1) checked against scripts/lib/reviewed-programs-check.ts (`suiBusyAgain`, `isDown`,
  `checkSui`) and test/reviewed-programs-sui.test.ts, test/reviewed-programs-check.test.ts; `docs/security.md` lists
  no exit-2 cases, so unchanged (not merged, not deployed)
