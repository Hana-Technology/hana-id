### D538. `hana_requestAutoApprove` doesn't report a consent it can't confirm as granted
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h5` (`requestAutoApprove`) · Found by H5's security review
- Decision: with a local consent whose status can't be confirmed, it answers `api_unavailable` with `data: {granted: false, reason: 'consent_unconfirmed'}`, shows no consent screen, and keeps the consent. A dormant session still answers from its last known consent without a read: it must not wake for a status answer (D112), and signing re-checks.

