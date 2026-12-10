### D909. One wallet across every Sodax partner site; who vouches for their web addresses is parked; Sodax's other chains are planned, not excluded
- Date 2026-11-24 · Status: **the shared wallet decided by the Tech Lead 2026-11-24**; the long run chain coverage is
  **the Tech Lead's direction 2026-11-24** ("we'll possibly need to cover as many chains that Sodax supports as
  possible in the long run"), with no dates; everything else **investigated, not built** · Built: nothing ·
  Relates to D39, D51, D99, D235, D428, D429, D436, D492, D706, D708, D720, D774, D776
- **Decided** (the Tech Lead, 2026-11-24): Sodax partners get **one wallet across all their sites**: one app per Sodax
  partner, every app in Sodax's organisation and on Sodax's one scope. A user who signs in with the same Google
  account (or email) on two Sodax partner sites gets the same Stellar, EVM and NEAR addresses on both. Test and live
  apps never share a scope (D51), so this is one test scope now and a separate live scope, with different addresses,
  later.
- **Direction** (the Tech Lead, 2026-11-24): cover as many of Sodax's chains as possible in the long run, no dates.
  Every Sodax chain we don't cover is listed as planned, not as an exclusion; order and cost in
  `docs/sodax-sdk-integration.md` ("Chains").
- **Parked:** who vouches for each partner's web address (the allowed origin that lets a site use the shared wallet),
  until it is settled with Sodax.
- **Standing decisions, written down here:** auto-approved Sodax swaps stay deferred (D708). The Tech Lead,
  2026-11-12: NEAR is not planned for the Sodax swap (first written here).
- **Verified on 2026-11-24** (a scratch page with `@sodax/wallet-sdk-react` 2.2.0, `@sodax/sdk` 2.2.0 and our SDK
  from this branch's sources, on the local stack at port base 4930, driven by Playwright in Chromium with the pretend
  Google; every request to a non-loopback host was answered locally or blocked, none was made and nothing was
  broadcast; the harness stays out of the repository because it is a one-off check against a third-party package,
  not a product test). Each point says whether it was tested, read in Sodax's 2.2.0 source, or inferred:
  1. **EVM needs no Sodax-specific code** (tested): once `createHana({ evm })` runs, Sodax's wallet list shows
     "Journear Passport" with its icon, also when the SDK is created 2 s after Sodax's kit mounted (our client
     announces itself when created and on every EIP-6963 request; wagmi keeps listening). Sodax's own connect opens
     our sign-in; Sodax's own `EvmWalletProvider` sends through our provider. A test key on Base (8453) is refused
     with `4100` before any window; a test app with the mainnet demo on shows the approval with the red banner, and a
     reject comes back to Sodax as `4001`.
  2. **Stellar needs code in Sodax's kit.** Read in 2.2.0's source: Sodax's `StellarXService` builds its own Stellar
     Wallets Kit 1.9.5 with `allowAllModules()` and takes no option to add a module; its discovery runs at 0, 100 and
     500 ms. Tested: a connector passed in `config.STELLAR.connectors` is replaced by that discovery; pushing
     `HanaIdModule` into the kit's private module list before discovery made "Journear Passport" appear, and then
     connect and Sodax's `StellarWalletProvider` worked; pushed 2 s later, it never appeared. Tested: in both cases
     tried (a test key's public-network refusal, and the user's Reject in a demo approval) Sodax's Stellar provider
     reported "Failed to sign transaction" and dropped our error code.
  3. **The shared wallet works as decided** (tested): two test apps on one scope, on two origins: the same Google
     account got the same EVM and Stellar addresses on both. Read in our code: nothing in the sign-in or approval
     windows says the wallet is shared with other sites; only Passport Home lists the apps that use a wallet.
  4. **Not on npm** (tested): `@hana-id/core`, `web` and `sodax` answer 404 on the public registry (D706 keeps
     tarballs). Measured: our SDK adds about 114 kB minified (36 kB gzip) for `createHana`, the Stellar Wallets Kit
     module and the Sodax adapters; our test page with Sodax's wallet kit was 11.3 MB minified.
  5. **No service-to-service API exists** (read in our code): apps are created only by Journear staff
     (`AdminRpc.createApp`, the admin CLI); a partner's origin additions need an on-chain owner's fresh Google sign-in
     (the console's step-up).
  6. **The mainnet demo** (read in our code) is a staff switch per test app in a dev testnet env (sandbox-dev is one),
     Base and Stellar's public network only, $9.99 per transaction, no daily cap, never auto-approved. Nothing stops
     staff switching it on for many apps of one scope; on a shared wallet that puts one wallet's real funds within
     reach of every such site.
- **Recommended, for the Tech Lead to decide:** keep the mainnet demo a staff switch per partner app, out of Sodax's
  portal switch (D428 rejected letting partners set it); build the service API only once origin vouching is settled.
- Address impact: none now. The one secret the NEAR MPC gives each user is enough to derive a key on every curve a
  Sodax chain needs (HKDF derives the keys from it, in the browser). Each new chain adds a new (name, curve) pair: no
  existing address moves, but that pair's name, curve and key rule are final from the day it ships (from the address
  freeze if it ships before it). Bitcoin's Taproot rule and whether Injective reuses the EVM key are part of what
  becomes final. To be called out when built (CLAUDE.md).

