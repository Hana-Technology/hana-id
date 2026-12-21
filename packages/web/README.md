# @hana-id/web

Journear Passport's browser SDK. Your users sign in with Google and get a Stellar and an EVM wallet and a NEAR
account, with no extension or seed phrase. You sign through standard interfaces: an EIP-1193 provider, a Stellar
signer and a Stellar Wallets Kit module, and a NEAR signer (`hana.near`) with gasless calls through Journear
Passport's relay. Keys and Google tokens never reach your page. They stay in a hidden Journear Passport iframe, and
every signature needs the user's Approve in a Journear Passport popup, unless it falls under an auto-approve policy
you set and the user accepted.

> **Renamed.** Hana ID is now called **Journear Passport**. Only the names you and your users read changed (error
> messages, the iframe's title, and the wallet-picker name and icon: "Journear Passport" and the Journear mark). The
> package names (`@hana-id/*`), the API (`createHana`, `HanaError`, `ProviderRpcError`, `hana.*`, `HanaIdModule`,
> `HANA_ID_NAME`, `HANA_ID_ICON`), error codes, event names, the EIP-6963 `rdns`, SWK's `productId` (`hana-id`), the
> identity token's `typ` and the origins are unchanged, so no code change is needed. Match on error codes, never on
> messages.

> **Testnet pilot.** Keys come from the NEAR testnet MPC and are disposable until Journear Passport's address freeze. A test app
> (`pk_test_…`) signs for test networks only. Don't keep real funds in pilot wallets.
>
> NEAR is also Journear Passport's own chain (it derives the keys and records the logins). Since 0.4.0 your users get
> a NEAR account of their own as well (testnet for a test app), separate from Journear Passport's.

## Install

The packages aren't on a registry yet. Journear sends you the tarballs with their SHA-256 checksums: check them, then
install them together (`@hana-id/core` too, from its tarball, never from a registry):

> **0.10.0 isn't released yet.** The current release is 0.9.0: use 0.9.0 in the file names below.

```sh
npm install ./hana-id-core-0.10.0.tgz ./hana-id-web-0.10.0.tgz
```

ESM only, with TypeScript declarations. Use a bundler (Vite, webpack, esbuild, Next.js) or TypeScript with
`moduleResolution` `bundler`, `node16` or `nodenext`.

## Before you start

During the pilot Journear creates your app on Journear's shared Google client (send Journear the app name users will
see, your first origins, the Google address of each person who manages it, and a security contact; your own Google
client is added later in the portal, with a sign-in that proves it is yours).
Those people accept their invite email first (**Sign in with Google**): their Google accounts become your scope's
on-chain owners, the only ones who can add origins or set a policy. You then manage the app in the Journear Passport
**partner portal** (sandbox-dev: `https://hana-id-console-sandbox-dev.tingtc.workers.dev`). On your app's page:

