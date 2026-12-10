### D522. A standing the chain didn't confirm fails closed on a Home derive
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3`
- Decision: `sessionStanding` fails open for partner logins (it only saves gas). `POST /v1/home/login` answers `502 near_unavailable` when the standing isn't confirmed: the per-wallet limit needs the real path (a member's root), and a guessed path would let a member's derives count in a different bucket.
- Alternatives: fail open as a partner login does (the path limit becomes guessable from a failed RPC). Not recommended.

