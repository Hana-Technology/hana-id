### D581. Hana Home sends a derive once and never re-sends it
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `home-export.ts` (`resendableUntil: 0` to `loginOnChain`) · Applies D553 to `POST /v1/home/login`; deviates from the export window, which re-sends once
- Decision: the page sends `POST /v1/home/login` once per sign-in. An outcome it can't learn is looked up on NEAR (`get_session`, the transaction), as the login table does; anything else is a refusal with "Try again", which goes back to the first screen and a new Google sign-in.
- Why: D553 says Home never sends a request again by itself, and each derive spends the daily ceiling and the user's own windows.
- Cost: a passing `near_unavailable` or `relayer_busy` costs the user one more Google sign-in.
- Address impact: none.

