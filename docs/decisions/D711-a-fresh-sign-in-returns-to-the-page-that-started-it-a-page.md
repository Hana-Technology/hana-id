### D711. A fresh sign-in returns to the page that started it, a page from an allowlist built server-side (proposed)
- Date 2026-11-11 · Status: **confirmed by the user 2026-11-11** (asked for by the user: the two Email login traps of the partner guide fixed in
  the product; where actions return to, and how, decided while building, to confirm) · Built:
  `apps/console/src/actions.ts` (`RETURN_PAGES`, `returnPath`, `defaultReturn`), `web/src/api.ts` (`ReturnTo`),
  `web/src/lib.tsx` (`useStepUp(org, from)`), `web/src/pages/Action.tsx` (`safeReturn`), each page's `useStepUp`
- Cause: the action page's back link was guessed in the SPA from the action's kind (an `app.settings` went to Login &
  sessions, an `owner_action` to the scope's page), and only for a member of one organisation. The Email login tab
  starts both kinds, so after Google's redirect its partner landed on another page and had to find the tab again (the
  partner guide warned about it). The page that started an action wasn't known after the redirect: the SPA's history
  state doesn't survive it.
- Decision: `POST /api/orgs/:org/actions` takes `returnTo: {page, appId?}`, a page name from the kind's allowlist
  (`origin.add` origins; `policy.set`, `raw_sign.on` signing; `app.resume` suspend; `app.settings` sessions or email;
  `owner_action` scope or email; `member.*`, `org.policy` members; the first is the default). An app's page is the
  action's own app, or, for an `owner_action` from the Email login tab, an app of the org on the action's scope (read
  with `getApp`). The console builds the path from the org, those ids and the page name, stores it in the action's
  `action_json` (outside the hashed action) and answers it on `GET /api/actions/:id`; an older action gets the kind's
  default page. Every page that starts a fresh sign-in names itself (Origins, Signing, Login & sessions, Email login,
  Suspend, the scope page, Members; Keys and Branding have none). The SPA uses the answer only when it is one of its
  own action pages (`/orgs/<id>/apps/<id>/<tab>`, `/orgs/<id>/scopes/<id>`, `/orgs/<id>/members`, ids of
  `[A-Za-z0-9_]`), else the kind's own page as before. Link text: "Back to Email login", "Back to Origins", "Back to
  Signing", "Back to Login & sessions", "Back to Suspend", "Back to the scope", "Back to members".
- Security: no open redirect. No URL or path from the request reaches the link: the console refuses anything but an
  allowlisted page name and a checked app id (`400 bad_request`, or `404` for an app that isn't the org's; nothing
  stored), and the SPA ignores an answer that isn't one of its pages. Tests with hostile values on both sides: the
  console's (`apps/console/test/stepup.test.ts`) a URL or `//host` as `returnTo` (any string fails the object schema),
  a URL or `..` as the page, an id with a path, an unknown key, a page the kind has no use for, an app of another scope
  or org; the SPA's (`web/test/email.test.tsx`) another origin, `//host`, `javascript:`, `..`, a query, a fragment, an
  unknown tab, a leading space, a backslash, non-strings. The link is a client-side route; the callback's own redirect
  is unchanged (`/actions/:id#`).
- Rejected: a `?next=` on the callback (a request value in a redirect); the SPA's history state or browser storage
  (lost at the redirect, or against the SPA's no-storage rule); guessing from the decoded action (the Email login tab
  shares kinds with other pages).
- Address impact: none.

