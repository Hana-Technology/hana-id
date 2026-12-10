### D583. `/home`'s policy gains the two NEAR RPC origins: exactly the export window's list
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `packages/web/src/auth/pages.ts` (`connectSources`), `apps/api/src/pages/host.ts` (`authPageDirectives`) · Completes D551
- Decision: `/home` is served with `connect-src {apiUrl} {rpc} {rpcFallback} https://www.googleapis.com`, the same origins as `/export` and nothing more (a test holds the two equal). The page reads NEAR only after the user presses "Sign in again to continue": listing and viewing still read no chain (a test fails on any read).
- Address impact: none.

