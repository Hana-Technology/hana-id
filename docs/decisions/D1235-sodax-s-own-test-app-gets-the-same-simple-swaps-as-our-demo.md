### D1235. Sodax's own test app gets the same simple swaps as our demo
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22, knowing what it gives up (below)** · Branch: `feat/pays-someone-else`
- **Decision.** D1232's rules (trust the Sodax SDK, a plain window) hold for Sodax's own test app too, not only for our own demo app. The window names whoever a Sodax call pays or credits that isn't the user wherever that part can be read, even when the rest of the call can't: "This pays someone else, not you. It goes to …" with the whole address. That covers the payout, the Sodax wallet a deposit is credited to, a swap's creator and refund address, an address in its delivery data, and the receiver of a partner fee that takes half or more. It wins over every softer line, and nothing the test run finds removes it. A call that names nobody else and can't be read keeps "Journear can’t check what this does."
- **What the Tech Lead knows.** At most $9.99 for each request, no limit per day, and the user can approve past the red line. A partner fee under half is not a red line: over 1% of a swap it is an amber line, below that a row of its own.
- **Decided again** before any other partner's app gets the mainnet exception, or the amounts get bigger (`mainnet-readiness.md` row 1.19).
- **Why.** Sodax is the first customer and its app only sends what its own SDK builds. The red line is the one thing between a hacked page and the user, so it is tested on every network the demo signs on (`packages/web/test/vault/pays-someone-else-window.test.ts`).
- **Rejected.** Bringing the receiver checks back for Sodax's app (it would refuse their own test cases that pay another address); leaving a stranger's Sodax wallet under "can’t check" (true, but it doesn't say who gets the money).
- Address impact: **none**.

Amends: D1232
