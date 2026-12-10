### D663. "Last used" reads "Last opened or approved here", never later than now
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `home/devices.ts` (`lastUsedAt`), `home-devices.ts` · From H9's review (low) · Amends D610
- Decision: the value is the last unlock or approved signature there; the page names it so and says requests the app signed by itself don't count. It is clamped to now (a lowered idle limit would put it in the future).
- Address impact: none.

