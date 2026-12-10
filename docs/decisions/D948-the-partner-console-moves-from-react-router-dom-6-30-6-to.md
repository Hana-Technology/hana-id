### D948. The partner console moves from `react-router-dom` 6.30.6 to `react-router` 7.18.5: two new react-router advisories have no fixed 6.x release, so the console upgrades rather than triages them; nothing changes for users
- Date 2026-12-02 · Status: **built** (branch `fix/console-react-router-advisories`, from `next` @ `6deaeac9`, merged
  with `next` @ `29e19ec5` (PR 178), PR 176, not merged, nothing deployed; **deployed to sandbox-dev 2026-12-02,
  D950**); **asked for by the Tech Lead 2026-12-02** (`pnpm verify --full` failing at "dependency
  advisories") · Relates to D297 (the SPA's stack), D451 (the first audit: 6.30.1 → 6.30.6, react-router's two
  advisories fixed only in 7.18 triaged), D454 (the audit script and its allow list) · Built: `apps/console/package.json`
  (`react-router` 7.18.5, exact, in place of `react-router-dom` 6.30.6), `pnpm-lock.yaml`, every import in
  `apps/console/web/src` and `web/test` (`react-router-dom` → `react-router`), `apps/console/web/src/router.tsx` (the
  console's router, used by `main.tsx` and every web test that renders the SPA), `apps/console/web/test/ux.test.tsx` (two tests), `scripts/dep-audit-allow.json` (two entries removed), `docs/security.md` (OPER-9), `docs/architecture.md`
  and `apps/console/README.md` (React Router 7) · Number note: D946 and D947 (the consoles' larger text, the staff Users list; PRs 174 and 175) came
  into `next` with PR 178, merged here; D948 follows them
- **What was found.** `corepack pnpm deps:audit` on 2026-12-02 failed on two advisories published 2026-12-01:
  GHSA-7m2v-44vx-v55w (moderate: an open redirect through a tab character in `redirect()` paths, a way round the
  earlier fix's clean-up of the path) and GHSA-x8j4-g9rr-8j87 (high: pattern matching in `matchPath`/`matchRoutes`
  that slows down polynomially on trailing slashes). GHSA-7m2v-44vx-v55w covers react-router 6.4.0 to below 7.18.3, GHSA-x8j4-g9rr-8j87
  6.0.0 to below 7.18.3 (both also 8.0.0 to below 8.3.1). 6.30.6 is the last 6.x release, so no 6.x fix exists. The only user is the partner console
  (`apps/console/web`, a client-only `BrowserRouter` SPA).
- **Why upgrade rather than triage.** The first is out of the console's reach (it has no `redirect()`, loaders or
  actions), but the second is in code the console runs on every page load and click: `<Routes>` matches the address
  bar's path with `matchRoutes`. In a browser the damage is the user's own tab, which is why it could have been argued
  down; but a triage would have no end date (no 6.x fix will come), the 7.x line was already the fix for the two
  react-router advisories triaged since D451, and the upgrade needed only the package name and one router setting
  (`useTransitions={false}`, below). Upgrading clears all four.
- **Which version.** 7.18.5 (published 2026-10-27): the newest 7.x that is both at least 7.18.3 (the first fixed) and
  at least two weeks old on 2026-12-02 (the two-week margin was the brief's instruction for this change; the repo's
  own setting is the 7-day `minimumReleaseAge` in `pnpm-workspace.yaml`). 7.18.3 (2026-08-28) and 7.18.4 (2026-09-15)
  are fixed too; 7.18.4 and 7.18.5 add only hardening (server rendering and streaming paths the console doesn't use).
  7.18.6 was published 2026-11-18 17:32 UTC, so it turned 14 days old during 2026-12-02, after the choice was made
  that morning; 7.18.7 was published 2026-11-24. Both pass the 7-day setting. Their changes (more URL checks in
  `href()`/`generatePath()`/links, a cap of 12 optional segments per pattern) are hardening with no advisory behind
  them yet. 8.x was not needed. GitHub's advisory list for 7.18.5 is empty. Pinned exactly.
- **The upgrade guide against the console** (reactrouter.com "Upgrading from v6", read at tag `react-router@7.18.5`,
  and the 7.0.0 to 7.18.7 changelog). React 18.3.1 and Node 22 meet v7's minimums (React 18, Node 20).
  `react-router-dom` → `react-router` everywhere (no `RouterProvider` or `HydratedRouter`, so no `react-router/dom`
  import). The future flags, each against the console's routes: **relative splat paths** (a splat route's relative
  links now resolve from the full matched path): the console's only splats are `*` (unknown pages), and every `Link`,
  `NavLink` and `navigate` target in the SPA is an absolute path built from ids, so nothing resolves differently.
  **Navigations as React transitions** (v7's default: `BrowserRouter` updates its location inside
  `React.startTransition`): **opted out** with `useTransitions={false}`, the guide's documented switch, in one
  `ConsoleRouter` (`web/src/router.tsx`) that `main.tsx` and the eleven web test files that render the SPA use
  (`labels-model.test.tsx` renders no React tree), so the tests run the router as it ships; a test in `ux.test.tsx`
  reads the router's own setting and fails if the prop is removed. Two reasons. The session banner reads its state with `useSyncExternalStore` (`session.tsx`),
  whose updates can't be transitions: React Router's own "React Transitions" page gives exactly that as the case for
  opting out. And the first `pnpm verify --full` run with the default failed `c10.test.tsx` "adding an origin: built on
  the server, reviewed with its IDN flag, confirmed with Google": after Review, the address bar was already
  `/actions/act_1` but the transition had not drawn the action page yet, so "Add web addresses" was found on the
  Origins page still on screen and "IDN" was not. With the default, that file and three others like it (82 tests)
  failed 1 run in 8 under a load average of about 27; with `useTransitions={false}`, 16 runs of 16 passed at about 70.
  The console's two lazy chunks are made at module scope anyway (the guide's one code change for transitions). With
  the opt-out, a navigation draws the next page at once, as on 6.30.6: no change for users.
  **Fetcher persistence, form-method case, partial hydration, skipped revalidation after an
  action error, `json`/`defer`**: data-router or loader features the console doesn't use. Removed exports (`defer`,
  history helpers, the `@remix-run/router` types): none imported. **Differences that change nothing here**, confirmed
  in review: every `<Link>` renders `data-discover="true"` (for route discovery, which only Framework mode uses);
  `navigate` throws on a target on another origin (every console target is a path on its own origin); `resolvePath`
  treats a leading `\` as absolute (no console path starts with one).
- **What was checked.** Typecheck (`tsc` for the Worker, scripts, web and preview); the console's three unit suites
  (445, 58 and 227 tests) with no React or router warning in the web suite's output; the build (`vite build`): the
  main script grows from 373 to 389 kB (113 to 118 kB gzipped). About 1.3 kB of that is v7's development build, which
  its package exports to every bundler (389.04 kB against 387.74 kB with the build pointed at its production files);
  the rest is v7's own code. Its development warnings go to `console.warn` only (the browser's developer tools), and
  none fires on the console's routes. No new inline script or style (the build test passes). Two new tests in
  `ux.test.tsx`: the router's transitions setting is `false`; and what the router decides: a link straight to an app's tab, with and without a slash at the end, opens that tab marked as the
  current one (Overview not), and an unknown tab shows "There's no page here". The partner-console e2e specs and
  before-and-after screenshots in Chromium on the e2e stack's console lane: the apps list, the Web addresses (origins)
  tab by a direct link and with a slash at the end, Members with a slash at the end, an unknown page in the
  organisation and an unknown tab in an app, at 1280 and 390 px, both sets retaken after the merge with `next` @
  `29e19ec5` (D946's larger text on both sides): identical apart from seeded data (an app id made at
  random per run, a member's join time); same headings, same current tab, same address. `deps:audit` after: 22
  advisories, 22 triaged, 0 failing (before: 26, 24 triaged, 2 failing).
- **Not changed.** `docs/hackathon.md`'s dependency table (a snapshot as of 2026-11-13) still says
  `react-router-dom` 6.30.6. No triage entry added.
- Address impact: **none.** A browser-only library of the partner console; no contract, key, path or derivation
  change.

