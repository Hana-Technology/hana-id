# SDK release notes

What changed in each SDK release before 0.10.1, newest first. New to Journear Passport? You don't need this page: start with
[the partner guide](integration.md), which has the current release.

## 0.10.0

**0.10.0** (after 0.9.0, tagged `sdk-v0.10.0`, not on npm: use 0.10.1; same environments: `sandbox-dev`). **Only code that imports one of the six names under "Removed" below needs to change**;
other code written for 0.9.0 builds and works as it is, unless it lists every network `hana.solana.signTransaction`,
`hana.sui.signTransaction` or the Sodax Solana and Sui entries take in a type of its own: add `'mainnet'`. Update all the `@hana-id` packages you use together.

In short: Sonic swaps and bridges, and the approval preview on Sonic and Base, for a test app Journear has switched the
sandbox mainnet demo on for ([section 12](integration.md#12-test-and-live-keys)); Solana and Sui mainnet signatures in Journear's own
demo only. For any other app a mainnet request is still refused.

**May affect you** (the six removed names below are the one real break):

- `SOLANA_NETWORKS` and `SUI_NETWORKS` now include `'mainnet'`: an exhaustive `switch` over them needs a case for it.
- A `4001` with no `data.reason` has a new `userMessage` ("Not signed. Try again."); its `code`, `message` and `data`
  don't change.
- A Sodax swap whose deadline has already passed is refused (so is one with no deadline, or one more than an hour
  away).
- `hana.mainnetDemo.prices.source` is `'live'` only when all eight prices are live.

- Removed from `@hana-id/core/decode`: `SODAX_PAYOUT_NETWORKS`, `SODAX_USDC_VAULT_PAYOUT_MEMBERS` and the types
  `SodaxPayoutNetwork`, `SodaxPayoutNetworkId`, `SodaxPayoutNetworkName`, `SodaxUsdcVaultPayoutMember`. Use
  `SODAX_NETWORKS` and `SODAX_USDC_VAULT_MEMBERS` (same entry point) and the types `SodaxNetwork`, `SodaxNetworkId`,
  `SodaxNetworkName`, `SodaxUsdcVaultMember`.

- New: `hana.solana.signTransaction` and `hana.sui.signTransaction` take `network: 'mainnet'` too, and so do
  `registerSodaxSolanaWallet`, `createSodaxSolanaProvider`, `registerSodaxSuiWallet` and `createSodaxSuiProvider`
  (a wallet registered for mainnet is listed on `solana:mainnet` or `sui:mainnet`, and shows the account only in
  Journear's own demo; outside it, connecting is refused with the line below, without a sign-in window). This is for Journear's own sandbox mainnet demo ([section 12](integration.md#12-test-and-live-keys)): **for
  your app a mainnet request is still refused**, with `4100` and `data.reason: 'mainnet_not_allowed'`, before any
  approval is shown (the popup opens and closes at once). Its `userMessage` is "Journear doesn’t sign on Solana mainnet
  yet." or "Journear doesn’t sign on Sui mainnet yet.". Another network's name is `-32602`, "network
  must be 'devnet' or 'mainnet'" (Solana) or "network must be 'testnet' or 'mainnet'" (Sui).
- New: `hana.solana.tokenSend` and `hana.sui.tokenSend` take an optional `network`: `'devnet'` / `'testnet'` (the
  default, so your calls don't change) or `'mainnet'`, for Journear's own demo; your app's mainnet token send is
  refused as above. On Sui mainnet `gasPayment` must list SUI coins: the fee from the address balance is testnet only
  (`-32602`). Another network's name is `-32602`, as for `signTransaction`.
- New, Journear's own demo only: **Sodax deposits from Solana.** `hana.solana.signTransaction` takes an optional
  `sodaxData` (a deposit's details, `0x` and lowercase hex, at most 8 KiB; `-32602` otherwise), and the Solana
  provider has `signAndSendSodaxDeposit`, which passes it for you. Journear Passport doesn't sign a Sodax deposit from
  Solana yet: for now it ends in `4100`. `sodaxData` beside any other transaction is refused (`4100`,
  `solana_other_program`). New exports: `SODAX_DEPOSIT_NEEDS_RAW_MODE`, `SODAX_DEPOSIT_NOT_ON_DEVNET` and the types
  `SodaxSolanaRawDeposit`, `SodaxSolanaDepositSent` (`@hana-id/sodax/solana`), `sodaxHubWallet` (`@hana-id/core`).
- New in `@hana-id/core` for partners: `SODAX_DATA_MAX_BYTES` (8 KiB), `isSodaxDataHex` and the type `SodaxDataHex`
  (check a `sodaxData` value before you send it), `SOLANA_MAINNET_OFF` and `SUI_MAINNET_OFF` (the two `userMessage`
  lines above) and `mainnetNotAllowedLine(chain)`. The package's other new exports are internal: don't rely on them.
- New, sandbox mainnet demo only: **Sonic swaps and bridges.** A swap that starts on Sonic (S, wS, USDC, USDT or
  WETH), a swap from Base, Arbitrum or Stellar that pays out on Sonic, and the
  USDC bridge between Base, Arbitrum or Stellar and Sonic, both ways, work
  as on your other chains; the user approves each one.
  USDT bridges too, between any two of Sonic, Base and Arbitrum. Swaps and bridges between
  Sonic and Solana or Sui are not signed. Sonic is on in `sandbox-dev`; an
  SDK older than 0.10.0 is never told about it. For an app without the demo a Sonic request is refused like any other mainnet
  (`4100`, `mainnet_not_allowed`).
- New, sandbox mainnet demo only: **the approval preview on Sonic and Base mainnet.** Before the user approves a demo
  request on Base, or a Sonic swap or bridge, the approval window tries it out on two public providers and shows what
  would move, as it already does on the test networks. A plain S send on Sonic is not tried out. If the preview can't
  run, the window says "Journear couldn’t try this out first." and Approve still works.
- Changed, sandbox mainnet demo only: **the approval window is shorter.** It shows what goes in, what comes out, the
  network and the fee, with no real-money banner, limit or balance; over $9.99 is still the error
  `mainnet_demo_over_cap`. Real networks read "Base (mainnet)" instead of "Base (real money)".
- Changed, Journear's own demo only: `hana.mainnetDemo.prices.assets` gains `SOL`, `SUI`, `S` (Sonic's coin) and
  `USDT` once Journear Passport's side of your environment is current, and `hana.mainnetDemo.prices.source` is then
  `'live'` only when all eight prices are live (before, it covered the four EVM and Stellar ones). A token has no
  price of its own: wS is valued at `S`, WETH on Sonic at `ETH`. `hana.mainnetDemo.evmChains` may also name Sonic
  (`146`) once Journear switches Sonic on; an SDK older than 0.10.0 is never told about Sonic.
- Changed: a `4001` with no `data.reason` has `userMessage` "Not signed. Try again." (it had "You rejected this in
  Journear Passport, or closed it. Nothing was approved.", which `'rejected'`, `'window_closed'` and `'timed_out'`
  keep). `code`, `message` and `data` don't change ([section 13](integration.md#why-not-signed)).

**Upgrading from 0.9.0 to 0.10.1:**

1. Install 0.10.1 of every `@hana-id` package you use from npm. Remove any `overrides` that point at tarballs. Then clear your bundler's cache (Vite: delete
   `node_modules/.vite`, or start once with `npm run dev -- --force`).
2. If your code lists the networks those calls take (a `switch`, a union type), add `'mainnet'`.
3. Nothing else: Solana and Sui stay off, and mainnet stays refused for your app.

## 0.9.0

**0.9.0** (after 0.8.0, tagged `sdk-v0.9.0`, not on npm; same
environments: `sandbox-dev`). Code written for 0.8.0 builds and works as it is, unless it lists every address in
`hana.addresses` or every chain `exportKey()` takes in a type of its own, or builds a type keyed by every chain: add
`solana` and `sui`. Sodax apps also
move to `@sodax/types` 2.4.0 (below). Replace all the tarballs you use together (they depend on each other at
`^0.9.0`).

In short: **you learn why a request wasn't signed**, and the SDK is ready for **Solana and Sui** (off for now).

- New: **why a request wasn't signed.** A `4001` from a request that showed Journear Passport's window now carries
  `data.reason`: `'rejected'` (the user pressed Reject), `'window_closed'` (the window closed or went away without
  an answer) or `'timed_out'` (5 minutes without an answer). The code, `message`, `userMessage` and every other field
  are as before. On every signing method (`hana.*`, the EIP-1193 provider, `hana.evm.sendSponsored`, the Sodax
  adapters), not on the Stellar Wallets Kit module's errors (SWK's shape has no `data`). The EIP-1193 provider's
  `4001` for a sign-in window the user closed gets `data.reason: 'window_closed'` beside `data.code`. New exports:
  `USER_REJECTED_REASONS` and the type `UserRejectedReason` ([section 13](integration.md#why-not-signed)).
- **`data.reason` may be missing**: while Journear Passport's side of your environment is older than this release,
  and for a cause none of the three names. Treat a missing reason as unknown, never as `'rejected'`. A page on 0.8.0
  or earlier gets exactly the `4001` it got before, with no reason.
- New, **off for now: Solana.** `hana.solana`: the user's Solana address (`hana.solana.address`, `publicKey`), a
  plain SOL send or a token send on devnet (`signTransaction`, `tokenSend`), and messages (`signMessage`,
  `offchainMessage`); `hana.addresses.solana` and `exportKey('solana')`. Journear switches it on per environment and
  will tell you; until then there is no Solana address and every call fails with `4100`
  ([Solana](integration.md#solana-off-for-now)).
- New, **off for now: Sui.** `hana.sui`: the user's Sui address (`hana.sui.address`, `publicKey`), a plain SUI send
  or a token send on Sui testnet (`signTransaction`, `tokenSend`), and personal messages (`signPersonalMessage`);
  `hana.addresses.sui` and `exportKey('sui')`. Off in the same way ([Sui](integration.md#sui-off-for-now)).
- New, Sodax: two more entry points, `@hana-id/sodax/solana` and `@hana-id/sodax/sui`: Journear Passport in the
  Solana and Sui wallet lists of Sodax's wallet kit (`registerSodaxSolanaWallet`, `registerSodaxSuiWallet`), and
  providers for apps that call `@sodax/sdk` themselves (`createSodaxSolanaProvider`, `createSodaxSuiProvider`). Devnet
  and Sui testnet only, plain and token sends only; Sodax's own actions on these chains stay refused. The Sui entry
  needs `@mysten/sui` 2.x in your app (an optional peer, `^2.23.2`). Importing `@hana-id/sodax` loads neither
  ([section 11](integration.md#11-sodax-adapter)).
- Changed, Sodax: `@hana-id/sodax` now takes `@sodax/types` `^2.4.0` (tested with 2.4.0), the version `@sodax/sdk`
  2.4.0 uses. Nothing in the adapters' calls changed.
- Changed: **a message that is a hash is refused sooner in a test app.** A `personal_sign` or
  `hana.stellar.signMessage` of exactly 32 bytes, or of text that is only a 32-byte hash in hex, is refused by the
  SDK itself before any window opens (`4100`, `data.reason: 'hash_message_not_allowed_for_test_apps'`). Journear
  Passport refused it already, for every release. The same goes for `hana.solana.signMessage` and
  `hana.sui.signPersonalMessage` (off with those chains). A live app is unchanged: such a message needs raw signing
  on, and any of the four methods can fail with `raw_sign_unconfirmed` when Journear can't confirm the setting
  ([Raw signing](integration.md#raw-signing)).

Since 0.8.0, from Journear Passport's side (every SDK release; nothing to change):

- **A message that is a hash counts as raw signing**, as above: a test app gets `4100`, and a live app gets `4100`
  (`data.reason: 'hash_message_off'`) unless raw signing is set to `'approval'`, when the user approves it under raw
  signing's red warning.
- **A Stellar message that is a hash in base64 counts too**: text that is exactly a 32-byte hash in standard base64
  (44 characters ending in `=`) follows the same rule. Unlike hex, nothing around it is ignored: with a space or a
  line break it is an ordinary message. On Solana and Sui (off for now), a message that is exactly 32 bytes written
  in base58 counts too, a bare Solana address included.
- **With raw signing off, a live app's raw or hash request is refused before anything else happens**: no unlock and
  no window.
- **Reloading an approval window no longer rejects its request**: the window comes back with the same request.
- **A window that fails to load reloads itself once**, then says "Couldn’t load." instead of staying blank. A
  sign-in whose last step got no answer is sent once more, then offers "Try again".

**Upgrading from 0.8.0 to 0.9.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`, or start once with `npm run dev -- --force`).
2. Sodax apps: install `@sodax/types@2.4.0` (with `@sodax/sdk` 2.4.0).
3. If you show the user why a request wasn't signed, read `error.data.reason` on a `4001`, and treat a missing one as
   unknown.
4. If your code lists every address or every `exportKey()` chain (a `switch`, a `Record`), add `solana` and `sui`.
5. Nothing else. Solana and Sui stay off until Journear tells you they are on for your environment.

## 0.8.0

**0.8.0** (after 0.7.0, not on npm; same
environments: `sandbox-dev`). Code written for 0.7.0 builds as it is, unless it lists every sign-in method or every
`loginProgress` step in a `switch` or a type of its own: add `'passkey'`. Nothing the SDK already did changed.
Replace all the tarballs you use together (they depend on each other at `^0.8.0`).

In short: **passkey sign-in**. Your users can sign in with a passkey (Face ID, a fingerprint, a screen lock or a
security key) instead of their usual sign-in. **Passkeys are off for now.** They work only once Journear switches them
on for your environment and your app, and Journear will tell you when. Email-only apps can't have them yet. Until then your users see exactly what they
see today, and `login({ method: 'passkey' })` rejects with `login_method_unavailable`. Pages on 0.7.0 or earlier
never offer a passkey, even once they are on.

- New: `hana.login({ method: 'passkey' })`, in a click like any `login()`, opens the Journear Passport window
  straight on its passkey step: "Sign in with a passkey" and "Create a passkey" (with "This makes a new, empty
  wallet." under them), and "Use another way". Without a method, the window offers the same two buttons beside your app's
  other sign-in methods. An app without passkeys rejects it with `login_method_unavailable` (as for email).
- New: `'passkey'` can be a sign-in method's `provider` in `hana.account()` and `linkChanged`. A passkey can only be
  a wallet's own sign-in, never one linked to another wallet; `linkAccount()` doesn't take passkeys.
  So a passkey makes a wallet of its own, with its own addresses: a user who already has a wallet keeps signing in
  the old way to reach it. Journear's window offers a new passkey wallet a backup; your page does nothing for that.
- New: `linkAccount()` works on a passkey wallet: it adds a backup, and asks for the passkey.
  Journear's window says first that it adds a backup, then signs in the new method, then asks the user to confirm
  with the wallet's passkey (never with a backup). Same call, same answer, same 24 h wait. It rejects with
  `link_refused` `unsupported` while the passkey is being removed, and with `wrong_account` when another passkey
  answered.
- New: `hana.account()` also returns `passkeyRemoval`: null, or when the wallet's passkey is being removed,
  `{ effectiveAtMs, requestedByKind, inForce, final }` (when it stops working; which sign-in asked, or null; whether
  it no longer works; whether that is settled). Show it to the user, as you show a pending method. Keeping or
  removing the passkey happens in Journear's window and Passport Home, not in your page.
- New: `loginProgress` stage `passkey`, while the device asks the user for their passkey (suggested words: "Use
  your passkey"; [section 3](integration.md#3-create-the-client)). React: `useHana().loginStage` can be `passkey`.
- New types: `HanaAccount`, `PasskeyRemoval` and `LoginMethod`, from `@hana-id/web` and `@hana-id/react`.
- For your backend: the identity token's `login_methods` claim can be `["passkey"]`. If you check its values, accept
  it.

Since 0.7.0, from Journear Passport's side (every SDK release, on sandbox-dev since 2026-12-14; nothing to change):

- **A sign-out while the wallet loads ends the sign-in at once**: `login()` rejects with `login_cancelled` and
  `data.reason: 'logout'` (show nothing for it; [section 4](integration.md#your-own-loading-state)).
- **A new card: "A sign-in was removed."** The signer contract's update is live on sandbox-dev (2026-12-14). When
  a sign-in is refused because one of the wallet's sign-in methods was just removed, Journear's card says "A
  sign-in was removed." with "Sign in again", and `login()` rejects with `api_unavailable` or `derive_failed` and
  `data.reason: 'session_cut_off'`. This can happen to other sign-ins too, even with passkeys off
  ([section 4](integration.md#the-window-closes-before-login-resolves)).
- **Approvals: no change.** The approval windows, their words and what they ask are as in 0.7.0. A sign-out still
  closes an open approval window and refuses its request (`4900`); nothing is signed after it.

**Upgrading from 0.7.0 to 0.8.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`, or start once with `npm run dev -- --force`).
2. If your code lists every sign-in method or every `loginProgress` step (a `switch`, a `Record`), add `'passkey'`.
   For a step you don't know, show "Signing in…".
3. If your backend checks the identity token's `login_methods`, accept `"passkey"`.
4. Nothing else. To offer passkeys later: ask Journear to switch them on for your app, add a "Use a passkey"
   button that calls `hana.login({ method: 'passkey' })` in its click if you want one (the window then offers "Sign
   in with a passkey" and "Create a passkey"; it offers a passkey anyway), and show `passkeyRemoval` where you show
   the wallet's sign-in methods.

## 2026-12-15

**2026-12-15: stay signed in for up to 7 days on `sandbox-dev`** (a change on Journear's side, not an SDK release:
nothing to install, and no code of yours changes. From `sandbox-dev`'s next deploy.)

- On **Login & sessions**, the session limit can now be set up to 6 days 23 h 50 min (7 days less 10 minutes). Your
  app's limit doesn't change by itself: it stays at what it is (23 h 50 min by default).
- **Please keep it at 23 h 50 min or less for now.** A safety check comes first; Journear will tell you when.
- A longer limit means a user who comes back within it opens the wallet with no sign-in. It also means someone with
  that user's unlocked browser can use the wallet for that long.
- Auto-approve still asks the user again at least once a day.
- Other environments: unchanged (at most 23 h 50 min).

## 0.7.0

**0.7.0** (after 0.5.3, **sent 2026-12-11**; same
environments: `sandbox-dev`). There is no 0.6.0: it was a draft that was never sent out, and everything in it is in
0.7.0. Code written for 0.5.3 builds as it is. Two things the SDK does changed (a repeat `login()`, signing while
the wallet loads; both below), and Journear's card is now quiet. Replace all the tarballs you use together (they
depend on each other at `^0.7.0`). Coming from 0.5.2 or earlier, follow those steps first, then these.

In short: **sign-in is quiet**. Once the Journear Passport window has closed, Journear shows nothing while the
wallet loads, so your page is what the user sees. Show your app as signed in from that moment and let people use
it ([Your own loading state](integration.md#your-own-loading-state)).

- Changed: **Journear's card shows nothing while the wallet loads**
  ([section 4](integration.md#the-window-closes-before-login-resolves)). With an earlier release it says "Loading your wallet…"
  at the bottom right. With 0.7.0 it appears only when there is something to say: "Almost ready…" if the user asks
  to sign in again, "Taking a bit longer…" after 12 seconds, "Sign-in didn’t finish." with "Try again", "Sign-in
  stopped." with "Sign in again". **What to show yourself:** at `walletLoading` (or `loginProgress: chain`), your
  signed-in screen, usable; a Connect button that looks connected; your own short failure message if `login()`
  rejects.
- Changed: **sign-out holds across a reload in every case.** `hana.logout()`, and a wallet library's disconnect,
  now also note the sign-out in your page's own localStorage (one entry, `hana.signed-out.…`, no user data) before
  telling Journear Passport, and remove it once it is done. If the page reloads first, the next page finishes the
  sign-out before anything else and starts signed out. The entry is per origin: if you send the user to another
  origin of your site right after a disconnect, their next visit to the first origin may sign them out once more.
  Nothing to change in your code; with an earlier release a
  reload within a moment of a disconnect could, rarely, come back signed in. If your page had lost its link to
  Journear Passport (`status: 'error'`) when the user disconnected, the next load signs them out instead of reconnecting.
- Added, opt-in: **addresses before sign-in finishes** ([section 4](integration.md#addresses-before-sign-in-finishes-opt-in)).
  `createHana({ …, unconfirmedAddresses: 'read-only' })` asks for a returning wallet's addresses while its sign-in is
  still finishing, as `UnconfirmedAddress` objects (`status: 'unconfirmed'`, a shortened `display`, `readOnlyAddress`),
  in the new `unconfirmedAddresses` and `unconfirmedAddressesEnd` events and `hana.unconfirmedAddresses`; React:
  `useHana().unconfirmedAddresses`. They come only once Journear has switched your app on for it, after you accept
  the rules in that section. Without the option, nothing changes.
  **Until an address is confirmed, show it shortened (use `display`), offer no copy, and never use it as a deposit
  address.** Use the full address only to read balances. This rule is part of the terms you accept; the SDK
  can't enforce it for you.
- Added, types only: `UnconfirmedAddress`, `UnconfirmedAddresses`, `UnconfirmedAddressJson`,
  `UnconfirmedAddressesEvent` and `UnconfirmedAddressesEndEvent` in `@hana-id/web` (the first two also from
  `@hana-id/react`); `HanaConfig.unconfirmedAddresses`; two entries in `HanaEvents`.
- Journear Passport's sign-in window may now show a returning wallet's shortened addresses while it finishes
  ("Loading your wallet", "Still loading"), and "Creating your wallet" for a first sign-in. Your page needs nothing
  for that, and gets nothing from it. On sandbox-dev since 2026-12-10 (Journear Passport's side, every SDK
  release), the window usually closes before the wallet is ready
  ([section 4](integration.md#the-window-closes-before-login-resolves)).
- Changed: **a repeat `login()` joins the running sign-in** instead of replacing it
  ([section 4](integration.md#a-repeat-login-joins)); the same for `eth_requestAccounts` and `hana.stellar.getAddress()`. If your
  code relied on a second `login()` rejecting the first with `login_cancelled`, call `cancelLogin()` first, or pass
  another `method`. Nothing else to change; you can stop disabling your Sign in button during a sign-in.
- Changed: **a signing call made while the wallet loads waits for the wallet** instead of failing with `4100`; its
  approval window opens in the click and says "Almost ready…"
  ([section 4](integration.md#signing-while-the-wallet-loads)). `prepareApproval()` does the same.
- Added: **`hana.walletLoading`**, the `walletLoadingChanged` event and **`hana.walletReady()`**; in React
  `useHana().walletLoading` and `useHana().walletReady` ([section 4](integration.md#your-own-loading-state)). Nothing to change.
- Added: the SDK says "Signing in…" and "Signed in." to screen readers from a hidden status element in your page.
  On by default; `createHana({ announce: false })` turns it off ([section 4](integration.md#your-own-loading-state)).
- Added: two `loginProgress` steps, `wallet_found` and `wallet_new` ([section 3](integration.md#3-create-the-client), its events), and
  `useHana().loginStage` in React, the running sign-in's last step; type `HanaLoginStage`.
- Added: the error code `wallet_check_failed` (only for apps that receive early addresses: one your page was sent
  differed from the wallet's own, so the sign-in was stopped; [section 13](integration.md#13-errors)).

**Upgrading from 0.5.3 to 0.7.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
   Vite users: if the old SDK still loads, start once with `npm run dev -- --force`.
2. Nothing else, unless you want the early addresses: then read
   [Addresses before sign-in finishes](integration.md#addresses-before-sign-in-finishes-opt-in) and ask Journear to switch your app on.

## 0.5.3

**0.5.3** (after 0.5.2, not on npm; same
environments: `sandbox-dev`). Code written for 0.5.2 builds as it is: no type you use changed (one type gained optional
fields, below), and nothing the SDK does changed. One sentence for your users changed. Replace all the tarballs you use together (they depend on each other at
`^0.5.3`). Coming from 0.5.1 or earlier, follow those steps first, then these.

- Changed: `error.userMessage` for `api_unavailable` with `data.reason: 'share_unconfirmed'` now reads "Journear
  Passport couldn’t be reached, so nothing was signed. Try again in a few seconds." Before, it was the general
  sentence for `api_unavailable`, which asks the user to check whether their action went through. With this reason
  nothing was signed or sent, and the user is still signed in.
- Added, types only: in `@hana-id/core/decode`, the approval summary (`ApprovalSummary`) has an optional `movements`
  list (what the approval window's "What changes" card shows), a warning (`SummaryWarning`) has optional `reason` and
  `lead`, and there are new exports `SummaryMovement`, `summaryTitle` and `isRealTokenLine`. A `SummaryMovement`'s
  `direction` is `'out'`, `'in'`, `'allow'` or `'arrive'` (what reaches someone else in another asset); its `token`
  may be a collectible (`kind: 'collectible'`, with `id` and `item`), whose `amount` may be null and `unit` "item" or
  "items"; optional `further` (an allowance added to an existing one), `program` (it goes to a program the request
  calls) and `once` (a one-time permission). The summary's context (`SummaryContext`) has an optional `nowMs`. These
  describe Journear Passport's own window; you don't need them, and nothing that existed changed.

**Upgrading from 0.5.2 to 0.5.3:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. Nothing else: no code of yours changes.

## 0.5.2

**0.5.2** (after 0.5.1, not on npm; same
environments: `sandbox-dev`). Code written for 0.5.1 builds as it is: no type changed. One behaviour changed: a
Journear Passport window opens only in the user's click (step 2 below). Replace all the tarballs you use together (they
depend on each other at `^0.5.2`). Coming from 0.5.0 or earlier, follow those steps first, then these.

- Changed: the sign-in window opens only when the call that starts it is in the user's click. `login()`,
  `linkAccount()`, `eth_requestAccounts` and the Stellar Wallets Kit module's `getAddress()`, called outside a click (a
  wallet library restoring a connection when the page loads, for example), never open a window, even where the browser
  allows popups for your site. Journear Passport shows its "Sign in with Journear Passport" button on your page
  instead, and `status` is `logging_in` until the user clicks it or cancels. Before, a browser that allowed popups for
  your site opened the window with no click. A signed-in user is not affected: those calls answer at once, with no
  window.
- Changed: `requestEmailSharing()` follows the same rule: outside a click, the button on your page opens the sheet.
- Changed: a sign-in window that has lost its link to your page (your tab was closed or reloaded before the window
  loaded, or your page sends `Cross-Origin-Opener-Policy: same-origin`) now says "This window lost its link to the
  app" and "Close this window and start again from the app." The error your page gets is the same:
  `coop_blocks_popup`.
- For a wallet library that restores a remembered connection when the page loads: check `hana.addresses` first (after
  `await hana.ready`). `null` means the user is signed out: forget the remembered connection, and don't call
  `getAddress()`, `eth_requestAccounts` or `login()`, or the page shows the sign-in button with no one having asked to
  sign in ([A sign-in outside a click](integration.md#a-sign-in-outside-a-click)).

**Upgrading from 0.5.1 to 0.5.2:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. If you call `login()`, `linkAccount()`, `requestEmailSharing()` or `eth_requestAccounts` from anything other than
   a click handler (an effect on page load, a timer): those now show Journear Passport's button on your page instead
   of opening a window. Move the call into the click handler, or, for a connection restored on page load, check
   `hana.addresses` first (above).
3. Nothing else: everything else behaves as in 0.5.1.

## 2026-12-04

**2026-12-04: users stay signed in longer** (a change on Journear's side, not an SDK release: nothing to install,
and no code of yours changes. **Live on `sandbox-dev` since 2026-12-08.**)

- Users now stay signed in for about a day (23 hours 50 minutes), where before it was 12 hours, or 2 hours without use.
- Every existing app moves to the new limits. To set shorter ones, use **Login & sessions**.
- With auto-approve on: after 2 hours with no approval from the user (or your idle limit, if shorter), auto-approve
  pauses. The next request it would have signed shows the approval window, with a line saying that auto-approve is
  paused and that approving turns it back on. If several requests are waiting at that moment, the user is asked
  about each. The user presses Approve and auto-approve goes on. Nobody is signed out. Before, opening your page
  counted as the user being there, and the limit was your idle limit ([section 9](integration.md#9-auto-approve-policies)).
- No code change needed. If a request fails because Journear Passport can't be reached, let the user try again in a few seconds.

## 0.5.1

**0.5.1** (after 0.5.0, not on npm; same
environments: `sandbox-dev`). Code written for 0.5.0 builds as it is: every change to the types is an addition. One
behaviour changed: an EVM disconnect now signs the user out (step 2 below). Replace all the tarballs you use together
(they depend on each other at `^0.5.1`). Coming from 0.4.x, follow the 0.5.0 steps first, then these.

- Changed: a disconnect on EVM signs the user out of Journear Passport for your site, as the Stellar Wallets Kit
  module's `disconnect()` already did. `hana.ethereum` answers `wallet_revokePermissions` with `[{ eth_accounts: {} }]`,
  which wagmi's `disconnect` sends, by doing what `hana.logout()` does (this device, every tab of your site;
  `accountsChanged []`, no `disconnect` event) and returning `null`. The user has one session for every chain, so an
  EVM disconnect signs them out of Stellar and NEAR on your site too. The next connect opens the sign-in window, so the
  user can pick another account. 0.5.0 and earlier answered `4200`, so a
  disconnect only forgot the connection on the page and the next connect came back at once with the same account
  ([EVM](integration.md#evm-eip-1193)).
- Changed: `eth_accounts` and `eth_requestAccounts` asked while a sign-out is running (`logout()`, a disconnect) wait
  for it to finish, at most 5 seconds, so a connect right after a disconnect is a new sign-in.
- From Journear Passport's side, with every SDK version: `await hana.logout()` (and so a disconnect) finishes as soon
  as this device is signed out. The saved sign-in is gone, open Journear Passport windows are closed and every tab of
  your site is told; Journear Passport's servers are told right after, in the background. A page that reloads or
  leaves straight after a sign-out stays signed out. Before, `logout()` also waited for the servers. A sign-in still
  running in another tab of your site ends too (`login_cancelled`), and a tab that missed the sign-out (asleep, or
  kept by the browser's back and forward buttons) signs out when it is shown again or before it signs anything, even
  if the user has signed in again since (that tab then gets `disconnect` with `signed_out`). If a sign-in finishes
  before a slow `logout()` does, the new sign-in is kept.
  Rarely, `logout()` now rejects with `storage_unavailable` and `data.reason: 'logout_incomplete'`: the browser
  wouldn't delete the saved sign-in and Journear Passport couldn't be reached either. The user is signed out in that
  tab; show `error.userMessage` and let them try again.
- What stays, if Journear Passport's servers never hear of a sign-out (the network failed, the page closed first):
  the sign-in can't be used on this device any more, but until it times out (23 h 50 min after the sign-in, by default) Passport Home
  still lists it as active, and someone who copied this browser's stored data in that time could still use it. A
  sign-out that hangs makes `eth_accounts` and `eth_requestAccounts` wait up to 5 seconds.

**Upgrading from 0.5.0 to 0.5.1:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. If your "Disconnect" button calls wagmi's `disconnect` (or anything else that sends `wallet_revokePermissions`
   for `eth_accounts`): it now signs the user out of your site, in every tab and for every chain (Stellar and NEAR
   too, not only EVM), and the next "Connect" asks them to sign in again. That is usually what users expect from
   "Disconnect". If you want to keep them signed in, don't call wagmi's `disconnect` at all (it always sends the
   request): hide the wallet on your side instead.
3. Nothing else: everything else behaves as in 0.5.0.

## 0.5.0

**0.5.0** (after 0.4.1, not on npm; same environments:
`sandbox-dev`). Code written for 0.4.x builds as it is: every change to the types is an addition. Two behaviours
changed: EIP-5792 batches (step 3 below), and the EIP-6963 announcement with `hana.destroy()` (step 5). Replace all
the tarballs you use together (they depend on each other at `^0.5.0`).

- New: errors carry a plain sentence to show your users, `error.userMessage`, on `HanaError`, `HanaSponsorError` and
  the EIP-1193 provider's `ProviderRpcError`, and `userMessageFor(code, data)` for a code read elsewhere
  ([section 13](integration.md#user-message)). `message` is unchanged and stays for you and your logs. `userMessageFor` takes an
  optional third argument, `'sponsored_action'` or `'near_relay'`, for a reason name the two share.
- New, **not live yet**: gas sponsorship for EVM actions (sponsored actions). `hana.evm.sendSponsored({ chainId, calls })` runs contract calls with
  Journear paying the network fee, after the user approves them; `hana.evm.sponsorship(chainId)` and
  `hana.evm.sponsoredChains` say where and whether it is offered; EIP-5792 `wallet_sendCalls`,
  `wallet_getCallsStatus` and `wallet_getCapabilities` on `hana.ethereum` do the same for viem and wagmi. No environment
  offers it yet, so `sponsoredChains` is empty ([section 8, Gas sponsorship](integration.md#gas-sponsorship-not-live)). New
  exports: `HanaEvm`, `HanaSponsorError`, `isHanaSponsorError`, `EvmSponsorErrorData`, `EvmSponsorProviderErrorData`
  (the EIP-5792 error's `data`), `SendSponsoredParams`, `SendSponsoredResult`, `SponsoredCall`, `SponsorshipStatus`,
  `EIP5792` (its error codes), `CALLS_VERSION`, and the reason names to branch on: `SPONSOR_REASON_NAMES`,
  `SPONSORSHIP_REASON_NAMES`, `NEAR_RELAY_REASON_NAMES`, and the types `SponsorReason`, `KnownSponsorReason`,
  `SponsorshipReason`, `KnownSponsorshipReason` and `NearRelayReason` (a known reason, or any string, so a new reason
  never breaks your build).
- New: `new HanaIdModule(hana, { productId })` sets the Stellar Wallets Kit module's id; the default stays `'hana-id'`.
  Only for a host that finds other wallets by part of their id or name: pass `JOURNEAR_PASSPORT_MODULE_ID`
  (`'journear-passport'`) where "hana" would also catch Journear Passport (Sodax's wallet kit finds Hana Wallet that
  way; [Stellar Wallets Kit](integration.md#stellar-wallets-kit-ids)). Everyone else changes nothing.
- New: turning the wallet off and on in one page ([section 3](integration.md#turning-the-wallet-off-and-on)). `hana.eip6963` is the
  EIP-6963 announcement (`{ info, provider }`, frozen), the same object for every client of the environment in the
  page, following the newest one, so wallet lists such as wagmi's show "Journear Passport" once, through one working
  entry, with no clean-up of yours. The `destroyed` event and `hana.destroyed` say `destroy()` ran. New
  type exports: `Eip6963ProviderDetail`, `HanaEip6963Provider`. One page has one entry per environment: two apps
  alive at once on one environment share it (the newest one's).
- Changed: the provider the EIP-6963 announcement carries is no longer `hana.ethereum` itself but
  `hana.eip6963.provider`, which forwards to the newest client's (same answers, same events), and two clients alive
  at once on one environment no longer announce themselves separately. After `hana.destroy()`, `hana.ethereum`
  rejects every request with `4900` and emits `accountsChanged []` and `disconnect` (`4900`); 0.4.x still answered
  `eth_chainId` and read-only calls, and emitted nothing.
- `wallet_sendCalls`, `wallet_getCapabilities` and `wallet_getCallsStatus` are no longer `4200`. On a chain without
  gas sponsorship, `wallet_getCapabilities` answers no capabilities and `wallet_sendCalls` is `5710` (unsupported
  chain). `eth_sendTransaction` is unchanged (never sponsored).
- The packages carry a licence: `@hana-id/web`, `@hana-id/react` and `@hana-id/sodax` are under the Apache License 2.0,
  each with the licence text as `LICENSE` in its tarball and `"license": "Apache-2.0"` in its `package.json` (0.4.1 and
  earlier say `UNLICENSED` and ship no licence). `@hana-id/core`'s licence is still being decided; until then its
  tarball carries Journear Passport's Business Source License 1.1, which allows testing, evaluation and development,
  and use on test networks. The names and logos of Journear and Journear Passport are not licensed.
- From Journear Passport's side, with every SDK version (no upgrade needed): the approval window's new layout (one
  plain sentence first, warnings always in view, the technical details folded; [What your users
  see](integration.md#what-your-users-see)); a sign-in method linked to someone's wallet can remove itself during sign-in
  (`login_cancelled`, `data.reason: 'link_remove'`, [section 4](integration.md#when-sign-in-doesnt-finish)); an email that waits
  to join a wallet can cancel the link from its own sign-in window (your page still sees `link_pending`). Journear
  Passport's windows, Passport Home and its emails use plainer words; no code, `data.reason` or event changed.

**Upgrading from 0.4.x to 0.5.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. Show `error.userMessage` to your users where you showed `error.message` (the pattern in
   [section 13](integration.md#user-message)). Keep matching on `code` and `data.reason`, never on either text.
3. If you call viem's `sendCalls` (or wagmi's, which uses it) with `experimental_fallback: true`: with 0.4.x Journear
   Passport answered `4200`, and viem fell back to one `eth_sendTransaction` per call. With 0.5.0 a chain without
   gas sponsorship answers `5710`, and viem doesn't fall back on it. Ask `getCapabilities` first, and send ordinary
   transactions when it shows nothing for the chain ([Gas sponsorship](integration.md#gas-sponsorship-not-live)).
4. Handle `login_cancelled` with `data.reason: 'link_remove'` as the user's choice, not a failure
   ([section 4](integration.md#when-sign-in-doesnt-finish)). Your 0.4.x code already receives it.
5. If you turn the wallet off and on (`hana.destroy()`, then `createHana`): remove any clean-up you added for wallet
   lists (resetting wagmi's EIP-6963 store, removing its Journear Passport connector); it is no longer needed. If you
   compared the provider a wallet list found with `hana.ethereum`, compare it with `hana.eip6963.provider` instead.
   A page that never destroys its client needs no change.
6. Nothing else: sign-in, Stellar, EVM, NEAR, the policies and the identity token behave as in 0.4.1.

## 0.4.1

**0.4.1** (after 0.4.0; same environments: `sandbox-dev`). **Nothing to change** unless you find Journear Passport's
wallet by its display name: code written for 0.4.0 builds and runs as it is. Replace all the tarballs you use together
(they depend on each other at `^0.4.1`).

- The product is now called Journear Passport. The wallet pickers' name (EIP-6963 `info.name`, the Stellar Wallets
  Kit's `productName`) is "Journear Passport" (was "Hana ID"), and the SDK's error messages and the launcher's labels
  say Journear Passport. Package names, the API (`createHana`, `HanaError`, `hana.*`), error codes, events, `rdns` and
  `productId` are unchanged: if you pick the connector by name, match the new name, or better its `rdns`; match errors
  on `code`, never on the message.
- New: `hana.getProfile()`, `hana.profile`, the
  `profileChanged` event and React `useProfile()`, for the name a user chose to share with your app
  ([section 15](integration.md#15-identity-token-your-backend), "The user's name"). The identity token's `given_name` and `family_name`
  claims arrive from Journear's side, so they reach any SDK version.
- A refused `hana.near.relay` or `activate` also passes on the transaction the relay sent (`data.transactionHash`, so a
  `timeout` can be looked up), NEAR's own reason for a `delegate_rejected` (`data.nearReason`) and the API's
  `retry-after` (`data.retryAfterS`); new type `NearRelayErrorData` ([section 8, NEAR](integration.md#near-errors)).
- The wallet-picker icon (`HANA_ID_ICON`: EIP-6963's `info.icon`, the Stellar Wallets Kit's `productIcon`) is Journear's
  new mark; still a 96 × 96 SVG `data:` URI, the same name and format.

## 0.4.0

**0.4.0** (after 0.3.1; same environments: `sandbox-dev`). **Nothing to change** for Stellar and EVM: code written for
0.3.x builds and runs as it is, and an app still on 0.3.x keeps working with Journear Passport's current vault (it just doesn't see
NEAR). Replace all the tarballs you use together (they depend on each other at `^0.4.0`).

- **A NEAR wallet.** `hana.near`: `accountId` and `publicKey` (the user's implicit account), `signTransaction`,
  `signDelegateAction` (NEP-366, gasless with `relay`), `signMessage` (NEP-413), `relay` and `activate` (creates a new
  account on testnet for its first gasless call); `hana.addresses.near`.
  Every NEAR request shows Journear Passport's approval window, none is signed automatically ([section 8, NEAR](integration.md#near)).
- `hana.exportKey('near')` exports the NEAR key as `ed25519:…`.
- `HanaAddresses.near` is optional in the types: it is missing only while Journear Passport's vault is older than this SDK (during a
  deployment), and `hana.near` then refuses requests with 4100. New types: `NearSignTransactionParams`,
  `NearSignDelegateActionParams`, `NearSignMessageParams`, `NearRelayParams` and their results, `NearNetwork`.
- A test app signs NEAR testnet only (4100 `mainnet_not_allowed`); new refusal reasons `near_block_unknown`,
  `near_network_mismatch`, `near_relayed_delegate`, `near_key_unknown`, `near_delegate_nonce_used`,
  `near_delegate_nonce_stale`, `near_delegate_nonce_too_large`, `near_delegate_expiry`, `near_delegate_test_app_action`,
  `near_delegate_test_app_receiver` and (with `api_unavailable`) `near_rpc_unavailable` and `near_rpc_single_provider`;
  `relay` and `activate` pass on the API's codes in `data.reason` ([section 8, NEAR](integration.md#near-errors)).
  `@hana-id/core/near` builds NEAR's bytes (`encodeNearDelegateAction`, `encodeNearTransaction`, …) and picks a
  delegate action's nonce (`nearDelegateNonce`).
- Journear Passport's relay (gasless calls, testnet) sends only zero-deposit function calls to the receivers Journear allowlists; ask
  Journear to add your contract ([section 8, NEAR](integration.md#near-relay)).
- Not yet NEAR: auto-approve policies (every NEAR request asks the user), the identity token's `wallets` (still
  Stellar and EVM; prove a NEAR account with `hana.near.signMessage`) and the React hooks (use
  `useHana().client.near`). The partner portal's Users page and Passport Home show a user's NEAR account once they sign
  in through SDK 0.4.0; Passport Home's "Move this wallet" offers the NEAR key too.

**Upgrading from 0.3.1 to 0.4.0:**

1. Replace the four tarballs (or the ones you use) together, and check them against the new `SHA256SUMS`.
2. If you use NEAR's gasless calls, add Journear Passport's API origin to your CSP `connect-src` (sandbox-dev:
   `https://hana-id-api-sandbox-dev.tingtc.workers.dev`; [section 5](integration.md#5-your-page-origins-csp-popups)).
3. `hana.addresses`, `login()`'s result and `accountsChanged` now carry a third key, `near`, for a user who signs in
   through 0.4.0. Code that reads `stellar` and `evm` is unaffected; code that checks the object's keys exactly, or
   stores it whole, should expect `near` (optional in the types: it is missing while Journear Passport's vault predates NEAR).
4. Nothing else: the Stellar and EVM calls, the identity token and the auto-approve policies behave as in 0.3.1.


## 0.3.1

**0.3.1** (after 0.3.0; same environments: `sandbox-dev`). **Nothing to change**: code written for 0.3.0 builds and
runs as it is. Replace all the tarballs you use together (they depend on each other at `^0.3.1`).

- `disconnect` now says when Journear Passport signed this device out: `{ code: 4900, reason: 'signed_out' }` (the user signed the
  device out from Journear Passport's own page, used `revokeOtherDevices()` on another device, signed in to your app again in
  another tab of this device, or your app's settings ended the session). The vault is fine: you may want to show
  "You were signed out, log in again" for it rather than a reload message ([section 3](integration.md#3-create-the-client)).
  Without `reason`, `disconnect` means what it did before. New types: `HanaDisconnect` (the event) and
  `DisconnectReason`.
- `launcher` now has `clickable`: `true` for Journear Passport's button the user must click ("Review in Journear Passport", "Sign in with
  Journear Passport", an export), `false` for the short "Signed by Journear Passport under …" notice after an auto-signed request and whenever
  it is hidden. If you point users at the button, do it only when `visible && clickable`
  ([section 5](integration.md#5-your-page-origins-csp-popups)).
- The mainnet demo's refusal reasons include `mainnet_demo_wrong_destination` in the types (a Sodax deposit, bridge or
  swap that would send funds anywhere but the user's own wallets, [section 12](integration.md#12-test-and-live-keys)).
- `@hana-id/core` also exports what Journear Passport's own pages use (`evmChainInfo`, `KNOWN_EVM_MAINNETS`, the
  `@hana-id/core/home` layouts); your app needs none of them.

Arrived from Journear Passport's side with every SDK release, no upgrade needed: an open tab of your app that was signed out from
Journear Passport's own page ends its session within about a minute while it is in use, and the vault checks again before each
signature you ask the user to approve and each cached identity token ([section 4](integration.md#4-log-in-log-out), "Signed out
from Journear Passport"); a request refused for that rejects with 4900 and `data.reason: 'signed_out'` (show the same signed-out
notice for it).
