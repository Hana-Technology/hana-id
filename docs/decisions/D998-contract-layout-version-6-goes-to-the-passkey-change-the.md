### D998. Contract layout version 6 goes to the passkey change; the parked second-signer change becomes version 7
- Date 2026-12-09 · Status: **decided by the Tech Lead, 2026-12-09** ("also ok on ver 6 going to passkeys.") ·
  Built: nothing (no layout changes on this branch; the passkey change's `migrate` is piece 3 of `passkey-spec.md`'s
  build plan) · Docs: `contract-interface.md` ("Layout numbers: one number, one layout"), `passkey-spec.md` (a dated
  note under the status, in "Contract changes" and in the build plan) · Relates to D966, D967 item 2, D982 (the
  fingerprint took v5), the 2026-12-09 line "contract layout v5 means the wallet-fingerprint layout, for good",
  D565 and D630–D639 (the second signer, on its own branch only) · Number note: D996 was the highest on any remote
  branch on 2026-12-09 (`feat/revoked-share-record`; D995 on `feat/signin-no-email-wait`); D997 is left free.
- **The numbers, one layout each:** v3 email login, v4 the exit client, v5 wallet fingerprints (on sandbox-dev since
  2026-12-09), **v6 passkeys** (not built), **v7 the second signer** (`feat/second-signer-s1`, local, not pushed).
- **What this supersedes.**
  - `passkey-spec.md` was written when the passkey change was to be v5: its "`migrate` v5", "New state (v5)" and
    "v4 → v5" wording is from before D982. Read each as v6, a step from v5 that keeps the v5 state (the fingerprint
    map included) and adds the passkey fields after it. The spec's decided sections are left as written; a dated
    note at each place says so.
  - The 2026-12-09 line above said the second-signer change "becomes v6" before it merges. It becomes **v7**: its
    field appended after the passkey change's, a `migrate` from v6 that keeps the earlier steps, and its events,
    tests, fixtures and docs renumbered with it. If the second signer were ever to ship before passkeys, the two
    numbers would be swapped by a new decision, not silently.
- **Why it matters:** `migrate` tells layouts apart by their number, so two layouts under one number leave only the
  byte length to tell them apart. Fixing the order now means the passkey change's piece 3 can be written against v5
  as it stands on sandbox-dev.
- Address impact: **none** (a number; no code, path or derivation changes here).

