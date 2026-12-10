### D551. `/home`'s policy lists the API and Google's JWKS only; the NEAR RPC joins with the derive
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `apps/api/src/pages/host.ts` (`authPageDirectives`, `AUTH_PAGE_PATHS`, `AUTH_LOGO_PATHS`), `packages/web/src/auth/pages.ts`
- Decision: `/home` is served with the base policy plus `frame-ancestors 'none'; connect-src {apiUrl} https://www.googleapis.com`, and the files origin in `img-src` (app logos). The spec's list also names `{rpc}` and `{rpcFallback}`; H7 reads no chain, so they are left out until H8 needs them for `get_scope` and `get_identity`.
- Why: a page gets only the origins it uses. Adding two origins later is one line in each of the two lists, which a test keeps equal.
- Address impact: none.

