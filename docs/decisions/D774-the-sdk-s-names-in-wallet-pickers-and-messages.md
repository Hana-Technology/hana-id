### D774. The SDK's names in wallet pickers and messages
- Date 2026-11-12 · Status: asked for by the user (D765); the details decided while building, for the user to confirm · Built: `packages/web/src/client/*` (`icon.ts`: `HANA_ID_NAME`, `HANA_ID_ICON`; messages), `packages/react`, `packages/sodax`, `packages/oidc`, `packages/core` (user-visible refusals), `apps/api/src` (messages and page titles), `apps/watchdog`; tests `packages/web/test/client/icon.test.ts`, `brand-copy.test.ts` in web, react and sodax
- Decision:
  - **Name and icon:** the EIP-6963 `info.name` and the Stellar Wallets Kit `productName` are "Journear Passport". The icon is the Journear mark in its own colours, on a transparent square. `rdns`, `productId: 'hana-id'`, the error codes and every SDK symbol are unchanged.
  - **Brand constants:** the published SDK can't import the private brand package, so the name and mark are copied into it, and a test pins them to `@hana-id/brand`.
  - **Messages:** say "Journear Passport" for the product's things (vault, client, session, token) and "Journear" when the company acts. The READMEs tell partners to match on error codes, never on messages.
  - **Guard test:** a test fails if a string literal in the SDK's sources says "Hana".
- **Partner impact:** SDK messages and the launcher labels changed text. A new SDK release (and re-vendoring in the sample repo) carries them to partners.
- Address impact: none.


Superseded by: `packages/brand/src/logo.ts`, `logo/`, `mail/`: The supplied new mark (a teal card and an orange bracket, `MARK_CARD`/`MARK_BRACKET`), the lockup laid out as the supplied file with ink type, everything outlined, from `packages/brand/src/logo.ts` (D789) (was: D765: the mark (a rounded frame and an orange chevron, `MARK_FRAME`/`MARK_CHEVRON`, a 106 × 100 viewBox); D770's badge, D773's mail logo and D774's wallet-picker icon drawn with it; the lockup's type teal and its "PASSPORT" live text)
