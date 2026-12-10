### D305. The auth pages get the logo from GET /v1/app through the vault's messages, never the inlined config
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/api/src/handlers.ts`
  (`handleAppConfig`), `packages/core/src/logo.ts`, `protocol.ts`, `packages/web/src/vault/{vault,login,approvals}.ts`,
  `src/auth/{logo,login-page,email-page,email-storage,approve-page,export-page}.ts`
- Decision:
  - `GET /v1/app` always carries `logoUrl`: `<FILES_ORIGIN>/<logo_key>`, or `null` when the app has no logo or the
    env has no files origin. Older clients ignore it, and `isAppConfig` doesn't check it: a logo is decoration and
    is checked where it is shown.
  - The vault takes it from its own `GET /v1/app` only when it is this app's logo on the build's `filesOrigin`
    (`logoUrlOn`). It passes it as an optional `logoUrl` in `hana:auth-params` (from the login's own read),
    `hana:approve-request` / `hana:consent-request` and `hana:export-context` (from its latest read). The field is
    present only when there is a logo.
  - The protocol takes only the logo URL shape: canonical http(s), the logo path, no query, fragment or
    credentials. The login page passes it on to the email step's stored context.
  - The pages that show the app's name show the logo beside it: `/login` (the chooser), `/login/email`, `/approve`
    (request and consent) and `/export`, which prefers its own `GET /v1/app` answer, as it does for the name.
  - A page shows the logo only from its build's `filesOrigin`, `alt=""` (the name is the text), and removes it if it
    fails to load. `/login/callback` shows no app and gets nothing.
- Why: the vault config inlined by the API is checked with exact keys, so a new key there breaks every vault bundle
  older than the API (a deploy-order hazard for every app with a logo). The optional message field has no such
  hazard. An app without a logo sends exactly batch B's messages, so pages and API can deploy in either order.
- Rejected: inlining `logoUrl` in the vault config (above); each popup fetching `GET /v1/app` itself (the login and
  approval popups fetch nothing, D77); refusing a config or a message over a bad logo value (a login would fail
  over decoration).

