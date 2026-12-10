### D602. A derive's limit sentence says how long the API asked to wait
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `home-api.ts` (`login`, `retryAfterS`), `home-problems.ts` (`deriveRateLimited`) · From H8's review (L2) · Amends D584
- Decision: on a `rate_limited` answer to `POST /v1/home/login` the page reads `retry-after` (the API exposes it) and says "This wallet was opened too many times. Try again in about N minutes." up to an hour, "in about N hours" beyond, and "Try again later." when the API gave no time. It replaces "Wait an hour", which was false for the daily limit.

