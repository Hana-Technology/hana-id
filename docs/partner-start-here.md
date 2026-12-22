# Journear Passport: start here (testnet pilot)

Journear Passport gives each of your users a Stellar wallet and an EVM wallet (and, with SDK 0.4.0, a NEAR account) when they
sign in with Google or with a code sent to their email. There is no extension and no seed phrase. Keys never reach your page: they stay in a hidden Journear Passport frame,
and every signature needs the user's Approve in a Journear Passport window. This page is the short version. The integration guide
(`integration.md`, sent with the SDK) has the detail; each step below names the guide's section.

> **Renamed.** Hana ID is now called **Journear Passport** (the company, Journear; the users' own page, Passport Home).
> Only the names you and your users read changed. The packages (`@hana-id/*`), the API (`createHana`, `HanaError`,
> `hana.*`), error codes, event names and the addresses below keep their old names, so no code change is needed.
> Match on error codes, never on messages.

Last verified against code with every change.

> **This environment, `sandbox-dev`, is testnet only.** Its wallets are test wallets: until Journear Passport's address
> freeze, Journear may still change how keys are made, which gives every user new addresses. Never keep real funds in them. A test
> app (`pk_test_…`) signs for test networks only.

## What to send Journear

- **The app's name**, as your users will see it in Journear Passport's windows ("Signing in to {name}"). It can't look
  like a web address or a wallet address, contain "Journear" or "Passport Home", or have a word starting with "Hana"
  (guide section 1, "App names").
- **Every origin the app runs on**, exactly: scheme, host and port, no path. For development, for example
  `http://localhost:5173` (`http://localhost:5174` is a different origin). At most 20 per app.
- **The Google account of each person who will own your organisation** (up to 5). Each gets an emailed invite and signs
  in to the partner console with that Google account. Journear adds these accounts to its Google test list (below),
  without which Google blocks the console sign-in. The owners Journear registers can change your app's security settings,
  and stay able to until another owner removes them, even after leaving your organisation: name only people who should.
- **A security contact**: an email address for the security notices ("What to expect on testnet"). The owner's own
  address is fine.
- **Which sign-in your users will use**: email for now (below).

## Sign-in for your testers: use email for now

Journear's shared Google sign-in is in Google's testing mode: Google lets through only the accounts Journear adds to its list
by hand, and shows anyone else "Access blocked: … has not completed the Google verification process". So for your
testers, use **email sign-in**: they type their address in Journear Passport's window and get a 6-digit code.

An owner turns it on in the partner console: **Apps**, your app, the **Email login** tab. It shows a **Status** and two
steps. Each step's button, **Review and confirm with Google**, opens a confirmation page: click **Confirm with
Google**, sign in with your console account, and the page says **Done.** with **Back to Email login**, which returns
to the tab.

1. **Turn email login on for this app.** In force at once. Status: **One step left**.
2. **Add email sign-in to your wallet settings** (your scope). Only an on-chain owner (one of the owners Journear
   registered) can do this step. Status: **Waiting period**, with "You can execute this from" and the time: everyone
   waits 1 minute on sandbox-dev, so other owners could cancel it. Leave the tab open: at that time it checks again by
   itself (no reload needed), the status turns to **Ready to execute**, and any owner clicks **Execute the change**.
   Status: **On**.

Until both are done, email isn't offered (`login_method_unavailable`). With email on, `hana.login()` lets the user
choose Google or email; `hana.login({ method: 'email' })` skips the choice, so testers never reach Google's block.
Your own Google client is an option for later (guide section 6).

## What you get back

- **The invite email**, "You're invited to {organisation} on Journear Passport": click **Sign in with Google to accept** with the
  Google account it was sent to. The link works once, for that address only, for 7 days from when Journear created it.
- **The partner console**: `https://hana-id-console-sandbox-dev.tingtc.workers.dev` (later visits:
  **Sign in with Google** at `/signin`). This address will change when Journear moves to its permanent addresses.
- **Your app's page** (console, **Apps**): the **App ID** and the **Publishable key** (`pk_test_…`), each with **Copy**,
  and a **Getting started** checklist on its Overview.
- **The SDK**: four files, `hana-id-core-<version>.tgz`, `hana-id-web-…`, `hana-id-react-…` and `hana-id-sodax-…`, and
  `SHA256SUMS`. **The GitHub release isn't out yet: until it is, Journear sends you the four files.** They will be a GitHub release (marked pre-release) on `https://github.com/Hana-Technology/hana-id/releases`
  (tag `sdk-v<version>`); Journear may also send the files directly. The packages go on npm from 0.10.0, once it is published
  (then `npm install @hana-id/core @hana-id/web`); until then never install them by name: use the files or the release
  addresses below. Check the
  files before installing: download them with `SHA256SUMS`, run `shasum -a 256 -c SHA256SUMS` in their folder (every
  line must end in `OK`), and compare the sums with the copy Journear sends you by email or chat. The release page
  alone is not enough: the second copy is what catches a swapped file.
- **The sample app** (Vite, React, TypeScript), on `http://localhost:5173`: ask for that origin. Its Connect, Wallet,
  Sign and Identity token pages work with your test key. Its mainnet steps (the USDC trustline, the Sodax swap) need
  the **mainnet demo**: real funds on test keys, at most $9.99 per transaction, on Base, Arbitrum and Stellar's public
  network, each request through Journear Passport's window. It is off for every app unless Journear switches it on for
  that test app (you can't set it in the console): ask Journear. Journear switches it on for the Sodax pilot's app. While it
  is off, those steps stop at "Mainnet signing is off for this app". Keep less than $10 in a demo wallet.
  With SDK 0.5.0 its Sign page also has "Check in with no network fee", shown only once Journear turns gas
  sponsorship on for your app.

## Your first sign-in

1. **Install** the files together: `npm install ./hana-id-core-<version>.tgz ./hana-id-web-<version>.tgz`, plus react
   and sodax if you use them. Commit them and depend on them by path (guide section 2).
   Or install from the release without downloading, all four (or the ones you use) in one command, each address being
   `https://github.com/Hana-Technology/hana-id/releases/download/sdk-v<version>/hana-id-<package>-<version>.tgz`:
   `npm install <core address> <web address>`, plus react and sodax if you use them. Check the files first, as above.
   **With pnpm**, also add `overrides` for `@hana-id/core` and `@hana-id/web` in your `package.json`, set to the same
   two addresses: `"pnpm": { "overrides": { "@hana-id/core": "<core address>", "@hana-id/web": "<web address>" } }`
   (in `pnpm-workspace.yaml`, a top-level `overrides:` with the same two lines). Without them, pnpm fetches those two
   from public npm, where nothing of ours is published yet: it fails, or worse, installs a package that isn't ours. npm
   uses the addresses you listed, so it needs no overrides.
2. **Create the client** once per page: `createHana({ publishableKey: 'pk_test_…', environment: 'sandbox-dev' })`
   (guide section 3).
3. **Call `hana.login()` in a click handler**, before any `await`, so the browser lets Journear Passport open its window
   (guide section 4). Signing calls go in the click too (guide section 8).
4. **Your page**: allow `https://hana-id-vault-sandbox-dev.tingtc.workers.dev` in your CSP `frame-src`, allow popups,
   don't send `Cross-Origin-Opener-Policy: same-origin`, and pin your dev server's port (guide sections 3 and 5).

If `hana.ready` rejects with `vault_unavailable` and `data.reason: 'no_answer'` (after about 3 seconds), the page's
origin isn't exactly one of the app's active origins: compare `error.data.origin` with the **Web addresses (origins)** tab.

## SDK 0.5.0: what changes for you

**Start on SDK 0.10.0.** It isn't published on npm yet: until it is, use the release files Journear sends you
(above), and install from npm by name only once Journear tells you it is published. If you are still on 0.4.x, your
code builds with 0.5.0 as it is, and the guide's section 2 has the steps for each release after it ("Upgrading from
0.4.x to 0.5.0" up to "Upgrading from 0.9.0 to 0.10.0"). What changed for you at 0.5.0:

- **Show `error.userMessage`** to your users, never `error.message`. It is one or two plain sentences: what happened,
  whether anything was done, and what to do. Keep matching on `code` and `data.reason` (guide section 13).
- **A stopped sign-in is not a failure.** `login()` rejects with `login_cancelled` when the user closes the window. With
  `data.reason: 'link_remove'`, the user chose to remove a sign-in method that was linked to someone's wallet: show
  `userMessage` as information (guide section 4, "When sign-in doesn't finish").
- **Gas sponsorship** (sponsored actions, `hana.evm.sendSponsored`): Journear pays the network fee for contract calls
  your users approve. Off by default, Base Sepolia only, and not live yet. Ask Journear to turn gas sponsorship on for
  your app and to add your contract's functions. Your users never read "gas": they see a free network fee. Check
  `hana.evm.sponsorship(84532)` before you show a "free" button (guide section 8).
- **Batches with viem or wagmi** (`sendCalls`): on a network without gas sponsorship they now fail with `5710`
  instead of `4200`, so viem's `experimental_fallback` no longer sends ordinary transactions instead. Check
  `getCapabilities` first.
- **Journear Passport's windows** look the same in every app and you can't change them. The guide's section 8, "What
  your users see", describes them for your support team.

## What to expect on testnet

**Changes are announced before they count.** Adding an origin (or an auto-approve policy) is confirmed with Google,
then announced by email to your security contacts and to Journear within about 5 minutes. The **Web addresses (origins)** tab shows each
step. It then takes effect:

- **at once**, when announced, for a `http://localhost:<port>` origin (or `http://localhost:*`) on a test app, and for
  any change while nobody has signed in yet and none of your origins has been active (the origins Journear adds when it
  creates your app usually take effect this way);
- **otherwise 1 minute after the announcement** (24 hours in production). Removing an origin is immediate.

**The emails you will receive** (from `team@hanawallet.io`; on testnet the subject starts with `[SANDBOX]`):

| Email | What it is for |
|---|---|
| "New allowed origin proposed for {app}" (or "Auto-approve policy proposed") | A change that isn't in force yet, with a **Cancel this change** button. Cancel it if you didn't expect it: the page asks you to confirm, and opening the link alone changes nothing |
| "Changes to your apps" | A digest of changes already in force or done (an origin in force, a key created, a setting changed) |
| "Console activity" | Members, invites and organisation settings that changed |
| "Security events were recorded" | Something Journear Passport's systems flagged. Reply, or tell your Journear contact, if it is unexpected |
| Others | Someone invited to your organisation, "Email login turned on for {app}", a change to your scope proposed or made on chain |

**Never fund a test app's addresses on mainnet.** Your test app's wallets (Stellar, EVM and NEAR) use keys from Journear Passport's
testnet MPC, which can be reset or lost. Keep them on test networks, and tell your testers the same: a NEAR signature
your test app collects names no network, so a copy kept somewhere could be used on mainnet later if that address held
funds there.

**Journear never asks you to approve anything from an email.** An email only tells you, or lets you cancel. Approving
happens in the console, after a fresh Google sign-in.

**Sessions.** Users stay signed in for about a day, even across reloads and tabs. You can shorten this on
**Login & sessions**. On shared computers, choose shorter. A user can also sign a device out from Passport Home, Journear Passport's own page at
`https://hana-id-auth-sandbox-dev.tingtc.workers.dev/home` (nothing links to it yet, so users go to that address; it
will change with Journear's permanent addresses). Your open tab then shows signed out within about a minute (a few minutes
in a tab nobody is using), with `disconnect` and `reason: 'signed_out'` (SDK 0.3.1 or later). Show "You were signed
out, sign in again"; no reload is needed (guide section 3).

## What you do, and what Journear does

**You, in the partner console**: origins; keys (create, rotate, revoke); email login; **Login & sessions** (session
limits, email sharing); **Signing** (the auto-approve policy); **Branding** (name and logo); **Suspend**; **Members**
(invite owners and viewers); **Users** (find a user by wallet address, User ID or Support ID); **Usage**;
**Statements**; **Audit**. Changes that matter ask you to **Confirm with Google**. Origins, policies and email login's
second step need an on-chain owner (an account allowed to change your app's wallet settings); anyone else sees a note
saying whom to ask, or, if none of your owners is one, to contact Journear, which adds web addresses for you for now
(they become active after the security delay, up to 24 hours). The **Wallet settings** page lists your on-chain owners.

**Journear, during the pilot**: creates your organisation and your apps, registers your scope (the on-chain record that
holds your users' wallets and names your on-chain owners; the console calls it your **wallet settings**), sets your security contacts and adds Google test users.

**Optional, from SDK 0.7.0:** your page can show a returning user's addresses a few seconds sooner, while they finish
signing in. Ask Journear to switch this on for your app. Until an address is confirmed, show it shortened, don't offer
a copy button, and never use it as a deposit address. See section 4 of the guide.

**Later, from SDK 0.8.0:** your users can sign in with a passkey (Face ID, a fingerprint or a screen lock). It is off
for now: it works only once Journear switches it on for your environment and your app. See the guide's 0.8.0 release
notes (section 2).

**From SDK 0.9.0:** a `4001` says why it wasn't signed in `error.data.reason` (`rejected`, `window_closed` or
`timed_out`; it can be missing). Solana and Sui addresses come later: they are off until Journear switches them on.
See the guide's 0.9.0 release notes (section 2).

**From SDK 0.10.0:** nothing to change. Solana and Sui mainnet are for Journear's own demo only: your app's mainnet
requests are still refused. See the guide's 0.10.0 release notes (section 2).

## Limits worth knowing in the first week

- **Test networks only**: the Stellar testnet, NEAR testnet and EVM testnets such as Sepolia, Base Sepolia and Sonic testnet
  (guide section 12 lists them). A mainnet request fails with `4100` and `data.reason: 'mainnet_not_allowed'`. Sodax
  runs on mainnet only, so with a test app you can quote and build Sodax intents but not sign them. A test app never
  has raw signing.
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
- **The invite link**: one use, 7 days. **Console sessions**: 12 hours, ending after 2 hours without activity.

## Getting help

- **Support ID** (`HANA-XXXX-XXXX`): a user sees it in Journear Passport's approval window under Show details, and on Passport Home
  (on your app's page there).
  Your page has it as `hana.supportId`: show it where your users look for help. The console's **Users** page finds a
  user by it.
- **Request ID**: on an error that came from Journear Passport's API, `error.requestId` in the SDK; on every row of the console's
  **Audit** page.
- Send your Journear contact the Support ID, the request ID, the error `code` and `data.reason`, when it happened (with
  the time zone) and the app. Neither ID is a secret: nobody can act on a wallet with them.
- **A user who reports an address warning from Passport Home** (its records show a different address, or it stopped
  because the wallet doesn't match): forward it to your Journear contact at once, with the user's Support ID (the
  guide's section 4, "Support ID").
- **A user whose email code doesn't arrive**, or who sees "Too many attempts": the guide's section 13 ("A user who can't
  get an email code") says what to tell them: the spam folder, Resend, waiting until 00:00 UTC, and what to send
  Journear. Journear can then mail the address a one-time link that unlocks it or starts its codes again.
