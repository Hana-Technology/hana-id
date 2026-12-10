### D768. The Support ID keeps its HANA- prefix
- Date 2026-11-12 · Status: **decided by the user 2026-11-12** ("Keep HANA-") · Built: nothing (`SUPPORT_ID_PREFIX` in core, the API, the admin lookup unchanged)
- Decision: Support IDs stay `HANA-XXXX-XXXX` on every screen, in mail and in the API.
- Why: partners and staff may have stored them, and the staff lookup reads that format. A new prefix would need a dual-accept lookup and a migration note, for a cosmetic gain.

