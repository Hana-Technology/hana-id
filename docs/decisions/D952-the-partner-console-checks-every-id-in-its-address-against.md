### D952. The partner console checks every id in its address against the shape the server issues before any page reads it ("There's no page here", nothing fetched, for a malformed one) and builds every API path with each value encoded as one segment; the assessment found no way past the server, only misleading labels (Low), so this is hardening that also removes those
- Date 2026-12-02 · Status: **built** (branch `fix/console-param-ids`, from `next` @ `519bafc7`, not merged, nothing
  deployed); **asked for by the Tech Lead 2026-12-02** (assess, and fix if warranted, an observation of the
  independent review of D948's router upgrade: "ids taken from the page's address are put into API paths without
  being checked"; the same on React Router 6.30.6 and 7.18.5, so not caused by D948) · Relates to D296 (an org the
  member can't use is 404), D356 (the partner write routes), D711 (the action page's way back, already checked),
  D948 · Built: `packages/console-core/src/id-patterns.ts` (new, zod-free, the subpath export
  `@hana-id/console-core/id-patterns`; `rpc.ts`, `staff.ts`, `labels.ts`, `platform-keys.ts`, `platform-request.ts`
  and `origin-confirm.ts` build their schemas from it, the same patterns as before), `apps/console/src/actions.ts`
  and `reports.ts` (the action id and statement month patterns from there, unchanged), `apps/console/web/src/route-ids.tsx`
  (new), `web/src/api.ts` (`apiPath`), `web/src/App.tsx`, every page that reads a route param or builds an API path,
  `web/test/route-ids.test.tsx` (new), `web/test/reports.test.tsx` (a malformed month now shows "There's no page
  here"), `web/test/confirm.test.tsx`, the web tests' made-up action ids given the real shape, `apps/console/preview` and
  `scripts/test/preview.test.ts` (the preview's demo action and scope ids given the real shapes),
  `apps/console/README.md`, `docs/security.md` ("Console Worker") · Number note: D949 and D951 are taken by work
  in flight; D952 was given for this one
- **The observation.** React Router decodes a route param, `%2F` included, so `/orgs/org_a/apps/..%2F..%2Fx` gives
  `app = "../../x"`; the pages put params into API paths by hand (`/api/orgs/${org}/apps/${app}`), and `fetch`
  resolves the dot segments, so the request went to `/api/x`. A `%3F` or `%23` in a param likewise moved the rest of
  the path into a query or a fragment.
- **Every place the SPA used the address** (`apps/console/web/src` at `519bafc7`). Route params into API paths:
  `:org` in every org page and the shell (`/api/orgs/${org}`, `/apps`, `/members`, `/audit`, `/usage`, `/statements`,
  `/ledger/…`, `/platform-keys`, `/platform-activity`, `/users`, `/governance/pending-upgrades`, `/scopes/…`,
  `/near-code/…`, `/confirmations/…`, `/changes/…/cancel`, `/invites/…/revoke`, `/owner-grants/…/cancel`,
  `/actions` (a step-up's creation), and every app write under `/apps/${app.id}`); `:app` (`/api/orgs/${org}/apps/${app}`,
  the app page's one read); `:scope` (`/scopes/${scope}`); `:keyId` (`/platform-keys/${keyId}`; the Confirm link's
  `/api/platform-keys/…/org` was already encoded); `:changeId` (`/confirmations/${changeId}`; the email link's
  `/api/confirmations/…/org` was already encoded); `:month` (checked before use); `:id` (`/api/actions/${id}`).
  Route params only in a POST body, never a path: the emailed links' `:changeId`, `:grantId`, `:keyId` (fixed paths
  `/api/cancel`, `/api/owner-grants/cancel`, `/api/platform-keys/{cancel,revoke}`, `/api/remove{,/preview}`, each
  id already checked by its page). `:labelId` only picks an entry from an answer. The fragment: the invite, cancel
  and removal tokens (43 characters, checked, sent only in POST bodies to fixed paths) and `/signin#error=` (mapped
  to fixed words). The query: nothing. Links and `navigate`: `/orgs/${org}…` paths (a `..` in them stays inside the
  SPA's own routes; React escapes any text), and the action page's way back (D711, already an allowlist). Shown on
  the page: nothing from the address but the month (when well formed) in a statement's title.
- **What the server enforces.** Every non-GET request passes the four CSRF checks, the session cookie is
  `SameSite=Strict`, and the SPA sends a write only when the member presses a button. Every `/api/orgs/:org/…` route
  reads the member's role in the org its path names (`memberships`, `writes.ts`, `bff.ts`; any other org is 404) and
  passes that org to the API, whose every org-facing query has `WHERE org_id = ?` (`planApp`, `planChange`,
  `scopeOfOrg`, the label and platform-key reads; `apps/api/test/rpc-cas.test.ts` "org A asking for org B's app getting
  `not_found` on every org method", `apps/console/test/bff.test.ts`, `writes.test.ts`). A step-up action is built from
  that org's own records (`appOf`, `scopeOfOrg`, the member and key reads), and `/api/actions/:id` answers only the
  action's own user. **No server gap was found.** Every GET is a read, except `GET /api/auth/complete`, which needs
  this browser's own pre-flow cookie: steered there, it only fails ("expired"), counts once against sign-in's per-IP
  limit and clears that cookie, exactly what a plain link to it does. Error text is the console's own fixed words.
- **What a crafted link could do to a signed-in owner (before D952)**, checked against the unchanged SPA in a test
  harness that resolves paths as a browser does:
  1. *Another organisation's app shown under this one*: `/orgs/org_a/apps/..%2F..%2Forg_b%2Fapps%2Fapp_2/suspend`
     showed app_2 (org B, where the member is a viewer) inside org A's frame with org A's name and "You're an owner",
     and offered Suspend. Pressed, it sent `POST /api/orgs/org_a/apps/app_2/suspend`: refused `not_found` (app_2 isn't
     org A's). Nothing changes; the page is misleading.
  2. *The organisation picker naming another organisation*: for a member of several organisations,
     `/orgs/org_a%2F..%2Forg_b/apps/app_2/suspend` read and wrote org B throughout (its role, its app, `POST
     /api/orgs/org_b/apps/app_2/suspend`), while the sidebar's picker, which shows the address's org and finds no
     such entry, showed the first organisation's name ("Acme test"). An owner of both could be talked into acting
     on the right app (its own name and ID are on the page) believing it is in another organisation. The action is
     one the member may do, by a button they press, and step-ups show the server's own review first.
  3. *A GET sent elsewhere*: any address can make the page GET any same-origin path with the member's session (for
     example `/actions/..%2Forgs%2Forg_a` reads `/api/orgs/org_a` and shows an empty review with no Confirm). The
     answer stays in the page; it is nothing the member couldn't open by typing its address.
  It could not: reach another origin (paths start `/api/`; `connect-src 'self'`); send a POST without a press, or to
  another endpoint (a steered org prefix gives the same org to the page's reads and its writes; the `?`/`#` forms
  break the page's reads first, and a POST to `/api/orgs/:org` is 405); act in an organisation the member isn't in,
  or with more than their role there; read anything the member can't; reflect attacker text. **Rating: Low**
  (misleading labels only; no security boundary crossed).
- **Decision: fix it anyway, as hardening** (cheap, and it removes 1 and 2). Every route param is checked in one
  place, a layout route around every route (`CheckIds`), against the shape the server issues (console-core
  `id-patterns.ts`: org, app, change (`gc_` or `lc_`), owner grant, platform key, action, scope, statement month,
  label (or `new`)); pages read params through `useIds`. A malformed or encoded id (`..%2F`, `%3F`, `%23`, a wrong
  prefix or length) shows "There's no page here" on its own card, with "Go to your apps" when the org is well
  formed, else "Go to the console", and nothing is fetched (not even the session: the frame isn't drawn). Every API
  path with a value in it is built by `apiPath` (`api.ts`), which encodes each value as one segment and refuses an
  empty or dot value (encoding can't hide `.`/`..`, which the URL parser also reads as `%2e`); the hand-encoded
  places use it instead. Narrower per-page checks stay (the Confirm and removal links take only `gc_`).
  Rejected: validating in each page (the next page would forget; one layout route can't be skipped); a stricter or
  looser pattern than the server's (the shapes are the server's own, now in one file both use); a server change (no
  gap). **Visible change**: none for a well-formed address. A malformed one now shows "There's no page here" where
  the statement page said "That isn't a month". The emailed links' pages keep their own title and "This link is
  incomplete" for a malformed id, as before (see the review's follow-ups below).
- **Tests** (`web/test/route-ids.test.tsx`, 34): `apiPath` (well-formed ids unchanged; `/`, `?`, `#`, `%`, `\`
  encoded; empty and dot values refused; a path outside `/api/`); a source scan that fails on any API path built by
  hand in `web/src`, and one that fails on a route param in `App.tsx` with no shape; each shape takes the server's
  ids and refuses look-alikes; 24 malformed or encoded addresses, every param at least once, each shows "There's no
  page here" with no request at all; the way back; a well-formed org and action fetch exactly their own paths, and an
  escape that decodes to a well-formed id is that id. The existing suites pass unchanged but for the made-up action
  ids (now 12 to 17 base58 characters, as the server issues) and the two malformed-id tests above.
- **The independent review's follow-ups** (2026-12-02, "ready after small fixes"; all on this branch):
  1. *Emailed links keep their words and always drop the token.* A malformed id on `/cancel`, `/cancel-owner`,
     `/cancel-platform-key`, `/revoke-platform-key`, `/confirm` or `/remove` had started to show "There's no page
     here", and, as the page's fragment reader never ran, left `#t=<token>` in the address bar and history. Those
     routes now have their own `CheckIds incomplete={…}` layout: the page's own title and "This link is incomplete"
     words, still no request; and every refusal, emailed or not, first drops the fragment (`history.replaceState`).
     "That isn't a month" stays gone: the statement route sits inside the org's layout, whose check refuses first,
     so keeping it would need a second, nested exception.
  2. *Hand-built paths don't compile.* `apiPath` returns a branded `ApiPath`, `withQuery(path, query)` adds a query
     (each value encoded by URLSearchParams, `undefined` left out), and `getJson`, `postJson`, `postBytes`, `useApi`
     and the pages' own path parameters take only an `ApiPath`. The fixed paths (`/api/me`, `/api/auth/…`, the
     emailed links' `/api/cancel`…) go through `apiPath` too, and every `${base}/…` concatenation is a whole template.
     The source scan stays as a second line; its blind spots (a concatenation, a raw segment after an `apiPath`
     result, a constant prefix) are the type's, held by `@ts-expect-error` lines that `tsc -p web` checks.
  3. *The NEAR program's "Read it from the network"* threw synchronously for an account typed as `.` or `..` (from
     `apiPath`), after the button had gone busy, leaving it stuck. The read is now async and asks nothing for an
     account that isn't a NEAR account id (`isNearAccountId`): it answers "This account has no program", the button
     free again.
  4. *An error boundary around the whole SPA* (`web/src/boundary.tsx`): a page that throws while it draws shows
     "Something went wrong", "Reload the page. If it happens again, contact Journear." and a reload button on the
     usual card, never the error's text, in place of a blank page.
  5. *The server's route regexes.* The `id-patterns.ts` header said the route checks were built from it; only the
     schemas were. Now the routes' app, guarded-change and platform-key parts are built from it (`patternBody`, the
     same source text as before), as are `users.ts`'s scope and app checks, and `apps/console/test/id-patterns.test.ts`
     fails if any shape the route table, `ORG_PREFIX` or `LOGO_UPLOAD_PATH_RE` still spells out drifts from it. No
     route accepts anything different; the statement routes keep `\d{4}-\d{2}` on purpose (the handler answers a
     month that isn't one).
  6. `CheckIds` relies on React Router giving a layout route its child routes' params; its comment says so and names
     the test that fails if a router version stops ("a malformed or encoded id in the address", whose nested `:app`,
     `:labelId` and `:changeId` cases would then see requests).
  Tests: `web/test/route-ids.test.tsx` (now 38 with the 7 emailed-link cases, the fragment checked on every refusal,
  `withQuery` and the `ApiPath` type lines), `web/test/boundary.test.tsx` (3), `web/test/labels.test.tsx` (the
  malformed NEAR account), `apps/console/test/id-patterns.test.ts` (9); `confirm.test.tsx` expects the Confirm link's
  "incomplete" words again.
- Address impact: **none.** A browser-side check and how the SPA writes its request paths; no contract, key, path
  or derivation change.

