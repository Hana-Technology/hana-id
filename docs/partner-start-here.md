# Journear Passport: start here (testnet pilot)

Journear Passport gives each of your users a Stellar wallet and an EVM wallet (and, with SDK 0.4.0, a NEAR account) when they
sign in with a code sent to their email. There is no extension and no seed phrase. Keys never reach your page: they stay in a hidden Journear Passport frame,
and every signature needs the user's Approve in a Journear Passport window. This page is the short version. The integration guide
(`integration.md`) has the detail; each step below names the guide's section.

> **Renamed.** Hana ID is now called **Journear Passport** (the company, Journear; the users' own page, Passport Home).
> Only the names you and your users read changed. The packages (`@hana-id/*`), the API (`createHana`, `HanaError`,
> `hana.*`), error codes, event names and the addresses below keep their old names, so no code change is needed.
> Match on error codes, never on messages.

Last verified against code with every change.

> **This environment, `sandbox-dev`, is testnet only.** Its wallets are test wallets: until Journear Passport's address
> freeze, Journear may still change how keys are made, which gives every user new addresses. Never keep real funds in them. A test
> app (`pk_test_…`) signs for test networks only. One exception: the Sodax pilot's app can sign real swaps, up to $9.99
> each; keep less than $10 in its wallets.

## What to send Journear

Email your Journear contact:

- **The app's name**, as your users will see it in Journear Passport's windows ("Signing in to {name}"). It can't look
  like a web address or a wallet address, contain "Journear" or "Passport Home", or have a word starting with "Hana"
  (guide section 1, "App names").
- **Every origin the app runs on**, exactly: scheme, host and port, no path. For development, for example
  `http://localhost:5173` (`http://localhost:5174` is a different origin), or `http://localhost:*` for every port. At
  most 20 per app.
- **A security contact**: an email address for the security notices ("What to expect on testnet").

**Sign-in.** Your users type their email address and a 6-digit code. We turn this on for you; there is nothing to set
up. Want other sign-in methods? Read section 6 of the guide first.

## What you get back

Journear answers your email with:

- The **App ID** (`app_…`, for your backend) and the **Publishable key** (`pk_test_…`, for your page). Wait for the key:
  a made-up one stops your page from starting.

You can already get:

- **The SDK**: on npm. `npm install @hana-id/core @hana-id/web`. Use the same version of every `@hana-id` package. React
  is optional: `npm install @hana-id/react`. Sodax needs a few more packages (guide section 2).
- **The [sample app](https://github.com/Hana-Technology/hana-id-sodax-sample)** (Vite, React, TypeScript), on
  `http://localhost:5173`: ask for that origin. Its Connect, Wallet, Sign and Identity token pages work with your test
  key. Its Sodax page swaps real money: Journear switches that on for the Sodax pilot's app only ("Limits" below). For
  other apps it stops at "Mainnet signing is off for this app".

## Your first sign-in

1. **Create the client** once per page: `createHana({ publishableKey: 'pk_test_…', environment: 'sandbox-dev' })`
   with the key Journear sent you (guide section 3).
2. **Call `hana.login()` in a click handler**, before any `await`, so the browser lets Journear Passport open its window
   (guide section 4). Signing calls go in the click too (guide section 8).
3. **Your page**: allow `https://hana-id-vault-sandbox-dev.tingtc.workers.dev` in your CSP `frame-src`, allow popups,
   don't send `Cross-Origin-Opener-Policy: same-origin`, and pin your dev server's port (guide sections 3 and 5).
4. **On an error**, show your user `error.userMessage`, never `error.message` (guide section 13). `login_cancelled` means
   the user closed the window: it isn't a failure (guide section 4).

To send a first test transaction, the wallet needs a little [test ETH on Base
Sepolia](https://docs.base.org/base-chain/tools/network-faucets).

If `hana.ready` rejects with `vault_unavailable` and `data.reason: 'no_answer'` (after about 3 seconds), the page's
origin isn't exactly one of the app's active origins: compare `error.data.origin` with the web
addresses you sent us.

## What to expect on testnet

**A new origin.** Send it to Journear: we add it. An email announces it to your security contacts within about 5
minutes, and it works at most 1 minute after the announcement (24 hours in production), localhost too. An auto-approve
policy goes the same way. Removing an origin is immediate.

**The emails you will receive** (from `team@hanawallet.io`; on testnet the subject starts with `[SANDBOX]`):

| Email | What it is for |
|---|---|
| "New allowed origin proposed for {app}" (or "Auto-approve policy proposed") | A change that isn't in force yet, with a **Cancel this change** button. Cancel it if you didn't expect it: the page asks you to confirm, and opening the link alone changes nothing |
| "Changes to your apps" | A digest of changes already in force or done (an origin in force, a key created, a setting changed) |
| "Console activity" | Members, invites and organisation settings that changed |
| "Security events were recorded" | Something Journear Passport's systems flagged. Reply, or tell your Journear contact, if it is unexpected |
| Others | Someone invited to your organisation, "Email login turned on for {app}", a change to your scope proposed or made on chain |

**Never fund a test app's addresses on mainnet** (the Sodax pilot: less than $10). Your test app's wallets (Stellar, EVM and NEAR) use keys from Journear Passport's
testnet MPC, which can be reset or lost. Keep them on test networks, and tell your testers the same: a NEAR signature
your test app collects names no network, so a copy kept somewhere could be used on mainnet later if that address held
funds there.

**Journear never asks you to approve anything from an email.** An email only tells you, or lets you cancel.

**Sessions.** Users stay signed in for about a day, even across reloads and tabs. Journear can make this shorter: tell
us. On shared computers, choose shorter. A user can also sign a device out from Passport Home, Journear Passport's own page at
`https://hana-id-auth-sandbox-dev.tingtc.workers.dev/home` (nothing links to it yet, so users go to that address; it
will change with Journear's permanent addresses). Your open tab then shows signed out within about a minute (a few minutes
in a tab nobody is using), with `disconnect` and `reason: 'signed_out'` (SDK 0.3.1 or later). Show "You were signed
out, sign in again"; no reload is needed (guide section 3).

## What you do, and what Journear does

**You**: tell us what to change (origins, name, logo, keys, session limits). You need no account with us.

**Journear, during the pilot**: creates your organisation and your apps, registers your scope (the on-chain record that
holds your users' wallets), sets your security contacts and makes the changes you ask for.

**Optional:** your page can show a returning user's addresses a few seconds sooner, while they finish
signing in. Ask Journear to switch this on for your app. Until an address is confirmed, show it shortened, don't offer
a copy button, and never use it as a deposit address. See section 4 of the guide.

## Limits worth knowing in the first week

- **Test networks only**: the Stellar testnet, NEAR testnet and EVM testnets such as Sepolia, Base Sepolia and Sonic testnet
  (guide section 12 lists them). A mainnet request fails with `4100` and `data.reason: 'mainnet_not_allowed'`. A test
  app never has raw signing.
- **Sodax** runs on mainnet only. The Sodax pilot's app can sign real swaps, up to $9.99 each, fee included, on Base,
  Arbitrum, Sonic and Stellar's public network, once Journear has switched that on. Other test apps can get quotes and
  build swaps, but not sign them (guide sections 11 and 12).
- **NEAR gasless calls** go through Journear Passport's relay on testnet, which pays the gas for calls with no deposit
  to the contracts Journear has allowlisted (today only Journear's two demos: the guestbook and the passport
  stamps). To relay calls to your own contract, send Journear its account name. Every NEAR request asks the user in a
  Journear Passport window: none is approved automatically (guide section 8, NEAR).
- **Email codes**: a code lasts 10 minutes and allows 5 wrong tries, with up to 2 resends 30 seconds apart. Each app
  can send about 100 code emails a day (resends count), within a daily total of about 330 every app on sandbox-dev
  shares; past it, email sign-in answers `rate_limited` until 00:00 UTC. One IP address can start 10 sign-ins in 10
  minutes and 30 a day (a team behind one office address shares them).
- **Sign-ins**: 20 a minute per app from one IP address (a team testing from one office shares it), 60 a minute per app.
- **Key export**: 3 an hour per user and app. **Identity tokens**: 10 a minute per session.

## Getting help

- **Support ID** (`HANA-XXXX-XXXX`): a user sees it in Journear Passport's approval window under More details, and on Passport Home
  (on your app's page there).
  Your page has it as `hana.supportId`: show it where your users look for help.
- **Request ID**: on an error that came from Journear Passport's API, `error.requestId` in the SDK.
- Send your Journear contact the Support ID, the request ID, the error `code` and `data.reason`, when it happened (with
  the time zone) and the app. Neither ID is a secret: nobody can act on a wallet with them.
- **A user who reports an address warning from Passport Home** (its records show a different address, or it stopped
  because the wallet doesn't match): forward it to your Journear contact at once, with the user's Support ID (the
  guide's section 4, "Support ID").
- **A user whose email code doesn't arrive**, or who sees "Too many attempts": the guide's section 13 ("A user who can't
  get an email code") says what to tell them: the spam folder, Resend, waiting until 00:00 UTC, and what to send
  Journear. Journear can then mail the address a one-time link that unlocks it or starts its codes again.
