### D537. A 410 on register ends the session, as a touch's does
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h5` (`askConsent`) · Found by H5's security review
- Decision: a `410` from `POST /v1/vault/consents` deletes the record, tells other tabs and ends the session (port error `4900`), instead of failing closed into a session that can't register. The exception is a session with no share that gets `reason: 'unknown_share'` (a `'session'` app whose share was never made, or an app switched from `'none'` to `'session'` while the tab is open): the API answers 410 for that, while the session is fine in memory, so it fails closed as any other register.

