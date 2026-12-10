### D959. A sign-in window opens only in the user's click, even where the site allows popups; the sample's add-on ends Sodax's Stellar connection on any sign-out (two tabs, then a reload, stayed "Connected" and opened a sign-in window by itself)
- Date 2026-12-03 · Status: **built** (hana-id branch `fix/two-tab-sign-out`, from `next` @ `ce6473e6`, merged with
  `next` @ `91c9d61c`, PR 190, not merged, not deployed; sample repository branch `fix/two-tab-sign-out`, from `main` @
  `771c806`, not merged) · Restores the behaviour D949 set out to deliver; the SDK half follows the approval window's
  existing rule (D99) · Built: `packages/web/src/client/login.ts` (`openLoginPopup` checks `hasUserActivation`, from
  `approval-window.ts`), `client.ts` (`requestEmailSharing`, the same check), `auth/login-page.ts` (the no-opener
  page's wording), SDK 0.5.2 (the four packages); tests in `packages/web/test/client/login.test.ts`,
  `email-sharing.test.ts`, `stellar-wallets-kit.test.ts`, `test/auth/login-page.test.ts`, `apps/e2e/tests/login.spec.ts`;
  docs `architecture.md` ("Login, one transaction" step 1, email sharing step 4), `integration.md` (0.5.2's release
  notes, "A sign-in outside a click", the requirements table, the SWK module, email sharing),
  `sodax-sdk-integration.md` ("Disconnect, chain by chain"). Sample: `examples/sodax-wallet-kit/src/journear/index.tsx`,
  `test/two-tabs.test.tsx`, `test/fake-hana.ts`, `test/journear-cycle.test.tsx`, its README; 0.5.2 vendored
- **The problem** (the Tech Lead, 2026-12-03, Chrome on macOS, popups allowed for the hosted Sodax wallet-kit demo,
  sample `main` @ `771c806` with SDK 0.5.1, sandbox-dev on `develop` @ `0488016a`): signed in in tab 1, opened tab 2
  (signed in too), pressed Disconnect in tab 2. Tab 1 stayed "Connected". Tab 2 showed disconnected until a reload, then
  "Connected" again, with a Journear Passport sign-in window open by itself on `coop_blocks_popup`, and the vault's
  "Sign in with Journear Passport" button on the page. With one tab, Disconnect then reload stayed signed out.
- **Causes** (read in source and reproduced in tests):
  1. *Sample add-on: Sodax's Stellar side never hears of a sign-out it didn't start.* The widget's Disconnect in tab 2
     signs the site out in every tab (D949: the vault's local-first logout and its broadcast; the e2e test of a
     disconnect in one tab ending the other already covered the SDK side). Tab 1's EVM side hears it (`accountsChanged
     []`, wagmi disconnects), but the Stellar Wallets Kit gives a wallet no way to say so, so tab 1's kit keeps its
     Stellar connection: the widget's pill stays "Connected" (it counts chains). Known for an EVM-only Disconnect
     (`sodax-sdk-integration.md`, the sample README's "one case still shows something out of date").
  2. *Sodax's kit: every tab rewrites the shared stored state.* Its store (`xwagmi-store`, zustand `persist` over
     `localStorage`, `@sodax/wallet-sdk-react` 2.3.0 `dist/chunk-JGK5EFKA.mjs`) writes its whole state on every change
     and never reads another tab's writes, so tab 1's next change (its own EVM disconnect, a list refresh) wrote the
     Stellar connection back after tab 2 had removed it.
  3. *The Stellar change's reconnect asks for the address on load.* After tab 2's reload, `addStellarWalletModules`
     (the patch) calls `reconnectStellar`, which calls our module's `getAddress()` outside any click; signed out, that
     is `hana.login()`. The SDK opened the window whenever `window.open` succeeded, and Chrome with popups allowed
     lets it, so a sign-in started with no click. The widget shows "Connected" from the stored connection meanwhile.
  - Not cause: wagmi. Its reconnect only asks `eth_accounts` (`connect({ isReconnecting: true })`, `@wagmi/core`
    2.20.3) and honours its own "disconnected" mark, so the EVM side never starts a sign-in on load.
- **`coop_blocks_popup` and the button together, not reproduced.** The page sends no COOP header. The error page shows
  when the window's `opener` is null at load (`auth/login-page.ts`); a window the page opened has its opener in
  Chromium, Firefox and WebKit even when it is opened with no click or the opener reloads at once (checked with
  Playwright, 2026-12-03). The button means the SDK's `window.open` returned null (`hana_login {popupBlocked: true}`).
  The likely reading: Chrome blocked that window, and the window on screen was the blocked one opened again from
  Chrome's own "pop-up blocked" control (or by allowing popups there), which doesn't give it its opener. Either way
  the SDK now never calls `window.open` there, so neither can happen. The page's other routes, from the code:
  `coop_blocks_popup` is also what the SDK reports when the user closes the window before it connects (`LoginAttempt`
  polls `popup.closed`, `client/login.ts`), and the page shows when the opener is gone before `/login` starts: the
  partner tab was closed or reloaded, or, for a `from=vault` window (opened by the vault frame, `vault.ts`), the vault
  frame was removed by a reload, `destroy()` or the switch turned off.
- **Decision (SDK, every partner).** `openLoginPopup` (`hana.login()`, `hana.linkAccount()`, and through them
  `eth_requestAccounts`, `hana.stellar.getAddress()` and the SWK module's `getAddress()`) and `requestEmailSharing()`
  open their window only when the browser says the page has user activation (`navigator.userActivation.isActive`), the
  rule the approval window already follows (D99); without it `requestEmailSharing()` sends `popupBlocked`, and the
  vault's launcher opens the sheet, its existing path for a blocked window. Without it the SDK calls no `window.open` and sends `hana_login {popupBlocked: true}`: the
  vault's existing "Sign in with Journear Passport" button, one more click. A browser without the API decides itself
  as before. Signed in, `getAddress()` and `eth_requestAccounts` still answer silently. User-visible change: only on a
  site with popups allowed that calls a sign-in outside a click, which now gets the button instead of a window;
  partners are already told to call it from a click. Rejected: refusing (`popup_blocked`) instead of the button, which
  would change what partners and kits get back and break the documented fallback.
- **Decided by the Tech Lead, 2026-12-03** (answers to the coordinator's three questions):
  1. A Disconnect ends both chains together (EVM and Stellar), whichever chain it was pressed on: kept, as built.
  2. The page a sign-in window shows when it has no `opener` reads "This window lost its link to the app" / "Close
     this window and start again from the app." (it blamed the site's settings, which is rarely the cause: see the
     routes above). The code `coop_blocks_popup` and its developer message, which keep the COOP hint, are unchanged.
  3. The SDK fix ships as **0.5.2** (four packages, release notes in `integration.md`), vendored into the sample.
- **Decision (sample add-on, what Sodax would ship).** The add-on listens to `hana.on('accountsChanged')` and, when
  the addresses no longer include the Stellar address the kit holds (`null`: signed out here, in another tab, at the
  session's end, or the vault connection lost; another address: another account signed in, which arrives with no
  `null` between), ends the kit's Stellar connection to Journear Passport; not while the wallet is being turned off
  (`destroy()` says `null` first, so a start that fails marks itself stopped before it turns the wallet off, or the
  handler would list the dead wallet again); on load, once `ready`, if `hana.addresses` is null it forgets a remembered one before
  `addStellarWalletModules` can reconnect it. It uses only the Stellar change's calls: `removeStellarWalletModules`
  forgets the connection, `addStellarWalletModules` puts the wallet straight back in the list (the second list
  refresh supersedes the first, so the list never shows it gone; tested). Not the kit's Disconnect, which would call
  our `logout()` again. Sodax's store isn't public, so it isn't touched directly. The general fix for other Stellar
  wallets (and the rewrite of shared state by stale tabs) stays Sodax's, as `sodax-sdk-integration.md` says; the
  sample README carries a plain note for Sodax (the whole entry rewritten on every change, never read back, every
  wallet affected, MetaMask included; rehydrate on `storage` events).
  - *No "Connected" for a moment on a signed-out load.* Whether the user is signed in is known only once the SDK has
    loaded, and the kit's hooks only see a store change once their own effects have run, so an effect at mount still
    left one frame of "Connected" (measured in the test). The add-on keeps its own note in the site's storage
    (`journear-passport.signed-out`, written when the wallet says signed out, removed at a sign-in) and, when its module
    loads and finds it, forgets a remembered Stellar connection to the wallet with `removeStellarWalletModules` before
    anything renders. Signed in: no note, silent reconnect as before. Known limit (sample README): a session that ended
    while no page of the site was open writes no note, so that load shows "Connected" until the SDK has loaded. The
    add-on's kit calls now log a rejection instead of leaving it unhandled.
- **Tests, each failing before its fix.** Sample `test/two-tabs.test.tsx` (two tabs, each its own module copy of the
  kit, wagmi's config, the add-on and the stand-in, over one `localStorage`; the stand-in's sign-out reaches the other
  tab as the vault's broadcast does): Disconnect in one tab ends the other's connections on every chain, the wallet
  stays listed and nothing signs in; a reload after the other tab wrote its state stays signed out with nothing
  connected or stored and no sign-in started; a stored Stellar connection on a signed-out load is forgotten without a
  sign-in (signed in, it reconnects silently, unchanged). Three of the four failed against `main`. After review, each
  failing first: after a sign-out the site heard of, the load never shows "Connected" between two tasks (sampled
  every millisecond from before the first render); a start that fails with the kit holding a Stellar connection leaves
  no module in the kit (the stand-in's `destroy()` now says `null` first, as the SDK's does); a sign-in with another
  account in another tab ends the old Stellar connection. `journear-cycle`'s
  EVM-only Disconnect case now expects Stellar to end too, with one sign-out. SDK unit tests: `login()`, `hana.stellar
  .getAddress()`, `eth_requestAccounts` and the SWK module's `getAddress()` with no user activation open no window and
  send `popupBlocked`; with activation, and without the API, the window opens as before; signed in, `getAddress()` is
  silent; `linkAccount()` and `requestEmailSharing()` with no activation open no window and send `popupBlocked`; the
  no-opener page shows the new wording. e2e (`login.spec.ts`, Chromium, Firefox, WebKit, popups allowed): SWK 1.9's
  `getAddress()` run outside a
  click opens no window from the page, the launcher shows, its click signs in; it failed in all three browsers without
  the fix (a window opened, no launcher).
- **To see it on the hosted demo.** The add-on fix alone ends the reported behaviour there: it needs the sample branch
  merged and the demo rebuilt and redeployed. The SDK fix reaches pages through SDK 0.5.2, vendored into the sample on
  the same branch (`vendor/`, `SHA256SUMS`, both `package.json` files, both lockfiles). The new wording of the
  no-opener page is served by the auth origin, so it needs a hana-id deploy of `next` once merged.
- Address impact: **none.** No contract, key, path or derivation change.

