# @hana-id/e2e

The Playwright suite of batch B (`docs/batch-b-spec.md`, "Tests → Playwright"): the real vault, login, callback,
approval and export bundles of `@hana-id/web`, and the partner client, in Chromium, WebKit and Firefox.

```sh
corepack pnpm --filter @hana-id/e2e e2e:install   # once: the browsers
corepack pnpm --filter @hana-id/e2e e2e           # build + local stack + all three browsers
corepack pnpm --filter @hana-id/e2e e2e --project webkit tests/approval.spec.ts
cd apps/e2e && corepack pnpm exec playwright test --project=chromium tests/email.spec.ts   # one spec, one browser
HANA_E2E_PORT_BASE=4510 corepack pnpm --filter @hana-id/e2e e2e   # a base of your choice (a worktree has its own by default; not 5010: see below)
HANA_E2E_FAKE_DATE=2027-01-15 HANA_E2E_NO_REUSE=1 corepack pnpm --filter @hana-id/e2e e2e   # the whole run as if on that date (below)
corepack pnpm --filter @hana-id/e2e test          # unit tests of the stack's mocks (part of `pnpm -r test`)
corepack pnpm --filter @hana-id/e2e staff-demo out-of-money   # the staff admin portal's hand test: a relayer state (below)
corepack pnpm --filter @hana-id/e2e staff-demo labels-waiting # … or a partner's request labels in the staff feed (below)
corepack pnpm --filter @hana-id/e2e hand-browser   # a headed Chromium with the suite's Google stub and NEAR relay, for a person (below)
```

Passkeys and older SDKs (passkey piece 6-3): the stack's env has passkeys on (`E2E_ENV.passkey`, the API's `PASSKEYS`,
and on the mocked chain the scope's `passkey:<scope>` client for an app created with `passkey` in its login methods;
the preview and live envs without them), and the demo app lists `passkey`. `tests/passkey-old-sdk.spec.ts` (Chromium)
shows a page naming SDK 0.7.0 is offered Google and email only, is sent nothing naming a passkey and is refused one by
name, where a page naming 0.8.0 on the same kind of app is offered one. `tests/demo-passkey-button.spec.ts` (Chromium)
clicks the demo's "Use a passkey" and saves it at 1280 and 390 wide with `HANA_SHOTS_DIR=<dir>`.

The demo's early address in its pill (D1148): `tests/demo-usable-while-loading.spec.ts` (Chromium) switches the env's
instant sign-in and the demo app's early addresses on (`POST /__e2e/apps` with the demo's key returns its one app and
sets its `early_addresses` when `earlyAddresses` is given; the test sets it back off), signs the same Google wallet in
three times on the demo (the first writes its records, the second confirms them) and, with the third's POST /v1/login
held, sees the pill show `0x…… · loading` and the list three early chains; let go, the confirmed address.

The hosted demo's NEAR card (D750–D754): `tests/demo.spec.ts` writes to the guestbook on the mocked NEAR testnet
(`src/server/chain.ts`: users' implicit accounts, `block`, the guestbook's `get_messages`, and the test-only
`e2e_near_activate` / `e2e_guestbook_add` the mocked relayer routes call, `src/near-relay.ts`, shared with the hand
browser); `tests/demo-near-shots.spec.ts` saves
its screens with `HANA_SHOTS_DIR=<dir>` (Chromium only, skipped otherwise). With reduced motion (D906) the demo's own
spinners (`.progress::before`, `.stage::before`) pulse slowly even inside a `.jp-card`, and the results' fade stops.

Per-app User IDs (D919): `tests/app-user-ids.spec.ts` signs one person in on an app of scope `p6addr`, then marks the
scope as shared (`newApp({sharedScope: true})`, one way; an existing scope's apps keep their IDs) and creates two apps
on it, each signed in on in a browser context of its own: every app opens the same wallet, whose three addresses are
pinned as this stack derived them on `next` @ e59e9c64 before the change; the app of before keeps its `sub` and Support
ID; each new app's token carries a `sub` of its own, and `hana.supportId` on each page is the short form of that page's
`sub`; `/__e2e/wallets` lists the person's `end_user_apps` rows (`apps`) with each app's IDs.

Browser-counted approvals (D1144, the usage report's phase 3): `tests/usage-approvals.spec.ts` signs in on one of two
apps of a shared scope and approves two messages in one window; nothing is reported with the requests; the vault frame
told its tab is hidden (its document's `visibilityState` and a `visibilitychange`) sends one report, from the vault's
origin, holding no address or message, to the Worker's own `POST /v1/vault/activity`, and `GET /__e2e/activity?appId=`
(the app's `app_activity_days` rows, one for the day and one for its month) then lists `shown` 2 and `approved` 2
for `evm` `personal_sign` in each on that app and nothing on the other.

The console with such a name (D970, 2026-12-07): `tests/console-app-name-wrap.spec.ts`, in each browser's admin lane,
stores the lane app's name as `Send to 0x…` (40 hex digits, no spaces) with `POST /__e2e/lane/labels {action: 'name'}`
and checks at 390 px that the apps list, the app's header and its Branding page (with the owner's "Rename it." note)
are no wider than the screen.

App names shaped like a wallet address (D967, the Tech Lead's decisions of 2026-12-04): `tests/app-name-windows.spec.ts`
gives an app such a name straight in the stack's database (as a name stored before the rule refused it), and checks the
sign-in, approval and export windows call it "Unnamed app" beside its website, with nothing of the name in their markup,
while the sign-in, a signature and the export still go through; and (Chromium) that Passport Home's address warning,
shown or stopped (the API's answer lost on the way, so the page reads the outcome from NEAR), names the app's support
team, and on a wallet several partners' apps share (`sharedScope`) Journear support (D970, 2026-12-07). With
`HANA_SHOTS_DIR=<dir>` (Chromium) it saves the screens as `home-fu-…`.

Linking (D925): `tests/user-linking-console.spec.ts` runs the partner console in each browser's admin lane with the
Users screen on (`USERS_SCREEN = "1"` in `src/server/lane-console.ts`); `POST /__e2e/lane/linking` seeds, in the labels
org, a scope marked as shared with an app of before and one made after the mark and one person signed in on both (the
wallet directory's rows by SQL, under migration 0030's triggers). The owner finds the person by the newer app's own
Support ID, sees each app's IDs with the sharing rule, opens "This person on your apps", and the Audit lists both
look-ups. `tests/home-shared-wallet.spec.ts` signs a person in on an app made after its scope's mark and opens
Passport Home: the wallet's page says the company behind these apps can see which of them they use, and labels the
scope-level Support ID "Journear Support ID"; an ordinary wallet keeps the usual words. Both save their screens with
`HANA_SHOTS_DIR=<dir>` (Chromium only).

The partner platform's screens (D930): `tests/platform-screens.spec.ts` runs, in each browser's admin lane, staff
registering a network's platform key in the admin portal, the owner accepting it in the partner console with a fresh
sign-in, the admin Worker's real notice step announcing it, the network's backend creating an app with two web
addresses, ONE email per recipient for that request (both addresses, each its own cancel link, the real 24 hours, no
waiver), the Platform queue, the console's "Made by your backend" and Web addresses (origins) tab, the cancel from the emailed
link, and the Platform activity. `POST /__e2e/lane/platform {action}` (`src/server/lane-platform.ts`): `reset` (the labels
org with its scope marked as shared and a fresh key pair, whose private half never leaves the lane), `notices` (the
admin's real `runNotices`, the messages kept in memory: no mail leaves the stack), `switch`, `create` (a signed
`POST /v1/platform/apps`; it first clears the API's isolate list of announced keys, refreshed every 30 s, since the
specs in one lane each register a fresh key seconds apart), `state`, `gate` (D931: apps/api's own `GET /v1/app` with the app's publishable key from one
Origin, as a partner page asks it). The lane's `RATE_LIMITER` routes the platform's admission, nonce and marks to the
real object. Screens with `HANA_SHOTS_DIR=<dir>` (Chromium only).

An owner's confirmation of web addresses (D931): `tests/owner-confirmation.spec.ts` sets up the network as above, then
the backend creates an app with two web addresses; the request's email reaches the owner too, with the "or sooner if an
owner of your organisation confirms them" line and the Check and confirm link; the owner opens that link in the
console, ticks one, presses Confirm and confirms with a fresh Google sign-in; that one passes the API's gate at once
(the other still waits); the confirmation's notice names the owner and carries the removal link; its page changes
nothing until Remove, which stops it at once. A viewer (`/__e2e/console/sign-in?as=viewer`, a console member who is
no on-chain owner) opens the same page and sees no tick box and no Confirm. Screens with `HANA_SHOTS_DIR=<dir>`
(Chromium only).

A network's widget inside a partner's page (D934, pieces P11 and P12): `tests/widget-frames.spec.ts` serves the
partner's page from the stack itself (`/shop?widget=<url>&mode=plain|sandbox|srcdoc|data` on the partner hosts,
`src/server/partner.ts`: a routed page has no address, so Chromium's local network access checks would block its
loopback frame), framing the partner test app as the widget, with the widget's address frame-only (`newApp({
frameOnly })`). In all three browsers: inside the partner's page it signs in and signs, and the sign-in and approval
windows say "You're on {page}. This uses a widget from {widget}."; on its own, in a window it opens itself, inside a
page the app doesn't list, in a sandboxed frame without its own origin or in a `data:` frame it gets no vault; a
`srcdoc` frame in between changes nothing; framed by its own address at the top it is refused.
`tests/widget-frames-no-ancestors.spec.ts` (Firefox only) runs with `dom.location.ancestorOrigins.enabled` off, as
Firefox releases before it shipped: the windows say the browser didn't name the site, with the page to check against,
and the residual (framed by its own address at the top, taken) is shown as it is. Shared steps: `tests/widget-steps.ts`.
Screens with `HANA_SHOTS_DIR=<dir>` (Chromium, and Firefox for the second spec).

The shared-wallet line (D912): `tests/shared-wallet.spec.ts` puts two apps on a scope of their own (with a suspended
one, one with no web address and one no one has signed in to, which don't count; the others are made `launched`, since
the mocked /v1/login records no first sign-in) and sees "This wallet is also used on 1 other app." under who is asking
in the sign-in window's chooser and the approval window, the other app named, quoted, behind "See which"; an app alone
on its scope sees neither the line nor any change; the partner page's own `GET /v1/app` and every message it receives
(on its window and its MessagePorts, recorded from before its scripts run, through a sign-in, a rejected request's
error and a declined consent window) carry neither the field nor the other app's name while the windows show it; and,
with the vault's reads refused (a routed 429: the stack doesn't enforce rate limits, the per-IP windows are tested in
apps/api), a new tab uses the answer the vault origin kept, and with nothing kept the window says "This wallet may also
be used on other apps.". With `HANA_SHOTS_DIR=<dir>` (Chromium) it saves both windows at 390 and 1280 px, light and
dark, as `<label>-sign-in-…` and `<label>-approval-…` (`-open-` with the names shown, `-unknown-` with the "may" line),
the label `HANA_SHOTS_LABEL` or "after"; "before" is the same test run on a build without the line. Each name's quotation
marks are checked to be drawn inside its box (`marksHugNames`), also for a long name that wraps, an Arabic one and a
mixed-script one at 390 and 1280 px (saved as `after-sign-in-long-names-open-…`). The stack's demo and
stamps apps share the `e2e` scope but have no recorded sign-in, so their windows show no line.

The stamps site (`apps/stamps`, D798–D802): `tests/stamps.spec.ts` signs in by email, collects Arrival, Sponsored,
Postcard and Signature through the mocked relayer routes and sees them on the public passport, with no CSP violation
and nothing of another chain on the page. The mocked chain serves the stamps contract (`src/server/stamps-contract.ts`:
`get_passport`, `recent`, `totals`, `catalog`, every `collect` rule, the signature's NEP-413 proof checked with ed25519
as on chain) and the test-only `e2e_stamps_collect` the relayer routes call. Signature's two approvals land in one
window with no launcher; a second test holds the vault's key check, closes the window after the first approval and
collects through the slot's Continue (D807). With reduced motion (D906) a working slot's spinners (its line's and the
collect button's) pulse slowly while its marching outline stands still.

The support pages (D866): `tests/support-pages.spec.ts` locks an address with wrong codes (the dev envs' backstop),
sees the sign-in window refuse it, has staff unlock it, opens the mailed link, checks nothing happens before the
button (the token can't be used), presses it once (a double click is one request), and signs in; and bounces an
address, sees no code sent, has staff unsuppress it, presses the confirm page's button, and signs in. Staff calls and
bounces go through the issuer's real routes: `POST {ISSUER}/__e2e/staff {action: 'unlock' | 'unsuppress', email,
ticket?}` (a Cloudflare Access JWT the stack signs with a throwaway key; the issuer's Access check fetches the certs
from `e2e-access.invalid`, answered in the stack's process) and `POST {ISSUER}/__e2e/bounce {email, event?}` (a
SendGrid event signed with a throwaway P-256 key). Both no CORS, refused with an `Origin`. With `HANA_SHOTS_DIR=<dir>`
(Chromium) it saves each page at phone width before the button, after it and expired (the issuer's `410 link_expired`
routed in the browser), and the two mails. The in-memory Durable Object alarm waits past Node's longest timer (24.8
days) instead of firing at once (a staff action's 30-day log). With `soonAlarmMs` (the relayer's, on the main stack and
the hand-test lane) only an alarm set from outside the handler (or an outside `sync()` while one at most 15 s away is
pending) fires after that short delay; one the handler sets for itself keeps its time (`src/server/workers.ts`,
`MemoryStorage`; `test/stack.test.ts`, D882).

Passport Home's shell (D888): `tests/home-shell.spec.ts`, in all three browsers. A Google account at 1280 × 720,
390 × 844 and 320 × 568 reaches the move flow's guarded Continue with the API's own derive, its Home sign-in made 4
minutes long by a `GET /v1/home/config` whose server time is 11 minutes behind. On the desktop a focused Copy button
sits 16 px under the stuck bar when the sign-in's notice comes: it moves down by the bar's growth and stays uncovered.
On the phones Continue keeps its place in the window. The end keeps the warning's height; Continue is off again after
each change and after signing in again, then can be armed; the heading, Back, Continue and a Copy button focused by Tab
(Option+Tab in WebKit) are each the element at their own centre; a failed copy's line moves nothing. An email account
with a long address, at 390 and 320 px, and both again with the address's font (IBM Plex Sans 600) failing to load: the
end by the API's 401 on a search (the who line keeps its height when the address is masked, each of its lines 20 px
whatever face draws the address, D944), a sign-in again by code in the bar (its controls reachable at 390 × 844,
320 × 568, 640 × 360 and 320 × 300; a toast stays in the window at 320 × 568 and 640 × 360), then the notice; the
page's clock only moves forward. The page has one `header`, no `nav`, and a skip link that moves focus to `main#app`
without changing the page's address.

A wallet used on more apps than one answer carries (D922): `tests/home.spec.ts` "more apps than the list carries" routes
a list of 10 of 24 apps with `appsTotal`, checks the row's "and 14 more apps", the wallet page's line and "Show all apps"
(one `?scopeId=…&all=1` read, every app shown, focus on the first new one; back on the list the row still names 10),
and saves its screens with `HANA_SHOTS_DIR`. The
approval window's details in the chain's own unit (weibars on Hedera) are in `tests/approval-summary.spec.ts`.

Passport Home's views and Back (D893): `tests/home.spec.ts` walks the front page as rows (opened with a click, Enter and
Space), the headings and the window's title of each view ("Your wallets", "Wallet details", "App details", "Devices and
auto-approve"), each group's empty and failed state, and, in all three browsers, Back and Forward: one entry per view
at the same address holding only `home:{tag}:{step}`, Back to the list with focus on the row, Forward to the view,
"Your wallets" back to the list's own entry, Back from the list leaving Home, nothing read by Back or Forward, no
storage; after the sign-in ends Back and Forward still move between what is on screen, and after Sign out they show the
signed-out page only. `tests/home-export.spec.ts` "D893: the browser’s Back out of an open wallet" shows a derived key,
goes Back (the key is erased from the page), then Forward (the page with the move flow collapsed, no key, no new derive).
`tests/home-devices.spec.ts` opens Devices from its row under "Your account" (one read) and at `/home?view=devices`
(one read, then Back to the list and Forward without a read). The front page is drawn whole again when the wallets
arrive, so a test waits for the list (`#home-mine-list`'s rows) before it holds on to anything in the page: the
"Your account" rows are there from the loading draw. The rows' locator is `homeRow(page, appName)`
(`tests/home-steps.ts`) or `.home-row[data-scope="…"]`. With reduced motion (D905 as amended by D906) its rows test
also checks the brand's own rule as Home ships it, in all three browsers: the loading spinners (`.jp-btn .spin`,
`.jp-provider .spin`, `.jp-iconfield .spin`) run `jp-spin-pulse` for ever (2 s, ease-in-out, keyframes of opacity
alone), while a radio's dot (`::after`) and the loading placeholder (`.jp-skel`) run once in under a millisecond; without
reduced motion the spinners turn again (`jp-spin`, keyframes of transform).

A wallet's tabs and the phone's chip (D895): `tests/home.spec.ts` checks the tabs' roles and names, the keyboard (the
arrows move, Enter and Space open), a history entry only for "Move wallet" (D901: Back from it returns to the tab it
was entered from, Addresses ↔ Security and "Move wallet" ↔ another tab, many times, leave one entry over the wallet's),
and no sideways scroll at 390 px;
360 and 430 px too, Back from "Move wallet" to a tab bringing the tab list into view and Shift+Tab back to the open tab; and the chip at
320, 360, 390 and 430 px: hidden until the ending notice is scrolled out of view, then shown at every scroll position on
the list, Addresses and Security with the last control clear above it, never on Move wallet, pressed it brings the
notice back with focus on its "Sign in again"; never on a desktop; at 195 px (200 % zoom) the tabs and chip in the window. The Home specs open a tab with `homeTab(page,
'Addresses' | 'Security' | 'Move wallet')` (`tests/home-steps.ts`): the move flow is on "Move wallet", the devices, ways
to sign in and the card "What these apps get from you" (the email sharing and the name, D901) on "Security".
`tests/home-export.spec.ts` checks that leaving "Move wallet" by Back, another tab or "Your wallets" erases a shown key
(the real derive, three browsers), and that Forward back to it after another tab shows it collapsed. `home-shell.spec.ts` measures the guarded Continue on NEAR's confirmation (the
longest, so the Move tab alone scrolls) and the email account's notice with a Security tab button in view.

