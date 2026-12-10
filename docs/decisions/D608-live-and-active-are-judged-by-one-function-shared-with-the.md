### D608. "Live" and "active" are judged by one function shared with the vault's status read
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `apps/api/src/vault/consent-store.ts` (`shareLive`, `consentActive`, used by `consentStatus` and `home/devices.ts`) · Carries out D534's condition on H9
- Decision: a device is a share that unlock would still accept: not revoked, before its idle limit, before min(its end, created + the app's session TTL now), the app still keeping logins, its origin still allowed. A consent is active when not revoked, before its end, and (in 'session' mode) its share is live: never `revoked_at` alone, so a 'session'-mode logout or new login, which leaves the consent's `revoked_at` NULL, reads as not active (tested).
- Address impact: none.

