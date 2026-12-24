# Journear Passport inside Sodax's SDK: what works today and the plan

Sodax is a cross-chain swap SDK: `@sodax/sdk`, its wallet kit `@sodax/wallet-sdk-react` and `@sodax/dapp-kit`. The
aim (D909): our SDK inside Sodax's SDK, switched on from Sodax's partner portal, so that a Sodax partner turns on
sign-in with Google or email with a switch. This page says what works today, what is missing, who would build what,
the risks and the questions to settle with Sodax. Decisions: D909, D913 and D923 in `decisions.md`. The build spec
for the portal connection (the platform API) and per-app User IDs: `partner-platform-spec.md`.

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

**Status in one line:** the Tech Lead decided that every Sodax partner site shares one wallet (one app per partner, all
in Sodax's organisation on one scope). Test and live apps never share a scope (D51), so that is one test scope now and
a separate live scope, with different addresses, later. Nothing for the portal switch is built. Who vouches for each
partner's web address: built on the recommendation (Sodax vouches; every address is announced as usual and
comes into force when one of Sodax's owners confirms it, or after 24 h, D914), to be adjusted after the Tech Lead has
talked to Sodax (D913); the spec is `partner-platform-spec.md`.

## Summary

| | Today |
|---|---|
| Our wallet in Sodax's EVM wallet list | **Works with no Sodax-specific code**: create the client and "Journear Passport" appears (EIP-6963) |
| Disconnect in Sodax's kit | **An EVM disconnect signs the user out of our wallet for that site, for every chain** (wagmi's disconnect sends `wallet_revokePermissions`, which our provider answers with a logout, D949; Sodax's `useXDisconnect` 2.3.0 calls wagmi's `disconnect`); the next connect opens our sign-in window with Google's account chooser. Before D949 it only forgot the connection, and the next connect came back at once with the same account. **A Stellar-only disconnect does not sign out**: Sodax's Stellar connector's `disconnect()` is empty (read in source), so it never reaches our module. Details below the table |
| Our wallet in Sodax's Stellar wallet list | **Needs a change in Sodax's kit**: its Stellar Wallets Kit can't take an extra module. The change is written and tested locally, **not sent** (section 2, D923) |
| Signing through Sodax's own wallet providers | **Works** on EVM and (with the change above) on Stellar; a test app is refused on mainnets, as designed; with the change, Sodax keeps our Stellar error code |
| Inside Sodax's swap widget (an iframe on the partner's page) | **Works only if every page around the widget is a registered web address of the app**; decided: one app per partner listing the widget's address and the partner's pages (D926); the approval window names the widget's address, not the partner's page (section 12) |
| Sodax's built-in Hana Wallet entries | Sodax's "Hana" calls also catch our Stellar module (`hana-id`); hosts can now pick another id (`journear-passport`, D923; section 11) |
| One wallet across partner sites | **Works** (one scope); the sign-in and approval windows say the wallet is also used on other apps (D912) |
| A switch in Sodax's portal | **Built, on sandbox-dev since 2026-12-01, switched on for no organisation**: the platform API (`partner-platform-spec.md`), with the guide for Sodax's backend team, `platform-guide.md` (section 3) |
| A per-partner-app usage report for Sodax's backend | **Built, deployed nowhere yet** (D1132 phases 1 and 2): counts per app and UTC day or month (sign-ins, wallet opens, new and active users, failures), read with the platform key, `GET /v1/platform/usage` (`platform-guide.md` "The usage report"); never billed on; approvals and pilot signatures are phases 3 and 4, not built |
| Our SDK on npm | **Yes**: 0.10.2 (2026-12-23) |
| Real swaps for Sodax partners | Only through the staff-only mainnet demo (Base, Arbitrum, Sonic and Stellar, $9.99 a transaction); real launch needs live keys |
| Sodax's chains | EVM chains (all 14 named in our windows, D910) and Stellar covered; Solana and Sui built in the add-on on devnet and testnet, and on mainnet for Journear's staff mainnet demo only (the vault refuses every other app), plain and token sends, Sodax's own actions refused (section 6); Bitcoin, Injective, ICON and Stacks planned (below); NEAR: not planned for the swap |

**Disconnect, chain by chain (D949; read in source of `@sodax/wallet-sdk-react` 2.3.0 as the sample patches it, not
run against Sodax's kit).** `useXDisconnect({ xChainType })` disconnects one chain type at a time.

- EVM: `EvmActions.disconnect` calls wagmi's `disconnect(config, { connector })` for each connection (10 s deadline
  each, `dist/index.mjs`); wagmi sends `wallet_revokePermissions`, and our provider signs the user out: the one session,
  so Stellar and NEAR end too.
- Stellar: the default action calls `StellarWalletsKitXConnector.disconnect()`, which is empty
  (`dist/chunk-4L24R6KS.mjs`), then forgets the Stellar connection. It never calls the kit's or our module's
  `disconnect()`, so it doesn't sign out. (SWK 1.9.x's own `kit.disconnect()` would only forget the address too.)
- After an EVM-only disconnect, Sodax's store keeps the Stellar connection and its address (`xwagmi-store`): nothing
  in the kit watches our session (SWK 1.9.x modules send no events, and the Stellar connector listens to none), so the
  Stellar side still shows connected. A Stellar signature then fails with `4100` "Not logged in" (the vault's
  `sign()`), with no sign-in window. After a reload, Sodax's `reconnectStellar` calls `getAddress()` on our module,
  which, signed out, starts a sign-in outside any click. Until D959 a browser that allowed popups for the site
  (Chrome, once the user allows them) opened our sign-in window by itself; others blocked it and our "Sign in with
  Journear Passport" button appeared. Since D959 the SDK opens no window outside a click: the button, everywhere.
- The same happens with **two tabs** (found by the Tech Lead on the hosted demo, 2026-12-03, D959): Disconnect in one
  tab signs the site out in every tab, but the other tab's kit keeps its Stellar connection, and Sodax's store is one
  `localStorage` entry that each tab rewrites whole on every change of its state, so the other tab writes the Stellar
  connection back; the next reload of either tab then reconnects it as above.
- The sample's widget disconnects every chain at once (`src/widget/WalletPicker.tsx`), so there the Stellar
  connection is forgotten in the same click, and the EVM half signs the user out.
- The sample's add-on (the Journear entry Sodax would ship, `src/journear/index.tsx`, branch `fix/two-tab-sign-out` of
  the sample repository, D959) now ends the kit's Stellar connection to our wallet whenever our client says the user
  signed out (`hana.on('accountsChanged')` with `null`: this tab, another tab, the session's end) or another account
  signed in, and on a page load where the user is signed out (`hana.addresses` null once `ready`) forgets a remembered
  one before the kit reconnects it, both through the Stellar change's own `removeStellarWalletModules` /
  `addStellarWalletModules`. After a sign-out it heard of, it keeps a note in the site's storage and forgets the
  remembered connection as its module loads, so the page never shows "Connected" first. The general problem (other
  Stellar wallets, and every tab rewriting the kit's whole stored state, MetaMask's connection included) stays one to
  raise with Sodax; the sample README has a plain note for them (rehydrate on `storage` events).
- Disconnect ending both chains together (EVM and Stellar) was decided by the Tech Lead on 2026-12-03 (D959).

## 1. What we checked, and how

**2026-11-25 (D923).** The same kind of page against the published **2.3.0** packages (`@sodax/wallet-sdk-react`,
`wallet-sdk-core`, `sdk`, `types`; installed with `--ignore-scripts`), once as published and once with the Stellar
change of section 2 applied to their build output, and our SDK from the branch's sources, on the local stack (port base
4810) with the pretend Google, in Chromium; and a stand-in for Sodax's swap widget (section 12) in Chromium, Firefox
and WebKit. Only icon requests of Sodax's built-in Stellar wallets tried to leave the computer, and they were
blocked. Sodax's own install, build, tests and scripts were not run. Results (all tested):

