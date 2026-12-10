### D533. After a failed register, a covered request doesn't re-offer the consent screen for 60 s
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h5` (`CONSENT_ASK_AGAIN_MS`)
- Decision: a covered request within 60 s of a failed register goes straight to the approval popup. `hana_requestAutoApprove`, an explicit request, still shows the screen. Otherwise, while the API is down, every covered request would show two popups.
- Options: (a) this; (b) no cooldown. **Recommendation: (a).** Not user-visible beyond avoiding the double popup.

