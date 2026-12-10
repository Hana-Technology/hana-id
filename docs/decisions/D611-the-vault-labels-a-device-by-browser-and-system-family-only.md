### D611. The vault labels a device by browser and system family only
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `packages/web/src/vault/device-label.ts`, `boot.ts`, `vault.ts`, `api.ts` · Carries out D98 item 10 and D512 (H5 left the label out)
- Decision: `POST /v1/vault/shares` carries `deviceLabel`: "{browser} on {system}" from the User-Agent every page already sends; browsers Edge, Opera, Samsung Internet, Firefox, Chrome, Safari; systems iOS, Android, ChromeOS, Windows, macOS, Linux; "Browser on {system}" or "{browser}" when one is unknown, no label when both are. Never a version, a device model, a language or a screen size. Stored with the share and deleted with it (D178).
- Options: (a) this; (b) User-Agent Client Hints (more precise, more bits); (c) no label. **Recommendation: (a)**: a handful of bits, not a fingerprint, and enough to tell "my phone" from "my laptop".
- Address impact: none.

