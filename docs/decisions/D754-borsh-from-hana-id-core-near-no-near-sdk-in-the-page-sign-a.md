### D754. Borsh from `@hana-id/core/near`, no NEAR SDK in the page; "Sign a transaction" sends only with NEAR for its fee
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12 · Built: `apps/demo/src/near.ts` (`addMessageDelegate`, `addMessageTransaction`, `NearRpc`, `TX_FEE_RESERVE`), `apps/demo/package.json` (`@scure/base`, already in the bundle through core), `src/near-card.ts`.
- Decision: the page encodes the `DelegateAction` and the `Transaction` with core's codec (the one the vault decodes with), so partners reading the demo see one implementation; `@near-js/*` isn't added. The built script grew from 93.12 kB (30.86 kB gzip) to 117.41 kB (38.75 kB gzip), the card and the codec together (+24.3 kB, +7.9 kB gzip). "Sign a transaction" builds a real `add_message` call (the message box's text, or a fixed one) with the key's next nonce and the latest final block hash; it sends it (`send_tx`) only when the account exists and holds at least 0.01 NEAR, else it shows the signed transaction and its hash and says it wasn't sent because the account has no NEAR for the fee, pointing to the gasless write.
- Why: a zero-balance account can't pay gas; broadcasting would only fail.
- Rejected: `@near-js/transactions` (a second borsh implementation and more bundle for the same bytes).
- Address impact: none.


