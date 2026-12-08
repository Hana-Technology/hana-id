# Partner console (`apps/console`)

The partner console: one Worker (`hana-id-console-<env>`) on `console.origin` that serves the partner SPA and its
`/api/*` backend, with partner sign-in through console-auth. Routes, sessions, CSRF, fresh sign-in and the write paths
are in `docs/api.md` ("Console Worker"); the security properties in `docs/security.md` ("Console Worker").

Last verified: 2026-12-07 (branch `fix/frozen-org-note`, from `next` @ `5c3e28bb`, merged with `next` @ `c09b9e6d`, not merged, not deployed: "Phone width": an app's name wraps anywhere, D970); 2026-12-04 (branch `feat/longer-stay-unlocked`, from `next` @ `39678870`, not merged, not deployed: **Login & sessions**' two fields, their wording and the two exceptions to validate-on-blur, D967; nothing else re-checked); 2026-12-02 (branch `feat/console-scope-page-wording`, from `next` @ `b5be89ed`, after PR 184's review fixes, not merged, not deployed: the scope page is the **Wallet settings** page everywhere and a scope is "wallet settings" in what partners read; the 5-owner line; the preview's `owner` scope has an unlocked change; D955); 2026-12-02 (branch `feat/console-on-chain-owner-wording`, merged with `next` @ `eeaa7d25`, not merged, not deployed: the preview's `near-chain-owner` scenario, D954); 2026-12-02 (branch `fix/console-param-ids`, from `next` @ `519bafc7`, not merged, not deployed: "The SPA's rules" ids from the address, emailed links' wording and token, `apiPath`, `withQuery` and `ApiPath`, the error boundary, `web/src/route-ids.tsx` and `web/src/boundary.tsx` in "Layout", the preview's demo action and scope ids in their real shapes, D952); 2026-12-02 (branch `fix/console-react-router-advisories`, merged with `next` @ `29e19ec5` (PR 178), not merged, not deployed: `web/` on React Router 7 (`react-router` 7.18.5 in place of `react-router-dom` 6.30.6), `web/src/router.tsx`, D948); 2026-12-02 (branch `feat/console-legibility-users-list`, not merged, not deployed: the console's text scale and the sidebar's address wrapped, never cut, D946); 2026-11-26 (branch `feat/widget-frames`, after PR 162's second review: the refusal counts only addresses in force; removals never refused); 2026-11-26 (branch `feat/widget-frames`, not merged, not deployed: frame-only web addresses on the Web addresses (origins) tab, the `origin.add` tick box, `POST …/origins/frame-only`, the waiting list, the review and the confirmation page, the preview's widget app, D934); 2026-11-26 (branch `feat/owner-confirmation`, merged with `next` after PR 158: the confirmation page's back link and sign-in note and the fresh sign-in's line name the tab "Web addresses (origins)", D931); 2026-11-26 (branch `feat/platform-screens`: the tab and its heading "Web addresses (origins)", the Tech Lead's choice, D930); 2026-11-26 (branch `feat/owner-confirmation`, not merged, not deployed: the confirmation page, the removal page, `origin.confirm` on the fresh sign-in's page, the Web addresses tab's Check and confirm, the preview's `staff-proposer` scenario and pages, D931); 2026-11-25 (branch `feat/platform-screens`, not merged, not deployed: the platform's screens, the Web addresses tab, the Users intro's wording, phone width, the preview's platform apps and activity, D930); 2026-11-25 (branch `feat/app-user-linking`, not merged, not deployed: "Users": the linking view for owners, the "(all your apps)" labels, D925); 2026-11-25 (branch `feat/platform-keys`, from `next`, not merged, not deployed: "Layout"'s platform key files, the preview's platform keys answers and demo actions `act_demo_key_add` and `act_demo_key_confirm`, D918); 2026-11-25 (branch `feat/platform-actor`, not merged, not deployed: the Audit's and a waiting change's words for the `platform` actor, the preview's platform rows, D916); 2026-11-12 (branch `feat/journear-new-mark`, not merged, not deployed: the new mark, the lockup drawn
from `@hana-id/brand`'s `LOCKUP`, outlined, D789); 2026-11-12 (branch `feat/journear-design-console`, not merged, not deployed: the SPA on the Journear
Passport design system, "Brand" and "Patterns" below, D765: its tokens, component classes, self-hosted Archivo and IBM
Plex and the Journear lockup; toasts, the save bar, setting rows, choice cards, validate on blur, the stats strip; the
names users read); 2026-11-11 (branch `fix/console-email-login-flow`, not merged, not deployed: a fresh sign-in returns to the page that started it, D711; the Email login tab's live state, its plain wording and **Ready to execute**, the scope page's re-read at an unlock, D713; the preview's `unlocking` email state; after review: Execute's line when this app's email login is off, "any owner can execute it" on the scope page, no re-read loop on an inconsistent answer); 2026-11-11 (branch `docs/partner-start-here`, not merged, not deployed: the "No apps yet" page asks for the owners' Google accounts and a security contact instead of a Google client, and points testers at email sign-in, D707; "An app's page" describes the Email login page as built, correcting the 2026-11-10 note below); 2026-11-11 (branch `fix/console-users-table`, not merged, not deployed: the Users list in a card like every console table, its ids kept whole, its wallets shortened with a copy each, the header band's rounded corners, the preview's user detail); 2026-11-11 (branch `feat/designed-digests`, not merged, not deployed: "Audit": the titles and details' words from `@hana-id/console-core/audit-words`, shared with the feed digests, every code titled, a null field as "none", D704); 2026-11-11 (branch `fix/console-getting-started`, not merged, not deployed: "An app's page": changes in force never shown as waiting, the re-read at the next effective time, the snippet's environment, the install line's version, the Audit's details; the Users screen from the manifest; D701–D703; after review: "waiting" on the server's clock, "Unnamed app"); 2026-11-10 (branch `feat/partner-onboarding`, not merged, not deployed: the phone-width header and tables; Origins and Signing for an owner who isn't an on-chain owner, the preview's `not-chain-owner` scenario, D652); 2026-11-10 (branch `fix/testing-1110`, not merged, not deployed: the app's Email login page no longer has a "Scope" row in its facts; corrected 2026-11-11: step 2 still names the scope's email client, `email:<scope id>`, and links the scope's page, see "An app's page"); 2026-11-09 (branch `feat/email-login-9`, not merged: the app's Email login page, D444, D447); 2026-11-06 (branch `feat/hana-brand`: Hana's brand, its tokens, fonts and mark, "Brand" below, D426);
2026-11-06 (branch `fix/session-expiry-ux`: the session's end mid-task, the banner, the warning before
the 12 h end, `GET /api/me` `sessionExpiresAt`, the preview's two session scenarios, D424); 2026-11-06 (branch
`feat/console-ux-redesign`: the SPA's layout, error display and the local preview, D421).

## Layout

| Path | What |
|---|---|
| `src/` | The Worker: host dispatch, headers and CSRF, sign-in, sessions, fresh sign-in (`actions.ts`), the read and write routes, StaffRpc, the hourly cron |
| `web/` | The SPA (React 18, React Router 7, Vite), built to `dist/` and served as the Worker's assets |
| `web/src/pages/` | One file per page; `pages/app/` holds an app's sections (overview, origins, keys, login and sessions, signing, branding, suspend); `PlatformKeys.tsx` the org's platform keys, one key's page and the Confirm link's page (D918); `PlatformActivity.tsx` what the backend did with its keys (D930) |
| `src/platform-keys.ts` | Platform keys (D918): the list and key routes (the people named from the org's current members only), Stop and Cancel, the emailed links, four eyes' person checks; the Platform activity route and the key page's count of owners (D930) |
| `web/src/ui.tsx` | The UI kit: errors and notes, panels, badges, copy buttons, the in-page confirm, the fresh sign-in hint, the guarded-change timeline |
| `web/src/messages.ts` | Every API error code in plain language, with what to do next |
| `web/src/lib.tsx` | The data, write and fresh-sign-in hooks, the fragment-token reader, formatting |
| `web/src/route-ids.tsx` | The address's ids (D952): each route param's shape (console-core's `id-patterns`), `CheckIds` ("There's no page here", or an emailed link's own "This link is incomplete", for a malformed one; nothing fetched, the fragment dropped) around every route, and `useIds`, how a page reads them |
| `web/src/boundary.tsx` | The error boundary around the whole SPA: a page that throws while it draws shows "Something went wrong" and a reload button, never the error's text (D952) |
| `web/src/router.tsx` | The router (React Router 7's `BrowserRouter` with navigations drawn at once, not as React transitions; D948), used by `main.tsx` and the SPA tests |
| `web/src/api.ts`, `web/src/session.tsx` | The requests (CSRF header, the wait for a new sign-in, `apiPath`, `withQuery` and the `ApiPath` type the request helpers take) and the session banner above every signed-in page |
| `preview/` | The local preview harness (dev only, below) |
| `test/`, `web/test/`, `scripts/test/` | Worker tests (workerd), SPA tests (happy-dom), build, source and harness checks (Node) |

## The SPA's rules

- **Phone width** (≤ 760 px): the sidebar becomes one header block: the lockup and Sign out on one row, the
  organisation on its own row, then the nav, which scrolls sideways. Wide tables scroll inside their `.jp-table-wrap`,
  so no page scrolls sideways (checked with the preview at 390 px, light and dark, 2026-11-12). An app's name wraps
  anywhere (`.app-name`, `.app-row-name`) wherever it is a heading or a line (the apps list, the app's header,
  Branding, Usage's app filter, the confirmation, removal and fresh sign-in pages), so a stored name with no spaces (one
  shaped like a wallet address, D970) never widens the page (2026-12-07: every preview page at 390 px with every app so
  named; `apps/e2e/tests/console-app-name-wrap.spec.ts`). Toasts move to the top;
  the save bar wraps (what changed, then Discard and Save).
- **CSP** `script-src 'self'; style-src 'self'; font-src 'self'`: no inline script or style anywhere, no `style` prop,
  no external URL; the only font files are the brand's own, bundled from `packages/brand` ("Brand" below); every style is a
  class in `web/src/styles.css` (light, and dark through `prefers-color-scheme`).
- **No HTML injection, no browser storage, same origin only**: checked over `web/src` by `scripts/test/spa-build.test.ts`.
- **Requests**: every write is `postJson`/`postBytes` (`web/src/api.ts`) with the CSRF header; a change marked
  "fresh sign-in" is built by `POST /api/orgs/:org/actions` and confirmed on `/actions/:id`.
- **Ids from the address** (D952): every route param (`:org`, `:app`, `:changeId`, `:grantId`, `:keyId`, `:id`,
  `:scope`, `:month`, `:labelId`) is checked against the shape the server issues before any page reads it
  (`CheckIds`, `web/src/route-ids.tsx`, around every route); a malformed or encoded one (`..%2F`, `%3F`, `%23`, a wrong
  prefix) shows "There's no page here" on its own card and nothing is fetched. The emailed links' routes (`/cancel`,
  `/cancel-owner`, `/cancel-platform-key`, `/revoke-platform-key`, `/confirm`, `/remove`) keep their page's own title
  and "This link is incomplete" words for one instead, and on any refusal the fragment (an emailed link's `#t=`
  token) is dropped from the address bar and history first. Pages read ids with `useIds`. Every API path is built by
  `apiPath` (`web/src/api.ts`), which encodes each value as one path segment and refuses an empty or dot one, plus
  `withQuery` for a query; `getJson`, `postJson`, `postBytes` and `useApi` take only the `ApiPath` they return, so a
  path concatenated by hand doesn't compile (a `@ts-expect-error` test holds that). A source scan in
  `web/test/route-ids.test.tsx` stays as a second line, and another fails on a route param with no shape. The preview's
  demo ids have the real shapes for the same reason.
- **A fresh sign-in returns to the page that started it** (D711): each page passes its own page to `useStepUp(org,
  {page, appId?})` (Origins, Signing, Login & sessions, Email login, Suspend, the Wallet settings page, Members; Keys and
  Branding have no fresh sign-in, their writes are immediate), the server checks it against the kind's allowlist and
  keeps the path it builds from ids with the action, and `/actions/:id`'s back link and **Not now** use it after Google's
  redirect (`Back to Email login`, `Back to Origins`, `Back to wallet settings`, `Back to members`…), for a member of several
  organisations too. The SPA links the answer only when it is one of these pages (`safeReturn`, `pages/Action.tsx`);
  anything else falls back to the kind's own page. Both Email login steps come back to the Email login tab.
- **Errors**: shown with `ErrorNote` (plain text for the code, the server's detail when it adds something, the code and
  HTTP status small). A new error code gets its line in `web/src/messages.ts`.
- **No control that can't work**: where the console would refuse (a viewer, a frozen org, a limit), the page shows one
  line saying why (`Why`) instead of the control. That includes the changes the API checks against the scope's
  on-chain owners (adding origins, proposing a policy, turning raw signing on, the Wallet settings page's owner
  actions, the email client): for an owner who isn't an on-chain owner, `pages/app/ChainOwner.tsx` reads the scope
  page's route once per page and says who the on-chain owners are and that one of them can add this account from the
  **wallet settings page** (D652, D954), and, when the organisation's owners plus the scope's NEAR owners come to more
  than 5, that doing so is refused until there are fewer (D955; the Wallet settings page says the same under its
  **Propose: set the on-chain owners…** button to an on-chain owner, button unchanged); kill switches stay. Partners read a scope as "wallet
  settings" and its page as the **Wallet settings** page (`SETTINGS_TITLE`, `SETTINGS_PAGE`, `SETTINGS_ARE` in
  `ChainOwner.tsx`; D955): every link to the page uses that name, and the scope's id shows as a labelled value. Destructive immediate writes use `ConfirmButton` (a second click in
  the page, never a browser dialog).
- **When the session ends mid-task** (2 h idle, 12 h absolute, or revoked: `docs/security.md` "Console Worker"; D424).
  A request answered 401 after this page has had a session isn't an error under the button and doesn't jump to
  `/signin`: it waits, the page and what was typed stay, and a banner at the top (`role=alert`) says "Your session has
  ended" with **Sign in again** (`/signin` in a new tab: the sign-in there sets the session cookie this tab uses too)
  and **Try again** (sends exactly the waiting request again; still signed out, it says so). Back on this tab after
  signing in elsewhere, the session is checked and the banner turns to "You're signed in again" until Try again sends
  what waited; nothing is sent without it, and nothing is said to have worked before the server answers. Moving to
  another page drops what waited on the old one (never sent later). It lives in the tab's memory only: no browser
  storage, so a reload or a closed tab loses unsent input, as before. A visitor who never had a session in this tab
  still goes to `/signin`; a real network failure keeps "The console couldn't be reached".
- **The warning before the 12 h end**: `GET /api/me` answers `sessionExpiresAt`; 5 minutes before it the banner says
  "Your session ends in N min" with Sign in again (a new session in the new tab; back here the new end is read and the
  warning goes), and at the end the server is asked once (the reader's clock may be off), so the ended banner shows
  before the next click. The 2 h idle end isn't warned of: each request moves it, and a check to find it would itself
  count as activity. The fresh sign-in page says when the session ends inside the confirmation's 5 minutes (the
  confirmation counts only with the session that started it, `session_ended`).

## An app's page

- **Changes waiting** (Overview, Origins, Signing) lists only guarded changes not yet in force on the server's clock
  (`isWaiting`: pending and not announced, or announced with `activeFrom` ahead), each with its timeline and an owner's
  Cancel. The server's clock is the reader's plus the offset the last app read measured (`GET /api/orgs/:org/apps/:app`
  answers `now`; `AppCtl.serverNow`), so a reader's clock that runs fast or slow never hides a Cancel the server would
  accept, nor shows a change in force as waiting; the timeline and the re-read are judged by it too. A change whose time has passed is in force (the API serves it and refuses its Cancel): it is never listed as
  waiting, the tab dots and "Getting started" step 1 agree, and the API's `getApp` answers it as `active` before the
  hourly job records it (D701). While the page is open, one timer to the next time something of the app takes effect
  (plus 1 s) re-reads the app once (`useReloadAtNextEffect`); the answer sets the next timer, if any. No polling.
- **Getting started**, step 4: the client snippet (and its Copy) names this console's environment, `GET /api/me`
  `envName` (the manifest's `name`, what `createHana({ environment })` takes, `docs/integration.md` section 3); without a
  usable name, the placeholder and where to find it. Step 3 keeps `<version>` in the tarball names: the console is
  deployed apart from SDK releases, so it can't know which release Journear sent (D703).
- **Email login** (`pages/app/EmailLogin.tsx`): a Status badge (**Off**, **One step left**, **Waiting period**,
  **Ready to execute**, **On**, or **Unknown** when the chain can't be read) and, until it is on, two steps. Step 1, "Turn email login on for
  this app", is the app's setting through a fresh sign-in (in force at once). Step 2, "Add email sign-in to your wallet
  settings", names the client it adds as a labelled value ("client ID: `email:<scope id>`") and links the **wallet
  settings page**, and is proposed by an on-chain owner through a fresh sign-in; while it waits the status is
  **Waiting period** and the step says "You can execute this from HH:MM" (the day added when it isn't today,
  `lib.tsx` `clockTime`). The email read answers `now`, and the page judges the unlock on the server's clock as D701
  does (`clockOffset`): one timer to `unlockAt` (plus 1 s) re-reads the page once, and coming back to a hidden tab after
  that time re-reads it at once (`useReloadAt`, `pages/Apps.tsx`, shared with the app's `useReloadAtNextEffect`, D713);
  no polling (an answer saying "not yet" for a time past on its own clock sets no timer). When the server answers
  `executable` the status is **Ready to execute** and an owner's **Execute the change** runs it (a viewer is told only
  owners can); its line says this app's users can now sign in with email only when this app's email login is on, else
  that the wallet settings now accept email sign-in and step 1 is still needed for this app. Both steps' fresh sign-ins come back to this tab (D711). The
  wording assumes nothing: wallet settings are "shared by the apps that give each user the same wallet", the client is
  "client ID: `email:<scope id>`", the timelock is "a set period, during which any on-chain owner can cancel it" (D955). Turning
  it off is one in-page confirm, at once. Below: the app's mail per day (sent, bounced, complaints, refused), never an
  address.
- **The Wallet settings page** (`/orgs/:org/scopes/:scope`, `pages/Scope.tsx`; the scope's page, named so everywhere a
  partner reads it, D955): "ID: <scope id>" with **Copy**, the on-chain owners, the Google clients and shared login, and
  **Changes waiting to take effect**. Its read answers `now`; the page judges its countdowns on the server's clock and
  re-reads once when the next waiting on-chain change unlocks ("Ready: any owner can click Execute"), so its
  **Execute** appears without a reload (D713). Its header says what a change does in plain words: it waits a set
  period, any on-chain owner can cancel it meanwhile, then any owner clicks **Execute**; "at once" changes take effect
  straight away.
- **Audit**: each row keeps its action code under the title; its details read as words (times as dates, a null field
  as "none", yes or no, lists and objects as plain text, a value holding a separator quoted, keys in words), with no
  key hidden (D703 as amended by D704). The titles and the details' words are `@hana-id/console-core/audit-words`,
  shared with the admin's feed digests (D704): every audit action and app-change kind has a past-tense title ("Invite
  revoked", "Suspension lifted", …; `test/privacy.test.ts` wants one for each action), an unknown code reads as its
  words. Who did it: a member by their address ("a member" on an app change), "Journear", "system", "emailed link", or
  "your backend (platform key “label”)" with the key's id under it (D916; the label from the answer's `keyLabels`,
  D930; the id alone when the label can't be read); a box keeps only the backend's rows. A waiting change proposed by
  the platform reads "Requested by your backend (platform key “label”)" with an "Asked for by your backend" badge.
- **The platform's screens (D930)**: **Platform activity** (`/orgs/:org/platform-activity`, any member: each call the
  backend made, what it did in words, the app, the key, the result, the request id; one app at a time; Older); the
  Apps list and an app's header mark an app the backend made ("Made by your backend"); its Overview says which key made
  it, its shared wallet and its User IDs; its **Web addresses (origins)** tab (the Origins tab, renamed in plain words; its heading the same, the Tech Lead's choice, D930) marks what
  the backend asked for and says it waits 24 hours; **Suspend** names who holds the suspension (Journear, an owner, or
  the backend, which an owner can **Take the suspension over**: the Audit row keeps `app.suspended` with `takenOver` and
reads "Suspension taken over from your backend"); **Platform keys** shows each key's wallet settings,
  last use, who accepted it, "Working, expires soon", and the frozen and one-owner lines. Pages no wider than a phone at
  390 and 360 px (a table's hidden words and the upgrades' commands kept inside their boxes).
- **Web addresses only inside your other web addresses (D934, piece P12)**: on the **Web addresses (origins)** tab, the
  add form's tick box "Only inside your other web addresses (for a widget)" (off by default) marks every address of
  that request frame-only: the `origin.add` fresh sign-in then carries `frameOnly` (the action's `frame_only` and the
  v2 origin-change digest; without a mark, the action and its v1 digest as before) and `changeOrigins` gets it. A
  frame-only address shows the badge "Only inside your pages" and the way back (remove it and add it again, which waits
  like any new web address); an owner sets one usable anywhere to frame-only at once with "Use only inside your pages"
  (`POST /api/orgs/:org/apps/:app/origins/frame-only {origins, expectedVersion}` → ConsoleRpc `frameOnlyOrigins`: an
  owner, no fresh sign-in, open while the org is frozen, like a removal; audited `origin.frame_only` with the count;
  never on `http://localhost:*`). The waiting list, the fresh sign-in's review and the confirmation page (from the
  API's `frameOnly` on each confirmation change) say which addresses are frame-only. An `origin.add` of only
  frame-only addresses that would leave no web address in force without the mark is refused (`409 conflict`) before
  Google, and the API refuses such a tightening the same way (console-core `NO_ANYWHERE_ORIGIN`); removals and
  cancellations never are, and can leave none.
- **Users** (`/orgs/:org/users`): on where the env's manifest sets `console.usersScreen: true` (`gen` writes
  `USERS_SCREEN`; testnet only, sandbox-dev has it on, D702); off elsewhere, the tab hidden and its routes `404` (D357).
  On a wallet several of the org's apps share (a marked scope, D925) the list and the detail label the person's IDs
  "(all your apps)"; owners get "This person on your apps" in the detail (pressed for, one recorded look-up: each app's
  User ID and Support ID, the sharing rule "Never give one partner another partner’s ID for the same person. Each
  partner should only see its own." beside them) and, when an app of the org is on a marked scope, "Find a person by an
  app’s ID" above the list (`POST /api/orgs/:org/users/link`); viewers see "Only owners can see this person’s ID on
  each of your apps.".
  It shows a user's email address only once the user shared it with one of the org's apps (D411); an app name that
  isn't one display-safe line shows as "Unnamed app" rather than hiding the user. The list sits in a card like every
  console table (`.jp-table-wrap` under the content; the others sit in panels); the User ID and the Support ID never break
  mid-id (the table scrolls inside its card instead, below about 1280 px wide); a wallet address shows as its ends
  (`0x4E2a…2f41`, `ui.tsx` `ShortValue`), with the whole address in its title, read out by screen readers and copied by
  its Copy button; an email address wraps only after its `@`. A user's detail shows each address in full, with a Copy.
- **Tables**: every table is the system's `.jp-table` in a `.jp-table-wrap` (surface, border, rounded corners); the
  long lists (Audit, Users, Usage, deliverability) are `.jp-table-wrap.tall`, so they scroll inside their card and their
  sticky header stays in view; numbers are `.num` (right-aligned, tabular). A bare table is a bug.

## Brand

The SPA wears the Journear Passport design system (D426 as amended by D765) from `packages/brand`: `web/src/styles.css`
imports `@hana-id/brand/fonts.css`, `tokens.css` and `components.css`, and the pages use the system's `.jp-*` classes
as they are (buttons, fields, alerts, toasts, badges, cards, tables, stats, tabs, setting rows, choice cards, the save
bar, empty and skeleton states). `styles.css` adds only the console's layout (the sidebar frame, the page header, the
checklist, the change timeline, keys, the consent preview) and reads only `--jp-*` tokens: no `--hana-*` variable, no
colour of its own, no Montserrat (`scripts/test/brand.test.ts`).

- **Colours**: the system's, light and dark through `prefers-color-scheme` (`<meta name="color-scheme" content="light
  dark">`). Brand teal for the primary and the current section; the stamp orange appears only in the lockup's bracket
  (one accent per screen); state keeps its own colours (success, warning, danger, info). The teal badge (Owner, Live)
  takes the link teal: the system's `--jp-primary` on `--jp-primary-soft` is 4.2:1 in dark. `scripts/test/brand.test.ts`
  checks every text pair the console adds is WCAG AA in both schemes; `packages/brand`'s test checks the system's own.
- **Type**: IBM Plex Sans for text at the console's text scale (D946: one step above the brand's desktop scale, as its
  touch scale already is, set in `styles.css`'s `:root`): page titles 32 px semibold, card titles 17 px, page text 16,
  tables, fields, buttons and the nav 14, ids and hints 13, caps labels, table headers and badges 12, nothing smaller;
  the popup previews (`window/window.css`) keep the brand's own scale, as the popup draws it; IBM Plex Mono for ids, keys, hashes
  and code; no Archivo in the page's own text (the lockup's "Journear" and "PASSPORT" are outlined); tabular figures
  for every number.
- **Lockup**: `ui.tsx` `Lockup`, drawn inline (no image request) from `@hana-id/brand`'s `LOCKUP`, `MARK_CARD` and
  `MARK_BRACKET` (D789): the mark, the outlined "Journear" and the outlined "PASSPORT" beneath it, as
  `logo/journear-lockup.svg` lays them out; 176 px wide (140 on a phone). The teal card and the orange bracket in both
  schemes, the type ink on light and white on dark (the white variant). In the sidebar and on the signed-out card, with
  "Partner console" under it. A partner app without a logo gets a neutral initial tile, never the brand's colours.
- **The select chevron** is the one image the system's `components.css` carries, a `data:` SVG: the CSP's `img-src`
  allows `data:` already, so nothing was loosened.
- **Fonts**: Archivo 500/700/900, IBM Plex Sans 400/500/600 and IBM Plex Mono 400/500 (SIL OFL 1.1, Fontsource's Latin
  builds, `FONT_FILES`). Vite bundles them as `/assets/<name>-<hash>.woff2` (never a `data:` URL: `assetsInlineLimit: 0`)
  and `vite.config.ts` emits their licences beside them as `/assets/OFL-Archivo.txt`, `OFL-IBMPlexSans.txt` and
  `OFL-IBMPlexMono.txt` (`FONT_LICENCE_FILES`); `scripts/test/spa-build.test.ts` checks each built font is the brand
  package's file byte for byte, the licences are there and the stylesheet loads nothing else.
- **Names** (D765): users read "Journear Passport" (the product, the page title), "Journear" (the company: "Contact
  Journear", "by Journear") and "Passport Home". Code identifiers keep `hana` (`createHana`, `@hana-id/*`, the
  `x-hana-console` header, `hana-signer`, the `HANA-` Support ID format).

## Patterns

The system's behaviour patterns, where they fit (`web/test/design.test.tsx`):

- **Toasts** (`web/src/toast.tsx`): a write's success (`useWrite` returning a message: "Key created", "Renamed.",
  "Executed: …") is a toast, bottom-right on a desktop and at the top on a phone, at most 3 (a fourth drops the oldest),
  gone after 5 s unless hovered or focused; a danger toast stays until dismissed. Errors stay inline (`ErrorNote`, a
  `.jp-alert-danger`), where the write was started. Final states of a page (an action's outcome, a cancelled change)
  stay inline alerts.
- **Settings as rows, with the save bar**: Login & sessions (a switch, two numbers, the optional Google client, the
  email-sharing choice cards), Branding's name and the Members page's Workspace domain. The save bar slides up at the
  first change, counts the changes, and offers Discard and Save. Save is immediate for the name ("Save changes") and is
  the same fresh sign-in as before for the others ("Review and confirm with Google": it builds the action and opens
  `/actions/:id`; nothing else about the step-up changed).
- **Validate on blur**: a field's error shows once the field is left (Session length, Idle timeout, the app name, the
  invite's address, Origins to add), then follows what is typed, so it clears as soon as it is right; Save or the submit
  stays off while a value is out of range, and nothing invalid is sent. Two exceptions on **Login & sessions**
  (D967), so that Save is never off with nothing marked: an Idle timeout longer than the Session length is marked
  at once, with the number to enter, whichever of the two fields was changed; and an Idle timeout that was the same
  as the Session length and wasn't typed in follows a new Session length (both are sent).
- **Optional fields** say "Optional" (the Google web client, the Workspace domain); required is the default.
- **Choice cards** where an option has consequences: email sharing (Off, When the app asks, At first login) and the
  invite's role (Viewer, Owner: "a viewer for the first 24 hours").
- **Stats strip**: an app's overview (active origins, working keys, pending changes) and email deliverability (codes
  sent, bounced, complaints). Usage adds nothing up (D373), so it has no strip.
- **One primary per view; danger behind a confirm**: `ConfirmButton`'s first button is secondary, its second the danger
  one (`tone="primary"` for a rotation, which removes nothing). The emailed cancel page's button is primary: the page
  itself is the confirmation and the cancel is a protective step.

## Commands

```sh
corepack pnpm --filter @hana-id/console test        # Worker, build/source/harness and SPA tests
corepack pnpm --filter @hana-id/console typecheck
corepack pnpm --filter @hana-id/console build       # vite build → dist/
```

## Local preview

A picture of the SPA for design review and screenshots, with no Worker, D1, session or Google. Dev only: the Vite
plugin in `preview/plugin.ts` runs only in `vite serve`, listens on 127.0.0.1, and nothing of it is built into `dist/`
(a build test). It answers `/api/*` with the fake data of `preview/fixtures.ts` (invented names, keys and hashes,
checked against console-core's schemas); writes answer success, or a typical refusal in the `errors` scenario, and
change nothing. It imitates none of the console's security checks. The Email login tab's state is picked with
`/__preview/<scenario>?email=<state>&to=<path>` (`off`, `stuck` (one step left), `waiting`, `ready`, `on`, `nochain`,
…; `preview/fixtures.ts` `emailStatus`); `unlocking` is proposed when picked and unlocks 60 s later, as sandbox-dev's
timelock does, to watch the page's one re-read turn it to **Ready to execute**.

```sh
corepack pnpm --filter @hana-id/console preview:web   # http://127.0.0.1:5178
```

Pick a scenario, then a page: `http://127.0.0.1:5178/__preview/<scenario>?to=<path>`. Scenarios: `owner` (the
default; its Wallet settings page has one change waiting and one ready to execute, D955), `viewer`, `frozen`, `multi` (two organisations), `new-org` (no apps), `signed-out`, `errors`,
`not-chain-owner` (an owner whose Google account isn't an on-chain owner of the scope; another owner is),
`near-chain-owner` (D954: no owner of the organisation is an on-chain owner, only a NEAR account), `staff-proposer` (D931: an
owner signed in with the email of the staff member who added a shared wallet's web address),
`session-ending` (4 min before the session's 12 h end: the warning) and `session-ended` (reads work, every write
answers 401: the "Your session has ended" banner; switch to `owner` in another tab, then Try again). D931's pages: the confirmation page `/orgs/org_7Hq2Lm9Xc4/apps/app_Pk3Cf8Ld2w/confirm/gc_Pk4Ws9Ra1` (and the
email's link `/confirm/gc_Pk4Ws9Ra1`), a staff one `/orgs/org_7Hq2Lm9Xc4/apps/app_Rw2Bt7Kd5c/confirm/gc_Hs4Rb8Tq2`, the
removal page `/remove/gc_Pk9Cf4Mn3#t=` + 43 `A`s, the fresh sign-in's `act_democonfirmnow`, `act_democonfirmok` and
`act_democonfirmerror`. The org is
`org_7Hq2Lm9Xc4`; its apps `app_Lm4Pq9Zs2v` (live, with changes waiting), `app_Ts6Ry1Hn8b` (test), `app_Rw2Bt7Kd5c`
(new, no origins), `app_Lg5Yn3Wq8d` (suspended). The fresh sign-in page's states: `/actions/act_demoaddorigin`,
`act_demoautoapprove`, `act_demosettings`, `act_demoinvitation`, `act_demoowneraction`, `act_demoaddoriginok`, `act_demoremoveerror`,
`act_demotimedout`. "Confirm with Google" in the preview marks the action done and comes straight back (no Google).
The invite and cancel pages: `/invite#t=<43 characters>`, `/cancel/gc_Ch4kq81Ns#t=<43 characters>`. The Users page
(`/orgs/org_7Hq2Lm9Xc4/users`) lists four made-up users, the first on the shared wallet of `app_Rw2Bt7Kd5c` (D925:
"Find a person by an app’s ID" answers `HANA-7Q2M-K4XP`, that app's own code, or the person's `HANA-1K8D-W3QA`; their
detail's "This person on your apps" lists both apps), the fourth with a shared email; clicking a User ID opens its
detail.