| Check (2.3.0) | As published | With the change |
|---|---|---|
| Our module in `config.STELLAR.modules` | Not listed (the field doesn't exist; the list stays Albedo, xBull, HOT Wallet) | Listed as "Journear Passport" with the Journear mark |
| Our module added 2 s after mount | Not listed (pushed into the kit's private list, as in the 2.2.0 test) | Listed (`addStellarWalletModules`) |
| Connect through Sodax's `useXConnect` | (only with the private-list push) | The same address as our own client, for a module given in the config and one added late |
| Reload with that connection saved | — | Restored once the module is added again (late), the same address |
| Sign a Stellar public-network payment through Sodax's provider, test key | "Failed to sign transaction", `SIGN_TX_ERROR`, nothing else | The same message and code, plus `cause: { code: 4100, message: "Test apps (pk_test_ keys) can sign only for test networks: …" }` |
| `removeStellarWalletModules` | — | Our wallet leaves the Stellar list; the Stellar connection is cleared |

The 2.2.0 test of 2026-11-24 follows.

A one-off page in a scratch folder (not in this repository): React 19, `@sodax/wallet-sdk-react` 2.2.0 (with its
`SodaxWalletProvider`, `useXConnectors`, `useXConnect`, `useWalletProvider`), `@sodax/sdk` 2.2.0 and our SDK from
this branch's sources. It ran against the local stack (`apps/e2e`, port base 4930) with the pretend Google, driven by
Playwright in Chromium. Every request to a host outside the computer was answered locally or blocked: none was made,
nothing was broadcast, no real account or funds were used. Base's RPC was a local stand-in that keeps a broadcast
instead of sending it (none arrived). Below, "tested" means seen on that page; "read" means read in Sodax's 2.2.0
published code; "inferred" means neither.

| Check | Result |
|---|---|
| Sodax's kit alone | EVM list empty; Stellar list Albedo, xBull, HOT Wallet (the ones that need no extension) |
| `createHana({ evm, stellar })` and nothing else | EVM list gains "Journear Passport" with its icon; Stellar list unchanged |
| The same, created 2 s after Sodax's kit mounted (as a switch read from a server would) | EVM: still appears. Our client announces itself when created and on every EIP-6963 request; wagmi keeps listening for announcements |
| A Stellar connector passed in Sodax's `config.STELLAR.connectors` | Replaced by Sodax's own discovery: never shown |
| Our Stellar module pushed into Sodax's kit's private module list before discovery | Appears as "Journear Passport"; connect works and gives the same address as our client |
| The same push 2 s later | Never appears (tested). Read: Sodax looks for Stellar wallets at 0, 100 and 500 ms after mounting, then stops |
| Connect EVM through Sodax's own connect | Our sign-in window opens; after the pretend Google, Sodax has the address and its own `EvmWalletProvider` |
| Send on Base (8453) through Sodax's `EvmWalletProvider`, test key | Refused before any window: `4100`, "Test apps can sign only for test networks" |
| Sign a Stellar public-network payment through Sodax's `StellarWalletProvider`, test key | Refused, but Sodax reports only "Failed to sign transaction" and drops our code (tested in the two cases tried: this refusal and a Reject, next row) |
| A test app with the mainnet demo on, Base, Arbitrum and Stellar through Sodax's providers | The approval shows what goes in, what comes out, the network and the fee; over $9.99 is an error before any window; Reject reaches Sodax as `4001` (EVM) or "Failed to sign transaction" (Stellar) |
| Two apps on one scope, two web addresses, the same Google account | The same EVM and Stellar addresses on both |

Not checked: Firefox and Safari (Safari blocks a window opened after Sodax's own waits, so the sign-in goes through our
"Sign in with Journear Passport" button in the page, as `apps/e2e/tests/interfaces.spec.ts` shows for wagmi); a real
Google account; Sodax's swap itself on a real network; `@sodax/dapp-kit`'s hooks (read: `@sodax/dapp-kit` 2.2.0
depends on `@sodax/sdk` and `viem` only, not on the wallet kit, so it takes wallet providers from the page).

## 2. What Sodax's SDK would do to embed us

**Packages.** `@hana-id/web` (with `@hana-id/core`, its dependency). Through Sodax's own wallet kit Sodax does not need
`@hana-id/sodax`: its `EvmWalletProvider` drives our EIP-1193 provider and its `StellarWalletProvider` drives our Stellar
Wallets Kit module. `@hana-id/sodax` stays for apps that use `@sodax/sdk` without Sodax's kit (it checks the sender
before any window and keeps our error codes).

**The key at run time.** The switch in Sodax's portal maps a Sodax partner to its Journear app's publishable key
(`pk_test_…` now, `pk_live_…` after launch). The key is public, so Sodax's SDK can read it from Sodax's partner
configuration at run time and call `createHana({ publishableKey, environment, evm, stellar })`. What protects it is the
app's list of allowed web addresses on our side.

**Loading only when the switch is on.** Possible: `@hana-id/web` has no side effects on import, so
`await import('@hana-id/web')` when the switch is on keeps it out of every other partner's page. Creating the client
inserts our hidden frame at once (one page load and one `GET /v1/app`), so create it only when the switch is on.

**Registering us, per chain family.**

| Family | What Sodax's SDK does | Sodax code change? |
|---|---|---|
| EVM | Nothing beyond creating our client: wagmi's EIP-6963 discovery lists us, also when created late | No |
| Stellar | Take extra Stellar Wallets Kit modules and look for wallets again when one is added later; add `new HanaIdModule(hana, { productId: JOURNEAR_PASSPORT_MODULE_ID })` (section 11). Read in source (2.3.0 and `7c1ff2e`): `packages/wallet-sdk-react/src/xchains/stellar/StellarXService.ts` builds its kit once, in a singleton, with `allowAllModules()` and no module option (lines 52-58); `src/chainRegistry.ts`'s STELLAR `discoverConnectors` (lines 287-336 at `7c1ff2e`) runs once per mount at 0, 100 and 500 ms and replaces the connector list, so a `STELLAR.connectors` entry never shows. The change (written, tested on the 2.3.0 build output, not sent): `config.STELLAR.modules`; `addStellarWalletModules` / `removeStellarWalletModules` from `@sodax/wallet-sdk-react/xchains/stellar`, which change the kit's module list and run discovery again; discovery runs ordered so an older one never overwrites a newer list | Yes, small (tested) |
| Stellar errors | Keep the wallet's own error. Read in source: `packages/wallet-sdk-core/src/wallet-providers/stellar/StellarWalletProvider.ts` replaces a non-`Error` rejection (Stellar Wallets Kit modules reject with `{code, message, ext}`) by "Failed to sign transaction" (lines 164-169) or "Failed to get wallet address" (lines 129-134). The change: the same message and code, and the wallet's error as `cause` | Yes, small (tested) |
| Others | Not offered until we cover the chain (section 6) | Later |

**Size.** `createHana`, the Stellar module and the Sodax adapters together are about 114 kB minified, 36 kB gzipped
(measured with esbuild from this branch). Our test page with Sodax's wallet kit was 11.3 MB minified, so ours is about
1 percent of it; loaded on demand it costs nothing when the switch is off. Measured 2026-11-25 on the worked example
(below; esbuild, minified, code splitting on): with the switch off the widget's page code carries 1.3 kB of the add-on
and none of our SDK; with it on, our SDK comes as 3 chunks of 106 kB minified, 35 kB gzipped, against 8.45 MB (2.25 MB
gzipped) of the stand-in widget's own page code.

**The Stellar change, on our fork** (2026-11-25, D926). The Tech Lead chose a public fork over sending it now ("public
fork is fine. use Hana-Technology org."): `https://github.com/Hana-Technology/sodax-sdks`, a fork of
`gosodax/sodax-sdks`, branch `feat/stellar-wallet-modules` = Sodax's `main` @ `7c1ff2e1` plus the two commits of the
review folder's `stellar-modules.patch` (`ef43cca2` fix(wallet-sdk-core), `10b651f8` feat(wallet-sdk-react); the same
tree as the patch, checked), authored under the Tech Lead's git identity. A local clone is in
`~/Documents/sodax-sdks-fork`, with `origin` the fork and `upstream` Sodax's, pushing to `upstream` disabled. Nothing
was opened on Sodax's repository: a spec issue and a pull request wait for the Tech Lead ("we can make a PR later if
needed"); Sodax's own tests have not been run on the branch. GitHub Actions are switched off on the fork (the Tech
Lead's "switch them off", D928; none had run); the two commits carry the Tech Lead's personal commit email, which
they said is fine. The patch file in the review folder is now mirrored
there; the branch is the copy to keep current.

**Keeping the branch current** (in the clone; pushing to the fork is a Journear person's step, not an agent's):
`git fetch upstream`, then `git rebase upstream/main` on `feat/stellar-wallet-modules` (two small commits; a conflict
is most likely in `src/types/config.ts` or `src/chainRegistry.ts`, where Sodax adds chains), then
`git push --force-with-lease origin feat/stellar-wallet-modules`. Before a pull request, their checks on the branch:
`pnpm i`, `pnpm checkTs`, `pnpm lint`, the two packages' `pnpm test`, `pnpm check:circular-deps`, `pnpm check:knip`
(their `CONTRIBUTING.md`), and their process: a spec issue first (the review folder's `spec-issue-draft.md`), a
maintainer's plan and `plan-approved`, then the pull request (`pr-description-draft.md`). The fork's `main` can follow
theirs with `gh repo sync Hana-Technology/sodax-sdks --branch main`.

**A worked example** (2026-11-25, D923; now in the sample-partner repository, decided D926: `examples/sodax-wallet-kit/`
on that repository's branch `sodax-bundle-example`, pushed to `Hana-Technology/hana-id-sodax-sample` (private) on
2026-11-26 with the Tech Lead's "yes" (D928), with the seven earlier commits of `feat/sdk-0-5-0` it builds on, not merged
into its `main`; the first version stays in the review folder's
`sodax-bundle/example/`): an add-on shaped like Sodax's optional Privy email login (a sub-path,
`@sodax/wallet-sdk-react/journear`, the only entry that imports our SDK, an optional peer): a `<JournearPassport
setting={…} />` component inside `SodaxWalletProvider` that, when the partner's setting `{ socialLogin, publishableKey }`
arrives (after the provider mounted, as Sodax's widget fetches its partner config) and is on, imports our SDK, creates
the client with the partner's key, adds our Stellar module (the change above) and lets EIP-6963 list us on EVM; when the
setting turns off it removes the module, takes our connector out of wagmi (EIP-6963 has no removal event; done through
wagmi's internal connector store in the example, by Sodax's own EVM provider in the real thing), disconnects and calls
`hana.destroy()`. From the SDK on `next` with D936, that wagmi step (and the example's EIP-6963 store reset) is no longer
needed: the page keeps one announcement, whose provider follows the newest live client, so wagmi lists us once
through one working connector; the example keeps them until it takes that build. Tested in Chromium, Firefox and WebKit: the wallet appears in both lists after the config arrives,
connects, signs, and leaves both lists with its hidden frame gone when switched off. Decided (the Tech Lead,
2026-11-25, D926): switching a partner off doesn't sign its users out (as closing the tab); suspending the partner's
app on our side ends its sign-ins (`partner-platform-spec.md` A10). In the sample-partner repository the example has
its own `package.json` (Sodax's kit needs React 19; the sample is React 18), takes our SDK from the sample's vendored
tarballs (repacked from `next` @ `287ec88e` for the `productId` option), applies the Stellar change to the published
2.3.0 packages with `patch-package`, and uses the `journear-passport` id; measured there with Vite: our SDK 96 kB
minified, 31 kB gzipped, loaded only when on. Tested: bundling Sodax's kit with esbuild
for the browser needed stand-ins for Node's `crypto` and `stream`; inferred: a partner already using Sodax's kit has
its bundler set up for that.

**npm.** `@hana-id/core`, `web`, `react` and `sodax` 0.10.2 are on npm (published 2026-12-23 from the tag
`sdk-v0.10.2`, with provenance, D1221). It is the first version there: 0.10.0 and 0.10.1 are tagged but their publishes failed (D1237, D1238). Sodax installs them by name; there is no tarball and no GitHub pre-release
(D1225). `@hana-id/core` stays BUSL-1.1 (D747). The Tech Lead holds the `hana-id` npm organisation (D1204;
`operations.md`, "Publishing to npm"). npm publishing runs only from `sdk-v*` tags (D1219).

## 3. The portal switch: what our side lacks

**Since 2026-11-25 (on sandbox-dev since 2026-12-01, not switched on for any organisation):** the platform API below is built
(`partner-platform-spec.md`, its status line), and `platform-guide.md` is the guide for Sodax's backend team (keys,
signing, every endpoint, the wait and the owner's confirmation, limits, the toggle recipe). The rest of this section
is the first design note, kept as it was written; where they differ, the guide and `api.md` are current.

**Today** no other company's backend can create an app, set its web addresses, read its key or switch it off:

- Apps are created only by Journear staff (`AdminRpc.createApp` from the admin portal, or `admin <env> app:create`).
- A partner changes its apps in our partner portal as a person: a Google sign-in, and for adding a web address a fresh
  Google sign-in by an on-chain owner of the scope (the console's step-up), checked by the API.
- Adding a web address waits after it is announced by email to the security contacts and to Journear: at least 24
  hours on a production network. On sandbox-dev one an owner adds works as soon as that email is accepted (built, not
  deployed; until then, and for any other addition, 60 s). The "nobody has signed in yet" exception ends as soon as any
  origin of the scope has been in force (or a user has a session in it), and for a staff-created app it applies only
  when that create made the scope. So on a shared scope every later partner's addresses wait the full delay.

**The smallest safe design** (not built; the full build spec, with its threat model, endpoints and build plan, is
`partner-platform-spec.md`, D913; to be adjusted after the Tech Lead has talked to Sodax):

1. **Who calls.** Sodax's backend gets a service credential bound to Sodax's organisation and scope: a signing key
   whose public half Journear staff register, each request signed with a time and a single-use number (no shared
   secret to leak from a log). Two credentials at most, so one can be rotated.
2. **What it may do.** Create a test app in Sodax's scope (name, first web addresses); propose web address additions;
   remove web addresses; read the app and its publishable key; suspend and resume (the partner's own bit); revoke
   and create keys. Nothing on chain, no owners, no auto-approve policy, no raw signing, never the mainnet demo.
3. **Limits.** A few apps per day per credential, at most 20 web addresses per app (as today), live apps only once
   live keys exist and only with Journear staff's approval.
4. **The delays stay, unless an owner confirms.** Every web address it adds is a proposal like a staff one:
   announced to Sodax's security contacts and to Journear, cancellable from the email. It is in force at once when one
   of Sodax's owners confirms it in our partner portal (signed in, on a page that shows the app and the address), and
   otherwise 24 hours later, in every env except local test envs (the Tech Lead, 2026-11-25, D914;
   `partner-platform-spec.md` A15). Removing and suspending are immediate.
5. **Audit.** Every call is recorded as the service actor in the existing change and audit records, with the
   request id, and shown in the portal's Audit page and the staff portal.
6. **Off switch.** Journear staff can revoke the credential at once; the partner switch off in Sodax's portal maps to
   suspending the app (logins stop at once; open pages notice within 30 s).

**What it reuses:** `AdminRpc`'s `createApp`, `addOrigins`, `removeOrigins`, `getApp`, `createKey`, `rotateKey`,
`revokeKey`, `setSuspended`; the guarded-change records and their announcements and cancel links; the rate limiter;
the audit log; the console's step-up checks as the model for checking a signed request. **What is new:** a service
actor kind, a table of registered keys, one small route that checks the signature and maps each call to the methods
above, staff screens to register and revoke a key, docs and tests. **Size:** medium, about one batch-C step (a few
weeks with its review), plus the origin decision.

## 4. One wallet across partner sites

**What users see today (D912).** The sign-in window says "Signing in to {App} at {web address}" and the approval
window "From {App}" with the web address; when other apps share the wallet, each adds right under that "This wallet is
also used on 2 other apps." with "See which": the other apps' names (at most 5, then "and N more apps") and "Any of
them can ask you to approve payments from this wallet, so check who is asking each time." Counted: the scope's other
apps that aren't suspended or deleted, have had a sign-in and have a web address in force. When Journear can't tell
(no answer yet, none kept), the windows say "This wallet may also be used on other apps.". The names come from Journear's own data, on the
vault's read of the app only; the partner page never gets them. A Google-only app's sign-in window goes straight to
Google, and any partner can send its sign-in straight to Google (`method: 'google'`), so there the line shows only for
a moment; the approval window is the screen relied on. Passport Home
still lists the apps that use a wallet. The line must be live before the partner platform is switched on for any organisation
(`partner-platform-spec.md` N6, D913).

**What must stay off for apps on a shared scope** (each is per app today, but every one reaches the same funds):

- auto-approve policies: the consent screen now names the other apps (D912), but a consent given while the scope
  had N apps isn't asked again when another joins, so a policy can outlast what the user was told (auto-approved Sodax
  swaps stay deferred, D708). Refused in code (D915) once Journear staff mark the scope as shared (one way; test scopes
  only for now) and for every app the platform creates: until the scope is marked it is still a rule kept by hand, so
  mark Sodax's test scope when its first app is created (`admin app:create … --shared-wallet`, `docs/operations.md`);
- raw signing (already refused for test apps);
- the mainnet demo, except under staff's per-app rule (section 5);
- gas sponsorship for EVM actions (not live), until each partner's sponsored calls are reviewed.

**Gaps before real money:**

1. ~~A line in the sign-in and approval windows when the wallet is shared.~~ Built (D912): "This wallet is also used
   on 2 other apps." with the names behind "See which"; its words, placement, counting rule and cap are to confirm.
2. The identity token's User ID is the same for a user across every app of a scope, so every Sodax partner's backend
   can match the same person across sites. Decided (D913): each app on a shared scope gets its own User ID, with
   linking for Sodax and Journear staff (`partner-platform-spec.md` Part B). The wallet addresses stay the same on
   every site, so partners who compare addresses can still match users. **The per-app User IDs are built (D919, piece
   P6, on sandbox-dev since 2026-12-01):** an app created after staff mark the scope gets its own User ID and Support ID; Sodax's own
   apps made before the mark keep theirs. **The linking is built too (D925, piece P7, on sandbox-dev since 2026-12-01):** Sodax's owners
   see one person across its partners' apps in our partner portal (a person's "This person on your apps", and a
   search by any app's User ID or Support ID; owners only, each look-up recorded and limited, never from Sodax's
   backend), and Journear staff find a person by either kind of code. Sodax may not give one partner another
   partner's ID for the same person; the portal says so beside the IDs. Mark the scope for real partners only once
   P6 and P7 are deployed.
3. Partner portal members belong to the whole organisation: a Sodax partner given portal access would see every
   other Sodax partner's apps and users. Per-app access doesn't exist.
4. Security contacts are per organisation: a web address added for one partner's app is announced to Sodax's
   contacts, not to that partner.
5. One partner's compromised site can ask the user to approve moves from the shared wallet; the user's only guard is
   reading the app's name and web address in the approval window, now with the line that the wallet is also used on
   other apps (D912). Who vouches for each address (parked) decides how
   much that is worth.
6. Signing out on one site doesn't sign out the others (each site has its own session). Passport Home lists the
   devices signed in to the wallet and signs each out.
7. Partner labels (your own words for requests in the approval window) belong to the scope: on a shared scope they
   are set by the scope's on-chain owners, Sodax's, not by each partner, and each version attaches to at most 8 apps.

## 5. Mainnet swaps on test infrastructure

**What gates the mainnet demo today** (D428, D429, D436):

- a staff switch per app (`admin <env> app:settings <app> --mainnet-demo on`, or the staff portal), refused unless the
  environment is a development environment on testnet (`local…` or `sandbox…`; sandbox-dev is one) and the app is a
  test app (the database refuses it for a live scope);
- the API serves it only in such an environment, and our vault honours it only when its own build is one;
- Base (8453), Arbitrum (42161, the same as Base) and Stellar's public network only; a swap or the USDC bridge from
  them may pay out on Solana or Sui (SOL, SUI and Circle's USDC), to the user's own address there, which needs that
  chain switched on in the environment and SDK 0.9.0 or later (stage A1, D1137; nothing is signed on Solana or Sui);
  at most $9.99 per transaction, fee included, valued from live
  prices kept within a band that ends at the reviewed table (D436); anything it can't value is refused; no daily limit; never auto-approved; every signature reported to staff;
- partners never see or set it.

**Many partner apps on one shared scope:** nothing in the code stops staff switching it on for every app of the scope,
one by one. With one wallet across sites that means a user's real funds, held at addresses from the test MPC network,
can be moved from any of those sites, one approved transaction at a time, with no daily limit; the balance warning
above $10 never blocks. The addresses also change at the address freeze (the production MPC network), so users would
have to move funds out themselves. Sodax partners swap on many chains; the demo covers two.

**For Sodax's portal switch to include it**, D428 would have to change: it rejected letting partners set it. Decided
(D913): it stays a staff switch per partner app, for a short pilot list, and out of Sodax's switch and the service
API; real swaps for Sodax partners wait for live keys.

## 6. Chains

Sodax 2.4.0's chains (`@sodax/types`), against what we sign for. Sonic is Sodax's hub: users sign only on the chain
they swap from. The Tech Lead's direction (D909): cover as many of Sodax's chains as we can in the long run; the ones
we lack are planned, with no dates. NEAR is not planned for the Sodax swap (the Tech Lead, 2026-11-12).

**Covered:** every EVM chain through one secp256k1 key and our EIP-1193 provider: Sonic, Ethereum, Arbitrum, Base,
BNB Chain, Optimism, Polygon, Avalanche, HyperEVM (999), LightLink (1890), Redbelly (151), Kaia (8217), Hedera (295)
and Robinhood Chain (4663); and Stellar. Our approval window names all fourteen with their own coin, as real
networks (D910): "HyperEVM (mainnet)" and HYPE, "LightLink" and ETH, "Redbelly Network" and RBNT, "Kaia" and KAIA,
"Hedera" and HBAR, "Robinhood Chain" and ETH, each checked against the chain's own docs and the public chain
registries. Naming a chain is display only: test apps still refuse all of them, the mainnet demo stays Base,
Arbitrum and Stellar, and an unknown token or call on a named chain is still unknown. A transaction counts HBAR in 18 decimals
(Hedera's relay takes weibars), which is how the window shows it, its folded details and the auto-approve consent
screen writing the raw number as weibars (D922); Sodax's own token list gives HBAR 8 (tinybars, as programs see it). Hedera's own account and fee rules through its relay: not checked.

**Sonic testnet (14601):** a test app signs there ("Sonic (test network)", coin S, links to `testnet.sonicscan.org`),
but none of Sodax's contracts are on it: it tests signing and sending, not swaps. Sonic charges 10% of a
transaction's unused gas (seen on testnet), so a padded gas limit costs the user more; the SDK fills `gas` from
`eth_estimateGas` unpadded.

**Sonic mainnet (146) as a swap's start or end (the Sonic swaps plan; in the staff demo behind the Sonic switch).** A swap that
starts on Sonic is an `approve` to Sodax's intents contract and a `createIntent` sent straight to it, created by the
user's own Sodax wallet on Sonic, which Sodax's wallet router (`0xC67C…4733`) deploys. Journear reads such a swap with: that wallet derived offline (`packages/core/src/sodax-sonic.ts` `sodaxSonicRouterWallet`, equal to the
router's own answers), the router on the upgrade watch, and S plus four Sonic tokens with their decimals (wS 18, USDC
6, USDT 6, WETH 18; S 18). All four are on Journear's token list since the Tech Lead's check of 2026-12-22: USDC from
Circle's page; wS (with a look at its code), USDT and WETH from Sonic Labs' contract addresses page, which names no
issuer for USDT or WETH and is accepted as their source. The `createIntent` reader is built too (`packages/core/src/sodax-sonic-intent.ts`,
read against the five swaps the SDK builds in raw mode), and the staff
demo calls it behind the Sonic switch (on in sandbox-dev alone, live since 2026-12-22); a partner's app without the demo signs nothing on
Sonic mainnet.

**A swap that pays out on Sonic itself (piece B2).** The SDK builds it as any other swap from the source network,
with only the intent's destination different: `dstChain` 146, `outputToken` the Sonic token itself (the zero address
for S), `dstAddress` the user's own 20-byte address. Journear's shared reader reads it, from every source it reads,
only for a caller whose listing has the Sonic tokens as its `hub` member: the recipient must be the user's own EVM
address and the token S or one of the four, by its address on Sonic (a hub asset is refused there). Only the staff
demo's Sonic config has the member, so a partner window, and the demo without the Sonic switch, treat a payout on Sonic
as a swap to a chain they don't list.

**A USDC bridge to Sonic itself (piece D1).** The SDK (`bridge.createBridgeIntent`, Sonic's USDC as `dstToken`)
builds today's deposit on the source network with four hub calls: the first three as for any bridge (`approve` and
`deposit` on the vault, then `withdraw` of Sonic's USDC itself), and a fourth that is a plain `transfer(recipient,
delivered)` on Sonic's USDC token (not the hub asset manager's `transfer`). Journear's shared reader reads it only
for a caller whose listing's `hub` member lists Sonic's USDC: every amount exact, the recipient the user's own EVM
address. Only the staff demo's Sonic config has the member, so a partner window, and the demo
without the Sonic switch, refuse it.

**USDT bridges (the USDT bridge piece).** Sodax's USDT bridges go through its sodaUSDT vault `0xbDf1…e876` (the sodaUSDC vault's
code at another address, the same owner): `bridge.createBridgeIntent` builds the USDC bridge's calls with the vault and
the tokens changed. The vault holds at most a set amount of each member in total (`maxDeposit`; Base's USDT had about
6,864 USDT of room on 2026-12-21), not a set amount per deposit. In raw mode the SDK also builds a bridge between a
USDT token and a USDC token (it deposits into one vault and withdraws from the other); on chain that withdrawal spends
shares the wallet doesn't hold, and Journear refuses it. Journear's shared reader reads a USDT bridge (Base or
Arbitrum to Sonic, Sonic to Base or Arbitrum, Base to Arbitrum and back) only for a caller whose listing's `hub`
member lists Sonic's USDT. The partner cards' listing never has it; the staff demo signs a USDT bridge only once
Sonic's, Base's and Arbitrum's USDT rows are all cleared by the Tech Lead (all three since 2026-12-22) and only with
the Sonic switch on (sandbox-dev's manifest alone); without it every USDT bridge is refused.

**New in 2.4.0, not supported (D1134).** 2.4.0 adds six chains: Monad (EVM chain 143, Sodax relay id 48), Tron
(728126428), XRP Ledger (66), TON (607), Zcash (133) and Cardano (1815). None is named or read, and nothing new is
shown for them:

- *Signing on Monad.* The window doesn't name it ("A network Journear doesn't know (no. 143)", the coin "this
  network's coin"). A test app's transaction or typed data for chain 143 is refused, as on any chain off the test list.
  Monad is an MPC-relay chain in 2.4.0, and Sodax has the wallet authorise a hub-wallet action paid out there (a
  withdrawal, a borrow) with `personal_sign` over a 32-byte hash. Such a message follows the raw-signing rule (D1145):
  a test app's is refused before any window (4100 `hash_message_not_allowed_for_test_apps`), a live app's is refused
  unless its raw signing is on (4100 `hash_message_off`), and with it on the user sees raw signing's red window. A
  message names no network, so the rule is the same whatever chain it authorises. Our Sodax EVM adapter has no
  `signMessage`, so Sodax refuses that path before signing through the adapter; the rule covers a partner calling
  `hana.ethereum` directly. Planned next step, parked until a partner asks for Monad or another relay chain: a
  reviewed entry that reads the withdrawal Sodax hashed (it needs Sodax to pass the hashed fields to the wallet), checked
  before this refusal.
- *A swap paying out on any of the six.* The reader takes only Base's and Stellar's relay ids (30, 27): the swap is not
  read (`wrong_destination`), and the window shows the red "can't check who gets paid" line, as for an unknown relay
  id. A payout on Arbitrum (relay id 23) or on Optimism, Polygon, BNB Chain, Avalanche or Ethereum (24, 5, 4, 6, 2) is
  read by the reviewed reading and shows today's window until that network's entries are signed. The staff mainnet
  demo signs a payout on Arbitrum, as on Base (D1143), and still refuses one on the other five.
- *A USDC bridge to Monad* (`@sodax/sdk` 2.4.0's own bytes, from Base or Stellar). Not read (`unknown_call`: its
  withdrawal is to a hub asset the Base and Stellar pair doesn't have). The window shows the generic red "Journear
  can't check what this does" line, not the destination-chain line.

**Reviewed calls (D1078, piece C).** Journear's reviewed-call list covers Sodax on Base (8453), Stellar's public
network, Arbitrum (42161, its two entries added unsigned in piece F2), Optimism (10), Polygon (137), BNB Chain (56),
Avalanche (43114) and Ethereum (1) (piece F4, unsigned): a swap and the USDC bridge each way (BNB Chain a swap only:
its USDC is Binance-Peg's, not in the vault), over the seventeen hub assets of `packages/core/src/sodax-hub-assets.ts`
(ETH, USDC, EURC on Base; XLM, USDC, EURC on Stellar; each later network's coin and Circle's USDC, BNB Chain its coin
only; no USDT; the later ones read from Sonic), pinned against `@sodax/types` 2.2.0 (every address the same in 2.4.0, the version now pinned; the Tech Lead re-reads them at 2.4.0 before signing). On any other chain the
same bytes get today's window (`docs/architecture.md` "Reviewed program calls"). Every entry is unsigned and the
window's switch is off, so nothing shows yet. The shared code is general for many EVM networks (piece F's first part):
Sodax's networks are one table (`packages/core/src/sodax-networks.ts`, each with its chain id, relay id and asset
manager, checked against `@sodax/types`), the entries are one per source network and reading, and a card needs the
destination network's entry live too. Adding a network is data, not code (`docs/program-review.md` "Adding a Sodax
network"); piece F added Arbitrum, Optimism, Polygon, BNB Chain, Avalanche and Ethereum that way (D1127).

**Planned.** Every new chain needs the same pieces: a key from the user's existing secret, an address, a signer in
our vault, a provider in our SDK and Sodax's wallet interface for it, an approval window that says in plain words what
moves (and, for Sodax, a decoder that binds the swap's delivery to the user's own wallet, as Base and Stellar have),
the rule for which of its networks count as test networks, key export and Passport Home's "Move wallet".

**Keys and the address freeze.** Our keys don't come from the MPC network one by one: the NEAR MPC gives each user
one secret, and HKDF derives every chain's key from it in the browser. That one secret is enough to derive a key on
every curve below. Each new chain adds a new (name, curve) pair: no existing address moves, but that pair's name,
curve and key rule are final from the day it ships (from the address freeze if it ships before it). Bitcoin's Taproot
rule and whether Injective reuses the EVM key are part of what becomes final. Call it out when built (`CLAUDE.md`).

| Chain | Key and curve | New derivation pair | What the approval window must explain | Rough size |
|---|---|---|---|---|
| The six EVM chains above | secp256k1 (have it) | none | done: named with their coin (D910) | done |
| Solana | Ed25519 | yes, `solana`/`ed25519` | program calls and token accounts; Sodax's calls | medium |
| Sui | Ed25519 (its default) | yes, `sui`/`ed25519` | Move calls and coins | medium |
| Bitcoin | secp256k1 (and Schnorr for Taproot addresses) | yes, `bip122`/`secp256k1` | a PSBT's inputs, outputs, change and fee | large |
| Injective | secp256k1, Ethereum-style address | yes, or reuse the EVM key (same address bytes; reusing a key across chain families is a choice to make) | Cosmos messages and contract calls | medium |
| ICON | secp256k1 | yes, `icon`/`secp256k1` | transfers and contract calls (readable JSON) | small to medium |
| Stacks | secp256k1 | yes, `stacks`/`secp256k1` | Clarity calls and their post-conditions | medium |

"Medium" is about the size of adding NEAR (D720 to D729). **Proposed order**, cheapest first and then by how much we
expect Sodax's users to use each (to confirm with Sodax, who has the numbers): the six EVM names and coins (done,
D910); Solana; Sui;
Bitcoin; Injective; ICON; Stacks. Real use needs live keys: Sodax has no testnet, so on testnet only the signing can
be tried, on each chain's own test network.

**Solana and Sui in the add-on (D1130, D1133): built, on Solana devnet and Sui testnet; mainnet for the staff demo
only (M4 of the Solana and Sui mainnet plan).** `@hana-id/sodax` has
two more entry points, `@hana-id/sodax/solana` and `@hana-id/sodax/sui` (SDK releases after 0.8.0), each with a
wallet-list entry and a direct provider. Nothing goes in Sodax's kit: it fills its Solana and Sui wallet lists from
the Wallet Standard, and the entries register there with two window events (`src/wallet-standard.ts`, no library).
Solana and Sui stay off in every env until their own switch-on; where a chain is off its entries refuse with `4100`.

| | Solana (`@hana-id/sodax/solana`) | Sui (`@hana-id/sodax/sui`) |
|---|---|---|
| Wallet-list entry | `registerSodaxSolanaWallet(hana, { network: 'devnet' \| 'mainnet' })`: `standard:connect` (signs in from a click; silent connect opens nothing), `standard:disconnect`, `standard:events`, `solana:signTransaction` (legacy and v0) and `solana:signMessage`, on `solana:devnet` or `solana:mainnet` (one chain per entry, the network asked) | `registerSodaxSuiWallet(hana, { network: 'testnet' \| 'mainnet', grpcUrl })`: the same standard features, `sui:signTransaction` 2.0.0 and `sui:signPersonalMessage` 1.1.0, on `sui:testnet` or `sui:mainnet`; the account carries `hana.sui.publicKey` |
| Not offered | `solana:signAndSendTransaction`, `solana:signIn`: the wallet adapter signs, then sends through the app's own connection | `sui:signAndExecuteTransaction`: an app signs with dapp-kit's `signTransaction` and executes through its own client (dapp-kit's `signAndExecuteTransaction` needs that feature and has no fallback) |
| Direct provider (`@sodax/sdk`'s `walletProvider`) | `createSodaxSolanaProvider(hana, { network: 'devnet' \| 'mainnet', rpcUrl })`, an `ISolanaWalletProvider`: `buildV0Txn` signs (the rule runs before any RPC call or window), `signAndSendTransaction`, on mainnet `signAndSendSodaxDeposit` (a Sodax deposit built in Sodax's raw mode, with its details; below), `sendTransaction` (broadcast only), `waitForConfirmation` (2 s for 60 s), the address, balance and token-account reads; `rpcUrl` checked to be that network (`getGenesisHash`) | `createSodaxSuiProvider(hana, { network: 'testnet' \| 'mainnet', grpcUrl })`, an `ISuiWalletProvider`: `signAndExecuteTxn` (build, rule, sign, execute; resolves the digest), `viewContract` (simulate only), `getCoins`; `grpcUrl` checked to be that network (its chain identifier) |
| Libraries | none: core's own Solana codec and plain JSON-RPC | the app's own `@mysten/sui` 2.x (an optional peer, `^2.23.2`), loaded on first use; the entry imports and builds without it |
| Tested against | the real `@solana/wallet-standard-wallet-adapter-base` that Sodax's kit uses (`test/solana-wallet.dom.test.ts`) | the real `@mysten/dapp-kit-core` that Sodax's `SuiProvider` wraps (`test/sui-wallet.dom.test.ts`) |

Disconnect forgets the account in that list only; the user stays signed in (D1133 point 5). After `unregister()` (or
a provider's `dispose()`) the wallet object refuses everything (`4900`), also a request whose window was open; a
signature is never returned or sent after it, a sign-out or another user's sign-in.

**What is signed, and what is refused.** Each request runs core's own rule (the vault's: `solanaTransaction`,
`suiSendTransaction`, `classifySolanaMessage`, `classifySuiMessage`). The Sui check is the default branch of
`suiTransaction`, so the testnet add-on leaves the demo deposit reader out of its bundle. A passing request goes to `hana.solana` / `hana.sui`, where
the vault decides again; the add-on holds no key. Signed: a plain SOL or SUI send to another address, and a token send
(`hana.solana.tokenSend`, `hana.sui.tokenSend` build one) once Journear's token check is on for the env (until then
`solana_token_check_off`, `sui_token_check_off`); readable messages. Refused with `4100` and the same `data.reason`
and words as `hana.solana` / `hana.sui`, nothing new in our windows:

- every Sodax action on these chains (a swap, bridge, deposit, loan or hub message), except a Solana deposit through
  `signAndSendSodaxDeposit` (below): on Solana Sodax's two compute-budget steps plus its asset-manager or connection
  call give `solana_not_one_instruction`, before any window; a deposit (a call to Sodax's asset manager) in words that
  name the raw-mode path, "A Sodax deposit on Solana needs its details (relayData.payload), which this path can't
  carry: build it with Sodax's raw mode (raw: true) and sign it with createSodaxSolanaProvider(hana, { network:
  'mainnet', rpcUrl }).signAndSendSodaxDeposit({ tx, relayData })" (developer-facing; the same reason), since Sodax's
  kit path (`buildV0Txn`, a wallet's `signTransaction`) never hands the wallet the details; on a devnet entry or
  provider instead "Sodax deposits aren't signed on Solana devnet: Sodax isn't on devnet, and Journear signs its
  deposits only on Solana mainnet, through Sodax's raw mode";
  on Sui its Move calls (`asset_manager::transfer`, `connection::send_message_ua`) give `sui_move_call`, before the
  vault, and the window opened in the click closes at once;
- any other program or Move call, lookup tables, another fee payer, signer or sender, a sponsored Sui fee, a send to
  the user's own address, a token send in another shape (Token-2022, wrapped SOL, Sui's default `coinWithBalance`);
- another network: a Solana chain other than the entry's (`network must be 'devnet'` or `'mainnet'`) or a blockhash of
  another network (`solana_blockhash_unknown`), a Sui chain other than the entry's (`sui_other_network`) or gas of
  another network (`sui_gas_unknown`); a network that is neither (`network must be 'devnet' or 'mainnet'`,
  `network must be 'testnet' or 'mainnet'`);
- mainnet from any app outside Journear's staff mainnet demo (`mainnet_not_allowed`, from the vault, before any
  window);
- a message that isn't readable text; a request from an account or `from` that isn't the user's; more than one
  transaction in one call.

**A Sodax deposit from Solana: raw mode only (M6i of the Solana and Sui mainnet plan).** A Solana deposit carries
only the keccak256 of its details (the hub calls); Journear signs one only with the details, which it reads whole
against that hash. Sodax's kit path can't pass them, so an app builds the deposit with Sodax's SDK in raw mode and
hands the result to the provider:

```ts
const solana = createSodaxSolanaProvider(hana, { network: 'mainnet', rpcUrl });
const built = await sodax.swaps.createIntent({ params, raw: true }); // or sodax.bridge.createBridgeIntent
if (!built.ok) throw built.error;
const { signature, relayData } = await solana.signAndSendSodaxDeposit(built.value); // { tx, relayData }
// then hand `signature` and `relayData` to Sodax's relay, as Sodax's own non-raw path does; the add-on never calls it
```

Before any window: mainnet only (`-32602` on a devnet provider); `tx.from` must be the user's (`4100`);
`relayData.address` must be that user's Sodax hub wallet (relay id 1, any letter case; `-32602` "relayData.address is
not this account's Sodax hub wallet"; the vault's own check of the deposit's `to` stays the real one);
`relayData.payload` must be `0x` and whole bytes of hex, at most 8 KiB (`-32602`), and is passed lowercased as
`sodaxData` (the SDK's details carry checksummed EVM addresses; the port takes one spelling); details beside anything
but a call to Sodax's asset manager are refused (`4100` `solana_other_program`, as the vault). Then, as
`signAndSendTransaction`: the window, `hana.solana.signTransaction({ network: 'mainnet', transaction, sodaxData })`,
the signed bytes checked to be the user's over the transaction as built, the broadcast; it returns
`{ signature, relayData }` (the relay data as given). Whether the deposit is signed is the vault's alone. **Today the
vault refuses every Solana deposit** (`4100` `solana_not_one_instruction`), so the path ends there until the vault
piece (M6g) reads deposits; the add-on needs no change then. Tested against the deposits `@sodax/sdk` 2.4.0 builds in
raw mode (`packages/core/test/fixtures/sodax-solana-sdk-built.json`, built offline by
`capture-sodax-solana-sdk.mjs`; `packages/sodax/test/solana-sodax-deposit.test.ts` builds them again, byte for byte,
when the SDK is installed in the sample partner checkout or `SODAX_SDK_DIR`; skipped otherwise, failed instead with
`REQUIRE_SODAX_SDK=1`), with stand-ins for the vault's answers
today and after M6g. Sui deposits through the add-on stay refused (`sui_move_call`, the send-only rule) before the
vault.

**Network limits.** Journear signs Solana devnet and Sui testnet for every app; Sodax runs on mainnet only. Since M4
the SDK (`hana.solana`, `hana.sui`) and both entries take `network: 'mainnet'` too, and an entry registered for it lists
`solana:mainnet` or `sui:mainnet`, so a mainnet Sodax app lists the wallet; it shows the account only when
`hana.mainnetDemo` is on (D1185 point 1, advisory only), and once the demo is known off, `connect()` refuses before
the sign-in window with the chain's line below. The add-on is never the gate: it passes
mainnet on, and the vault signs it only for Journear's staff mainnet demo (a test app with the staff switch on, in a
dev testnet build with that chain's demo rule; D1170, D1177, D1179). Every other app, a live app included, gets
`4100` `mainnet_not_allowed` before any approval is shown (the popup opens in the click, then closes), with the chain's
own line, "Journear doesn’t sign on Solana mainnet yet." or "… on Sui mainnet yet." (D1185 point 2), so in a partner's
mainnet Sodax app the wallet is listed with no account and every send is refused. `hana.solana.tokenSend` and `hana.sui.tokenSend` take an optional `network` (D1184): devnet and testnet by default,
or `'mainnet'`, which checks mainnet's listed tokens (Circle's mainnet USDC) and rule; on Sui mainnet only the
gas-coin form is built (the fee from the address balance names testnet, so it is refused, `-32602`). As for
`signTransaction`, the vault alone decides who may sign it. On devnet and testnet a partner's app gets the address, balances, messages and its own
plain and token sends; Sodax's kit on Solana takes its RPC from the one mainnet key (`chains[ChainKeys.SOLANA_MAINNET]
.rpcUrl`, a devnet URL there), and the wallet adapter's `sendTransaction` picks the chain from that URL (`devnet` must appear in it); on
Sui from `SUI: { network: 'testnet' }`.
Mainnet for both chains is built only for the staff demo (the Solana and Sui mainnet plan, M2 to M4); not for partner
apps.

**Size (measured 2026-12-17, esbuild 0.28.2, minified, ES2022; `packages/sodax/test/bundle-size.test.ts`).** An app
pays only for the entries it imports. "Own code" is the add-on's, with `@hana-id/web` and `@hana-id/core` left out (an
app has those anyway); "whole bundle" has them in.

| Entry | Own code (minified / gzip) | Whole bundle (minified / gzip) | Libraries in the bundle |
|---|---|---|---|
| `@hana-id/sodax` (EVM, Stellar) | 9,947 B / 3,723 B | 35,645 B / 11,901 B | `@noble/hashes` (through core) |
| `@hana-id/sodax/solana` | 13,898 B / 5,202 B | 90,735 B / 33,919 B | `@noble/curves`, `@noble/hashes`, `@scure/base` (through core) |
| `@hana-id/sodax/sui` | 12,795 B / 4,804 B | 88,845 B / 31,743 B | the same; plus the app's own `@mysten/sui` by `import()` only (about 302 KB / 81 KB when an app bundles it, in a chunk loaded on first use) |

The test fails if the main entry's own code grows more than 5 % past its baseline, or if any entry carries a Solana or
Sui library (`@solana/*` with web3.js and spl-token, `@mysten/*`, `@sodax/wallet-sdk-core` or any other `@sodax`
package at run time, `@wallet-standard/*`), the Sui entry's `@mysten/sui` only ever by `import()` and never in its
first chunk. `pnpm run pack:check` also builds the Sui entry in Vite and webpack apps without `@mysten/sui`.

**Tried end to end:** not yet. The sample partner's wallet-kit example (`examples/sodax-wallet-kit` in the
sample-partner repository) shows Journear Passport in Sodax's kit on Solana devnet and Sui testnet with a plain send
on each, behind two switches that stay off until an env has the chains on; its README has the steps a person follows
then.

**Sodax's other chains: how its kit finds wallets** (read in source, `packages/wallet-sdk-react/src/chainRegistry.ts`
at the tags; what a wallet of ours on that chain would have to plug into):

| Family | How Sodax's kit finds wallets | So our wallet would |
|---|---|---|
| EVM | wagmi with EIP-6963 on; late announcements are picked up (`EvmHydrator.tsx` lines 30-48) | work today (tested) |
| Stellar | Stellar Wallets Kit 1.x, `allowAllModules()`, discovery at mount | need the change of section 2 (prepared) |
| Solana | `@solana/wallet-adapter-react` (provider-managed): Wallet Standard wallets (inferred: the adapter lists Wallet Standard wallets it detects) | register as a Wallet Standard wallet: built in `@hana-id/sodax/solana` (`registerSodaxSolanaWallet`, D1130, D1133; above) |
| Sui | `@mysten/dapp-kit-react` (provider-managed): Wallet Standard | register as a Wallet Standard wallet: built in `@hana-id/sodax/sui` (`registerSodaxSuiWallet`, D1130, D1133; above) |
| Bitcoin | a fixed list: Unisat, Xverse, OKX, Hana Wallet | need a connector in Sodax's list or a config override |
| Injective | a fixed list: MetaMask, Keplr, Leap | the same |
| ICON | Hana Wallet only | the same |
| Stacks | a list of providers plus a Leather probe | the same |
| NEAR | `@hot-labs/near-connect` (its wallet manifest) | not planned for the swap (the Tech Lead, 2026-11-12) |
| Tron, XRP, TON, Zcash, Cardano | in `@sdks@2.4.0-rc.1` and `main`, not in 2.3.0: TIP-6963 or `window.tron`; GemWallet; TonConnect; Noir Wallet; Lace | not covered or planned yet (new since this page's chain list; to add to the plan) |

### Sonic, live on sandbox-dev

Since 2026-12-22, for the staff demo app: real money, at most $9.99 per request.

- **Deploys:** `sandbox-dev-2026-12-22` (`3568552da043`, Sonic switched on) and `sandbox-dev-2026-12-22b`
  (`ff406b4f8ef4`, simpler windows, D1232; tagged `sdk-v0.10.0`).
- **Hand tests** (the Tech Lead, 2026-12-22): all four passed, received in full.

| Test | Sent | Arrived |
|---|---|---|
| Swap 1.6 USDC on Base to S on Sonic | Base `0xacba58d6da40e4fd426e853102281e67d4cee06485f863cf6818d92867763084` | 66.0688 S, Sonic `0x37aaa7914d66d4b56da3dab842f1c108215c107bda2974ee4fd05d2d0bd6745f` |
| Bridge 0.3 USDC, Base to Sonic | Base `0x7ad3b1d7504fa1c22eb94ed2c45332c8158b3fddccf6201bfc612269eecffcb7` | Sonic `0xede5b69f4f4652c1fdc783a1fa0288fb842642535ae5980ce569ff9c924e44c2` |
| Swap 50 S to 1.197321 USDC on Base | Sonic `0xffd1e64707de377402d21982da85bca81922762e87d3ec69dddf70e604a01b4f` | Base `0x0822f071ec5a2201e971a1cff3bd4ccede1df70c37363abbfa1338c75a05dd1b` |
| Bridge 0.3 USDC, Sonic to Base | Sonic `0xcc0193565d6f7c721e6095a6f5e9e84dd42527f7bbe5d6adf1a160fabd917523` | Base `0xb3207ff800a5e5a5f080fa747fa2fca3d3a8d664f5a5a9cca6577a41e33c6e95` |

## 7. Who builds what

| Who | What |
|---|---|
| Journear | The service API and its staff screens (section 3); the per-app answers in section 4 (the shared-wallet line in our windows is built, D912); publishing the SDK; then chains in the order above |
| Sodax | Load our SDK when the switch is on; create the client with the partner's key; accept extra Stellar Wallets Kit modules and keep wallet error codes (the change is on our public fork, a spec issue and pull request drafted, to send only when the Tech Lead says, D926); the portal switch and its call to our API; for its swap widget, register each partner's page addresses with the partner's app (section 12) |
| Each Sodax partner | Its page meets our page requirements (popups allowed, the frame not blocked; `integration.md` section 5) |
| The Tech Lead | The decisions in "Open" below |

## 8. Risks

- One wallet for many companies' sites: the weakest site is the reach of every user's funds (section 4).
- Web addresses added by a machine: a stolen Sodax credential could add a look-alike address; the 24 hour delay and
  the announcement emails are the backstop, which is why who vouches for an address comes first.
- The mainnet demo on a shared wallet (section 5).
- Our sign-in and approval windows must open from a click: Sodax's own waits before a swap cost the click, so users
  get our "Review in Journear Passport" button instead (works, one more click).
- Sodax's wallet kit is a large, fast-moving dependency; its Stellar change is ours to ask for, not to make. Releases
  move fast (2.3.0 and 2.4.0-rc.1 on the same day, 2026-11-24; `main` 50 commits past 2.3.0 at `7c1ff2e`).
- Inside Sodax's swap widget, our approval window shows the widget's address, the same on every partner's site; the
  app's name is the only partner-specific part (section 12).

## 9. Open questions for Sodax

1. Which of Sodax's chains matter most to its partners' users (sets the chain order)?
2. Would Sodax accept the Stellar change (extra wallet modules, wallet error codes kept) upstream?
3. How does Sodax know each partner's real web addresses, and can a partner prove them (a DNS record or a file on the
   site)?
4. Does Sodax want each partner's backend to get the same User ID for a person, or one per partner?
5. Can Sodax load our SDK only for partners with the switch on, from npm?
6. Should partners see their own users in our portal (needs per-app access), or only through Sodax?
7. Would Sodax take the change in their usual way (a spec issue, a maintainer's plan and `plan-approved`, then a pull
   request from a fork), or prefer to write it themselves from the spec?
8. Is the add-on shape right for them (a `./journear` sub-path like `./privy`, our SDK an optional peer), and would
   they rather own it in their repository or have us maintain it?
9. In the swap widget, can the partner's settings carry the switch and the publishable key, and can Sodax's backend
   register each partner's page addresses with that partner's app (section 12)? Would they want the widget refused
   when it is opened top-level for a partner (section 12, the gap)?
10. Should their "Hana" brand calls (`useBatchConnect(['hana'])`, `useIsWalletInstalled`) match whole ids only, so
    they never catch another wallet whose id merely contains "hana" (section 11)?
11. Which of the chains new in 2.4.0-rc.1 (Tron, XRP, TON, Zcash, Cardano; Monad on EVM) matter to their partners?

## Open (for the Tech Lead)

Answered by the Tech Lead on 2026-11-24 (D913): the mainnet demo stays a staff switch per partner app; each app on a
shared scope gets its own User ID, with linking for Sodax and staff; the service API is built now on the origin
recommendation, to be adjusted after the talk with Sodax. Still open:

- Publishing the SDK: done. 0.10.2 is on npm (D1225, D1238); `@hana-id/core` stays BUSL-1.1.
- The spec's own questions N1 to N9: answered by the Tech Lead on 2026-11-25 (D914; `partner-platform-spec.md`,
  "Decided by the Tech Lead (2026-11-25)"), with who may confirm (an owner, with a fresh Google sign-in) and a rule
  for platform keys (a second owner confirms on real money) decided the same day; several design points proposed and
  still to confirm, and two open points (D914).
- D923's points answered by the Tech Lead (2026-11-25, D926): the Stellar change goes on a public fork in the
  Hana-Technology org, a pull request "later if needed" (section 2); one app per partner, including for the widget
  (section 12); the example lives in the sample-partner repository; switching off doesn't sign users out.
- Settled by the Tech Lead (2026-11-26, D923): `hana-id` stays the default Stellar module id, with `journear-passport`
  offered through the `productId` option for hosts (section 11). Still to confirm: no EVM change, the production
  domain decides it (section 11).
- Approved by the Tech Lead (2026-11-26, D926) and built on `feat/widget-frames` (D934, PR 162, on sandbox-dev since 2026-12-01):
  pieces P11 (the partner's page in our windows) and P12 (the widget's origin only as a frame). Sodax's backend marks
  the widget's address `{ "origin": "…", "frameOnly": true }` in each partner app's create (`platform-guide.md`).

## 10. Sodax's public source

Read in source (`gosodax/sodax-sdks`, a shallow clone at `7c1ff2e` on `main`, with the tags `@sdks@2.2.0`,
`@sdks@2.3.0` and `@sdks@2.4.0-rc.1`), unless marked otherwise:

- **All SDK code is public, under the MIT licence**: `@sodax/sdk`, `@sodax/wallet-sdk-core`,
  `@sodax/wallet-sdk-react`, `@sodax/dapp-kit` and the rest, with the example and test apps (`apps/playground` is the
  swap widget) and the docs site's sources. Sodax's partner portal (`portal.sodax.com`) and backend (`api.sodax.com`)
  are not in it (inferred: private).
- **How outside changes get in** (`CONTRIBUTING.md`, `.github/issue-workflow.md`): every change starts from an issue
  whose body is the spec (their template: goal, requirements, non-goals, constraints, acceptance criteria); a
  maintainer writes or accepts a plan comment and applies the `plan-approved` label; outside contributors open a pull
  request from a fork against `main`, with `Closes #N`, a Conventional Commit title, tests beside the code and the
  package README or docs updated (a "docs ship with code" check). Only Sodax publishes (releases are cut by
  maintainers from a `release` branch).
- **Versions** (tested on the npm registry, 2026-11-25): `latest` is 2.3.0 (published 2026-11-24), `rc` is
  2.4.0-rc.1 (the same day). 2.4.0-rc.1 adds Tron, XRP, TON, Zcash and Cardano to the wallet kit (section 6).
- **The optional Privy email login** (2.3.0): an "Email (Privy)" EVM wallet, configured as `EVM.privy: privy({ appId })`
  from the sub-path `@sodax/wallet-sdk-react/privy`, the only entry that loads `@privy-io/react-auth`, an optional peer
  dependency; partners who don't use it install nothing. Our worked example follows that shape (section 2). (The pull
  request number, #486, is from the survey, not re-checked: the clone is shallow.)
- **The swap widget** is one iframe from `https://widget.sodax.com/?embed=1&appId=…`, with
  `allow="ethereum; solana; clipboard-write"`, `referrerpolicy="origin"` and no `sandbox` (`docs/widget/index.mdx`),
  so popups from it are allowed. Its per-partner settings come from `GET {api}/swaps/widget/config/{appId}` →
  `{ appId, feeBps, feeReceiver }` (`apps/playground/src/lib/appId.ts` lines 45-50), fetched in `useSwapFlow` after
  the wallet provider's config was fixed at module level (`apps/playground/src/providers.tsx` lines 14-30).
- **Featuring a wallet first** needs the page to call `sortConnectors(connectors, { preferred: [id] })` (exact ids);
  the widget's wallet list (`apps/playground/src/components/WalletControls.tsx` line 45) doesn't, so wallets show in
  the order they were found.

## 11. The naming clash with Hana Wallet

Hana Wallet (the browser extension, a different product) is built into Sodax's kit: EVM `io.hana.wallet` (through
EIP-6963), ICON `hana`, Bitcoin `hana-bitcoin`, Stacks `hanaWallet.stacks`, and Stellar Wallets Kit's own `hana`
module, all named "Hana Wallet".

**What our wallet announces** (read in our code): EIP-6963 `info.name` "Journear Passport", `info.icon` the Journear
mark (a data URI), `info.uuid` random, one per page and environment, kept when the wallet is turned off and on
(D936), `info.rdns` the reverse of the env's sign-in host
(`packages/web/src/client/ethereum.ts` `rdnsFor`: on sandbox-dev `dev.workers.tingtc.hana-id-auth-sandbox-dev`, so it
contains "hana"; locally `1.0.0.127`); the Stellar Wallets Kit module's `productId` `hana-id`, `productName`
"Journear Passport", `productUrl` the sign-in origin, `productIcon` the mark; nothing on NEAR (no wallet-selector
entry; `hana.near` only); SDK exports `createHana`, `HanaIdModule`, `HANA_ID_MODULE_ID`.

**Sodax's matcher** (`packages/wallet-sdk-react/src/utils/matchConnectorIdentifier.ts` lines 35-45) treats an
identifier as a brand and matches any wallet whose id or name contains it, without case. It is used by
`useBatchConnect`, `useBatchDisconnect` and `useIsWalletInstalled`; Sodax's own `apps/wallet-modal-example` shows a
"Connect All Hana" button when `useIsWalletInstalled({ connectors: ['hana'] })` is true. Tested on 2.3.0 (no Hana
Wallet extension present):

| Call | Our module `hana-id` | Our module `journear-passport` |
|---|---|---|
| `useIsWalletInstalled({ connectors: ['hana'] })` | true (Stellar; and EVM where `rdns` contains "hana", as on sandbox-dev: tested with a stand-in announcement) | false |
| `useBatchConnect({ connectors: ['hana'] }).run()` | connects **our** wallet on Stellar (our sign-in window opens) and tries our EVM entry on sandbox-dev | matches nothing, no window |
| `useBatchDisconnect({ connectors: ['hana'] })` | would disconnect ours (read in source) | not matched |

Not affected: `sortConnectors`' `preferred` (exact ids); icons and names (each connector has its own; ours is never
shown as Hana Wallet's, read in source). When both wallets are present, `find` takes the first match, so the order
of the list decides (read in source; the extension's modules come first on Stellar, ours is appended).

**What persists an id** (read in source): Sodax's store saves each chain's connector id in `localStorage`
(`xwagmi-store`) and restores it after a reload; a missing id makes the Stellar reconnect fail with a console warning
and leaves the saved connection showing, so signing fails until the user connects again; wagmi saves the EVM
connector id (`wagmi.recentConnectorId`, the `rdns`); Stellar Wallets Kit 2.x saves `@StellarWalletsKit/selectedModuleId`
and `usedWalletsIds` (1.9.x keeps the selection in memory only); our own partner test page names `selectedWalletId:
'hana-id'`, and `docs/integration.md` has promised partners since the rename that `productId` and `rdns` stay. Our
vault stores neither (its records are keyed by app and scope).

**Done (D923, to confirm (the Tech Lead)).** Renaming the default would make returning users pick the wallet again
in every host that saved it (and leave Sodax's saved connection unusable until they do) and break partner code that
names `hana-id`, so the default stays. Instead `new HanaIdModule(hana, { productId })` takes another id, and the SDK
exports `JOURNEAR_PASSPORT_MODULE_ID` (`journear-passport`) for hosts that match by part of a name; the worked example
uses it. Nothing is stored or derived from it; no address changes. The EVM `rdns` has no such option: it should stay
truthful (a domain we control), and on production it comes from the production domain, still to be chosen (Q15, Q26):
choosing one without "hana" in the sign-in host avoids the clash there (inferred). The other way round (Hana Wallet
mistaken for ours) doesn't happen: nothing of ours matches "Hana Wallet" or `io.hana.wallet` (read in source), and the
option refuses `hana` and `io.hana.wallet` as ids.

## 12. Inside Sodax's swap widget: our wallet in a third-party iframe

Sodax's widget runs as an iframe from its own origin on each partner's page. Tested 2026-11-25 with a stand-in widget
(the worked example) on the local stack: partner pages on `http://site-b.localhost:4873` and
`http://site-c.localhost:4875`, the widget on `http://localhost:4874`, our vault and sign-in on `127.0.0.1` (three
different sites), in Chromium (with third-party storage partitioning switched back on: Playwright switches it off,
shipped Chrome has it on), Firefox (with its shipped Total Cookie Protection) and WebKit (with `window.open` returning
null in the widget, as Safari's popup blocker does after a library's waits). The same results in all three unless
noted (tested):

| Question | Result |
|---|---|
| Which origin do our vault and API see? | The **widget's** (the vault's parent). The vault also requires **every** page around it to be a registered origin of the app (sweep VAUL-6: `location.ancestorOrigins` where the browser has it, and the CSP `frame-ancestors` everywhere) |
| An app that registers only the widget's origin | **Refused** on a partner's page ("didn't answer this page … and that every page framing it is too"); our wallet leaves the lists |
| An app that registers the widget's and the partner pages' origins | Works: lists, sign-in, signing, reload |
| The hidden frame | Loads inside the widget's iframe once the origins are registered |
| Popups | The sign-in and approval windows open from a click in the widget (Chromium, Firefox); with popups blocked (WebKit as Safari), through our in-page "Sign in with Journear Passport" and review buttons |
| Google sign-in | Works (a top-level window) |
| Storage | Belongs to the partner's site: a reload keeps the session; the same widget top-level, or on another partner's site, needs its own sign-in (the Google account chosen again), and gets **the same wallet** (one scope). Chromium and Firefox partition by the top-level site (a probe page showed it); Playwright's WebKit doesn't partition `localStorage`, but our vault's records still weren't shared there; shipped Safari partitions too (inferred) |
| The approval window's requesting site | "From {App}" and the **widget's** address (`http://localhost:4874`), not the partner's page |
| "Also used on other apps" | With one app for all partners: no line (one app); the window looks the same on every partner's site. With one app per partner on one scope: "From Partner A Swaps", the widget's address, and "This wallet is also used on 1 other app." |
| A partner page reusing another partner's widget settings | Refused (partner B's page is not registered for partner A's app) |
| Switching the partner off in the widget | Our wallet leaves both lists, the connection ends, the hidden frame is removed |

Not tested: the widget opened top-level with a partner's settings in the per-partner setup; read and inferred: it
works, because the widget's origin is registered for every partner's app, so anyone can open
`widget/?appId=<partner>` top-level and get that partner's app (the address bar then shows the widget's address).

**Options for the Tech Lead** (none built):

- **A. One app for the widget's origin, the partner shown from a signed config.** Sodax's backend signs "this is
  partner X" for the widget, our window shows it. One app means one User ID set, one suspend for all, the 20-origin
  cap if partner pages must be registered anyway (they must, as tested), and our window then trusts Sodax's signature
  for the name it shows: a stolen Sodax signing key names any partner. Not recommended.
- **B. The widget posts the parent's origin.** Forgeable by the widget's code and unverifiable in Firefox (no
  `ancestorOrigins`); with VAUL-6 our vault already knows the real ancestors where the browser tells it, so this adds
  nothing we can trust. Not recommended.
- **C. Refuse to run framed.** Safest for the window's address, but Sodax's widget is an iframe by design: Sodax would
  have to open a top-level page or window for sign-in and every approval. Breaks the integration.
- **D. One app per partner, each registering the widget's origin and the partner's own pages** (works today, tested;
  D909's model). The vault's check of every ancestor (and `frame-ancestors`) binds each partner's key to its own pages;
  each partner gets its own name, User IDs (D913), suspend and "also used" line; the widget's embed already allows
  popups. What it needs: Sodax's backend registers each partner's page origins with the partner's app, as the platform
  API plans (A13), plus the widget's origin; and two small changes of ours, to propose: show the partner page's
  address in the windows (the outermost ancestor where the browser gives it, else the app's one non-widget origin)
  instead of the widget's, and refuse the widget's origin top-level for a partner app (allow it only as a frame), so a
  partner's app can't be used outside the partner's pages.

**Decided: D** (the Tech Lead, 2026-11-25: "ok", D926): one app per partner, also for Sodax's widget; each partner's
app lists the widget's address and the partner's own pages (`partner-platform-spec.md` A10, A13). The two changes are
**approved** (the Tech Lead, 2026-11-26, D926), to build as pieces P11 and P12 of that spec's build plan; P12's reason (anyone can open the
widget top-level with a partner's settings and get that partner's app) was read in our code and inferred, not
tested. **Built** on `feat/widget-frames` (D934): with the widget's address marked frame-only, the widget opened on its
own is refused (tested in Chromium, Firefox and WebKit, `apps/e2e/tests/widget-frames.spec.ts`; unmarked, it works
there as before; in Firefox without `location.ancestorOrigins` any script on the widget's own address can get round it
with one inner frame), and the windows keep the widget's address as the site asking and add "Shown inside a page at
{partner page}." where the browser names the page around the frame, and "Shown inside another page. Check your
browser's address bar shows a site you trust." where it doesn't.

## 13. Sodax's wallet router on Sonic, read (for the Tech Lead's sign-off)

Read 2026-12-21 at Sonic block 84,401,945 (Sonic Labs and PublicNode, agreeing). Piece D2 of the Sonic swaps plan: no
product behaviour, nothing signed or sent on Sonic. The reading is recorded in
`packages/core/test/fixtures/sodax-sonic-router-read.json`; `packages/core/test/sodax-sonic-router-read.test.ts` and
`scripts/test/reviewed-programs-check.test.ts` hold it.

**In short.** `route` is "run these calls from my own Sodax wallet on Sonic", and it is all or nothing. Only two
parties can make a user's wallet run calls they choose: the user (through `route`) and the router's owner, Sodax's
Safe (3 of 4). The Safe's power is complete: it can move a wallet's tokens today and change every wallet's code in one
transaction. No relayer and no other caller can. One function is open to anyone, and it is fixed: see 13.3.

### 13.1 How it was read

- **The source.** SonicScan answered this time. It shows both contracts as an exact match: `SonicRouterWalletFactory`
  (the router's implementation `0x6325cdcb…d435fa`) and `SonicWallet` (the wallet code `0x213de7fa…513071fa`), both
  solc 0.8.28, 200 optimiser runs. Sourcify has neither. No public Sodax repository on GitHub was found holding them.
- **Matched against the chain, not trusted.** The compiler input from those pages was compiled again here. The wallet
  code is byte for byte the deployed 1,304 bytes, apart from its `factory` value (the router). The router's is the
  deployed 7,595 bytes apart from its own address (three copies, fixed at deployment) and two 32-byte metadata hashes
  that never run. The 379-byte proxy a wallet really is (`MinimalWalletProxy`) matches the same way. What that
  proves: the executable code is the published source's. What it does not: the metadata hashes differ, so the
  published text and settings are not shown byte for byte the ones Sodax compiled (a comment or a path could
  differ); nothing that runs could.
- **The dispatch tables** were read from the deployed code as well: 20 functions on the router, 3 in the wallet code,
  and one the wallet's proxy answers itself (`beacon()`, a view naming the router), every one accounted for in the
  fixture.
- **Calls** were run on a local copy of that block (anvil), from throwaway senders and, to see its powers, as the Safe.

### 13.2 What `route(calls)` does (question 1)

Anyone the owner has not blocked may call it. It takes the wallet from the sender's address alone
(`salt = keccak256(router ‖ msg.sender)`), makes the wallet if it has no code yet, and hands it the calls and any S
sent. Nothing in the calls or the calldata can name another wallet. Run from two senders with a helper that records
its caller: each saw that sender's own wallet, the address derived offline; a second `route` from the first sender
used the same wallet.

### 13.3 Who can drive a wallet (question 3)

| Who | What they can make a user's wallet do |
|---|---|
| The user | anything, through `route` |
| Sodax's Safe (the owner) | anything: `sweepTokens` (send a wallet's whole balance of any token to the Safe), `repayAndWithdraw` (approve and call addresses it names), `updateWalletImplementation` and `upgradeToAndCall` (new code) |
| Anyone else | **one fixed call**: `registerMe()` on a wallet makes it call Sonic's fee registry (`0xDC2B…0830`, `selfRegister(158)`, no value). The target, the data and the value are fixed in the code; the caller chooses nothing. It moves no token and gives no allowance. It signs the wallet up to Sodax's fee-sharing project on Sonic. |
| Anyone else | pay S into a wallet (a plain payment is accepted) |

Everything else failed when tried: a stranger, the user and the Safe each calling a wallet's `executeCalls` directly
("Only the factory contract can execute calls": only the router may); one user's `route` aimed at another user's
wallet; `deploy` (only the router itself); every owner function from a stranger; `initialize` through the proxy. The
wallet's code has no delegatecall, no self-destruct and writes no storage. A wallet's proxy answers `beacon()` itself
(a view: the router) and delegates every other call with data only to the code the router names, which only the
owner sets.

**`registerMe()`: accepted as harmless by the Tech Lead on 2026-12-21.** It is a public function on every wallet, so
it is named here rather than passed over. The reading is that it does not let anyone drive a wallet: it cannot be aimed, it carries no value,
and the fee registry gains nothing over the wallet's tokens from being called by it. The registry is itself an
upgradeable contract run by Sonic.

One more thing seen: the router's bare implementation contract was never initialised, so anyone can make themselves
its owner. That gives nothing: its upgrade function only works through the proxy, and its storage and the wallets it
would derive are not the real router's.

### 13.4 How a wallet's address is derived (question 2)

`salt = keccak256(router ‖ user)`, then CREATE3 with the router as deployer: the same steps as
`sodaxSonicRouterWallet` (`packages/core/src/sodax-sonic.ts`). The source says so, and the offline derivation equals
the router's own `getDeployedAddress` for the three addresses simulated here (on top of the six pinned earlier). The
wallet deployed in the simulation landed at the derived address.

### 13.5 A failed call undoes the whole route (question 4)

Yes. The wallet requires every call to succeed ("External call failed") and the router does not catch it, so the
transaction reverts whole. Simulated: a `route` of two calls whose second fails left no trace of the first.

**"Fails" means reverts, and only that.** A call to an address with no code succeeds and does nothing. A token whose
`transfer` or `approve` answers `false` without reverting is not caught: the wallet never reads what a call returns.
**For the `route` reader (piece D3):** every call's target must be a pinned contract whose calls revert on failure
(Sonic's USDC, the vault, the hub asset manager), so that "all or nothing" holds for the calls it lets through. The
reader holds this (`packages/core/src/sodax-sonic-bridge.ts`, no caller yet): exactly five calls, each on one of those
three, with the targets, functions, amounts and recipient exact.

### 13.6 What the owner can do (question 5)

| Function | What it changes | Do wallets already made follow? |
|---|---|---|
| `updateWalletImplementation(address)` | the router's slot 0: the code every wallet runs | **yes, all at once**: each wallet asks the router for its code on every call (a beacon). Simulated: a wallet made before the change ran the new code on its next call |
| `upgradeToAndCall` | the router's own code (UUPS) | yes: new router code can do anything with every wallet |
| `sweepTokens(user, tokens)` | sends that user's wallet's whole balance of each token to the owner | acts on existing wallets directly, no code change |
| `repayAndWithdraw(user, pool, asset, …, recipient)` | the wallet approves `pool` on `asset`, then calls `repay` and `withdraw` on `pool`, to a recipient the owner names | the same |
| `setBlocked(user, bool)` | bars a user from `route` | the user's wallet and what it holds stay, out of the user's reach until unblocked |
| `transferOwnership` then `acceptOwnership` | a new owner, in two steps | |
| `renounceOwnership` | no owner: no more upgrades, sweeps or blocks | |

**What this means for a user.** Whatever sits in a user's router wallet, and any allowance the user has given it, is
in the Safe's hands as well as the user's. The bridge from Sonic is built to leave nothing there: the user approves
the exact amount, and the same `route` pulls exactly that and sends it on. So what the Safe could reach is the
approved USDC, between the approval and the `route` that follows it, at most $9.99 in the demo. Being blocked in that
gap would leave the allowance standing, which the user can set back to 0.

### 13.7 The owner (question 6)

`0x36bb43be…4fdbfd6f`: Sodax's Safe on Sonic, the one the watch already records (`sodax-owner-safe-sonic`). Read
again with the router: 3 signatures of 4 owners (`0x0a3b…8bb2`, `0x749b…f030`, `0x7e9b…e5d8`, `0x9920…18ce`), no
module, no guard, Safe v1.4.1 (L2), transaction counter 449. No pending owner on the router. No time lock: three
signers can do any of 13.6 in one transaction.

### 13.8 What the watch now sees

| Record | What a change means |
|---|---|
| `sodax-sonic-wallet-router` (since piece A1) | the router's code or owner changed |
| `sodax-sonic-router-wallet` (new) | the code every wallet runs changed (the router's slot 0, or the code at that address), or gained a delegatecall or self-destruct |
| `sodax-sonic-wallet-router-settings` (new) | a pending owner was named |
| `sodax-owner-safe-sonic` | the Safe's signers, threshold, modules or guard changed; its counter moving is a notice to read what it did |

Not seen by the watch: `sweepTokens`, `repayAndWithdraw` and `setBlocked` change no recorded value. Each is a Safe
transaction, so the Safe's counter moves and the watch prints its notice, which names these calls to look for
(`docs/operations.md` "Sodax upgrade watch", "A notice"). Anything the Safe does and undoes between two runs (new
wallet code set and set back, a user blocked and unblocked) also shows only as the counter. The watch runs when a
person runs it: a sweep is seen after the fact, never prevented.

### 13.9 To sign off

- [x] `registerMe()` on a wallet, open to anyone, is accepted as harmless: it does not drive the wallet (13.3). **The
  Tech Lead's decision of 2026-12-21**, which also places the owner Safe's sweep within "owner allowed, written down
  and watched".
- [ ] The Safe's powers over a user's router wallet (13.6) are accepted for the demo, with the records of 13.8.
- [ ] `sweepTokens`, `repayAndWithdraw` and `setBlocked` being visible only as the Safe's counter notice is accepted,
  as is anything the Safe does and undoes between two runs; a sweep is seen after the fact, never prevented.

Signed: (the Tech Lead, date)
