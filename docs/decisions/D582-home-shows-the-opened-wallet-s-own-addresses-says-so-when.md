### D582. Home shows the opened wallet's own addresses, says so when the record differs, and keeps them on the app's page where Hana had none
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `home-export.ts` (`mismatch`), `home-page.ts` (`opened`)
- Decision: once a wallet is open the section shows the two addresses worked out from its own key. If an address on record differs, a warning says the record is different and the ones shown are the wallet's own; the move goes on (the spec's "warns on a difference": a compromised API can show a wrong address in the list, never change the wallet). Where Hana had no address on record, the app's page then shows the opened wallet's addresses, marked as such, until the user signs out or reloads (public values, memory only).
- Option: stop on a difference (safer-looking, but it would let a wrong directory row block a user's exit). Not recommended.
- Amended 2026-11-10 (H8's security review, D601): a difference does stop the move on a linked member's path and when the answer was looked up on NEAR; the warning remains only on the identity's own path with the API's own answer.
- Address impact: none.

