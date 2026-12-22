# @hana-id/react

React bindings for Journear Passport (`@hana-id/web`): `HanaProvider`, `useHana`, `useWallet`, `useIdentityToken`,
`useEmailSharing` and `useProfile`. React 18 and 19.

> **Renamed.** Hana ID is now called **Journear Passport**. Only the names you and your users read changed (error
> messages among them). The package names (`@hana-id/*`), the API (`HanaProvider`, `useHana`, `HanaError`,
> `createHana`, `hana.*`), error codes and event names are unchanged, so no code change is needed.

> **Testnet only** for now. Don't keep real funds in these wallets.

## Install

Install next to your React, with the same version of every `@hana-id` package.

```sh
npm install @hana-id/core @hana-id/web @hana-id/react
```

Peer dependency: `react` `^18.0.0 || ^19.0.0` (tested with 18.3.1 and 19.3.1). ESM only, with TypeScript
declarations.

## Use

```tsx
import { HanaProvider, useEmailSharing, useHana, useIdentityToken, useMainnetDemo, useProfile, useWallet } from '@hana-id/react';

const config = {
  publishableKey: 'pk_test_…', // your app's page in the Journear Passport partner portal (header: Publishable key)
  environment: 'sandbox-dev',  // a Journear Passport deployment built into @hana-id/web (HANA_ENVIRONMENTS)
  evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 }, // optional
  stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },                         // optional
};

export function Root() {
  return (
    <HanaProvider config={config}>
      <App />
    </HanaProvider>
  );
}

function SignIn() {
  const { status, addresses, error, login, logout, exportKey } = useHana();
  // login must run in the onClick, with no await before it; it takes hana.login()'s options
  return (
    <>
      <button onClick={login}>Sign in</button>
      <button onClick={() => login({ method: 'email' })}>Continue with email</button>
    </>
  );
}

const { address, signer } = useWallet('stellar'); // signer is hana.stellar
const { address, provider } = useWallet('evm');   // provider is hana.ethereum (EIP-1193)
const { identityToken, refresh, error } = useIdentityToken(); // a JWT for your backend, kept fresh while visible
const { request, state, error } = useEmailSharing();          // <button onClick={request}>: Journear's email sharing sheet (0.3.0)
const { profile, refresh, error } = useProfile();             // the name the user shared: { givenName, familyName } or null
const { demo, known } = useMainnetDemo();                     // Journear's sandbox mainnet demo: off, not known yet, or on
```

- `HanaProvider` creates one client, also under strict mode, and destroys it on unmount. It reads `config` once; to
  switch app or environment, remount it (a `key`). A config `createHana` refuses (unknown environment, malformed
  key) throws from its render, to your error boundary.
- `login(options)` passes `{ method: 'google' | 'email' | 'passkey', emailHint }` to `hana.login()` (`'passkey'`
  from 0.8.0); the event `onClick={login}` passes is ignored (SDK releases after 0.2.0; 0.2.0's `login` ignores every
  argument, so use `useHana().client.login({ method })` there).
- A failed login (`4001`, `popup_blocked`, `login_cancelled`, …) lands in `useHana().error` (a `HanaError`; one from
  the Journear Passport API has `error.requestId`, to send Journear with `useHana().supportId`), and the promise
  `login()` returns is already marked handled, so `onClick={login}` never raises an unhandled rejection. `logout()`
  and `exportKey()` reject as usual: handle them.
- `useHana().loginStage` (0.7.0) is the running sign-in's last step (`loginProgress`), else null: `wallet_found` (a
  returning wallet was recognised) or `wallet_new` (a first sign-in) come after `chain`, for wording the wait ("Loading
  your wallet…" / "Creating your wallet…"); `passkey` (0.8.0) while the user's device asks for their passkey.
  Information only: the sign-in can still fail, and no step carries an address.
- Passkeys (0.8.0) have no hook of their own: `login({ method: 'passkey' })` opens Journear's window on its passkey
  step, and `useHana().client?.account()` reports `passkeyRemoval` for a wallet made with a passkey (the partner
  guide's section 4).
- `useHana().walletLoading` (0.7.0) is `hana.walletLoading`: true while the wallet loads (the sign-in window has
  done its part, the sign-in has not ended). One render per change. `useHana().walletReady()` is
  `hana.walletReady()`: the addresses once there is a wallet; it opens nothing.
- `useHana().client` is the underlying `HanaClient`, for what the hooks don't wrap (events, auto-approve,
  `revokeOtherDevices`, NEAR, and 0.5.0's gas sponsorship for EVM actions: `client.evm.sponsorship()` and
  `client.evm.sendSponsored()`, not live yet).
- To show an error to your user, use `error.userMessage` (0.5.0), never `error.message`. A `login_cancelled` in
  `useHana().error` is usually the user closing the window; with `data.reason: 'link_remove'` they removed a linked
  sign-in method. Neither is a failure.
- NEAR (0.4.0) has no hook yet: `useWallet` and `useHana().exportKey` take `'stellar'` and `'evm'` only. The account
  is `useHana().addresses?.near`; sign and relay with `useHana().client?.near` and export with
  `client.exportKey('near')` (the partner guide's section 8).
- `useMainnetDemo()` returns `{ demo, known }` for Journear's own sandbox mainnet demo (not available to partner apps):
  `demo` is `hana.mainnetDemo` (its rules and the prices it values with, `demo.prices.assets.ETH.usd` …) or null, and
  `known` is false until the client is ready, so `known && !demo` means off and `!known` means not known yet.
- `useProfile()` returns `{ profile, refresh, error }`: `profile` is `hana.profile` (the name in the current
  identity token, each part null when not shared; null while logged out) and re-renders only when the name changes.
  Like `useIdentityToken` it gets a token once logged in and keeps it fresh while the page is visible, so a name the
  user changes in Hana arrives within about 55 min, sooner with `refresh({ maxAgeMs })`. For display: your backend
  takes the name from the verified token.
- Server rendering (Next.js): the modules are `'use client'` and the client is created in an effect, so a server
  render shows the initial state (`status: 'unlocking'`, no addresses, `signer`/`provider` null) and never touches
  `window`.

Your page's requirements (origins, CSP `frame-src`, popups, COOP), test-network limits and error codes are in the
`@hana-id/web` README. The Journear Passport partner guide (ask Journear for the current copy) has the rest, the partner portal included.

## Licence

This package is Apache-2.0 (see `LICENSE`). It depends on `@hana-id/core`, which is under the Business Source License 1.1:
free to build and test with on test networks; for real-money use, talk to Hana Tech Pty Ltd. Core's LICENSE file has the
exact terms.
