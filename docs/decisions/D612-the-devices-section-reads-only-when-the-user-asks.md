### D612. The devices section reads only when the user asks
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `packages/web/src/auth/home-devices.ts`, `home-page.ts` (two mount points and `leaveApp`)
- Decision: "Devices and auto-approve" sits on the front page (after "Your apps", the two the spec's lock-in stance names) and on each app's page above "Move this wallet to another wallet app". Each starts with "Show devices" and reads `GET /v1/home/devices` on that click; "Show again" re-reads; leaving an app's page closes its section. Nothing is fetched on its own, and an answer from before a new sign-in or a sign-out shows nothing (D553, D559).
- Options: (a) this; (b) read on opening an app's page automatically (one click less, one request per page view). **Recommendation: (a)** for now; (b) is a small change if wanted.
- Address impact: none.