- the header shows the **Publishable key** (`pk_test_…`, public: ship it in your page) and the **App ID** (`app_…`,
  for your backend's identity-token check), each with a Copy button;
- **Web addresses (origins)** lists the exact origins (scheme, host and port, no path; at most 20) your page may run on. An added
  origin takes effect after it is announced to your security contacts and a delay (60 s on sandbox-dev, 24 h in
  production; `http://localhost:<port>` on a test app as soon as it is announced), and you can cancel it until then;
  removing one is immediate;
- **Keys**, **Login & sessions**, **Signing**, **Branding** and **Suspend** hold the rest; **Members** invites your
  team.

The Journear Passport partner guide describes every screen.

## Use

```ts
import { createHana } from '@hana-id/web';

const hana = createHana({
  publishableKey: 'pk_test_…',
  environment: 'sandbox-dev',
  evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 }, // optional
  stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },                         // optional
});

await hana.ready;  // the vault is up; a reload has already been restored
hana.status;       // 'logged_out' | 'unlocking' | 'logging_in' | 'logged_in' | 'error'
hana.addresses;    // { stellar: 'G…', evm: '0x…', near: '6e5e…' (64 hex) } or null

button.addEventListener('click', async () => {
  const { stellar, evm } = await hana.login(); // call it directly in the click handler, before any await
});
await hana.logout();
```

Create one client per page and keep it; `hana.destroy()` removes it.

`hana.logout()` signs the user out of your site on this device, in every tab, for every chain. It finishes once this
device is signed out; Journear Passport's servers are told right after, so a reload straight after it stays signed
out. Since 0.7.0 the SDK also notes the sign-out in your page's localStorage (`hana.signed-out.…`, no user data)
before anything else and removes it when it is done: a page that reloads before the sign-out got through starts
signed out, and finishes it first. A wallet library's disconnect does the same (0.5.1): wagmi's `disconnect` (it sends `wallet_revokePermissions`
for `eth_accounts`, which answers `null`) and the Stellar Wallets Kit module's `disconnect()`. The next connect opens
the sign-in window, with Google's account chooser.

### Turning the wallet off and on (0.5.0)

`hana.destroy()` turns the wallet off on the page; a new `createHana` turns it on again, in either order (a
`HanaProvider` `key` remount included). The user stays signed in, and no address changes.

- The old client is gone for good: from the first moment of `destroy()`, `hana.ethereum` rejects every request with
  `4900`; it then emits `accountsChanged []` and `disconnect` (`4900`). `destroyed` fires last (`hana.destroyed` is
  then `true`).
- EVM wallet lists need no clean-up. Journear Passport has one EIP-6963 announcement per page and environment,
  `hana.eip6963` (`{ info, provider }`, frozen): the same `uuid` and `provider` for every client, forwarding to the
  newest live client's `hana.ethereum` (`4900` while the wallet is off). wagmi lists "Journear Passport" once,
  through the same connector: don't reset its EIP-6963 store or remove the connector. When the wallet comes back with
  the user still signed in, wagmi reconnects by itself (as on a plain reload); a "Disconnect" through wagmi signed
  the user out, so after one there is nothing to reconnect to.
- While the wallet is off, wagmi still lists that connector (`id` is `hana.eip6963.info.rdns`) and connecting through
  it fails with `4900`, "Journear Passport is turned off on this page.": leave it out of the list you show.
- One entry per environment: two apps alive at once on one environment share it (the newest one's; the older is
  reachable through its own `hana.ethereum`), and switching to another app moves the entry to it.
- Anything built on `hana.ethereum` itself (viem's `custom(hana.ethereum)`, ethers) belongs to that client: build it
  again on the new one, or once on `hana.eip6963.provider`.
- The entry is shared by everything on the page: on it, remove only your own listeners (`removeListener`), never
  `removeAllListeners()`.

The `uuid` is random, in memory for the page's lifetime only, never stored: a reload or another site gets a new one.

### Environments

`environment` names a Journear Passport deployment. Its origins, NEAR accounts, RPC and pinned MPC key are built into this
package, so no configuration can point the client at another vault. `HANA_ENVIRONMENTS` lists the names this build
knows. This release ships:

| `environment` | Journear Passport runs on | Vault origin | Auth origin |
|---|---|---|---|
| `sandbox-dev` | NEAR testnet (Journear Passport's side, and your users' NEAR accounts) | `https://hana-id-vault-sandbox-dev.tingtc.workers.dev` | `https://hana-id-auth-sandbox-dev.tingtc.workers.dev` |

### Signing

```ts
// EVM: an EIP-1193 provider (EIP-6963 name "Journear Passport")
const wallet = createWalletClient({ chain: baseSepolia, transport: custom(hana.ethereum) }); // viem
const provider = new BrowserProvider(hana.ethereum);                                       // ethers

// Stellar
const { address } = await hana.stellar.getAddress();
const { signedTxXdr } = await hana.stellar.signTransaction(xdr, { networkPassphrase });

// Stellar Wallets Kit (1.9.x and 2.x)
import { HanaIdModule, JOURNEAR_PASSPORT_MODULE_ID } from '@hana-id/web/stellar-wallets-kit';
const kit = new StellarWalletsKit({ network, modules: [new HanaIdModule(hana), ...otherModules] });
// In a host that finds wallets by part of their id (Sodax's wallet kit matches "hana"):
new HanaIdModule(hana, { productId: JOURNEAR_PASSPORT_MODULE_ID }); // 'journear-passport'; the default stays 'hana-id'

// NEAR (0.4.0): the user's implicit account; a gasless call through Journear Passport's relay (testnet)
hana.near.accountId;                                     // 64 hex, or null
await hana.near.activate();                              // before the click: creates a new user's account
const { signedDelegateAction } = await hana.near.signDelegateAction({ network: 'testnet', delegateAction }); // borsh DelegateAction
const { transactionHash } = await hana.near.relay({ network: 'testnet', signedDelegateAction });             // Journear pays the gas
await hana.near.signTransaction({ network: 'testnet', transaction });                    // an ordinary transaction
await hana.near.signMessage({ message, recipient, nonce });                              // NEP-413 sign-in

// Solana (0.9.0, off for now): a plain SOL send or a token send on devnet ('mainnet' is refused for your app)
hana.solana.address;                                     // base58, or null
const tx = hana.solana.tokenSend({ mint, to, amount: 2_500_000n, decimals: 6, recentBlockhash }); // builds it, sends nothing
const { signature, signedTransaction } = await hana.solana.signTransaction({ network: 'devnet', transaction: tx });
// optional `sodaxData` ('0x' and lowercase hex, at most 8 KiB): a Sodax deposit's details (the staff mainnet demo only;
// refused beside anything else). @hana-id/sodax/solana's signAndSendSodaxDeposit passes it for you.

// Sui (0.9.0, off for now): a plain SUI send or a token send on Sui testnet
hana.sui.address;                                        // 0x and 64 hex, or null
const suiTx = hana.sui.tokenSend({ coinType, to, amount: 2_500_000n, coins, gasPrice, gasBudget, gasPayment }); // builds it, sends nothing
const { bytes, signature: suiSignature } = await hana.sui.signTransaction({ network: 'testnet', transaction: suiTx });
```

`hana.solana.tokenSend` builds the one token-send shape Journear Passport signs (open the recipient's token account
if missing, then send), so you need no Solana library; it throws `-32602` for bad arguments and `4100` with
`data.reason` for a send the vault would refuse. Token sends are refused (`solana_token_check_off`) until Journear
switches them on for your environment. The partner guide's section 8 has the details and every reason.

`hana.sui.tokenSend` builds the one Sui token-send shape Journear Passport signs (merge the user's coins of the token
if several, then Sui's own `0x2::pay::split_and_transfer<T>`), from coins and a gas price you read from a testnet
RPC; it throws `-32602` for bad arguments and `4100` with `data.reason` for a send the vault would refuse. Token sends
are refused (`sui_token_check_off`) until Journear switches them on for your environment. The partner guide's
section 8 has the details, a recipe for apps that already use `@mysten/sui`, and every reason.

NEAR requests always show Journear Passport's window (no auto-approval). `@hana-id/core/near` builds the bytes
(`encodeNearDelegateAction`, `nearDelegateNonce`). Journear Passport's relay sends only function calls with no deposit
to contracts Journear allowlists for the environment (ask Journear to add yours), for users who signed in to your app
with 0.4.0. The partner guide's section 8 has the full flow, the relay's limits and every NEAR error code.

Call the signing methods directly in your click handler, before any `await`: the Journear Passport approval popup
opens in that click, as `login()` does, and the user approves there; the popup decodes the request itself. Without a
click (or when Safari blocks the popup after an `await`) the vault shows a review button that opens the same popup.
`hana.prepareApproval()` opens it early for a handler that must await something first. You build, simulate and submit
transactions; Journear Passport only signs (`eth_sendTransaction` fills and
broadcasts through your `evm.chains` RPC).

### Gas sponsorship (0.5.0, not live yet)

Sponsored actions: Journear pays the network fee for contract calls the user approves, so the user needs no ETH. You
and Journear's staff call this gas sponsorship; your users see a free network fee. Off by default, Base
Sepolia only, and no environment offers it yet (`hana.evm.sponsoredChains` is `[]`). Ask Journear to turn it on for
your app and to add each contract and function you call; a call that isn't on that list is refused.

```ts
const { available, reason } = await hana.evm.sponsorship(84532);  // waits for hana.ready; a "free" button only when available

button.onclick = () =>                                            // in the click: the approval window opens now
  hana.evm.sendSponsored({ chainId: 84532, calls: [{ to: contract, data }] }) // value 0, 1 to 8 calls, all or nothing
    .then(({ transactionHash }) => done(transactionHash), (e) => show(e.userMessage));
```

Every action shows Journear Passport's window (no fee row in view; under "More details", first, "Network fee: Free.
Sponsored by {your app's name}."); none is approved automatically. The first one also sets the account up (an EIP-7702 authorization: the address stays the same).
EIP-5792 `wallet_sendCalls`, `wallet_getCapabilities` and `wallet_getCallsStatus` on `hana.ethereum` do the same for
viem and wagmi (`5710` on a chain without it, where 0.4.x answered `4200`). `eth_sendTransaction` is never sponsored.
Refusals are `HanaSponsorError` with `data.reason` (type `SponsorReason`: the known reasons, or any string, so a new
one never breaks your build). `SPONSOR_REASON_NAMES`, `SPONSORSHIP_REASON_NAMES` and `NEAR_RELAY_REASON_NAMES` list
the known names to branch on; the sentences come only through `userMessage` and `userMessageFor`, and may be reworded
at any time. `sponsorship()` called before `hana.ready` waits for it (up to about 35 s on a slow connection). The
partner guide's section 8 lists every reason and the limits.

### Sign-in methods (apps with email)

Google and email with the same verified address open the same wallet; the Journear Passport popup handles every case. Show pending
methods to the user, with a way to sign in and cancel:

```ts
const { methods } = await hana.account(); // [{ provider: 'google' | 'email', status: 'active' | 'pending', effectiveAtMs, root }]
hana.on('linkChanged', ({ provider, status, effectiveAtMs }) => { /* 'pending' | 'active' | 'removed' */ });
button.onclick = () => hana.linkAccount({ method: 'email' }); // in a click; pending for 24 h, then it opens the wallet
```

Passkeys (0.8.0, once Journear turns them on for your app): `hana.login({ method: 'passkey' })` in a click opens the
window on its passkey step; `provider` can be `'passkey'`, and `hana.account()` adds `passkeyRemoval` (null, or
`{ effectiveAtMs, requestedByKind, inForce, final }` while the wallet's passkey is being removed).

### Identity token (for your backend)

```ts
const token = await hana.getIdentityToken(); // ES256 JWT, or null while logged out; no popup, call it anywhere
await fetch('/api/session', { headers: { authorization: `Bearer ${token}` } });
hana.on('identityTokenChanged', (t) => { /* a fresh token, or null after logout or expiry */ });
```

Your backend verifies it against Journear Passport's JWKS (`{iss}/jwks.json`) with any JOSE library, pinned to ES256, checking
`iss`, `aud` (your app id) and `typ: hana-identity+jwt`. It says who the user is in your app (`sub`), which session
this is (`sid`) and which wallets they hold (`wallets`, each proven by its key; Stellar and EVM only, so prove a NEAR
account with `hana.near.signMessage`). Lifetime ≤ 1 h; the SDK caches it
across tabs and refreshes it 5 min before `exp` (`{ maxAgeMs }` for a fresher one). The partner guide has the
verification code.

### Email sharing (0.3.0)

```ts
// In a click handler, synchronously (it opens the Journear Passport window, like login()).
const state = await hana.requestEmailSharing(); // 'granted' | 'declined' | 'dismissed'
hana.on('emailSharingChanged', (s) => { /* 'granted' or 'declined': get a new identity token */ });
```

You see a user's email only after they share it with your app on Journear Passport's sheet (your app's name and their
exact address). Your app's email sharing setting says when Journear Passport asks: off (default), only from `requestEmailSharing()`, or
once at the first login. Once shared, identity tokens carry `email` and `email_verified: true`. The user can stop
sharing on the same sheet or in the approval window; new tokens then have no email. Rejects with
`email_sharing_unavailable` (`data.reason`: `off`, `no_address`, `unavailable`).

### Profile name

```ts
const profile = await hana.getProfile(); // { givenName, familyName } (each string | null), or null while logged out
hana.profile;                            // the same, from the last identity token this page received
hana.on('profileChanged', (p) => { /* the name changed, or null after logout or expiry */ });
```

Users can set a first and last name in Hana and choose which apps see it. A shared name is in the identity token as
`given_name` and `family_name` (each only when set); `getProfile()` reads them from the token `getIdentityToken()`
returns (same `{ maxAgeMs }`, same errors). The page doesn't check the token's signature: show the name, but let your
backend take it from the verified token. A change the user makes reaches your page with the next token, up to about
55 min later (the SDK reuses a token until 5 min before `exp`); `getProfile({ maxAgeMs })` asks for a fresher one.
`profileChanged` fires only when the name differs, not on every new token.

## Your page must

| Requirement | If not |
|---|---|
| Run on one of your app's origins, exactly (pin your dev server's port: Vite `server: { strictPort: true }`) | `vault_unavailable` (`no_answer`, naming the page's origin) |
| Allow the vault origin in CSP `frame-src` | `vault_unavailable` |
| Allow your own EVM / Stellar RPCs in CSP `connect-src` | your RPC calls fail |
| Allow Journear Passport's API origin in CSP `connect-src` if you use `hana.near.relay`, `activate` or `hana.evm.sponsorship` (sandbox-dev: `https://hana-id-api-sandbox-dev.tingtc.workers.dev`) | `api_unavailable` |
| Call `login()` and `eth_requestAccounts` from a click | one extra click (the vault's fallback button); outside a click no window opens, even where popups are allowed (0.5.2). On page load, check `hana.addresses` before asking for an address |
| Not send `Cross-Origin-Opener-Policy: same-origin` | `coop_blocks_popup` |
| Leave the vault's 320×72 px button (bottom right) uncovered | users can't approve |

Not supported: Google Identity Services (One Tap, the Sign in with Google button) on the same page, and in-app
browsers (Instagram, TikTok webviews), where Google refuses to sign in.

## Test keys

A `pk_test_…` app signs only for test networks: any Stellar network but the public one, and the EVM testnets in
`TEST_EVM_CHAINS` (Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Sonic testnets, BNB testnet, Amoy, Fuji,
Holesky, Hoodi, local 31337/1337), and NEAR testnet. Anything a mainnet would accept is refused with `4100`
(`data.reason: 'mainnet_not_allowed'`) before any popup. Raw signing is never available to test apps.

Journear's own sandbox mainnet demo (not available to partner apps) shows on the client as `hana.mainnetDemo` (its rules
and the prices it values with, `null` when off or not known yet) and `hana.mainnetDemoKnown` (true once `hana.ready`
resolved, so a null then means off); `mainnetDemoChanged` tells you when either changes. See the partner guide's
section 12. Sonic mainnet (146) is built into it but off: `evmChains` names 146 only when a Journear build switches it
on and the page's SDK is 0.10.0 or later.

## Errors

Methods reject with `HanaError { code, message, data? }`; the EIP-1193 provider uses `ProviderRpcError` with numeric
codes (the string code in `data.code`). An error from the Journear Passport API carries its request ID
(`error.requestId`, `data.requestId`): send it to Journear with the user's Support ID (`hana.supportId`) when you report a problem. The common ones: `4001` the user rejected or closed the popup; `4100` not
logged in or not allowed (`data.reason`); `4900` the vault is gone, or with `data.reason: 'signed_out'` Journear Passport signed this
device out (the `disconnect` event then has `reason: 'signed_out'` too): ask the user to log in again, no reload; `4902` chain not in `evm.chains`;
`vault_unavailable` (`data.reason`; `no_answer` when the page's origin isn't one of your app's origins), `popup_blocked`,
`login_timeout`, `rate_limited`, `login_cancelled` (the user closed the window or you cancelled; with `data.reason:
'link_remove'` the user removed a linked sign-in method: not a failure, so show `userMessage` as information). NEAR
refusals carry `data.reason` (`near_key_unknown`: call `activate()` first; right after it, Journear Passport waits up
to about 10 s for the new account to show on NEAR before this refusal; `near_account_unrecorded` from the relay
just after a login: retry for about 20 s). `delegate_nonce_used` from the relay: nothing was sent. This nonce, or a
later one, was already used (another tab, an earlier try, or this same action sent before). Check whether the call
already ran; if not, build a new delegate action with a nonce above `data.accessKeyNonce` and ask the user to approve
it.

To show an error to your user, use `error.userMessage` (SDK 0.5.0) on a `HanaError`, `HanaSponsorError` or
`ProviderRpcError`: a plain sentence worked out from `code` and `data.reason` alone ("You rejected this in Journear
Passport, or closed it. Nothing was approved."), safe to show as text. `message` is for you and your logs. viem,
wagmi and ethers keep the provider's error as `cause`; for a code read elsewhere (SWK's `ext[0]`), call
`userMessageFor(code, data)` (a third argument, `'near_relay'`, for a NEAR relay reason that a sponsored action
shares). Match on `code` and `data.reason`, never on either text.

## More

The Journear Passport partner guide (ask Journear for the current copy) covers the partner portal, events, sessions, key export,
auto-approve policies, your own Google client, NEAR and Journear Passport's relay, gas sponsorship, what your users see
in Journear Passport's windows, the identity token's verification and every error code. React bindings:
`@hana-id/react`. Sodax wallet providers: `@hana-id/sodax`.