The Security tab and Home's polish (D897): `tests/home-devices.spec.ts` checks that opening Security makes one devices
read (none on Back or Forward, one more on the wallet's next visit) with the focus left on the tab, each section's line,
"Show devices" with no second read, the email part of "What these apps get from you" (D901: its line from that read,
"Show email sharing", its stop's confirmation, Cancel and outcome in the card, the card's singular title for one app), and the device card at 320, 360, 390 and 430 px (each site and date on one line, the
app's words on their own line, the full date as the tooltip and the screen reader's text). `tests/home.spec.ts` checks
every view at 195 px (no sideways scroll, the top bar included, light and dark) and an open device card with long dates
there, every control at least 44 px tall at 320, 360, 390 and 430 px (an open stop confirmation's "More" included; Sign
out by its tap area), the focus ring on every control the keyboard reaches in both themes (WebKit with Option-Tab,
as Safari), and the wallet's head at 1280 px (the apps under their label, the answer's "No." read and not shown).

Passport Home's "Remove this passkey" for a backup (D1042), in the same spec: Home signed in with Google, the two NEAR
views rewritten into a wallet made with a passkey on a layout v7 contract, `POST /v1/home/link/retire` answered by the
test (which checks the token's `retire-root` nonce): every screen, another account never sent, a yes the chain doesn't
show, and a removal already waiting or in force. `HANA_HOME_REMOVE_SHOTS_DIR` (Chromium) saves each screen at 1280 and
390.

The same for an email backup (D1046), two tests: Home signed in by email through the stack's real issuer, the views
rewritten as above. The stack's chain has no such wallet and the issuer reads the chain itself, so the test answers
the issuer's removal code (`home/start` with `kind: 'retire'`, and that challenge's `verify`) and checks exactly what
the page sent; `apps/email-issuer/test/home-retire.test.ts` covers the issuer's side. The screens are saved as
`home-remove-email-…`.

Passport Home's "Ways to sign in" (D874): `tests/home-sign-ins.spec.ts` checks Home reads nothing until "Show ways to
sign in" and then exactly `get_identity` and `get_account`; an email-only wallet's one line (the address, signed in now,
can't be removed, no other button); a waiting email linked to a Google wallet (case B) listed as waiting by kind only,
cancelled where its line points (the banner's "Cancel this link" at a Google sign-in), then one line again; a link past
its waiting period (`POST /__e2e/links/expire`) removed by the email's own sign-in (D865), then one line, and that email's
next sign-in a new wallet, alone in its own Home list; D875, a link 8 days old (`POST /__e2e/links/age`, every member of
that root started `ageMs` ago): Home's plain "choose “Remove it”" line, the Google sign-in's one quiet line with "Don’t recognise it?" and a small Remove it (D887; the
app's result in before Done), after Done the next sign-in's window closing by itself, then, the browser's `hana.ol.` keys cleared
as a private window would have them, Remove from that line, and one line in Home; a failed read (both NEAR endpoints answering a JSON-RPC error,
then only the second: Home needs both to agree) and Try again. Every page on the sign-in origin (Home and the sign-in
windows) fails on a CSP violation, an uncaught error or a console error other than the two browser lines the spec names
exactly (`ALLOWED_BROWSER_LINES`: the D347 signal refused when its opener isn't a vault frame, and Firefox's aborted
font download of the origin's own IBM Plex files), and one uncaught "error" that is the browser's own notice, matched as
the whole message (`RESIZE_OBSERVER_DEFERRED`, "ResizeObserver loop completed with undelivered notifications.": a size
change the browser delivers one frame later; seen once in CI on Linux WebKit, in a frame where Home's observers wrote
nothing). With `HANA_SHOTS_DIR=<dir>` (Chromium) it saves the screens at 390 px, light (D875's `home-sign-ins-member-older` and
`sign-in-older-line` among them).
D902 (D898 option B): a waiting email in a wallet on the shared Google client shows Home's own **Cancel this link**
(44 px on a phone; no "sign out of it first"); the confirmation and Go back; another tab and back keeps the step, the
browser's Back ends it (D901's rules); Cancel the link opens the child, Google's
chooser (`max_age=0`), then "Cancelling the link" (the request held until seen), "Link cancelled", the line and the row
changed without a reload, one `POST /v1/home/link/cancel`, and Show again agreeing; another Google account at the
check: "Nothing changed", nothing sent, the row as it was; an answer nobody can read (a routed `504 timeout`): "It may
not have been cancelled", the row kept, Show again. Option A's test now gives its wallet a coverage other than shared.
With `HANA_CANCEL_SHOTS_DIR=<dir>` (Chromium) it saves each of these screens at 390 and 1280 px, light (`cancel-offer`,
`cancel-confirm`, `cancel-signing-in`, `cancel-working`, `cancel-done`, `cancel-nothing-changed`, `cancel-unknown`).

EVM gas sponsorship (D838, D847, D851, D855, D856): `tests/evm-sponsor.spec.ts` runs `hana.evm.sendSponsored` from a
click through the vault's prepare, one approval and send against apps/api's **own** sponsorship routes (the session
proof, the allowlist and every check) and the **real relayer object** (`EvmRelayer`, in memory), which signs with the
stack's relayer key (`src/relayer-key.ts`: made at the first run, kept in `.build/`, never committed; the bundles pin
its address) and broadcasts to the mocked EVM chain (`src/server/partner.ts` `MockEvm`: each sender's own count, each
sponsored transaction mined at once and run as the delegate would: the setup's designator, the delegate nonce,
`Executed(digest)`). Chain 31337 has ONE endpoint (allowed only in a `local*` env) and `requireKnownAccount: false`
(the session's wallet proof ties the account to the user). The stack's API only counts the routes' answers and can hold
an app's sends: `POST /__e2e/evm-sponsor {account, delegation}` sets an account's code on the mocked chain ("set up by
another app" is `other`); `{appId, hold}` holds its sends; `GET /__e2e/evm-sponsor?appId=` counts. Covered: the first
action and its setup note, a later one, a decline, the D840 refusal, a second action while one is in flight, viem's
EIP-5792 `sendCalls`, the D833 typed-data refusal. With `HANA_SHOTS_DIR=<dir>` (Chromium) it saves
`sponsored-first-time(-details)`, `sponsored-later` (the demo check-in), `sponsored-token-first-time`,
`sponsored-token-later`, `sponsored-unknown-call` and `sponsored-approve-warning`. Each test uses a scope of its own,
so each has its own account.

The hosted demo's gas-free check-in card (D867): `tests/demo-gas-free.spec.ts`. The demo's build carries the stack's
sponsored chain (`DEMO_CONFIG.evmSponsor`), the API sponsors the demo's app (`DEMO_PK`) for exactly the check-in
(`E2E_DEMO_SPONSOR_TARGETS`: `exactCalldata` `0x183ff085`; every other app keeps `E2E_SPONSOR_TARGETS`), and `MockEvm`
runs a batch's exact check-in as `CheckIn.sol` does (the per-account count, `CheckedIn`, `checkIns(address)` for
`eth_call`). Each test signs in with a Google account of its own. Covered: the first check-in (setup note) and the
second (none) with the count, a rejection, the day's budget used up and paused (prepare's and status's answers changed
by a route in that test's browser context only), and no card for an app that isn't sponsored. With
`HANA_SHOTS_DIR=<dir>` (Chromium) it saves `card-{idle,in-progress,done,refused-budget,paused}-{phone,desktop}` and
`window-first-time-{phone,desktop}`.

The approval window's plain summary (D808–D813): `tests/approval-summary.spec.ts` checks the details always start closed
and the user opens them (mouse and keyboard), for a request the summary explains, one it can't (its red risk line in
view) and raw signing (live mode), and that a warning stays in view while they are closed. With
`HANA_SHOTS_DIR=<dir>` (Chromium only) it also saves each request kind's window at the popup's real size (420 × 680,
the whole page): NEAR relayed call (closed and open), NEAR transfer, NEP-413, EVM send, ERC-20 transfer and unlimited
approve, an ERC-20/721 approve of 0, an unknown call, an EIP-2612 permit, a message, a Stellar payment, an
account-control change, a payment after six steps that move nothing, an offer and a Soroban call whose authorization holds another token move, 100 NEAR actions
with one full-access key, the mainnet demo's Stellar payment, and raw signing (from the live-mode test). It drives the partner app's `stellarSignXdr`, `ethSignTypedData`, `nearSignTx`,
`nearSignDelegate` and `nearSignMessage` actions with requests the test builds.

The plain-wording review (D853, D858–D860): `tests/approval-plain-shots.spec.ts` saves, with `HANA_SHOTS_DIR=<dir>`
(Chromium only, skipped otherwise), the screens the Tech Lead reviews: the stamps demo's relayed NEAR call for a test app
and a live app, an EVM transfer of a listed token (USDC on Base Sepolia, posted to the popup as its vault would: the
partner page knows only the local chain) and of an unlisted one, an unlimited permission, an unknown call, a NEAR
full-access key, a Stellar payment, the sponsored check-in and the screen after Reject; and, for D884 (where the network
fee is), each of the sponsored check-in (first time and later), a sponsored unlimited permission, a sponsored call that moves nothing Journear sees, the relayed NEAR call
(and one that attaches NEAR), an EVM send, a NEAR transfer and a Stellar payment at 390 px and at the popup's size,
folded and with the details open (`fee-{case}-{main|details}-{phone|popup}.png`); and, for D886, a Stellar message,
an EVM message (and one Journear can't read), typed data with and without a network and a NEAR message, for a test app and a live app, at 390 px
(`msg-{kind}-{test|live}-phone.png`). It checks only the dividers (below), softly, so every screen is still saved.

The test-app badge (2026-12-08, "Sandbox", the Tech Lead's word): `tests/test-app-badge.spec.ts` (every browser)
checks that a test app's request window has the "Sandbox" badge at the header's right edge on the name's first line
(the Tech Lead's answer of 2026-12-08), heard right after the app's name with its meaning for screen readers (an ARIA
snapshot), and the test-app note in the closed fold; that a live app has none; that typed data naming
no network keeps its amber line and test-app note in view; that with the real-money demo on a test-money request has
the demo's line in the fold and a real-money one has no banner and its why line in the fold; and, at 320 px in light and
dark with reduced motion, beside a long name, a long website and "2 of 2", that the badge stays at the right edge with
"2 of 2" under it, meets neither the name nor the website, overflows nothing, has a contrast of at least 4.5:1, doesn't
move, that screen readers hear the name, the badge, the website, then "Request 2 of 2", and that Approve doesn't move (`tests/home.spec.ts` checks Passport Home's
row badge says "Sandbox" too). Since the security review of PR 232 it also checks that the badge is its own element
after the name's paragraph (screen readers hear "Sandbox, marked by Journear Passport: …"), that a relayed NEAR call
keeps the test-app note in view, and that a live app whose stored name has the badge's words reads "Unnamed app".
`tests/test-app-badge-shots.spec.ts` saves the
review's screens with `HANA_SHOTS_DIR=<dir>` (Chromium only; `HANA_SHOTS_LABEL`, default "after", ends each name, so a
"before" run on a build without the badge sits beside it): a plain transfer, a long name, typed data naming no network, and the
demo's test-money and real-money requests, a relayed NEAR call, typed data naming no network with the demo on, a live
app named "Coffee Club Sandbox", and a queued request ("2 of 2" under the badge), also with a long name and a long
website (set in the page), at 320 px and 420 × 680, light and dark, and the fold open where it gained the line.

The approval and consent windows' dividers (D884's note): `tests/divider-checks.ts` measures the page as drawn: no two
lines (a list's rule, a box's edge) close together with nothing between them unless both are box edges, no ruled block
around nothing, the same space above and below every rule, and a rule between any two consecutive operations or
consent contract lines (an operation's own rule under a box that ends the one before is that boundary, not a double);
it fails when it finds no window or no lines. `tests/approval-dividers.spec.ts` runs it as a gate (every browser) on
an EVM send, the sponsored check-in (later and first time), a sponsored unlimited permission, a sponsored batch whose
first call Journear can't read, a relayed NEAR postcard with its note, a NEAR transfer, a NEAR call with JSON and
with non-JSON arguments then a transfer, a message and one Journear can't read, a Stellar payment, two Stellar
operations, a Soroban call with a nested authorization and the consent screen (two contract lines), at 390 px and
the popup's size, folded and open (with `HANA_SHOTS_DIR=<dir>`, Chromium, it also saves each as
`dividers-{name}-{phone|popup}-{main|details}.png` and records a failure without stopping). The screenshot specs
(`approval-plain-shots`, `approval-near-reviewed-shots`, `approval-summary`, `evm-sponsor`) run it softly on every
screen they save; no flow test asserts it. Every screenshot in these specs waits for the page's fonts
(`fontsLoaded`), so two runs draw the same text the same way.

Measuring boxes or positions in a popup: a popup's card rises as it opens (the brand's `jp-modal-in`, 320 ms, from
`translateY(10px) scale(.98)`), which moves every box on it, so a box measured in those 320 ms is a few px off where
it stays. `animationsDone(page)` (`tests/fixtures.ts`) waits for the running animations and transitions that change a
box's place or size (not colour or opacity ones, nor a spinner's endless one), for 2 s at most (a popup in headless
Chromium that draws no new frame never ends a colour transition started by `emulateMedia`); every spec that measures a popup's boxes or positions calls it first: `consent-fold`,
`approvals-reject-first`, `approvals-queue-line`, `approval-window-ui`, `approval`, `approval-preview`,
`approval-glance`, `test-app-badge`, `partner-labels-window`, `shared-wallet`, and the shared measurers
(`dividerProblems`, `whoWhereOnFirstScreen`, `actionUnderSentence`). Not a check made at the start of every popup:
the guard specs act in a window's first second on purpose.

