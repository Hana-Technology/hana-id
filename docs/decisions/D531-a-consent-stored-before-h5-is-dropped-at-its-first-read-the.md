### D531. A consent stored before H5 is dropped at its first read; the user is asked again
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h5` (`withConsent`, `consentActive`; `legacy-consent.test.ts`)
- Decision: a consent with no `consentId` (a vault before this one, granted in a tab or sealed in the record) never auto-signs. It is dropped from the record at its first read; `hana_autoApproveStatus` reads null and the user sees the consent screen again at the next covered request, which registers normally.
- Options: (a) this; (b) keep it and register it silently on the user's behalf at the next signature; (c) keep honouring it until it expires.
- Why (a): the fail-safe. Registering without the user's Allow would give the server a record the user never agreed to create, on a consent that may predate the current policy; honouring it leaves it unrevocable from another device, the very thing H5 closes. Rows are only for consents actually granted against the server. Cost: every user with an open or persisted auto-approve is asked once more (only partner tabs that had it).
- Limit, stated: an old vault build still open in a tab keeps its old behaviour until the tab reloads, and may write a consent with no id; a current vault drops it at its first read.

