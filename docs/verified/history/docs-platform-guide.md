# Verification history: `docs/platform-guide.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-04 (`name`: no wallet address either, the shared app-name rule);
- 2026-12-02 (deployed on the test setup, not switched on for any organisation);
- 2026-12-01 (current Firefox releases name the page around a frame);
- 2026-11-26 (web addresses marked `frameOnly`), against the platform API's code and tests (built, before it was deployed);
- 2026-11-26 again for the off switches' limits (section 8: each organisation's own budget for its off switches, about 13 a minute; the removal limit's per-organisation floor; suspensions and key revocations outside it with limits of their own; each key's reserve for off switches; the body sent at once; a `stale_request` after a delay);
- 2026-11-26 again for the toggle off and on (section 10: one EIP-6963 entry per page);
- 2026-11-26 again for section 8's database budget for everything else (the partner portal's traffic no longer uses it, so its refusal names one limit fewer);
- 2026-12-01 for the limit on requests per IP address (sections 8, 11 and 13: 100 in 10 seconds, every request counted, `platform:ip:requests`), and again for IPv6 (section 8's row and section 11: a /48 is shared, so a dedicated IPv4 address).
