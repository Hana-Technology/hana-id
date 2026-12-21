### D1205. Safari and Firefox hand checks paused until mainnet preparation
- Date 2026-12-21 · Status: **decided** (the Tech Lead, 2026-12-21) · Branch: `docs/pause-safari-firefox-hand-checks`
- **Decision.** The hand checks in Safari and Firefox are paused until mainnet preparation, because the team mostly uses Chrome.
  Paused: the EVM preview's after-deploy check in Firefox and Safari/WebKit (the plain send and the unknown call), the
  Safari approval-reload check (D1155) and the one-time real-Safari "Try again" check on a stuck popup (D1128 point 1).
  Still done by hand after a deploy: the preview check in Chrome only. The e2e suite still runs Chromium, Firefox and
  WebKit on every full check, so the browsers' code paths stay tested; what is paused is only the person's look at the
  live site in those browsers. They come back with mainnet preparation (`mainnet-readiness.md` 6.10), or sooner if the
  live smoke test (safaridriver for real Safari) is built and covers them.
- **Why.** The team and the first partner's testers use Chrome; the Safari and Firefox passes cost the Tech Lead time on every deploy while the e2e suite already runs both engines.
- **Rejected.** Keeping all three browsers by hand on every deploy (the time it costs, for browsers nobody on the team uses day to day); dropping the checks for good (mainnet users use Safari and Firefox, so they return before mainnet).
- Address impact: **none**.

Amends: D1128, D1155