The mainnet demo (D428) and the export's guarded reveal (D430): `tests/mainnet-demo.spec.ts` (never the real network). With `HANA_SHOTS_DIR=<dir>` it also saves its screens there (Chromium only; a shown
key is masked). The stack's CoinGecko answers live prices updated just now, each × 1.05 exactly the fixed table's
(`coingeckoAnswer`, `src/server/google-backend.ts`), so the demo's specs value requests as before on any date (the fixed
table ends at `MAINNET_DEMO.validUntilMs`). Two tests pin their clock (`pinClock`, `tests/fixtures.ts`), which takes
CoinGecko down for them: a day before the table's end the fixed table values and signs, a day after it every request is
refused (`mainnet_demo_prices_stale`).

The approval window's layout while the wallet loads (D1245), switched on: `tests/approval-early-layout.spec.ts`, and a
message shown in it at once: `tests/approval-early-message.spec.ts`, over
`EARLY_LAYOUT_ENV` (`src/stack.ts`): `E2E_ENV` with `earlyLayout`, its vault and its auth pages both, served behind the
e2e origins; `routeEarlyLayout` (`src/browser-routes.ts`) sends them there in the test's browser context. Every other
spec keeps the switch off.

The coin and network logos (D1244), switched on: `test.use({ logos: true })` (`tests/fixtures.ts`) gives a test the auth
pages of `LOGOS_ENV` (`E2E_ENV` with `logos`), and `routeLogos(context, { all: true })` those of `LOGOS_ALL_ENV` (the
shorter automatic-approvals window, the queue's line and the early layout on too). `tests/approval-logos.spec.ts` has
them on, and its last tests off; `bothLogos` runs one test both ways, the second time in Chromium only (the dividers, an
app's name in every window), and `consent-fold` and `approval-early-layout` have cases of both. Every other spec keeps the
switch off, as every env does.

Solana and Sui mainnet sends in the staff mainnet demo: `tests/mainnet-demo-solsui.spec.ts` (and, on the same stack, a
Sodax deposit from Solana: `tests/mainnet-demo-solana-deposit.spec.ts`, refused as built and held in the real window
when its test run would fail). Its env, `SOLSUI_ENV`
(`src/stack.ts`), is E2E_ENV with the `solana` and `sui` blocks, their mainnet providers (Solana's one, Sui's pair), the
window's mainnet test run on the same providers, and both `demoSends` flags on: this test env only. Its
vault and auth pages, and an API Worker with the Solana and Sui wallets on (the API records a chain's mainnet signature
only then; with the default Worker's identity, user-id, vault and salt keys, so one Google user is one directory row),
run on base + 46, + 47 and + 48 as if at the e2e vault, auth and API origins, over the same D1 and chain;
`routeSolSui` (`src/browser-routes.ts`) sends those origins there in the test's browser context. The providers are
`https://*.e2e-solsui*.test` names answered by `SolSuiWorld` (`src/solsui-providers.ts`): Solana JSON-RPC (genesis,
blockhash, accounts, a plain send's simulation) and Sui gRPC-web (service info, coins, balance; the test run's
simulation answers UNAVAILABLE). The SDK's Solana and Sui clients send devnet and testnet only, so the partner page posts
these requests on its port to the vault as raw requests (`portRequest`, `partner/app.ts`; only on a page opened with `rawPort=1`, `openPartner`'s `rawPort`). `test/no-stack-hooks.test.ts` fails if `apps/api/src` or `packages/web/src` names `/__e2e/` or `HANA_E2E` or imports apps/e2e. Covered: one send per chain
approved through the popup ("Solana mainnet" / "Sui mainnet"), signed once, one
`mainnet_signature` row (`GET /__e2e/user-events`); over the $9.99 cap refused before any popup; the staff switch
(`POST /__e2e/mainnet-demo`) turned off while the popup is open refused after Approve, nothing signed, no row. That case
waits out the vault's 10 s freshness in real time (the vault's clock follows the API's answers).

Clocks (`src/clock-offset.ts`): `HANA_E2E_FAKE_DATE=<ISO date>` runs the whole suite as if on that date, the stack
(`src/server/stack-clock.ts`), the Google stub and the browsers alike (with `HANA_E2E_NO_REUSE=1`, or after stopping a
running stack: global setup refuses a stack on another clock). `pinClock(page, google, atMs)` moves one test's clock
only: its browser context (Playwright's clock), its stub's tokens, and every request it makes to the stack, which
carries `x-e2e-clock-offset-ms` and is answered on that clock, with whatever it does (its awaits, timers, calls to the
mocked NEAR RPC). A spec that builds a timestamp itself takes `e2eNow()`, not `Date.now()`. The admin lanes keep their
own clocks (`src/server/lane-clock.ts`). Buttons behind the guard (Approve, the export's Continue and Show key) take `approve()` or
`guardedClick()` (`tests/fixtures.ts`): wait 1 s, move the pointer, then click. The first click on a freshly loaded
popup's first screen (the email step's Send code) takes `clickUntilTaken()`: under load Firefox can lose the press of
a click sent to a new popup (`mouseup` with no `mousedown`, so no click), though Playwright's checks pass. It clicks again
only while that same element is still in the page, so a click the page took is never repeated.

An unfinished login (`tests/abandoned-login.spec.ts`; the follow-up screens in `tests/linking.spec.ts`, the demo's in
`tests/demo.spec.ts`): the popup left on the method chooser, Google's page, the email address or code step, a link
code screen or a banner, or closed (on the chooser: `login_cancelled` within seconds, D347, in real time). The tests install Playwright's clock (`page.clock`, for the whole context: the
partner page, the vault frame and the popup) and fast-forward past the vault's 5-minute limit; `responsive(frame)`
(`tests/fixtures.ts`) checks the vault frame and the partner page still run a script. In all three browsers the
partner page shares the vault frame's renderer here, so a loop in the vault freezes it too.

Popups that close themselves (a banner's Done, the Close on what became of a banner's Remove or Cancel, D881, the email step's Cancel, the callback after its relay): click
them with `clickClosing(popup, selector)` (or `clickMayClose` when the click only sometimes closes the window), and
wait with `closeOf(popup)`, never a bare `popup.waitForEvent('close')` (`tests/fixtures.ts`). A window that closes
while Playwright still performs the click makes the click reject with "Target page, context or browser has been
closed"; the helpers drop that error only when the window is in fact closed. `waitForEvent('close')` on a window that
has already closed waits for its whole timeout.

A window the test closes itself (`popup.close()`) is closed only once it shows the screen the test expects of it. After
a sign-in that stops, the partner page has its error while the window is still moving from the callback to the page
that shows "Sign-in stopped"; a close sent to Chromium in the instant the new page takes over is lost, `close()` never
returns, and the test runs into its time limit at whatever it does next (CI run 50864059661,
`signin-first.spec.ts`). So such a test first expects the window's last screen (`h1` "Sign-in stopped" and its code
line), then closes it; never `if (!popup.isClosed()) await popup.close()` straight after the partner page's result.

The machine's own network changing during a run (a Wi-Fi drop, a new DHCP address, a VPN) reaches the stack though it
is all loopback: Chromium fails every request still waiting for a connection with `net::ERR_NETWORK_CHANGED`, the
ones to `127.0.0.1` too. A page whose scripts fail that way never runs; on 2026-12-16 it left a sign-in callback
unrun and `approval.spec`'s D471 test waiting for a close that could not come. Every test's context watches for it
(the auto fixture `hostNetwork`, `src/host-network.ts`): a failed test that had any such request carries a second
error, "The machine's network changed during this test …", listing them (without queries or fragments); a test that
passed anyway gets a `host-network-changed` annotation. It retries and waits for nothing (D985): rerun once the network
is steady, and don't treat that failure as a flake to fix.

Since D1118 a page whose files fail that way reloads itself once and then shows "Couldn’t load." with "Try again"
(`docs/architecture.md` "When a window's files fail to load"). `tests/network-change.spec.ts` fails the chosen files
with `route.abort('internetdisconnected')` (Playwright can't raise `ERR_NETWORK_CHANGED` itself): the callback's
scripts on its first load and on every load, `/login`'s, `/approve`'s, `/login`'s stylesheet, and a script and a
stylesheet added by someone else (as an extension's) that fail on a healthy page, which must change nothing. Under
`route.abort` WebKit's reload does not bring back a page whose preloaded chunks failed (it reuses a failed
`modulepreload` from its memory cache while the failed page is alive), so there the spec checks the line, the one
reload and the pending call; against real dropped sockets it may recover (a hand check in Safari is pending).
The same spec's Part B tests fail the callback's relay write (its ID leg's `POST /v1/login-relay`): aborted once (the
resend after 1 s completes the sign-in), reached the API with its answer dropped (`route.fetch`, then `abort`: the
resend's `409 relay_used` counts as written), and aborted every time (the line; the network back, "Try again"
completes it).

`route.abort` fires a stylesheet's `error` before the page's module runs; a really dropped connection often fires it
after (Firefox and WebKit, Chromium at times), the case `startPage` waits for. So the spec's two `dropStylesheet`
cases drop the stylesheet's real connection on the stack's server (`src/server/drop-stylesheet.ts`): a context asks
for it with a cookie on the auth origin (`hana-e2e-drop-css`, value `<id>~<path>~<loads>`); while that context's
latest auth page is `<path>`, for that page's first `<loads>` loads, its stylesheet requests get no answer, their
socket destroyed (each load's first request after 500 ms, `DROP_AFTER_MS`, so the module has arrived and waits for the
stylesheet; Firefox's own retries of it at once). Other contexts are never touched, and the spec removes the cookie
after each test (no Hana origin may keep one). Dropped without the hold, the error came first in every engine and the
gap didn't show.

## Trying sign-ins and NEAR actions by hand: the hand browser (D880)

A person's own browser on the stack can't sign in with Google (the bundles keep Google's real endpoints) or write to
the guestbook (the stack's API has no NEAR relayer: `503 relayer_unconfigured`): the tests supply both inside their
browser context. `corepack pnpm --filter @hana-id/e2e hand-browser [--tag <tag>]` (`src/hand-browser.ts`, with the same
`HANA_E2E_PORT_BASE` as the running `serve`) launches a headed Chromium whose one context has exactly those routes
(`src/hand-test.ts`):

- `routeStubs` (`src/browser-routes.ts`, moved out of `tests/fixtures.ts`, which re-exports it and installs it in every
  test's context): the Google stub, the foreign site, live mode's origins. The stub's chooser lists six named test
  accounts fixed by the tag (`handAccounts`): Ada (a Gmail address: case A), Ben, Cleo, Dev, Eve (a made-up domain: case
  B waits 24 h) and Finn. One stub for the whole context, so popups and new tabs share it.
- `routeNearRelayer(context, ['demo', 'stamps'])` (`src/near-relay.ts`): the NEAR relay mock `tests/demo.spec.ts`,
  `tests/stamps.spec.ts` and `tests/demo-near-shots.spec.ts` use, chosen by the request's Origin (a request from another
  origin falls through to the API). A call that isn't the site's own (another key, receiver or method, a deposit, over
  10 Tgas) is answered `400 e2e_relay_mismatch` and kept in `problems`, which those specs assert empty.
- A start page at `http://hand-test.localhost/`, answered by a route (never by the stack): the local sites, the
  accounts with their addresses, and buttons that call the stack's test-only controls from the script's process (they
  refuse any request with an Origin): `POST /__e2e/links/expire` (**Make its waiting link take effect**),
  `POST /__e2e/links/age` 8 days (**Make its link 8 days old**), the outbox's newest code (**Show the latest code**), and
  clearing the sign-in origin's `hana.ol.*` keys as a private window would (**Forget “Done” in this browser**, D875).
  It answers only POSTs with its own Origin and an `x-hand-test` header. The same helpers from the terminal:
  `hand-browser expire|age|code <name>` (the tag of the browser opened last on that base, `.build/hand-browser-<base>.json`).

No `bypassCSP`, no disabled web security, no product change: the pages run with their own CSPs, as in the suite; CSP
violations and page errors are printed in the terminal instead of failing. The browser runs until every window is
closed (or Ctrl+C, or the browser goes away), then the command ends with 0. It warns, and still runs, when the stack's
fingerprint isn't this checkout's. `--headless` is for checks only. The steps a person follows: `docs/operations.md`
"Trying sign-ins and NEAR actions by hand on the local stack". `tests/hand-browser.spec.ts` (Chromium) runs those flows
headless through `openHandSession` by the pages' labels (flow D goes on to the email's next sign-in: "Don’t recognise
it?" and Remove it under the Google account's banner, which asks first, D887; with `HANA_SHOTS_DIR` it saves
`sign-in-auto-link-recent-390` and `-popup-480x640`); `test/hand-browser.test.ts` checks the hand browser's route
set equals `routeStubs` + `routeNearRelayer` plus only its start page, that no spec routes Google or `/v1/near/*`
itself, the accounts and the start page's Origin check; `test/near-relay.test.ts` the relay's answers.

## What runs

Ports are `HANA_E2E_PORT_BASE` (default 4410 in the main checkout; a linked worktree's own base, below) plus the offsets
below: the table shows 4410.

| Origin | Serves |
|---|---|
| `http://localhost:4410` | the partner test app (`partner/app.ts`): `createHana`, viem, wagmi, Stellar Wallets Kit 1.9.5 and 2.7.1 |
| `http://site-b.localhost:4411` | the same app on a second partner site (the storage-partitioning case) |
| `http://localhost:4412` | the hosted demo (`apps/demo`), built for the e2e env and served by its own Worker handler with its real CSP (`tests/demo.spec.ts`) |
| `http://localhost:4413` | the stamps site (`apps/stamps`), built the same way with its Worker handler and CSP (`tests/stamps.spec.ts`) |
| `http://127.0.0.1:4420` | `vaultOrigin`: apps/api's vault host, and the vault page rendered by apps/api's `handleVaultPage` from D1 |
| `http://127.0.0.1:4430` | `authOrigin`: apps/api's auth host over the built auth pages |
| `http://127.0.0.1:4440` | the Hana API: apps/api's Worker, with `/v1/login`, `/v1/derive`, `/v1/sessions/revoke` and `/v1/link*` mocked; plus `/__e2e/*` control endpoints (`/__e2e/google-key`: the stack's Google signing key; `/__e2e/chain`: what the relayer sent to the mocked chain; `POST /__e2e/apps/<pk>/age-approved` `{ageMs}`: moves the app's shares' stored time of the last press back, so the auto-approve person check, D971, can be tested without a 2-hour wait; `GET /__e2e/apps/<pk>/shares` shows both stored times) |
| `http://127.0.0.1:4442` | the email issuer: apps/email-issuer's Worker with the `outbox` stub; plus `GET /__e2e/outbox` (the mails, for the tests) and `GET /__e2e/directory?sub=` (one identity's rows in the user directory, D269) |
| `http://127.0.0.1:4443` | the staff admin portal, hand-test lane: apps/admin's Worker and SPA behind the stack's Cloudflare Access stand-in (below); sign in at `/__e2e/access/sign-in?as=staff` |
| `http://127.0.0.1:4444`, `:4445`, `:4446` | the same, one lane per browser project (Chromium, Firefox, WebKit) for `tests/admin-portal.spec.ts` |
| `http://127.0.0.1:4450`, `:4460` | mocked NEAR RPC and EVM chain RPC |
| `http://127.0.0.1:4451` | the same mocked chain as the env's `rpcFallback`: a member's path is confirmed on both (D263) |
| `http://127.0.0.1:4421`, `:4431`, `:4441` | live mode's vault, auth and API hosts (below): reached only through the tests' routes |

Both partner sites are cross-site to the Hana pages, as in production, so the vault frame is a third-party frame on
each: `localhost`, `site-b.localhost` and `127.0.0.1` are three sites (ports don't count). Site B is a `*.localhost`
name rather than `[::1]` because CSP source expressions have no IPv6 form: no browser lets a `[::1]` page embed the
vault through its `frame-ancestors`.

The API is `apps/api/src/index.ts` itself, run in Node: routing, CORS, the app gate and origin rule, `GET /v1/app`,
the vault endpoints (KEK wrapping, counters and the real SQL on `vault_shares`) and the login relay (the `LoginRelay`
Durable Object class, on in-memory storage). Only `/v1/login` and `/v1/derive` (and batch 8b's link calls, below) are mocked (`src/server/api.ts`), after
the Worker's own app gate, since they need the relayer and the MPC. The mocked `/v1/login` applies the Worker's own claim
allow-list (apps/api `claims.ts`: a Google token with any other claim is `400 token_has_pii`), and every transaction the
mock relays with a token (`create_session_and_derive`, the link methods) is recorded with its identities and claim
names, never the token: `GET {API}/__e2e/chain[?sub=<sub>]` lists them (of that `sub`) and counts the live sessions on
its path, which is how a test asserts that nothing reached the chain. The rate limiter object and the vault's Rate
Limiting bindings always allow (and the limiter grants every single-use marker): every page in the suite is one
client, and apps/api's tests cover the limits. The partner identity token is the real one: the stack gives the Worker
a fresh throwaway P-256 key pair, a standby and a sub key per run (`identityBindings`), and `tests/identity.spec.ts`
verifies the tokens the page gets with `jose` against the stack's own JWKS (`{API}/v1/identity/jwks.json`).

The mocked NEAR RPC (`src/server/chain.ts`) answers the vault's and the export window's reads (`get_session`, tx
status, and the login's registry check, `get_scope` / `scope_for_client`, D56) and the Worker's (`get_session`,
`get_scope`, `get_config`). Every contract view answers from one block hash that `block` knows by hash, and each
`block` answer carries the time it is read as its `timestamp_nanosec` (the API's fingerprint write takes a record's
on-chain time from the block its final view was read in).

Hana Home's derive, `POST /v1/home/login`, is not mocked (`tests/home-export.spec.ts`): the Worker's own handler runs
whole (the Home identity gate, the token's signature against the stack's Google key, the nonce, the chain reads,
`home_usage` in D1, the directory writes). Only the `home` relayer pool's key object behind it is stood in for
(`relayHome` in `src/server/api.ts`): it applies `create_session_and_derive` to the mocked chain and answers with the
test MPC instead of signing a NEAR transaction. For that handler the mocked chain also answers `session_key_in_use`
and `get_issuer("google")` (the stack's Google kid). `POST /__e2e/apps` takes `launched: true` to set the app's
`first_login_at`, which the Worker's own `/v1/login` sets and the mocked one doesn't: Hana Home then lists the app to
a user the wallet directory has no row for (a linked member's row is also written by the Worker's own login only).

The demo (`apps/demo`) is bundled by esbuild from its own `index.html` and `src/main.ts` with a configuration for the
stack (`DEMO_CONFIG` in `src/build.ts`: the e2e env, the mocked EVM chain, its sponsorship). It bakes its key in at build time, as the
deployed demo does, so its app has a fixed key (`DEMO_PK`): `POST /__e2e/apps` with `publishableKey` creates it once
and returns it after that, and every demo test and browser shares it (each test still has its own browser context);
every demo spec creates it with `DEMO_APP` (`src/site-apps.ts`, re-exported by `tests/fixtures.ts`, named "Journear
demo", email sign-in on since D880; the hand browser creates the same app).
The stamps site is built the same way (`STAMPS_CONFIG`, its fixed key `STAMPS_PK`, the contract `e2e-stamps.testnet`).

The bundles are built by `@hana-id/web`'s own per-env build scripts for `local-e2e`, an env defined in `src/stack.ts`
(not in `envs/`, so the published client never lists a loopback env). Its CKD key belongs to a test MPC
(`src/server/chain.ts`, real BLS12-381), so the vault's pairing check runs as on testnet. D1 is node:sqlite with
apps/api's migrations.

Email login (`tests/email.spec.ts`, build plan batch 8a) runs apps/email-issuer's own Worker in Node
(`src/server/issuer.ts`) on its own origin, as on sandbox-dev (D230): its handlers, its `Challenge`, `RateLimiter` and
`Outbox` objects on in-memory storage, its D1 migrations, and the API's real read-only `IssuerRpc` (on the API's D1) as its `API` binding (D434). Mail goes to the `outbox` stub
(`local*` envs only), which the tests read through `GET /__e2e/outbox?to=<address>` (no CORS, refused with an
`Origin`). The stack makes a throwaway RSA signing key and HMAC keys per run; the mocked chain lists the key as the
active `email` key of signer `hana` and gives every scope its email client, so the vault's on-chain token check passes,
and `POST /__e2e/apps` takes `loginMethods: 'google,email'` to turn email on for one app. Each issuer request gets a
fresh client address from 198.18.0.0/15 (`cf-connecting-ip`), since every page in the suite is one client; the
per-address limits stay real, so each test uses its own address.

Linking (`tests/linking.spec.ts`, build plan batch 8b): the mocked chain keeps contract v3's accounts and links (the
`opened` set, accounts by root identity key with their members) and answers `get_identity`, `get_account` and
`get_config().unrecorded_wallets = false`. The mocked `/v1/login` resolves the path as the contract does (an active
member opens its account root's path, a pending one is `409 link_pending`), checks the session signature over the
linked CKD payload when the body carries `linkJwt`, applies the link (case A: the Google identity joins the email
wallet's account at once; else the email identity joins, at once or pending 24 h), and marks the path's identity
opened. `/v1/sessions/revoke`, `/v1/link`, `/v1/link/cancel` and `/v1/link/unlink` are mocked the same way (they need
the relayer); the vault's own D133 and D139 checks are what the specs exercise, the API's link precheck has its own
tests in apps/api. The vault page's CSP names the issuer (`EMAIL_ISSUER_URL`), since the vault calls google-match.
Each test uses its own Google account and addresses: links are per scope, and the stack's test apps share scope `e2e`.
A linked member's key export (Google joined to an email wallet) is exported from the member: the export window
confirms the root's path on `rpc` and on `rpcFallback` (`:4451`, the same chain on a second origin, D263), and the
test checks both answered its `get_identity` reads, so an export page CSP without the fallback fails it
(`path_unconfirmed`). A member's own notice (D865, words D961): "That was me" is kept for that one link, so after the
link's start time moves (`POST /__e2e/links/age`, standing in for a removal and a new link) the same browser is asked
again. `tests/link-notice-shots.spec.ts` saves the notice and its "Remove this link" confirmation for the email
member, the Google member and the possibly automatic Google member (google-match routed to fail for that sign-in), at
390 × 760 and the sign-in window's 480 × 640, and Passport Home's "Ways to sign in" signed in with the Google member
(its own row's line, at 390 wide), with `HANA_SHOTS_DIR=<dir>` (Chromium only, skipped otherwise; its selectors take
D865's ids too, so it saves the screens before D961 as well).
`tests/early-window-shots.spec.ts` (instant sign-in, D982 piece 4b) saves the sign-in window's early states the same
way: the plain wait, "Loading your wallet" with shortened lines still loading, confirmed, back to the plain wait,
"Creating your wallet", no line, one chain, and the stop after a wallet check, at 390 × 760, 480 × 640 and
1280 × 800, light and dark. It writes the vault's notices to the stack's relay itself (from the vault's origin), so
it needs no early check; it also checks the lines can't be selected (never retried, D985).
`tests/instant-signin.spec.ts` (D982 pieces 4a, 4b and 4c, Chromium, never retried) runs instant sign-in end to
end with records made by real sign-ins: the env's switch on (`POST /__e2e/instant-signin {on}`,
`env_settings.instant_signin`; it also clears the Worker's cached read for the wallet record), the mocked chain as
contract v5 (`get_wallet_fingerprints` on both providers, `get_session_opened`, `get_config`'s `sponsors` naming the
stack's relayer, the relayer account's `view_access_key_list` with each stack API's session-pool key able to call
`record_wallet_fingerprints`, and that call applied by the relay stand-in after the contract's own checks), and a
throwaway `FINGERPRINT_SALT_KEY` per stack. The first sign-in writes the records (the
Worker's POST /v1/wallets/record makes `pending` rows, the vault sends POST /v1/wallets/fingerprints, the Worker
relays); after the confirm's margin (5 s), a second sign-in finds them only `on_chain` (nothing to the page)
and confirms them, from a session other than the writer's (`GET /__e2e/fingerprint-rows?address=<evm>`: each chain's
state, whether written and confirmed, never a salt or a key); in the third the
opted-in page gets `unconfirmedAddresses` before the key (the partner page's `?unconfirmed=1`, `window.e2e.early`)
then `confirmed` with the same attempt; an app without `earlyAddresses` (`newApp({earlyAddresses})`) gets nothing on
its page. The window closes itself at the chain step (D990) and Journear's card shows one line of words, never an
address (D1009): every drawing of it over the three sign-ins is checked. /v1/login is delayed by a fixed time. The seed
route (`POST /__e2e/fingerprints`) is gone: nothing needs records the stack's own sign-ins can't make.

A backup opens the passkey wallet (`tests/passkey-backup-signin.spec.ts`, D1045; Chromium, never retried): the mocked
chain is given a wallet made with a passkey and a Google account as its active backup
(`POST /__e2e/links/passkey-wallet {scopeId, passkeySub, member}`; the chain there makes no passkey sign-in). On a
page naming SDK 0.8.0 the Google sign-in shows the member's notice, then opens the wallet: one session on the
passkey's path, none on Google's own, the addresses the test works out from the test MPC for that path, both NEAR
providers read for the backup and the passkey; then its key export. A page naming 0.7.0 is refused and nothing opens.

A backup meets its wallet's waiting removal (`tests/passkey-backup-keep.spec.ts`, D1048; Chromium, never retried): the
wallet's removal is put on the mocked chain (`POST /__e2e/links/passkey-removal {scopeId, passkeySub, by, inMs,
waitMs?, staleFallback?}`; `by: null` takes it away, and with nothing but the wallet named it reads the state), which
then carries `retirement` in `get_identity` and `get_account`. The stop's route, `POST /v1/link/retire/cancel`, is
the stack's stand-in (`retireCancel` in `src/server/api.ts`: the Worker's own is off below contract layout v7, which
this chain is); it checks the token's identity, its nonce for the root, member, epoch and salt, the epoch and that a
removal waits. A Google backup: the notice, Continue, Keep (one `cancel_retire_root`, "Removal stopped"), too late,
nothing to stop, the providers disagreeing after the stop (`staleFallback`), the API refusing or lying (the route
answered by the test), and a second provider that can't confirm the account (Continue only; with no removal in the
sign-in's own view, "We couldn't check the removal"); with the removal in force, the member's notice "A passkey was
removed". An email backup: the
notice and Continue (its code for a stop needs the email issuer's v7 switch, which the stack doesn't have). With
`HANA_SHOTS_DIR=<dir>` it saves every screen as `passkey-6-5b-…` at 1280 and 390 wide.

`tests/instant-signin-steps.ts` holds the steps the instant sign-in specs share (the controls, the held POST /v1/login,
`writeAndConfirm`: the first sign-in writes the records, a second confirms them). `POST /__e2e/instant-signin` is
counted (on while more `on` than `off` came; `src/server/switch-holders.ts`): the specs run in parallel, each turning
the env's switch on and off. `tests/global-setup.ts` sends `{reset: true}` at each run's start, so an `on` whose `off`
never came (a killed worker, a Ctrl-C) doesn't outlive the run on a reused stack.
`tests/instant-signin-wrong-record.spec.ts` (D982 piece 7) plants another address in a wallet's established records
with `POST /__e2e/fingerprint-forge {address, chain, onChain}` (D1, and with `onChain` the mocked chain's entry
recomputed from it; D1's guard trigger is lifted for that one write) and checks, on a profile that never held the
wallet:
- the stop: the page's `unconfirmedAddresses` with the planted address, then the card's "Sign-in stopped." and the
  page's `discard`; `wallet_check_failed`; no session left; the card shows no address (D1009);
- the record `withdrawn` and the alerts (`GET /__e2e/security-events?appId=|scopeId=`);
- the next sign-in sends the page no address for that chain and signs in normally;
- Passport Home's withdrawal, with the listing routed to name the planted address.

`tests/instant-signin-real-network.spec.ts` (step 0, D982's line of 2026-12-09; Chromium, never retried) never holds
POST /v1/login until the early check has ended, as `holdLogin` does in the specs above (that forced the one order in
which the vault before step 0 confirmed records, and hid the defect seen on sandbox-dev): (1) the lookup reaches the
API only after the sign-in answered: the records still reach `confirmed`; (2) the second provider's first fingerprint
read fails (503): it is made again (at least two reads), then `confirmed` (no timing asserted); (3) the lookup answers after 3 s, past the old
2.5 s limit, with a fixed 9 s derivation: the page's addresses still come, then `confirmed`.
Where the key must come later, /v1/login gets a fixed delay, never a hold on the check.
`tests/instant-signin-sweep.spec.ts` (the spec's "Tests for B") records every channel of every frame
(`tests/surfaces.ts`: messages, the DOM, title and window name, storage, IndexedDB, cookies, URLs, request bodies
and headers, console, the page's reads) during a sign-in held before the key, and looks for each address in every form
(`needlesFor`: full, bytes, base64, shortened, 12-character fragments). Allowed: `data.addresses` of the
`unconfirmedAddresses` event when it is exactly the expected addresses (`allowEvents`; the rest of the event is
scanned); nothing else, the card's markup included (it shows no address since D1009). An app that didn't opt in gets nothing on any surface, nor does the opted-in app's page that
doesn't ask; after a user's cancel (`discard`) the sweep runs again with no allowance but the event already had.
A canary on each recorded channel proves the recorder (`test/surfaces.test.ts` unit-tests the scan).
`HANA_SWEEP_DEBUG=1` prints every hit before the rule. The wrong-record spec scans the same way. These Node-stack
routes are the test stack's own; the Worker has none of them.

`tests/signin-no-email-wait.spec.ts` (D995, sign-in step 4; all three browsers, never retried): google-match is
delayed by a fixed time (3 s, or 10 s where the test says something happened before it answered), never held. (1) A
returning Google user (the wallet opened in a Google-only app of the scope, so no hint exists yet) signs in to an app
with email login: the window closes and `login()` resolves with google-match unanswered, the request carried `link:
false`, the timings have `standing`; then the issuer's directory has that app's row and an email sign-in of the same
address is offered the Google wallet (the hint was written). (2) A first-ever user waits for the match (`link: true`,
POST /v1/login only after its answer); their next sign-in does not; with `lateMatch: false` in the vault's GET
/v1/app (patched in the page's route, as staff's switch sends it) it waits again. (3) Case A: a first-time Google
user whose Gmail address has an email wallet is still joined to it. Which of google-match and POST /v1/login leaves
first is not fixed for a sign-in that goes ahead (the match waits for the access token's slot), so the tests read
"POST /v1/login before the match's answer", not an order of the two requests.
`tests/instant-signin-timing.spec.ts` (the spec's "each run records the time from the token to the display",
Chromium) makes a wallet's records the product's way (`writeAndConfirm`), then times three sign-ins: the partner
page's `loginProgress` `token` to its `unconfirmedAddresses` event, on the page's own clock (`window.e2e.timeline`:
names and `performance.now()` only), and the vault's `hana-early:start` to `:looked-up` (the lookup's round trip),
`:checked` and `:released` marks, and `hana-early:window-left` to `:wallet-ready` (how long the page waits with no
window, D1009), on the vault's. **Report only**: it prints the numbers, attaches `instant-signin-timing.json` and adds a `timing`
annotation, and never compares them with a limit (the local chain answers at once, so they are the vault's own cost;
sandbox-dev's are taken by hand, `docs/operations.md` "Instant sign-in: timing the early display"). It fails only if
the early display never comes. It runs only with `HANA_E2E_TIMING=1` (as the screenshot specs need `HANA_SHOTS_DIR`):
`HANA_E2E_TIMING=1 pnpm --filter @hana-id/e2e e2e tests/instant-signin-timing.spec.ts`. `pnpm verify` skips it: its
checks (the card, the early display, the sign-in stages, the wallet) are all in `instant-signin.spec.ts` too, so only the
report is lost.

`tests/quiet-signin-card.spec.ts` (quiet sign-in piece 3, D1009; Chromium, never retried) runs Journear's card (the
vault frame's button, 320 × 72 px) after the sign-in window closed. The quiet page is the stack's own SDK once the packages
are 0.7.0 (`QUIET_PAGE` in `tests/instant-signin-steps.ts`; before the release commit, a page naming 0.7.0). An older
SDK is a page that names another version in its hello (`nameSdk`: an init script that rewrites `hana:hello`'s `sdk` on its way
to the vault frame), as a page lying about its version would; the instant sign-in specs, which check the one-line
card, open every page that way (`openOldSdk`, 0.6.0). It checks: pages naming 0.6.0, 0.0.0,
0.3.1 and 0.5.3 get the one line "Loading your wallet…", then hidden; the quiet page gets nothing in a normal
sign-in (no drawing, no `launcher` event, the marks `hana-early:window-left` then `:wallet-ready`), "Almost ready…"
when it asks again, "Taking a bit longer…" not before 12 s after the window left, "Sign-in didn’t finish." with "Try
again" (the tap opens a fresh sign-in window) and, with a wrong record planted (`/__e2e/fingerprint-forge`), "Sign-in
stopped." with "Sign in again" when the page had been sent the address, and a finished sign-in with nothing shown
when it had not (the record still withdrawn, staff still told); a copy warning planted in the frame's IndexedDB
(`copy|…`, D997, an hour old) is shown at the next start until tapped, and planted `own|…` and `ask|…` entries (D992,
D996) are deleted at that start. Each card on show is checked to fit the frame. With `HANA_SHOTS_DIR=<dir>` each
state is saved as `quiet-<state>.png`. POST /v1/login is delayed by a fixed time, never held.
`tests/instant-signin-saved-copy.spec.ts` (D992, D996, D997) was deleted with the saved copy, the "ask again" entry
and the card's copy (D1009 decisions 3 and 4).

Google is never contacted. In the browser, each test's context routes `accounts.google.com/o/oauth2/v2/auth`,
`www.googleapis.com/oauth2/v3/certs` and `oauth2.googleapis.com/tokeninfo` to an OIDC stub (`src/google-stub.ts`)
that takes exactly the popup's requests. The bundles are built with the flow in force, `'token_first'` (D270, on since
the spike passed on 2026-11-04), and the stack's env has an email issuer, so every Google login of the suite runs it:
the access token request with the account chooser (`response_type=token`, `scope=openid email`, no nonce; each
chooser link carries an access token), tokeninfo from the callback (a form POST answered with Google's CORS for the
page's Origin, as the spike's leg E saw; `google.tokeninfoCors = false` answers for another origin instead, since
Playwright adds a missing `access-control-allow-origin` to a fulfilled route itself), then the silent openid-only ID
request (`login_hint`, `prompt=none`, the login's nonce; an account's `silentIdError` makes Google answer it with that
error, and D273's interactive retry, the same request without `prompt`, is answered). It also takes batch B's
openid-only login with the chooser (the export window's, and a record-only login's fallback when tokeninfo can't
answer), a proof the vault asks for (`login_hint`, answered at once), and `second_request`'s request for the email
scope (`response_type=token`, `scope=email`, `login_hint`, `prompt=none` or none; D264's "Try Google again" too: an
account's `silentAccessError` answers the silent one with that error, the email scope not granted yet, and its
`accessCancelled` the interactive one with `access_denied`, Cancel on Google's email screen).
`google.kinds` lists each request's kind in order (`token_first`, `id`, `login`, `proof`, `access`) and
`google.tokeninfoCalls` each tokeninfo call's account. It refuses an ID token with the email scope, and signs RS256
tokens with the claims Google sends for `scope=openid`; an account with `emailInIdToken` gets `email` and
`email_verified` in its ID token too (a Google that leaks the address: `tests/login.spec.ts` checks the login popup's
callback refuses it before relaying it, D273, so only `{error: 'token_has_pii', claim}` crosses the relay, the SDK gets
`token_has_pii` with the claim, no `/v1/login` call is made and nothing reaches the chain). `google.issued` lists each
token's account and claim names. `tests/token-first.spec.ts` covers the flow itself: the requests, tokeninfo, D273's
retry, tokeninfo unreadable (an app with email login ends `tokeninfo_unavailable`; a Google-only app falls back to the
chooser and records nothing), the address in the issuer's directory (google-record for a Google-only app, google-match
for one with email login, read through `GET {ISSUER}/__e2e/directory?sub=`: no CORS, refused with an `Origin`) and
that every token on the mocked chain is openid only. D994's sign-in speed cuts: `tests/signin-marks.spec.ts` (the
`hana-signin:*` marks in the window and the vault frame, fixed names only, the follow page's own mark once per sign-in, and the pk_test_ timings),
`tests/callback-side-by-side.spec.ts` (slot 1's value for a token tokeninfo couldn't check is never asked for; never
retried), `tests/signin-warm.spec.ts` (the vault frame's two warm-up requests leave while the Google page is open,
under the vault page's real policy) and `tests/static-cache.spec.ts` (the content-hashed files are kept by a browser
for one hour, the vault's one module too, named by the vault page with an integrity value; the pages and the pointer
at `/vault.js` are not; a changed vault module is refused in the three browsers; the stack's stand-in for the assets binding honours the build's
`_headers` as Cloudflare does, `test/assets-headers.test.ts`; and the pages' integrity values: a module, a stylesheet
or a chunk whose bytes the test changes for its own page is refused, the chunk in Chromium only, which the test
records for Firefox and WebKit). The Google stub can cancel D273's interactive retry (an account's `retryCancelled`):
`tests/google-cancel.spec.ts` uses it for an email sign-in after that cancel in a pk_test_ app (the timings fit the
relay's limit, D994). `tests/google-cancel.spec.ts` covers a cancel on Google's
screen (the stub's `#deny`, Google's `access_denied`; D341): back to the chooser (an app with email login, a
Google-only app) or to case B's choices, Google again signs in under a fresh OAuth state, email from the chooser
signs in, and closing the popup there (or case B's Cancel) gives `login_cancelled`. `tests/popup-close.spec.ts` covers
D347: closing the popup on the chooser, on Google's page (past the 8 s COOP window), on the email code step and on a
follow-up screen gives `login_cancelled` (`popup_closed`) within seconds, and a slow trip to Google and back signs in;
a close a couple of seconds after reaching Google's page gives the same at D398's 90 s deadline (the pages' clock
paused before the login starts and moved only by the test, so the close is 2 s after Google's page on the vault's clock
however slow the machine, D956; from the chooser's click and from a Google-only app, in all three browsers: the page
leaves for Google only once the vault acked its `google` signal, D400), and with the stub enforcing COOP (Chromium and
Firefox) the account chosen in time still signs in. `page.clock.install()` lets time run on in real time (`pauseAt`
stops it, and then only `runFor` and `fastForward` move it); `fastForward` moves every overdue timer to the target time
and runs ties in creation order, so a test that fast-forwards past two timers can't tell which a user would see first
(abandoned-login's chooser close waits in real time for that reason, D400).
`tests/login.spec.ts` checks that
another Google error (`server_error`, sent to the callback directly) still gives `google_error`. The `second_request` flow (D254), which the bundles don't
have compiled in, runs on pages of its own: `tests/second-request.spec.ts` (section "The fallback Google flow" below). `tests/webcrypto.spec.ts` (D385) checks, in
every browser, that the WebCrypto calls Hana's pages make accept keys starting with zero bytes and give Node's bytes
(AES-GCM and HKDF raw imports, Ed25519 raw public import and verify, the session key's generate, sign and export, RS256
JWK verify): WebKit's Linux ports refuse such keys in Ed25519 generateKey (D381) and in PKCS#8 private imports, which
Hana doesn't make. `tests/login.spec.ts`'s D385 case gives a browser without Ed25519 `derive_failed`
(`webcrypto_unsupported`). On the server side
(`src/server/google-backend.ts`), the stack answers Google's JWKS, `tokeninfo`, `userinfo` and revoke (which the
issuer must never call, D265) for the Workers in its process (the issuer's google-match and google-record), by wrapping
that process's `fetch` for those three Google hosts; the browser's tokeninfo route gives the same answer
(`tokeninfoAnswer`). One RSA key per stack signs every ID token: the browser stubs fetch it from
`GET {API}/__e2e/google-key` (no CORS, refused with an `Origin`), so the issuer's JWKS cache always knows the kid.
Access tokens are self-describing test values (`ya29.e2e.<b64url JSON>`: the client, sub, email, email_verified, hd)
that `tokeninfo` and `userinfo` read back; a test sets its accounts' email and `hd` on `google.accounts`. Production
bundles keep the hard-coded Google endpoints; nothing in them can select the stub.

The ports are fixed for a run (the bundles inline the origins) and chosen by `HANA_E2E_PORT_BASE` (the stack uses
base … base + 50). Unset, it is the checkout's default (`src/checkout-port.ts`, applied by `src/port-env.ts` in the
Playwright config, the stack's entry point and the build): 4410 in the main checkout, and in a linked git worktree a
base of its own from 4510 up to 48910 in steps of 100, picked by a hash of the worktree's path, so worktrees running the
suite or `pnpm verify` at the same time don't meet on one stack (two can still draw the same base, about 1 in 440:
the fingerprint check below then refuses, and `HANA_E2E_PORT_BASE` picks another). To see a checkout's base:
`node --import tsx -e "import('./src/checkout-port.ts').then((m) => console.log(m.checkoutPortBase()))"` in
`apps/e2e`. A base
whose ports include one of the Fetch standard's blocked ports (5060, 5061, 6000, 6665–6669, 10080, …) is refused, since
no browser connects there. Outside CI
Playwright reuses a stack that is already listening on them (not under `pnpm verify`, which sets `HANA_E2E_NO_REUSE=1`:
its stacks are always its own, and a taken port fails the run at the stack's start, D942). `tests/global-setup.ts` fails the run unless that stack
is this checkout's current code (`src/fingerprint.ts`: this package's path, the port base and the sources the stack
is built from), so another worktree's stack, an unrelated server, or one started before an edit, is never tested by
mistake; the error says to stop it or pick another base. Each base builds into a folder of its own,
`.build/base-<base>/` (`src/stack.ts` `BUILD_DIR`: the bundles inline the origins), so stacks on different bases in one
checkout never build over each other; the relayer key stays in `.build/` itself, shared. Playwright's output (traces of
failed tests) goes to `test-results/base-<base>/` the same way: a run empties its output folder when it starts and
each worker's artifacts folder when it ends, so two runs sharing one deleted each other's traces mid-test. `pnpm verify --full` uses this
to run one stack per browser side by side, on the base, base + 60 and base + 120 (`scripts/verify.mjs`
`browserLanes`, D942; the default tier runs Chromium alone on the base): such a run needs base … base + 170 free, and
verify checks every one of those ports before it starts. In
CI a test that fails and then passes on its retry fails the run (`failOnFlakyTests`): the Approve-guard and
origin cases are timing-dependent security checks. `pnpm verify` runs Playwright with `--retries=1` and lets such a
test pass, naming it loudly at the end of the run (D985, `docs/operations.md` "CI and git"), but never for those checks:
eight spec files are never retried as a whole (`approval`, `approval-summary`, `approval-window-ui`,
`approve-in-click`, `export`, `home-export`, `home-shell` and `mainnet-demo` set `test.describe.configure({ retries:
0 })` at the top), and single tests elsewhere sit in a `test.describe('never retried (D985)')` that sets it (the busy
refusal, the window closing before the API answers, sign-outs reaching other tabs, auto-approve stopping, a label not
served early, a message not signed twice, a double click as one request, the guarded key reveal, and the like).
`test/no-retry.test.ts` fails when a test that looks like such a check (by its title, or a body checking the Approve
guard's line, Approve or Show key disabled, the guarded key reveal, a double click or a busy refusal) is outside such a
scope. The traces of each failed attempt are copied beside verify's log of the step before the next run empties
`test-results`, and `scripts/playwright-tests.mjs` (a reporter verify adds) writes each attempt as it ends, so a run
verify stops still says what failed. Its workers per browser follow the machine's load (`HANA_E2E_WORKERS` sets them).

## The staff admin portal (D873)

`tests/admin-portal.spec.ts` runs apps/admin's REAL Worker and SPA, one LANE per origin (`src/stack.ts`
`ADMIN_LANES`): `demo` (base + 33) for a person's hand test (`docs/operations.md` "Trying the staff admin portal by hand
on the local stack", with `pnpm --filter @hana-id/e2e staff-demo <state>`), then one per browser project (base + 34 to
+ 36), so the browsers never share a relayer. Each lane is a worker thread of the stack's process
(`src/server/admin-lane.ts` hands it the HTTP requests; `src/server/admin-lane-worker.ts` is the lane), started on its
first request, with:

- `API`: apps/api's real `AdminRpc` entrypoint on the lane's own D1, with EVM gas sponsorship's real relayer object on
  chain 31337, signing with a key made when the lane starts. Its chain (`src/server/lane-evm.ts`) is the stack's
  `MockEvm` behind a pool the controls drive (hold, refuse for lack of funds, a transaction with the relayer's key it
  never sent, mined or pooled then dropped, the wallet's balance); the pinned delegate's address answers its real
  runtime code (the checked-in artifact), so the page's "Account helper program" check meets core's pin. Waiting
  transactions are sent through apps/api's own sponsorship routes, with the session proof, as the vault sends them.
  The same API has partner labels on, and a partner org whose owner proposes them (below).
- `CONSOLE`: apps/console's real `StaffRpc` on its own D1 (the audit log). `ISSUER`: the stack's email issuer's real
  `DirectoryRpc`, in the main thread (a message bridge): it checks the forwarded staff token itself (the issuer's
  `ADMIN_ACCESS_*` vars are the stand-in's).
- `USAGE_DB`: PGlite with apps/api's `migrations-usage`, behind a loopback Postgres wire-protocol listener
  (`src/server/pglite-wire.ts`) that the admin's own `pg` client connects to as role `usage_admin`, as through
  Hyperdrive. One connection at a time (PGlite is one session). Empty: the stack's API writes no usage events.
  Both lane Workers have `NEON_PLAN` (D872, testnet's free plan): System status never opens the ledger (the spec
  counts the listener's connections, `ledgerConnections` in the lane's state), and the pages that do report their
  wake-ups for the "Neon compute this month" tile.
- A clock of its own (`src/server/lane-clock.ts`, the thread's `Date`), moved only forward by a control (up to 62
  days at a time: the Neon spec moves it to the next month). Access tokens expire 24 hours after the lane's clock.

Each binding is called as a service binding: arguments and answers are structured clones. Not in the stack: the
partner console and files Workers, the watchdog, the contract's governance views, R2, SendGrid and the admin's crons;
the pages say so where they read them.

**Access.** The stand-in (`src/server/access.ts`, in front of the Worker as Cloudflare Access is) decides nothing: it
puts the `CF_Authorization` cookie into `Cf-Access-Jwt-Assertion` (any such header the client sent is dropped) and the
Worker's own `src/access.ts` verifies it against the team certs at `https://e2e-access.invalid/cdn-cgi/access/certs`,
answered inside the stack's threads only, then the staff list. One RS256 team key per stack start, never written
anywhere; the email issuer's staff routes use the same stand-in. `GET /__e2e/access/sign-in?as=staff|outsider[&to=/path]`
signs a token for `staff@e2e.invalid` (the one staff member) or `outsider@e2e.invalid` (on no list) at the real time
and sets the cookie; `/__e2e/access/sign-out` clears it. `test/admin-lane.test.ts` checks the stand-in's tokens against
the admin's own check, and that no admin source names `__e2e`, the stand-in or a sign-in bypass.

**Controls** (`/__e2e/lane/*` on a lane's origin, no CORS, refused with an `Origin`, served by the stand-in and never by
the Worker): `GET state` (the relayer's slots, pause and staff log, the chain's counts, the clock), `POST scenario
{name}` (`ready`, `working`, `low-money`, `waiting`, `past-deadline`, `out-of-money`, `money-arrives` (the wallet
refilled, nothing run yet), `refill` (refilled, the lane's clock past the pause's first 60 s, two runs: it restarts
by itself, D890, unless it can't), `out-of-money-again` (after a restart by itself, the next check-in finds the wallet
empty: that pause waits for a person), `key-used-elsewhere`, `foreign-transactions`, `gap`: each runs the relayer's own
alarm until the relayer itself is in that state; the lane's EVM settings have a second endpoint, `rpcFallback`, on the
same chain, which the restart asks), `POST run {times?}` (time passes for the relayer: its alarm, then the API cron's
relay check, which writes the security events), `POST clock {advanceMs?, freeze?, keepStatusCache?}` (the status
page's 30 s reading kept with `keepStatusCache`; `freeze: true` stops the lane's clock first so a test steps it to the
millisecond, `false` lets it run on from real time plus the offset, never backwards), `POST labels {action, …}`
(partner labels, below), and `POST acquire` / `release {lease}`: each test holds its lane (`tests/admin-fixtures.ts`),
so two runs on one stack or `--repeat-each` never share a relayer at once. In the suite's lanes the relayer's alarm runs
only by a control; in the hand-test lane also by itself: 250 ms after a change from outside the alarm (a send, a staff
tool), then as deployed (the relayer's own 15 s, or its backoff up to 5 minutes), never in a loop (D882; while paused
with a transaction no node took, that is every 15 s; while paused for money, D890, every 15 s for 10 minutes, then
every 60 s).

**Partner labels in the approval window (D896, `tests/partner-labels-window.spec.ts`).** The main stack's API also has
`PARTNER_LABELS = "on"`; an app has labels only when a test writes one in force straight to D1 (`POST /__e2e/labels
{appId, text}` → `{labelId, changeId}`, not the guarded path; `POST /__e2e/labels/remove {labelId}` removes it at once; `GET /__e2e/app-reads?pk=` lists when the vault's
`GET /v1/app` reads of an app arrived, so a test waits for the vault's labels read to be older than its 10 s window).
The spec walks one app's Stellar payments through a matching label, a warning beside one, the amber mismatch, the red
line for a payment and a path payment to an unlisted account, the till's muxed (M…) form and a request the label
doesn't describe (the same window after the label's removal and a fresh read), with the divider checks at 390 and
1280 px, light and dark, in every browser; `HANA_SHOTS_DIR` (Chromium) saves each screen.

**Partner labels (D894, `src/server/lane-labels.ts`).** The lanes' API env turns partner labels on
(`PARTNER_LABELS = "on"`, with `APP_CHANGE_DELAY_MS` 24 h as the admin env's, and `REFUSED_ORIGINS` the stack's API,
vault and auth origins, as gen-wrangler sets a real env’s); the main stack’s API has them on too (above). A lane has a partner org
of its own (`org_e2elabels…`, scope `stafflabelsN`, app "Stamp Rally" on the stamps origin, security contact
`security@stamp-rally.e2e.invalid`) whose owner proposes through apps/api's REAL `ConsoleRpc.proposeLabels`, with a
console step-up the API verifies itself: an RS256 token for the label-change layout over exactly that change, signed by a
Google key of the lane's own (its JWKS answered in the lane's thread), for a console audience the lane's chain lists in
`get_config.console_audiences`, from a `sub` the chain lists as an `Owner::Oidc` of the scope (`src/server/chain.ts`
`consoleAudiences`, `scopeOwners`). The token's single use is apps/api's real `RateLimiter` (in memory); the console's
budget allows in the lanes (the controls call faster than a person clicks; apps/api's tests hold it). The document is a
fixed `journear-labels/1` one for `stamp-rally.testnet` (a fresh code hash per version; verb "collect", object "the
stamp", the enum's "Fare paid"; from the second version on, one more stamp, "Summit"). `POST /__e2e/lane/labels`
`{action}`: every action but `app` answers `{…, state}` (the org's versions oldest first as staff see them, its switches
and everyone's, the lane's clock):

- `reset`: a new org, scope and app; the last org's entries are removed by its owner (the same step-up,
  `labels_remove`) and the switches it or everyone had set are turned back. Every action starts from one if none exists.
- `propose {next?}`: the entry's first version, or with `next: true` a new version of it → `proposed: {changeId,
  labelId, sha256, document}`. The API's refusals (one entry per contract, one waiting version) answer 409 with its message.
- `announce {changeId?}`: what the admin Worker's notice does once every email is accepted: `AdminRpc.labelNotices`, then
  `ackLabelNotice` as its system actor with sha256 of the cancel link's token (the lane's `CANCEL_LINK_KEY`). No email is
  sent (no `EMAIL_API_KEY`): `announced: [{changeId, activeFrom, wouldEmail}]` names who would have had it.
- `cron`: the API's hourly job for labels at the lane's clock (`labelsMaintenance`, then `detectLabelDrift`) →
  `run: {activated, lapsed, drift}`.
- `app`: `GET /v1/app` through apps/api's Worker as the vault reads it (Origin the vault's, the app's key and parent
  origin) → `{status, partnerLabels}` (null when the answer has no such field).
- `state`; `block` / `allow {changeId?, note?}` (`AdminRpc.labelStaffAct` as `staff@e2e.invalid`, default the newest
  version; no audit row, which the admin Worker writes before its own call); `switch {target: all|org|entry, what:
  off|on|review_on|review_off, note?}` (`AdminRpc.labelControl`); `scenario {name}` (below); `name {name}` (the lane
  app's stored name set by SQL, as a name saved before the app-name rule, D970: no rule applied).

Time is the lane's clock (`POST clock`), never a wait. The hand-test states, each from a reset, are
`pnpm --filter @hana-id/e2e staff-demo <state>`: `labels-waiting` (proposed and announced: goes live in 24 h),
`labels-review` (review required for the org, its 24 h passed: waiting for Allow), `labels-live` (in force, recorded by
the hourly job), `labels-update` (one in force and a second version announced: the diff), `labels-off` (one in force and
every partner label switched off: the status page's switch); `staff-demo labels-later` moves the lane's clock 24 h on
and runs the hourly job, `staff-demo labels-state` prints the versions. Each prints the versions in plain words and what
to open: `/labels/<changeId>` (and the feed, `/labels`), or for `labels-off` `/status`, with the sign-in URL.
`test/admin-lane.test.ts` starts a lane thread of its own and checks the controls: proposed, announced, not served a
millisecond before `active_from` and served at it (the text's sha256 the delivered one), recorded by the cron, gone after
Block; the API's refusals; a second version with `previousEffectiveSince`; review and Allow; the kill switch and a reset.

The lane's Google key is made when the lane's thread starts (`crypto.subtle.generateKey`, in memory only, never written
or printed), and from then on that thread answers Google's endpoints itself: apps/api's JWKS cache there (the step-up's
check, and the governance read System status shows) never holds, or fetches, Google's real keys.

`tests/partner-labels.spec.ts`, in each browser's lane (its lease held, as `tests/admin-portal.spec.ts`): a change
proposed and announced by the controls is in the staff feed (`/labels`, "Goes live … (in 24 h)", what users would see:
"Stamp Rally says: collect the stamp “Arrival”") → its page → Block with a note (its confirmation) → "Blocked by staff"
with the note on the page, never served by `GET /v1/app` even after its time, and under "Decided" in the feed; and, with
the lane's clock frozen, a change not served a millisecond before its `active_from`, served at it (sha256 of the text
the delivered one) and "Live" on its page. The browser's `Date` is fixed at the lane's time (`page.clock.setFixedTime`),
as the pages' "in 24 h" and "Live" are worked out against the reader's clock; the staff member signs in again after
the lane's clock moves a day (the stand-in's token ends 24 h after the lane's clock). With `HANA_SHOTS_DIR=<dir>`
(Chromium) its last test saves the Tech Lead's screenshots there, light theme, the whole page at 1366 and 390 px wide (the
viewport made as tall as the page, so the sticky sidebar stays put; each also fails if the page is wider than the
screen): `01-feed`, `01-change-block` (the confirmation open), `02-blocked` (and `02-blocked-answer-1366`, the answer
at the top), `03-review-allow` and `03-review-feed` (required review, waiting for Allow), `04-status` and
`04-status-tile` (System status with every partner label switched off), each `-1366.png` and `-390.png`:

```sh
HANA_SHOTS_DIR=<dir> corepack pnpm --filter @hana-id/e2e e2e tests/partner-labels.spec.ts --project=chromium
```

**The partner console in the lanes (D899, `src/server/lane-console.ts`).** Each browser lane also serves apps/console's
real Worker and its SPA (built by `src/build.ts` into `.build/base-<base>/console/`) on an origin of its own
(`http://127.0.0.1:<base+37 | +38 | +39>`, chromium, firefox, webkit) and its auth origin (`<base+42 | +43 | +44>`),
over the lane's own API and console D1. Two stand-ins sit at its edge, as the Access stand-in does for the admin
portal: `GET /__e2e/console/sign-in?to=/path` makes the lane labels org's owner (the scope's on-chain owner on the lane's
chain) a console owner and gives it a session made by the console's own `createSession`; and the fresh sign-in's Google
step is answered at once by the edge (the console's real `/start` and `/callback`, and its own code exchange, answered
in the lane thread's fetch with an ID token from the lane's Google key for exactly that flow's nonce, after its PKCE
verifier checks out). Browsers keep `Secure` cookies only from https (WebKit not even on loopback), so the edge renames
the console's `__Host-…; Secure` cookies to `e2e-host-…` without `Secure` on the way out and back on the way in.
`tests/partner-labels-console.spec.ts`, in each browser's lane (its lease held): the Request labels tab's form filled
(an account, the phrase, the memo, the sentence's order by its buttons, the suggested fee), the window's own preview
(the partner's box; the amber and red lines), a claim word refused beside its field, Review → the confirmation's diff →
Confirm with Google → proposed, the change waiting with its time once the lane announces it, Cancel; and a change
staff blocked, listed with its note. With `HANA_SHOTS_DIR=<dir>` (Chromium) its last test saves the Tech Lead's
screenshots, at 1280 and 390 px, light and dark: `01-editor-match`, `01-editor-mismatch`, `01-editor-not-listed`,
`02-editor-problem`, `03-review`, `04-list`, `05-list-blocked`, `06-editor-near`.

Partner labels' app changes and the Block's audit rows stay in the lane, and the stack runs no admin cron to mail them:
Feed and notices' Feeds panel may show them behind, which `tests/admin-portal.spec.ts` allows.

**What the spec covers**, in every browser: sign-in and the refusals (no token, a forged one, a client's own header,
someone not on the list); every page in the sidebar opens; System status's tile **Gas sponsorship (local test network)**
in each state, and its link to the page `/gas-sponsorship/31337` (staff's name for the feature since D879; users still
read "free network fees"; `staff-demo` prints that address); a waiting transaction
and Cancel only past its time limit; out of money, the money arriving ("Restarting by itself"), refilled and restarted
by itself (no Resume), out again at once, refilled, Resume needed and done; the tile's own Check again past the 30 s
reading; someone else using the relayer's key three ways
(Close, Set the next slot number, Fill a gap, each confirmed, and Resume only with the engineer's word, refused by the
page and by the Worker without it); a stale page and a second tab; the audit log's rows with who, when and the note;
the sponsorship's events with their playbooks on Feed and notices and Security & monitoring; the ledger's pages; the
"Neon compute this month" tile (nothing yet, a whole month, counting began late) with no ledger connection from System
status; the
staff unlock and unsuppress (the issuer's routes, no admin page) in the audit log. Every page is watched: a console
error, an uncaught error, a CSP violation or a cookie set by the Worker fails it, except WebKit's own `<select>` CSP
report (D873 item 8) and, in Firefox, the line it logs when it cancels a font download itself because the partner
console page was left for the next one while the font was arriving (`downloadable font: download failed`, with
`status=2152398850`, `NS_BINDING_ABORTED`, for the console lane's own IBM Plex files only: any other status still
fails; `tests/admin-fixtures.ts`). With `HANA_SHOTS_DIR=<dir>` (Chromium) it saves the Tech Lead's screens (desktop, light).

## Live mode: `pk_live_` apps

Most of the suite's apps are `pk_test_` apps on the loopback partner origins above. Paths only a `pk_live_` app reaches,
such as the raw-signing approval popup (test apps never sign raw, `docs/decisions.md` D39), run in live mode:
`newLiveApp()` creates a live app and `openPartner(page, app, { live: true })` opens the partner test app for it
(`tests/approval.spec.ts` "raw signing" and the chain-only digest case).

Every env, the e2e ones included, allows loopback partner origins only for `pk_test_` keys (`apps/api/src/origins.ts`,
the vault's `parentAllowed`), so a live app needs a non-loopback partner origin. That page must be https (an http page
on a non-loopback host isn't a secure context, and the SDK and the vault need one), and an https page can't use the
`http://127.0.0.1` Hana origins (WebKit blocks them as mixed content, Chromium as local network access). So live mode
is a second env, `local-e2e-live` (`LIVE_ENV` in `src/stack.ts`), whose every origin is https on a reserved `.test` name:

| Origin | Routed to |
|---|---|
| `https://partner.e2e-live.test` | the partner server (the same page, with `?env=local-e2e-live`) |
| `https://vault.e2e-hana.test`, `https://auth.e2e-hana-auth.test`, `https://api.e2e-hana.test` | apps/api's vault host, auth host and Worker for `LIVE_ENV`, on the same D1 and mocked chain |
| `https://rpc.e2e-near.test`, `https://rpc.e2e-evm.test` | the mocked NEAR and EVM RPCs |

Nothing resolves those names: each test's browser context routes them (`tests/fixtures.ts`, `LIVE_UPSTREAMS`) to the
stack's servers, which see each request at its https URL (`servedAt` in `src/server/http.ts`, as a TLS-terminating
front would). The vault and auth bundles are built for `LIVE_ENV` by the same per-env build scripts, the Google stub
accepts each env's callback, and live apps get their own scope (`e2elive`: a test app on a live app's scope is
refused, D51). No origin rule is relaxed and no production env or manifest changes: a live app goes through the rules
production applies. Mainnet chains are still not browser-tested.

**Idle connections** (2026-12-22). The stack's servers (`serve` in `src/server/http.ts`) never close an idle
connection themselves (`keepAliveTimeout = 0`); the client closes it. Node's default closes one after 5 s idle, and
a Worker's `fetch` reuses an idle connection, so when the process was busy past those 5 s (a test's setup holding the
event loop) the next request could go out on a connection the server closed the moment it ran again: the fetch
failed with ECONNRESET and apps/api answered 502 `near_unavailable` (CI run 50935261778, `test/stack.test.ts` "serves
live mode from a second Worker…").

One thing routing changes: Playwright answers the CORS preflight of a routed request itself (allowing it), so in live
mode the API's preflight answer isn't what the browser checks; the actual response's CORS headers, which are the
API's, still are. The test-app pages reach the API unrouted, so the preflight rule stays browser-tested there.

## Passkeys switched on: `local-e2e-passkey` (piece 6-2, D1035)

The e2e env has a `passkey` block (piece 6-3), but its auth origin is `127.0.0.1`, which WebAuthn refuses as a
domain: its window draws the passkey screens, and no device sheet opens there. A fourth env, `local-e2e-passkey`
(`PASSKEY_ENV` in `src/stack.ts`), is the e2e env at `localhost`: only its auth pages
are built (`pages/local-e2e-passkey/auth`) and served on a port of their own (`PORTS.passkeyAuth`, base + 23) at
`http://localhost` (WebAuthn refuses an IP address as its domain; the passkey domain is `localhost`, exactly the auth
origin's host), with `PASSKEYS=on` for `/login`'s CSP. Its vault, API and chain are the e2e env's.

`tests/passkey-window.spec.ts` (Chromium only: its authenticator is CDP's virtual one, CTAP2, internal, discoverable,
user-verified) plays the vault: a page on the vault's origin (routed by the spec) opens `/login?from=vault` and
answers its hello with a passkey sign-in's auth-params; the login relay (`/v1/login-relay`) is answered in the spec's
browser-context route; every answer the window relays is checked by the vault's own `checkPasskeyAnswer` over an
in-test chain, and the spec writes the vault's notices (`passkey_check`, `leave`). It covers sign-up then sign-in,
`excludeCredentials`, "not ready yet" with and without the saved key, the other checks, a device that can't make one,
a `SecurityError`, a browser without WebAuthn, a passkey asked for by name (`method: 'passkey'`), and "Use another
way" after a check (D1035): the Google stub (its redirect URIs include `local-e2e-passkey`'s callback) answers, and
the spec checks that Google's real callback writes the ID token, with the login's nonce, to the switch leg's slot. With `HANA_SHOTS_DIR` set it saves every screen at desktop and
narrow sizes:

    HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/passkey-window.spec.ts

The whole stack with a passkey (the vault page, the mocked `/v1/login`, the mocked contract) needs SDK 0.8.0 (6-3), the
stack's own SDK from the 0.8.0 release commit on (D1050); no spec drives it end to end yet.

## The EVM transaction preview switched on: `local-e2e-preview` (D976 phase 2)

The preview is off in every env but sandbox-dev (D1076), and the e2e env keeps it off, so every other spec sees today's approval window. A
third env, `local-e2e-preview` (`PREVIEW_ENV` in `src/stack.ts`), is the e2e env with `evmPreview` set: only its auth
pages are built (`pages/local-e2e-preview/auth`) and served on a port of their own (`PORTS.previewAuth`, base + 22),
with `EVM_PREVIEW_ORIGINS` for `/approve`'s CSP; its vault, API and chain are the e2e env's. Its two providers per
chain (Base Sepolia and Sepolia) are https names under the reserved `.test` domain, two registrable domains:

| Origin | Answered by |
|---|---|
| `https://base.e2e-preview.test`, `https://base.e2e-preview-two.test` | the spec's browser-context route, Base Sepolia |
| `https://sepolia.e2e-preview.test`, `https://sepolia.e2e-preview-two.test` | the same, Sepolia |

`tests/approval-preview.spec.ts` opens `/approve` from a page on the vault's origin (its 404 page), posts each request
as the vault would, and answers the providers with recorded answers: core's scripted node
(`packages/core/test/evm-preview/fake-node.ts`), which answers each request from the request's own values, as a
provider does (a fixed file can't: each run asks with fresh random values). No request leaves the machine. It checks
the switch off (the e2e env: no slot, no provider call, the CSP as before), the CSP with it on, each state of the slot,
the Approve guard restarting when the card lands, the 8 s limit and Approve's re-check after 10 s (real waits: about
40 s in all, Chromium only for the switched-on part). With `HANA_SHOTS_DIR=<dir>` it saves every state at the
popup's size: `HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium
tests/approval-preview.spec.ts`.

## "Reject" first on red windows switched on: `local-e2e-reject-first` (D1049)

The switch (`approvalWindow.rejectMainOnRed`) is off in every env (until piece 6; D1070 kept it off), and the e2e env keeps it off, so every other spec
sees today's buttons. A fifth env, `local-e2e-reject-first` (`REJECT_FIRST_ENV` in `src/stack.ts`), is the e2e env with
only that switch on: only its auth pages are built (`pages/local-e2e-reject-first/auth`) and served on a port of their
own (`PORTS.rejectFirstAuth`, base + 24) as if at the e2e auth origin. A spec that wants them calls
`routeRejectFirst(context)` (`src/browser-routes.ts`), which sends that origin's requests there in its own browser
context; the partner page, the SDK, the vault and the API are the e2e env's, so the whole flow runs as usual.

`tests/approvals-reject-first.spec.ts` (never retried, D985) checks a red window ("Reject" filled, "Approve anyway"
outlined, the red reason in its description, Enter and Escape never approving, the guarded click signing), Reject's
4001, a plain window as before and a red one after it in the same window with both buttons in their places, the row at
320 px and at twice the text size, a red NEAR and Stellar window, the automatic-approvals window's "Don’t allow" and
"Allow anyway", and the switch off. With `HANA_SHOTS_DIR` set, `tests/approvals-reject-first-shots.spec.ts` saves each
changed window at 420 and 320 px:

    HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-reject-first-shots.spec.ts

## The fallback Google flow: `local-e2e-second-request` (D254)

How the sign-in window asks Google for the email scope is a code constant (`GOOGLE_EMAIL_FLOW` in
`packages/web/src/auth/google.ts`, `'token_first'` since D270), not an env field, so every other spec runs token_first.
A sixth env, `local-e2e-second-request` (`SECOND_REQUEST_ENV` in `src/stack.ts`), is the e2e env under another name:
`src/build.ts` copies `@hana-id/web`'s `src` and `scripts` into `.build/base-<n>/web-second-request/` (its
`node_modules` a link to the package's own), sets that one constant to `'second_request'` there (`withSecondRequest`
refuses a `google.ts` without the line exactly once; `test/stack.test.ts` checks that only that line changes) and runs
the copy's own `build-auth-pages.ts`, so the pages are built as a deploy builds them. The checkout's source is never
touched. Only the auth pages are built (`pages/local-e2e-second-request/auth`), served on `PORTS.secondRequestAuth`
(base + 25) as if at the e2e auth origin; a spec calls `routeSecondRequest(context)` (`src/browser-routes.ts`). The vault
stays the e2e env's: its only use of the flow is a record-only login (an app without email login), which the spec
doesn't run.

`tests/second-request.spec.ts` (apps with email login): a first Google sign-in asks for the openid ID token with the
chooser, then the email scope silently for that account (`['login', 'access']`, no tokeninfo), reaches `logged_in`
through google-match, and token_first in a fresh browser opens the same wallet for that account; Google needing the
user for the email scope (`silentAccessError`) shows Hana's explainer ("One more step with Google"), and Continue then
Google's screen signs in. The email permission declined, as the product behaves today: a new Google identity gets the
vault's "Your Google email address is needed" (D264) after "Not now", whose Cancel gives `login_cancelled`
(`email_consent_declined`) with nothing on chain; Google's screen cancelled every time (`accessCancelled`) gives three
of those screens, then the same error; "Sign in with email instead" is an email sign-in; a returning Google user with
a wallet is signed in (D995) while the window still shows the explainer, which stays open until answered, and "Not
now" then closes it with no google-match. A returning linked account (an email wallet, then Google with the same Gmail
joined to it, case A) opens that wallet on the next two Google sign-ins with no screen. And the diagnostics: a pk_test_
app's timings have `accessRead`, `matchRtt` and the callback's stages but no `firstLoad` or `firstPrep` (token_first's
first leg), the callback page's two runs each mark `callback`, `relay`, `relayed`, and the vault frame marks
`token`, `access-read`, `match`, `matched`.

## Sign-in first, email permission second switched on: `local-e2e-signin-first` (D1057)

The switch is a code constant (`SIGNIN_FIRST_FOR_RETURNING` in `packages/web/src/auth/signin-first.ts`, on as it ships
since the switch-on branch of 2026-12-18), not an env field, so every spec's pages run this order on a browser's second
Google sign-in. Each test has a fresh browser context, so its first Google sign-in is token_first; a spec that checks
`google.kinds` after a second sign-in in the same context checks this order's `['login', 'access']`. After a partner's
Google sign-in the auth origin's `localStorage` holds one entry, the marker for the shared client
(`hana.signin-first.<client id>`, a version and a time only): the Home specs that check nothing of a Home sign-in is
stored check that it is the only entry (`MARKER_ONLY`, `LOCAL_KEYS` in `tests/home-steps.ts`). Another env, `local-e2e-signin-first`
(`SIGNIN_FIRST_ENV` in `src/stack.ts`), is the e2e env under another name, built as the second_request env is: `src/build.ts`
copies `@hana-id/web`'s `src` and `scripts` into `.build/base-<n>/web-signin-first/` (its `node_modules` a link to the
package's own), sets that one constant to `true` there (`withSigninFirst` needs the switch's line exactly once, off or
already on, so the go-live's one-line change keeps the env building; `test/stack.test.ts` checks that only that line
changes) and runs the copy's own `build-auth-pages.ts`, so the pages
are built as a deploy builds them. The checkout's source is never touched. Only the auth pages are built
(`pages/local-e2e-signin-first/auth`), served on `PORTS.signinFirstAuth` (base + 26) as if at the e2e auth origin; a
spec calls `routeSigninFirst(context)` (`src/browser-routes.ts`). The vault is the e2e env's. It is kept with the switch
on in the source, so `tests/signin-first.spec.ts` keeps it on if the switch is ever turned off again.

`tests/signin-first.spec.ts`: a new browser signs in with token_first (`['token_first', 'id']`) and is marked (the
auth origin's `localStorage`, a version and a time, no `sub` or address); its next sign-in is `['login', 'access']`
(the openid ID token with the chooser, then the email scope silently for that account, no tokeninfo), the same wallet,
google-match with slot 1's token. A returning user whose email permission Google won't give silently is signed in with
no screen and the window closes by itself, the marker is cleared, and the next sign-in is token_first again. On a
marked browser another account with no wallet and no grant gets the vault's "Your Google email address is needed"
(D264; "Try Google again" signs in, Cancel gives `login_cancelled` with `email_consent_declined`). A token with the
email in it is refused before anything is relayed (`token_has_pii`, no email request) and the marker is cleared. A
lasting Google error on the silent email request (`server_error`) fails an identity with no wallet once
(`email_match_unavailable`) and puts the browser on today's order for a day (a one-day "not before"); its next try
is token_first and signs in. A cancel on the chooser goes
back to Hana's choices and Google again is token_first. An app without email login takes the same order and records
the address with google-record. A pk_test_ app's timings for a swapped sign-in have the callback's stages and no
`firstLoad` or `firstPrep`.

## The shorter automatic-approvals window switched on: `local-e2e-simpler-consent` (D1058)

The switch (`approvalWindow.simplerConsent`) is on in sandbox-dev's manifest only (D1070); the e2e env keeps it off, so every other spec
sees today's window (`tests/consent.spec.ts` included). Two more envs, built and served as the reject-first one is:
`local-e2e-simpler-consent` (`SIMPLER_CONSENT_ENV`, only that switch on; `PORTS.simplerConsentAuth`, base + 28) and
`local-e2e-simpler-consent-reject-first` (`SIMPLER_CONSENT_REJECT_FIRST_ENV`, both switches on;
`PORTS.simplerConsentRejectFirstAuth`, base + 29). A spec calls `routeSimplerConsent(context, { rejectFirst? })`
(`src/browser-routes.ts`). The policies are packages/web's `test/auth/consent-fold-fixtures.ts`, shared with the unit
tests.

`tests/consent-fold.spec.ts` (never retried, D985) checks the fold closed at first and the reading order (red lines,
amber line, end time, amounts, "No limit", the note, the toggle, the buttons); the fold's rows and explorer links once
opened (as `consent.spec.ts` checks them with the switch off); that the toggle doesn't move (within 2 px of scroll
rounding) when pressed and no button is under the pointer after an open or a close, at the page's bottom and with the
fold long, at 420 and 320 px (measured once the window's opening rise has ended, `animationsDone`); the guard through an open and a close in the first second and clicks in place on the
toggle; the keyboard path (Tab, Enter, Tab, the dwell, Enter; skipped in WebKit, which tabs only to fields by
default); "Allow anyway" with both switches on; no sideways scroll at 320 px. With `HANA_SHOTS_DIR` set,
`tests/consent-fold-shots.spec.ts` saves every design fixture at 420 and 320 px, closed and open, with "Reject" first
off and on, and the switch off:

    HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/consent-fold-shots.spec.ts

## Reviewed program calls switched on and test-signed: `local-e2e-reviewed-programs` (D1078, D1080)

The switch (`approvalWindow.reviewedPrograms`) is off in every env, and every real entry of core's reviewed list is
unsigned, so no build shows a card. Another env, `local-e2e-reviewed-programs` (`REVIEWED_PROGRAMS_ENV` in
`src/stack.ts`), is the reject-first env with `reviewedPrograms` on; its auth pages are built from a copy of
`@hana-id/web` (`web-reviewed-programs/`, like the second-request copy) in which only `src/auth/reviewed-list.ts`
differs: its two lines `WINDOW_LIST_LINES` become `WINDOW_LIST_SIGNED`, a re-export of the test-only fixture
`src/reviewed-calls-fixture.ts` (core's entries, each with a test-only record of itself, no open question, and a notes
table holding the record's fixed test hash; `withSignedReviewedCalls` fails the build unless the lines are there
exactly once). Served on a port of their
own (`PORTS.reviewedProgramsAuth`, base + 45, also in `scripts/verify.mjs`'s port list) as if at the e2e auth origin; a
spec calls `routeReviewedPrograms(context)`.

`tests/approval-reviewed-programs.spec.ts` (Chromium) posts the Sodax SDK's own requests to the window as the vault
would: with the user's own addresses, the four cards and the sample partner's own swap and bridge (titles, "On
Stellar"/"On Base", "Your account", no red), and a partner fee and another network red as today; without them (as the
vault sends those), a receiver that isn't the user's (today's red), a hub wallet that isn't (W8) and a chain Journear
can't read (W7). With `HANA_SHOTS_DIR` set it saves each window at 420 and 320 px, details folded and open.

## The line for queued requests switched on: `local-e2e-queue-line` (D1056)

The switch (`approvalWindow.queueLine`) is on in sandbox-dev's manifest only (D1070); the e2e env keeps it off. Another env,
`local-e2e-queue-line` (`QUEUE_LINE_ENV` in `src/stack.ts`), is the reject-first env with `queueLine` on too, so the
line is tested beside the red form: only its auth pages are built (`pages/local-e2e-queue-line/auth`) and served on a
port of their own (`PORTS.queueLineAuth`, base + 27, also in `scripts/verify.mjs`'s port list) as if at the e2e auth
origin. A spec that wants them calls `routeQueueLine(context)` (`src/browser-routes.ts`), as `routeRejectFirst`.

`tests/approvals-queue-line.spec.ts` (never retried, D985) sends three requests in one go (a coin send, a no-limit
permission, a coin send) and checks "2 more after this." on the first window, "New request. 1 more after this." on the
red second one (whose approving button's box and header don't move when the guard lets go), "New request." on the
third, the partner's result, `4001` and result in that order, and the screens between ("Loading the request…", never
"Go back to"); then two requests one after the other (no line on the first, "2 of 2" and "New request." on the
second), and the switch off. With `HANA_SHOTS_DIR` set, `tests/approvals-queue-line-shots.spec.ts` saves those windows
and the screens between at 420 and 320 px:

    HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-queue-line-shots.spec.ts

## Browser differences the suite accounts for

- Playwright's browsers never block popups. Where the spec needs the blocked-popup path (Safari after an `await`: the
  wagmi and SWK connect paths in WebKit), the partner page's `window.open` returns null (`?blockPopups=1`; only for
  the approval popup with `?blockPopups=approve`, D99).
- `page.evaluate` runs with an emulated user gesture in all three browsers, so a signing call it starts would open
  the approval popup in "the click". `e2e.run` (an action outside any click) therefore makes
  `navigator.userActivation.isActive` read false until the next `e2e.arm`, so those tests see the launcher path;
  `clickAction` actions run inside a real click on `#act`.
- Playwright launches Chromium with storage partitioning off (microsoft/playwright#32230); Firefox runs with its
  shipped default (`network.cookie.cookieBehavior = 5`). The partitioning case asserts an empty store (IndexedDB) on
  site B in Firefox and WebKit, and in Chromium that the vault leaves the other site's record unused.
- Playwright's WebKit doesn't apply COOP to a route-fulfilled response, so the "IdP enforces COOP" case checks the
  browsing-context switch in Chromium and Firefox only.
