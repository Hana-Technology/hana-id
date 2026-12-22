# Integrating Journear Passport (partner guide)

Journear Passport gives your users a Stellar, an EVM and a NEAR wallet when they sign in, with no extension or seed phrase.
You add the SDK to your web app, users click your "Sign in" button, and you sign through standard interfaces: an
EIP-1193 provider, a Stellar signer and a Stellar Wallets Kit module, a NEAR signer (`hana.near`, SDK 0.4.0), with an
optional Sodax adapter. Keys and sign-in tokens
never reach your page. They live in a hidden Journear Passport iframe, and every signature needs the user's Approve in a Journear Passport
popup, unless it falls under an auto-approve policy you set and the user accepted.

New to Journear Passport? Read the short `partner-start-here.md` first (sent with the SDK files): what to send Journear and your
first sign-in in four steps. This guide has the detail.

> **Email only? Start here.** Journear sets up your app; you need no other account.
> 1. Install the SDK (section 2) and call `createHana` with your key (section 3).
> 2. Call `hana.login()` in your button's click. Your user types their email address and a 6-digit code.
> 3. Allow the Journear frame and pop-ups (section 5).
> 4. On an error, show its `userMessage` (section 13).
>
> Then read 8 (signing), 11 (Sodax) and 15 (your backend). Skip 1 and 6.


> **Renamed.** Hana ID is now called **Journear Passport** (the company, Journear; the users' own page, Passport Home).
> Only the names you and your users read changed: the popups, emails, error messages, the vault iframe's title, and
> the wallet-picker name and icon ("Journear Passport" and the Journear mark). The package names (`@hana-id/*`), the
> API (`createHana`, `HanaError`, `ProviderRpcError`, `hana.*`, `HanaIdModule`, `HanaProvider`), error codes, event
> names, the `HANA_*` settings, the EIP-6963 `rdns`, SWK's `productId` (`hana-id`), the identity token's format and the
> origins are unchanged, so no code change is needed. Match on error codes, never on messages.

> **Testnet pilot.** Keys come from the NEAR **testnet** MPC and stay disposable until the address freeze (final
> accounts, audit, mainnet). Don't keep real funds in pilot wallets, on any chain. A test app (`pk_test_…`) can't sign
> for mainnet chains at all ([section 12](#12-test-and-live-keys)).

> **NEAR is Journear Passport's chain, and since SDK 0.4.0 your users' too.** Journear Passport derives every key through NEAR's MPC network and
> records each login on NEAR; that is what "NEAR testnet" means wherever an environment's network is named. Your users
> get a Stellar and an EVM wallet and, with SDK 0.4.0, a NEAR account of their own ([section 8, NEAR](#near)), separate
> from Journear Passport's NEAR accounts.

Last verified against code with every change. Current release: SDK 0.9.0.
SDK 0.10.0 is coming, not out yet. It adds Solana and Sui mainnet requests (Journear's own demo only; your app's are
still refused), `sodaxData` for Sodax deposits from Solana, and SOL and SUI demo prices, and it removes six old Sodax
names ([0.10.0 notes](#release-notes)).
"SDK releases after 0.2.0" marks what came after 0.2.0.

## How it works

```
your page ──iframe──▶ vaultOrigin/vault      holds the key (in memory; on disk only under a server-held share)
    │                      ▲  MessageChannel
    └─ window.open ─▶ authOrigin/login ─▶ the user signs in ─(encrypted relay)─▶ vault
                      authOrigin/approve     approval popup: the user reviews and approves every request
                      authOrigin/export      key export window
```

1. `createHana()` inserts a hidden iframe from Journear Passport's `vaultOrigin`. It answers only your allowed origins.
2. `hana.login()`, called in your click handler, opens Journear Passport's sign-in popup. The user signs in there. The vault
   gets the token over an end-to-end encrypted relay, sends one NEAR transaction and decrypts the user's key.
3. A reload or a new tab within the session's limits restores the wallet with one API call and no transaction.
4. A signing call made in your click handler opens the Journear Passport approval popup in that click, as `login()` does. It shows
   the decoded request and the user approves it there. If the browser doesn't allow the popup (no click, or Safari
   after an `await`), the vault shows a small "Review in Journear Passport" button instead, which opens the same popup.
5. `hana.getIdentityToken()` gives your backend a short-lived signed token saying who the user is in your app, which
   wallets they hold and which session this is, verified against Journear Passport's published keys
   ([section 15](#15-identity-token-your-backend)).

The address depends on your app's **scope** and how the user signs in, never on the browser. The same user
gets the same addresses on every device, and different addresses in another partner's app.

## 1. Your app and the partner portal

During the pilot Journear creates your organisation and your apps, and you manage them in Journear Passport's **partner portal**
(sandbox-dev: `https://hana-id-console-sandbox-dev.tingtc.workers.dev`).

**What Journear needs from you**, for a test app:

- the Google address of each person who will manage it as an **owner** (up to 5), and at least one **security
  contact**: an address that gets the announcement of every change to your apps' origins and signing settings;
- the app name your users will see ("Signing in to {name} at {origin}"), and the origins your app runs on to start with
  (more can be added in the portal; [Allowed origins](#allowed-origins));
- nothing about Google clients: your scope starts on Journear's shared Google client. If you want your own
  ([section 6](#6-google-client-shared-or-your-own)), an on-chain owner adds it in the portal once the scope exists,
  with a sign-in on your client that proves it is yours; Hana never registers a client ID you send.

**App names.** The name is shown in Journear Passport's popups and sign-in emails next to Journear Passport's own words, so a few names are
refused (when an app is created or renamed, by Journear staff or on **Branding**):

- anything that looks like a web address: a name containing `://`, a word starting with `www.`, or a dot between a
  letter or digit and a letter (`example.com`, "Sign in at app.example"). "Dr. Wallet" and "v2.0" are fine;
- anything that looks like a wallet address, whole or split into groups (`0x2c75…`, `2c75 36e3 …`, a Stellar `G…`
  address), or 40 or more letters and digits with no space between them: Journear Passport's windows, Passport Home
  and its emails would show such a name as "Unnamed app" (or "this app" in a sentence, "an app" in an email), so it is
  refused when you save it, with "The name can't look like a wallet address. Add spaces or choose another name." A name
  saved before this rule keeps working: the app signs in and asks for approvals as before, and users see "Unnamed
  app" beside your website until you rename it (the **Branding** page says so; while Journear has frozen your
  organisation, the name can't be changed and the page asks you to contact Journear);
- a name holding "Journear" (anywhere, even inside a word: "MyJournear"), "Passport Home" as words, or a word starting
  with "Hana" (the product's former name), in any case or spelling: accents, full-width letters, look-alike letters
  from other alphabets (a Cyrillic "Н" for H, for example), digits or symbols for letters ("H4na", "J0urnear"), or
  letters split by spaces or dots ("H a n a", "J.o.u.r.n.e.a.r"). "Hana" inside a word ("Johana") is fine;
- "Passport" as the wallet (users call Journear Passport "Passport"), in the same forms of spelling: "Passport" on its
  own or with only "the", "a", "my", "your", "our", "NEAR", "Wallet" or "Official" before it (up to two) and a plural,
  "'s", "TM", one digit or one letter after it ("My NEAR Passport", "Passports", "Passport 2"); "Passport" with one of
  Wallet, App, Account, Login, Sign-in, Sign-up, Support, Help, Security, Team, Official, Pay, Vault, Verify,
  Recovery, Admin, Staff, Service, Auth, Connect, Key, Relayer, Sponsor, Gas or "by" right before or after it, plurals
  too, or ID or "from" right after it ("Passport ID", "Admin Passport"); a word like "verified", "secure" or "safe"
  right next to it; "Passport" followed only by a word that makes it an edition of the wallet (Plus, Pro, Premium,
  Prime, Max, Ultra, Lite, Mini, Basic, Classic, One, Beta, Elite, Platinum or Deluxe: "Passport Pro", "My Passport
  Plus", "PassportPlus"), or "Premium", "Pro", "Plus", "Lite", "Ultra" or "Beta" Passport with nothing before it
  ("Premium Passport"), or "Elite", "Platinum" or "Deluxe" Passport as the whole name ("Elite Passport"); "Passport"
  with only a version number ("Passport 2.0", "Passport V2", "Passport v2.1", "Passport Version 2"); your brand in
  front or your own words after it are fine ("Acme Passport Plus", "Passport Mini Golf", "Acme Passport 2.0",
  "Elite Passport Travel"), and so is a plain number ("Passport 365"); or a name that starts
  with "Passport" followed by a comma, bracket, bar, slash, colon, dash or "by"/"from"/"of" and another name
  ("Passport | Acme"). Your brand first is fine ("Acme Passport", "Gitcoin
  Passport"), and so is "Passport" with words of your own ("Passport Photos Co", "Passport Travel", "Passport Labs");
- a space other than the ordinary one (a no-break, thin, wide or other special space, or a blank-looking character),
  anywhere in the name: only the ordinary space may separate words. Type the spaces again with the space bar. A name
  saved before this rule keeps working, and users see "Unnamed app" until you rename it;
- the words Journear Passport marks test apps with (since the security review of PR 232; live on sandbox-dev since
  2026-12-09). The rule: a name can't use "Sandbox", "testnet", "test app" or "test money" (nor "test network"),
  written as one word or two ("Sand Box", "TestApp", "Test Net"). They count however they're written: in any capitals,
  full-width or styled letters (𝐒𝐚𝐧𝐝𝐛𝐨𝐱, Ⓢⓐⓝⓓⓑⓞⓧ, 🆂🅰🅽🅳🅱🅾🆇, 🇸🇦🇳🇩🇧🇴🇽), with digits or signs for letters ("Sandb0x",
  "$andbox", "T3st App"), spaced out ("S a n d b o x"), with anything glued on before or after ("Sandbox™",
  "Sandbox2.0", "Sandboxs", "MySandbox", "SandboxPay", "Contestapp"). The one exception is the ordinary words "Sandboxed",
  "Sandboxing" and "Sandboxer", written in plain letters ("Sandboxᵉᵈ", "Sandbox3d" and "Sandboxed™" are refused). Signs that look like
  letters count as them ("Sandbo×", "Tes† app"). Two words count only when the first is exactly "Test" or "Sand", so "Contest App" is
  fine. "Test", "Testing", "Demo", "Beta" or "Devnet" alone are fine too. The refusal reads "The name can't have
  "Sandbox": Journear Passport marks test apps with words like "Sandbox", "test app" and "testnet", so an app's name
  can't use them. Choose another name." A name saved before this rule keeps working, and users see "Unnamed app"
  beside your website until you rename it, as for an address-like name.
  - Refused: "Acme Sandbox", "Sandbox", "Acme Sandboxes", "Acme Sandboxs", "Sand Box Games", "S a n d b o x",
    "ＳＡＮＤＢＯＸ", "Sandb0x Pay", "$andbox", "Sand8ox", "SaNdBoX", "Acme Sandbox™", "Acme Sandbox℠", "Acme Sandboxᵀᴹ",
    "Acme Sandbox℡", "Acme Sandbox¹", "Acme Sandbox²", "Acme Sandbox2", "Acme Sandbox2.0", "Sandbox v2", "SANDBOXTM",
    "Acme 🆂🅰🅽🅳🅱🅾🆇", "Acme 🅢🅐🅝🅓🅑🅞🅧", "Acme 🅂🄰🄽🄳🄱🄾🅇", "Acme 🇸🇦🇳🇩🇧🇴🇽", "Acme Ⓢⓐⓝⓓⓑⓞⓧ", "Acme 𝐒𝐚𝐧𝐝𝐛𝐨𝐱",
    "MySandbox", "eSandbox Pay", "AcmeSandbox", "SandboxPay", "Sandboxpay", "SandboxEd", "Sandboxtmx", "mysandboxpay",
    "Sandbox's Games", "Sandbox$", "Sandbo×", "Sandbo✕", "Tes† app", "Sandboxᵉᵈ", "Sandboxₑᵣ", "Sandbox3d", "Sandbox1ng", "Sandbox€r", "SandboxED",
    "Sandbox-ed", "Sandboxed™", "Sandboxed2", "Sandb0xed", "Acme Test App", "Acme Test app™", "Test™ App", "TestApp", "Acme TestApp™",
    "AcmeTestApp", "AcmeTest App", "T3st App", "Acme Test Apps", "Acme · test-app", "Contestapp", "Acme Testnet",
    "Acme Testnet™", "Acme Testnets", "Acme Testne7", "Testnetting", "ProTestnet", "Latestnet", "Acme Test Net",
    "Acme on the test network", "Acme Test Networks", "Acme Test Money", "Coffee Club (Test app: test money only)";
  - allowed: "Sandboxed Games", "SANDBOXED GAMES", "SandboxedGames", "Sandboxing Studio", "Sandboxer Tools", "Sandboxers", "Sands Box Office",
    "Contest Hub", "Contest App", "Contests", "Latest News", "Latest App", "Protest App", "Testament Books",
    "Attestation Pay", "Acme Test", "Acme Test™", "Acme Test 2", "Coffee Club TEST", "Testing Ground", "Testing Apps",
    "Test Kitchen", "Test Apparel", "Test Netflix", "App Test Lab", "Money Test", "Net Test", "NetApp Test",
    "Testflight Tools", "Acme Demo", "Acme Beta", "Devnet Tools", "Sepolia Faucet", "Acme Prueba", "Live app";
- letters that only imitate others: small capitals, phonetic letters, Cherokee, Lisu or Coptic letters, or a word
  that mixes Latin with Greek, Cyrillic or another alphabet. A word written wholly in another alphabet or script is
  fine;
- a check mark, shield, lock or medal (✓ ✅ ☑ 🛡 🔒 🏅 …): only Journear's own badge carries a check mark;
- a word like "verified", "safe", "official", "free", "no fees", "guaranteed", "refund" or "trusted" **after**
  sentence punctuation: a full stop, "!", "?", ":", ";" or "…" (in any script), an en or em dash, or a hyphen or
  dash with a space beside it, as in "Acme. Verified" or "Acme - Secure": in the approval window it could read as
  Journear's own words. Words before the punctuation are fine ("Trust: Crypto Wallet", "Stay Safe!"), as are
  abbreviations ("Dr. Trust") and the words without punctuation ("Safe Wallet");
- "verified", "official", "certified", "approved", "audited", "endorsed", "authentic", "genuine" or "legit" (and
  their forms) as the name's last word or right after a bracket, bar, slash or comma ("Acme Official", "Acme
  (Verified)"): "From Acme Official" reads as an endorsement. At the start of the name they're fine ("Verified
  Voting");
- as before, control, bidi, zero-width and other invisible characters, a lone half of a character pair (a JSON
  `\ud800` escape, for example), and names over 64 characters.

An app whose name was set before this rule keeps working, but its sign-in emails say "an app" instead of the name
until it is renamed.

**In this order:**

1. Journear invites your first owner. They open the invite email and **Sign in with Google to accept** (below). This comes
   first: Journear can set up your scope only once your owners have accepted, because their Google accounts become the
   scope's **on-chain owners** ([below](#on-chain-owners)).
2. Hana registers your scope on Journear Passport's contract with the owners you name (shared login), then creates your test app
   in it. An on-chain owner stays one even after leaving your organisation in the portal: removing them takes another
   on-chain owner's proposal and the contract's timelock ([below](#on-chain-owners)), so name only people who should
   hold that.
3. You receive the app's **publishable key** and **app id** (also in the portal, below) and the SDK's tarballs with
   their checksums ([section 2](#2-install)).
4. An on-chain owner adds any further origins and, if you want them, an auto-approve policy and your own Google client
   in the portal.

What you get, and where to find it again:

| What | Looks like | Where | Used by |
|---|---|---|---|
| Publishable key | `pk_test_…` (test app), `pk_live_…` (live app) | the app page's header, **Publishable key**, with a Copy button; all keys on its **Keys** tab | your page: `createHana({ publishableKey })` |
| App id | `app_…` | the app page's header, **App ID**, with a Copy button | your backend: the identity token's `aud` ([section 15](#15-identity-token-your-backend)) |
| Identity issuer and its key thumbprints | an `https://` URL; 43-character thumbprints | this guide, per environment ([section 15](#verify-it-node-jose)) | your backend: `iss` and the pins |

The publishable key is public: ship it in your page. Your origins are what protect it. The app id is not secret
either, but your page never sees it (the SDK takes only the publishable key), so copy it from the portal into your
backend's configuration; never take it from a token you are about to verify. A scope is test or live for good, so
test and live apps never share addresses.

**In the portal** a scope is called your app's **wallet settings** (shared by the apps that give each user the same
wallet), and its page is the **Wallet settings** page; this guide and the API say `scope`.

<a id="on-chain-owners"></a>**On-chain owners.** Your scope lives on Journear Passport's contract, and its owners there are the
Google accounts that may change it: add origins to its apps, propose an auto-approve policy, turn raw signing on, add
a Google client, change its owners. The portal checks this with your **Confirm with Google** sign-in, so an owner in
the portal who isn't an on-chain owner sees, instead of those forms, a short note: why, and whom to ask (an owner of
yours who is an on-chain owner), or, when none of your owners is one, to contact Journear, which adds origins for that
app for now (they take effect after the security delay, up to 24 hours). Removing an
origin or the policy, turning raw signing off, suspending and revoking keys work for every owner. An owner invited
after your scope was set up becomes an on-chain owner like this: an on-chain owner opens the **Wallet settings** page
(linked from that note and from **Login & sessions**), which lists the owners missing on chain, and clicks
**Propose: set the on-chain owners to your organisation's owners** (confirmed with Google). The change waits the
contract's timelock, then any owner clicks **Execute** on the same page. A scope has at most 5 on-chain owners: that proposal
keeps any NEAR account owners and is refused while they and your owners come to more than 5 (the page says so). If
none of your owners is an on-chain owner, contact Journear.

### Signing in to the portal

There is no self sign-up. An owner of your organisation (or Journear, for the first one) invites your Google address as
an **Owner** or a **Viewer**. The invite email ("You're invited to {org} on Journear Passport") holds the link: open it and click
**Sign in with Google to accept**, with the Google account of the address it was sent to. A link works once, for that
address only, and expires after 7 days. After that, sign in at `{portal}/signin` with **Sign in with Google**.

A portal session lasts 12 hours, and ends after 2 hours without activity. Five minutes before the 12 hours are up a
banner offers **Sign in again**. If the session ends mid-task, the page keeps what you typed: sign in again in the new
tab the banner opens, come back and click **Try again**.

Owners change apps, keys and members; viewers see everything and change nothing (where a viewer can't act, the page
says why instead of showing the control). The changes that matter for security ask you to **Confirm with Google**: a
fresh Google sign-in, as the account you are signed in with, valid for 5 minutes.

### Your app's page

**Apps** lists your organisation's apps with their id, a **Test** or **Live** badge, their status and how many
changes are waiting. An app's page shows the **App ID** and the **Publishable key** in its header, each with a
**Copy** button, and has these tabs:

| Tab | What you do there |
|---|---|
| **Overview** | a getting-started checklist, and every change waiting to take effect, with **Cancel** |
| **Web addresses (origins)** | the allowed origins, called web addresses on the page ([below](#allowed-origins)) |
| **Keys** | **Create a key** (at most 5 active), **Rotate** (you get a new key now; the old one keeps working 24 hours), **Revoke** (at once; a page already open notices within 30 s) |
| **Login & sessions** | persistence, the session and idle limits and the Google web client ([section 7](#7-app-settings)), confirmed with Google and in force at once; a link to the **Wallet settings** page (your scope's) for your own Google client ([section 6](#6-google-client-shared-or-your-own)) |
| **Signing** | the auto-approve policy ([section 9](#9-auto-approve-policies)) and raw signing ([Raw signing](#raw-signing)) |
| **Request labels** | your own words for your app's requests in the approval window ([Request labels](#request-labels-your-words-in-the-approval-window)): what users see now, changes waiting, **Cancel**, **Remove**, and the editor with its preview |
| **Branding** | the name users see in Journear Passport's popups and sign-in emails (up to 64 characters; see "App names" below), and your logo: PNG, JPEG or WebP, at most 512 KiB, 128 to 2048 px a side, nearly square, not animated; Journear Passport re-encodes it to a 256 × 256 PNG and shows it next to the name in its popups |
| **Suspend** | **Suspend the app** stops logins at once; **Resume** (confirmed with Google). A suspension by Journear only Journear can lift |

**Saving.** On **Login & sessions**, **Branding** and the Members page's Workspace domain, a bar appears at the first
change, counts the unsaved changes and offers **Discard** and **Save changes** (**Review and confirm with Google** where
the change needs a fresh Google sign-in). A field is checked when you leave it. A finished change is confirmed by a
short notice; a failed one is explained where you made it.

**Email login**: an owner turns it on from the app's **Email login** page in two steps, each confirmed with Google: first for the
app, then an on-chain owner of the scope adds the scope's email client, which waits the scope's timelock and is then
applied (any owner, from the same page). Turning it off for the app is one confirmation, at once. The page shows the
app's mail per day (sent, bounced, complaints, refusals), never an address ([section 4](#4-log-in-log-out), "Email login").

<a id="allowed-origins"></a>**Allowed origins.** The vault loads only on pages served from one of your app's origins,
compared exactly: scheme, host and port, no path (`http://localhost:5173` and `http://localhost:5174` are two origins,
and so are `http://localhost:5173` and `http://127.0.0.1:5173`). At most 20 per app. On the **Web addresses (origins)** tab:

- **Add**: on-chain owners ([above](#on-chain-owners)) type one origin per line, then **Review and confirm with Google**, review the change and
  **Confirm with Google**. Journear Passport then announces the change by email to your security contacts and to Journear (the notices
  go out within about 5 minutes), and the origin takes effect a fixed delay after that announcement: 60 s on
  sandbox-dev, 24 hours on a production network. The page shows each step ("Requested", "Announced by email", "Takes
  effect"). Two kinds of addition take effect as soon as they are announced, without the delay: a loopback origin
  (`http://localhost:<port>`, `http://127.0.0.1:<port>`, or the `http://localhost:*` wildcard, which allows every
  port) on a test app in a sandbox environment, and any origin while nobody has yet signed in to your app's scope.
- **Cancel** a waiting addition from **Web addresses waiting to take effect** (or the Overview), or with the cancel link in
  the announcement email (no sign-in needed). Cancelling is immediate, and Journear and your owners keep a record of it.
- **Remove** takes effect at once and signs out the users who signed in on that origin; a tab of theirs already open
  there can't sign after a minute or two and then shows signed out.
- **Only inside your other web addresses**: tick it when adding a widget's address (a page of yours shown in an
  iframe on your other pages, as a network's swap widget is). The wallet then loads there only when one of your app's
  other web addresses frames it, never when someone opens the widget's address on its own, in a window of its own, or
  inside a page you don't list. The tick goes through the same Google confirmation, email and delay as the address.
  **Use only inside your pages** sets it on an address you already have, at once; to let such an address work on its
  own again, remove it and add it again (that waits like any new address). Ticking, or adding only ticked addresses,
  is refused when your app would have no working (not waiting) address without the tick; removing or cancelling an
  address never is, and can leave none. Journear's windows still name the widget's address as the site asking and
  add "Shown inside a page at {your page}." In a browser that doesn't say which page is around a frame (older Firefox
  releases without `location.ancestorOrigins`; current Firefox releases have it, Firefox 161.0 confirmed on
  2026-12-01), any script on the widget's own address can get round the tick with one inner frame of its own.
- Live apps must use `https://` and can't use loopback origins. Wildcard hosts, IP addresses (other than loopback for
  test apps) and Journear Passport's own origins are refused ("A Journear origin can't be an app's origin").

**Members.** On **Members**, owners **Invite** an address as viewer or owner (**Review and confirm with Google**); the
invite email goes out after Journear Passport has notified every owner and your security contacts, and a new owner in an
organisation that has one already stays a viewer for a delay first (60 s on sandbox-dev, 24 hours on a production
network; **Cancel** under "Pending owners" keeps them a viewer). There is no link to copy: invites travel by email
only. At most 10 open invites; **Revoke** stops one at once. **Make owner**, **Make viewer** and **Remove** need a
Google confirmation, and the last owner can't be removed. An owner can also require every member to sign in with an
address of your Google Workspace domain. Your security contacts are set by Journear: ask Journear to change them.

**Reports.** **Usage** shows logins, unlocks, identity tokens, active and new users, failures by code and costs, by
day or month. **Statements** ("Journear Passport usage statement {month}") are monthly (from the 3rd of the next
month), as CSV, PDF and the ledger CSV, with their SHA-256; a row "Passport Home logins" counts your users opening
their wallet from Passport Home, each billed at its gas like a login. **Users** (where Journear has turned it on) finds a user by wallet address (Stellar, EVM or a NEAR account), User
ID (`u1_…`) or Support ID (`HANA-…`); it shows a user's email address or name only once the user shared it with one of your apps. **Audit** lists everything done in your organisation, with a request ID to
quote to Journear. **Pending upgrades** shows changes queued on Journear Passport's contract that affect you.

If Journear freezes your organisation (a security response), only cancels and kill switches still work: removing an
origin, removing the policy, turning raw signing off, suspending, revoking a key or an invite.

## 2. Install

Only an empty `0.0.0` of each package, with no code, is on npm (`@hana-id/*` is the reserved scope). Journear sends you the four tarballs of one
release with their SHA-256 checksums: check them (`shasum -a 256 *.tgz`), then install them together with npm, pnpm
or yarn. Install every package you use, `@hana-id/core` included, from its tarball, never from a registry:

```sh
npm install ./hana-id-core-0.9.0.tgz ./hana-id-web-0.9.0.tgz            # always
npm install ./hana-id-react-0.9.0.tgz                                     # React apps
npm install ./hana-id-sodax-0.9.0.tgz @sodax/types@2.4.0                  # Sodax adapters
```

Commit the tarballs to your repository (or a private artifact store) and depend on them by path
(`"@hana-id/web": "file:vendor/hana-id-web-0.9.0.tgz"`), so every install gets the same bytes.

| Package | What | Peer dependencies (tested) |
|---|---|---|
| `@hana-id/core` | Shared core; a dependency of the others. `@hana-id/core/policy` validates auto-approve policies; `supportIdFromSub` (SDK releases after 0.2.0, section 15) | |
| `@hana-id/web` | `createHana`, the EIP-1193 provider, the Stellar signer, the NEAR signer (0.4.0); `@hana-id/web/stellar-wallets-kit` for SWK | |
| `@hana-id/react` | `HanaProvider`, `useHana`, `useWallet` | `react` `^18 \|\| ^19` (18.3.1, 19.3.1) |
| `@hana-id/sodax` | Optional Sodax wallet-provider adapters | `@sodax/types`: the version your `@sodax/sdk` depends on (`@sodax/sdk` 2.4.0 pins 2.4.0), so there is one copy; types only. Releases after 0.8.0 take `^2.4.0` and are tested with 2.4.0; releases after 0.2.0 up to 0.8.0 took `^2.2.0`, tested with 2.2.0, and 0.2.0 was typed against 2.1.0. 2.4.0 also adds Monad (chain 143), Tron, XRP Ledger, TON, Zcash and Cardano: Journear Passport supports none of them. On Monad its windows show a network they don't know; a test app's transactions and typed data for it are refused, and so is the 32-byte hash message (`personal_sign`) with which Sodax authorises withdrawals and borrows paid out on Monad (a live app needs raw signing on for it: [Raw signing](#raw-signing)). Releases after 0.8.0: `@mysten/sui` `^2.23.2` (2.23.2), optional, for `@hana-id/sodax/sui` only |

They are ESM with TypeScript declarations; the JavaScript isn't minified, and has no source maps from 0.10.0. Use a bundler (Vite, webpack, esbuild, Next.js) or
TypeScript `moduleResolution` `bundler`, `node16` or `nodenext`. The `@hana-id/core/signers/stellar` and
`/decode` declarations reference Node's `Buffer` through `@stellar/stellar-base`: if you import those, add
`@types/node` or keep `skipLibCheck`. Each package carries a README with these steps. Each release is checked by
installing the tarballs into a fresh project outside Journear's repository, type-checking and importing them there.

**Environments are built in.** `@hana-id/web` contains the configuration of every Journear Passport deployment it was released
for (Journear Passport origins, NEAR accounts, RPC, pinned MPC key; all public values), and you pick one by name with
`createHana({ environment })`. `HANA_ENVIRONMENTS` lists the names. A release ships exactly the deployed envs; this
pilot ships `sandbox-dev`, whose Journear Passport side runs on NEAR testnet (your users' wallets are Stellar, EVM and NEAR; see the note
at the top). A new environment means a new release.

### Release notes

**0.10.0** (after 0.9.0, **not yet published**: until Journear sends you its tarballs, stay on 0.9.0; same
environments: `sandbox-dev`). **Only code that imports one of the six names under "Removed" below needs to change**;
other code written for 0.9.0 builds and works as it is, unless it lists every network `hana.solana.signTransaction`,
`hana.sui.signTransaction` or the Sodax Solana and Sui entries take in a type of its own: add `'mainnet'`. Replace all
the tarballs you use together (they depend on each other at `^0.10.0`).

In short: Sonic swaps and bridges, and the approval preview on Sonic and Base, for a test app Journear has switched the
sandbox mainnet demo on for ([section 12](#12-test-and-live-keys)); Solana and Sui mainnet signatures in Journear's own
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
  Journear's own demo; outside it, connecting is refused with the line below, without a sign-in window). This is for Journear's own sandbox mainnet demo ([section 12](#12-test-and-live-keys)): **for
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
  USDC bridge between Base, Arbitrum or Stellar and Sonic, both ways, go through
  the same Sodax checks as your other chains; Journear Passport reads each one before the user approves it.
  USDT bridges too, between any two of Sonic, Base and Arbitrum. Swaps and bridges between
  Sonic and Solana or Sui are not signed. While either asset's price is on the fixed table (no live price), a swap that starts or
  ends on Sonic is refused as one Journear can't value. Sonic is off until Journear switches it on in your environment, and an
  SDK older than 0.10.0 is never told about it. For an app without the demo a Sonic request is refused like any other mainnet
  (`4100`, `mainnet_not_allowed`).
- New, sandbox mainnet demo only: **the approval preview on Sonic and Base mainnet.** Before the user approves a demo
  request on Base, or a Sonic swap or bridge, the approval window tries it out on two public providers and shows what
  would move, as it already does on the test networks. A plain S send on Sonic is not tried out. If the preview can't
  run, the window says "Journear couldn’t try this out first." and Approve still works.
- Changed, Journear's own demo only: `hana.mainnetDemo.prices.assets` gains `SOL`, `SUI`, `S` (Sonic's coin) and
  `USDT` once Journear Passport's side of your environment is current, and `hana.mainnetDemo.prices.source` is then
  `'live'` only when all eight prices are live (before, it covered the four EVM and Stellar ones). A token has no
  price of its own: wS is valued at `S`, WETH on Sonic at `ETH`. `hana.mainnetDemo.evmChains` may also name Sonic
  (`146`) once Journear switches Sonic on; an SDK older than 0.10.0 is never told about Sonic. A demo swap whose minimum output is worth under 80% of
  its deposit is refused with `mainnet_demo_low_minimum` ([section 12](#12-test-and-live-keys)).
- Changed: a `4001` with no `data.reason` has `userMessage` "Not signed. Try again." (it had "You rejected this in
  Journear Passport, or closed it. Nothing was approved.", which `'rejected'`, `'window_closed'` and `'timed_out'`
  keep). `code`, `message` and `data` don't change ([section 13](#why-not-signed)).

**Upgrading from 0.9.0 to 0.10.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`, or start once with `npm run dev -- --force`).
2. If your code lists the networks those calls take (a `switch`, a union type), add `'mainnet'`.
3. Nothing else: Solana and Sui stay off, and mainnet stays refused for your app.

**0.9.0** (after 0.8.0, tagged `sdk-v0.9.0`; Journear sends you its tarballs; same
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
  `USER_REJECTED_REASONS` and the type `UserRejectedReason` ([section 13](#why-not-signed)).
- **`data.reason` may be missing**: while Journear Passport's side of your environment is older than this release,
  and for a cause none of the three names. Treat a missing reason as unknown, never as `'rejected'`. A page on 0.8.0
  or earlier gets exactly the `4001` it got before, with no reason.
- New, **off for now: Solana.** `hana.solana`: the user's Solana address (`hana.solana.address`, `publicKey`), a
  plain SOL send or a token send on devnet (`signTransaction`, `tokenSend`), and messages (`signMessage`,
  `offchainMessage`); `hana.addresses.solana` and `exportKey('solana')`. Journear switches it on per environment and
  will tell you; until then there is no Solana address and every call fails with `4100`
  ([Solana](#solana-off-for-now)).
- New, **off for now: Sui.** `hana.sui`: the user's Sui address (`hana.sui.address`, `publicKey`), a plain SUI send
  or a token send on Sui testnet (`signTransaction`, `tokenSend`), and personal messages (`signPersonalMessage`);
  `hana.addresses.sui` and `exportKey('sui')`. Off in the same way ([Sui](#sui-off-for-now)).
- New, Sodax: two more entry points, `@hana-id/sodax/solana` and `@hana-id/sodax/sui`: Journear Passport in the
  Solana and Sui wallet lists of Sodax's wallet kit (`registerSodaxSolanaWallet`, `registerSodaxSuiWallet`), and
  providers for apps that call `@sodax/sdk` themselves (`createSodaxSolanaProvider`, `createSodaxSuiProvider`). Devnet
  and Sui testnet only, plain and token sends only; Sodax's own actions on these chains stay refused. The Sui entry
  needs `@mysten/sui` 2.x in your app (an optional peer, `^2.23.2`). Importing `@hana-id/sodax` loads neither
  ([section 11](#11-sodax-adapter)).
- Changed, Sodax: `@hana-id/sodax` now takes `@sodax/types` `^2.4.0` (tested with 2.4.0), the version `@sodax/sdk`
  2.4.0 uses. Nothing in the adapters' calls changed.
- Changed: **a message that is a hash is refused sooner in a test app.** A `personal_sign` or
  `hana.stellar.signMessage` of exactly 32 bytes, or of text that is only a 32-byte hash in hex, is refused by the
  SDK itself before any window opens (`4100`, `data.reason: 'hash_message_not_allowed_for_test_apps'`). Journear
  Passport refused it already, for every release. The same goes for `hana.solana.signMessage` and
  `hana.sui.signPersonalMessage` (off with those chains). A live app is unchanged: such a message needs raw signing
  on, and any of the four methods can fail with `raw_sign_unconfirmed` when Journear can't confirm the setting
  ([Raw signing](#raw-signing)).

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

**0.8.0** (after 0.7.0, **not yet published**: until Journear sends you its tarballs, stay on 0.7.0; same
environments: `sandbox-dev`). Code written for 0.7.0 builds as it is, unless it lists every sign-in method or every
`loginProgress` step in a `switch` or a type of its own: add `'passkey'`. Nothing the SDK already did changed.
Replace all the tarballs you use together (they depend on each other at `^0.8.0`).

In short: **passkey sign-in**. Your users can sign in with a passkey (Face ID, a fingerprint, a screen lock or a
security key) instead of their usual sign-in. **Passkeys are off for now.** They work only once Journear switches them
on for your environment and your app, and Journear will tell you when. Until then your users see exactly what they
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
  your passkey"; [section 3](#3-create-the-client)). React: `useHana().loginStage` can be `passkey`.
- New types: `HanaAccount`, `PasskeyRemoval` and `LoginMethod`, from `@hana-id/web` and `@hana-id/react`.
- For your backend: the identity token's `login_methods` claim can be `["passkey"]`. If you check its values, accept
  it.

Since 0.7.0, from Journear Passport's side (every SDK release, on sandbox-dev since 2026-12-14; nothing to change):

- **A sign-out while the wallet loads ends the sign-in at once**: `login()` rejects with `login_cancelled` and
  `data.reason: 'logout'` (show nothing for it; [section 4](#your-own-loading-state)).
- **A new card: "A sign-in was removed."** The signer contract's update is live on sandbox-dev (2026-12-14). When
  a sign-in is refused because one of the wallet's sign-in methods was just removed, Journear's card says "A
  sign-in was removed." with "Sign in again", and `login()` rejects with `api_unavailable` or `derive_failed` and
  `data.reason: 'session_cut_off'`. This can happen to other sign-ins too, even with passkeys off
  ([section 4](#the-window-closes-before-login-resolves)).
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

**2026-12-15: stay signed in for up to 7 days on `sandbox-dev`** (a change on Journear's side, not an SDK release:
nothing to install, and no code of yours changes. From `sandbox-dev`'s next deploy.)

- On **Login & sessions**, the session limit can now be set up to 6 days 23 h 50 min (7 days less 10 minutes). Your
  app's limit doesn't change by itself: it stays at what it is (23 h 50 min by default).
- **Please keep it at 23 h 50 min or less for now.** A safety check comes first; Journear will tell you when.
- A longer limit means a user who comes back within it opens the wallet with no sign-in. It also means someone with
  that user's unlocked browser can use the wallet for that long.
- Auto-approve still asks the user again at least once a day.
- Other environments: unchanged (at most 23 h 50 min).

**0.7.0** (after 0.5.3, **sent 2026-12-11**; same
environments: `sandbox-dev`). There is no 0.6.0: it was a draft that was never sent out, and everything in it is in
0.7.0. Code written for 0.5.3 builds as it is. Two things the SDK does changed (a repeat `login()`, signing while
the wallet loads; both below), and Journear's card is now quiet. Replace all the tarballs you use together (they
depend on each other at `^0.7.0`). Coming from 0.5.2 or earlier, follow those steps first, then these.

In short: **sign-in is quiet**. Once the Journear Passport window has closed, Journear shows nothing while the
wallet loads, so your page is what the user sees. Show your app as signed in from that moment and let people use
it ([Your own loading state](#your-own-loading-state)).

- Changed: **Journear's card shows nothing while the wallet loads**
  ([section 4](#the-window-closes-before-login-resolves)). With an earlier release it says "Loading your wallet…"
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
- Added, opt-in: **addresses before sign-in finishes** ([section 4](#addresses-before-sign-in-finishes-opt-in)).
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
  ([section 4](#the-window-closes-before-login-resolves)).
- Changed: **a repeat `login()` joins the running sign-in** instead of replacing it
  ([section 4](#a-repeat-login-joins)); the same for `eth_requestAccounts` and `hana.stellar.getAddress()`. If your
  code relied on a second `login()` rejecting the first with `login_cancelled`, call `cancelLogin()` first, or pass
  another `method`. Nothing else to change; you can stop disabling your Sign in button during a sign-in.
- Changed: **a signing call made while the wallet loads waits for the wallet** instead of failing with `4100`; its
  approval window opens in the click and says "Almost ready…"
  ([section 4](#signing-while-the-wallet-loads)). `prepareApproval()` does the same.
- Added: **`hana.walletLoading`**, the `walletLoadingChanged` event and **`hana.walletReady()`**; in React
  `useHana().walletLoading` and `useHana().walletReady` ([section 4](#your-own-loading-state)). Nothing to change.
- Added: the SDK says "Signing in…" and "Signed in." to screen readers from a hidden status element in your page.
  On by default; `createHana({ announce: false })` turns it off ([section 4](#your-own-loading-state)).
- Added: two `loginProgress` steps, `wallet_found` and `wallet_new` ([section 3](#3-create-the-client), its events), and
  `useHana().loginStage` in React, the running sign-in's last step; type `HanaLoginStage`.
- Added: the error code `wallet_check_failed` (only for apps that receive early addresses: one your page was sent
  differed from the wallet's own, so the sign-in was stopped; [section 13](#13-errors)).

**Upgrading from 0.5.3 to 0.7.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
   Vite users: if the old SDK still loads, start once with `npm run dev -- --force`.
2. Nothing else, unless you want the early addresses: then read
   [Addresses before sign-in finishes](#addresses-before-sign-in-finishes-opt-in) and ask Journear to switch your app on.

**0.5.3** (after 0.5.2, **not yet published**: until Journear sends you its tarballs, stay on 0.4.1; same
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

**0.5.2** (after 0.5.1, **not yet published**: until Journear sends you its tarballs, stay on 0.4.1; same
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
  sign in ([A sign-in outside a click](#a-sign-in-outside-a-click)).

**Upgrading from 0.5.1 to 0.5.2:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. If you call `login()`, `linkAccount()`, `requestEmailSharing()` or `eth_requestAccounts` from anything other than
   a click handler (an effect on page load, a timer): those now show Journear Passport's button on your page instead
   of opening a window. Move the call into the click handler, or, for a connection restored on page load, check
   `hana.addresses` first (above).
3. Nothing else: everything else behaves as in 0.5.1.

**2026-12-04: users stay signed in longer** (a change on Journear's side, not an SDK release: nothing to install,
and no code of yours changes. **Live on `sandbox-dev` since 2026-12-08.**)

- Users now stay signed in for about a day (23 hours 50 minutes), where before it was 12 hours, or 2 hours without use.
- Every existing app moves to the new limits. To set shorter ones, use **Login & sessions**.
- With auto-approve on: after 2 hours with no approval from the user (or your idle limit, if shorter), auto-approve
  pauses. The next request it would have signed shows the approval window, with a line saying that auto-approve is
  paused and that approving turns it back on. If several requests are waiting at that moment, the user is asked
  about each. The user presses Approve and auto-approve goes on. Nobody is signed out. Before, opening your page
  counted as the user being there, and the limit was your idle limit ([section 9](#9-auto-approve-policies)).
- No code change needed. If a request fails because Journear Passport can't be reached, let the user try again in a few seconds.

**0.5.1** (after 0.5.0, **not yet published**: until Journear sends you its tarballs, stay on 0.4.1; same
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
  ([EVM](#evm-eip-1193)).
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

**0.5.0** (after 0.4.1, **not yet published**: until Journear sends you its tarballs, stay on 0.4.1; same environments:
`sandbox-dev`). Code written for 0.4.x builds as it is: every change to the types is an addition. Two behaviours
changed: EIP-5792 batches (step 3 below), and the EIP-6963 announcement with `hana.destroy()` (step 5). Replace all
the tarballs you use together (they depend on each other at `^0.5.0`).

- New: errors carry a plain sentence to show your users, `error.userMessage`, on `HanaError`, `HanaSponsorError` and
  the EIP-1193 provider's `ProviderRpcError`, and `userMessageFor(code, data)` for a code read elsewhere
  ([section 13](#user-message)). `message` is unchanged and stays for you and your logs. `userMessageFor` takes an
  optional third argument, `'sponsored_action'` or `'near_relay'`, for a reason name the two share.
- New, **not live yet**: gas sponsorship for EVM actions (sponsored actions). `hana.evm.sendSponsored({ chainId, calls })` runs contract calls with
  Journear paying the network fee, after the user approves them; `hana.evm.sponsorship(chainId)` and
  `hana.evm.sponsoredChains` say where and whether it is offered; EIP-5792 `wallet_sendCalls`,
  `wallet_getCallsStatus` and `wallet_getCapabilities` on `hana.ethereum` do the same for viem and wagmi. No environment
  offers it yet, so `sponsoredChains` is empty ([section 8, Gas sponsorship](#gas-sponsorship-not-live)). New
  exports: `HanaEvm`, `HanaSponsorError`, `isHanaSponsorError`, `EvmSponsorErrorData`, `EvmSponsorProviderErrorData`
  (the EIP-5792 error's `data`), `SendSponsoredParams`, `SendSponsoredResult`, `SponsoredCall`, `SponsorshipStatus`,
  `EIP5792` (its error codes), `CALLS_VERSION`, and the reason names to branch on: `SPONSOR_REASON_NAMES`,
  `SPONSORSHIP_REASON_NAMES`, `NEAR_RELAY_REASON_NAMES`, and the types `SponsorReason`, `KnownSponsorReason`,
  `SponsorshipReason`, `KnownSponsorshipReason` and `NearRelayReason` (a known reason, or any string, so a new reason
  never breaks your build).
- New: `new HanaIdModule(hana, { productId })` sets the Stellar Wallets Kit module's id; the default stays `'hana-id'`.
  Only for a host that finds other wallets by part of their id or name: pass `JOURNEAR_PASSPORT_MODULE_ID`
  (`'journear-passport'`) where "hana" would also catch Journear Passport (Sodax's wallet kit finds Hana Wallet that
  way; [Stellar Wallets Kit](#stellar-wallets-kit-ids)). Everyone else changes nothing.
- New: turning the wallet off and on in one page ([section 3](#turning-the-wallet-off-and-on)). `hana.eip6963` is the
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
  see](#what-your-users-see)); a sign-in method linked to someone's wallet can remove itself during sign-in
  (`login_cancelled`, `data.reason: 'link_remove'`, [section 4](#when-sign-in-doesnt-finish)); an email that waits
  to join a wallet can cancel the link from its own sign-in window (your page still sees `link_pending`). Journear
  Passport's windows, Passport Home and its emails use plainer words; no code, `data.reason` or event changed.

**Upgrading from 0.4.x to 0.5.0:**

1. Replace the four tarballs (or the ones you use) together, check them against the new `SHA256SUMS`, reinstall, and
   clear your bundler's cache (Vite: delete `node_modules/.vite`), or it keeps serving the old SDK.
2. Show `error.userMessage` to your users where you showed `error.message` (the pattern in
   [section 13](#user-message)). Keep matching on `code` and `data.reason`, never on either text.
3. If you call viem's `sendCalls` (or wagmi's, which uses it) with `experimental_fallback: true`: with 0.4.x Journear
   Passport answered `4200`, and viem fell back to one `eth_sendTransaction` per call. With 0.5.0 a chain without
   gas sponsorship answers `5710`, and viem doesn't fall back on it. Ask `getCapabilities` first, and send ordinary
   transactions when it shows nothing for the chain ([Gas sponsorship](#gas-sponsorship-not-live)).
4. Handle `login_cancelled` with `data.reason: 'link_remove'` as the user's choice, not a failure
   ([section 4](#when-sign-in-doesnt-finish)). Your 0.4.x code already receives it.
5. If you turn the wallet off and on (`hana.destroy()`, then `createHana`): remove any clean-up you added for wallet
   lists (resetting wagmi's EIP-6963 store, removing its Journear Passport connector); it is no longer needed. If you
   compared the provider a wallet list found with `hana.ethereum`, compare it with `hana.eip6963.provider` instead.
   A page that never destroys its client needs no change.
6. Nothing else: sign-in, Stellar, EVM, NEAR, the policies and the identity token behave as in 0.4.1.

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
  ([section 15](#15-identity-token-your-backend), "The user's name"). The identity token's `given_name` and `family_name`
  claims arrive from Journear's side, so they reach any SDK version.
- A refused `hana.near.relay` or `activate` also passes on the transaction the relay sent (`data.transactionHash`, so a
  `timeout` can be looked up), NEAR's own reason for a `delegate_rejected` (`data.nearReason`) and the API's
  `retry-after` (`data.retryAfterS`); new type `NearRelayErrorData` ([section 8, NEAR](#near-errors)).
- The wallet-picker icon (`HANA_ID_ICON`: EIP-6963's `info.icon`, the Stellar Wallets Kit's `productIcon`) is Journear's
  new mark; still a 96 × 96 SVG `data:` URI, the same name and format.

**0.4.0** (after 0.3.1; same environments: `sandbox-dev`). **Nothing to change** for Stellar and EVM: code written for
0.3.x builds and runs as it is, and an app still on 0.3.x keeps working with Journear Passport's current vault (it just doesn't see
NEAR). Replace all the tarballs you use together (they depend on each other at `^0.4.0`).

- **A NEAR wallet.** `hana.near`: `accountId` and `publicKey` (the user's implicit account), `signTransaction`,
  `signDelegateAction` (NEP-366, gasless with `relay`), `signMessage` (NEP-413), `relay` and `activate` (creates a new
  account on testnet for its first gasless call); `hana.addresses.near`.
  Every NEAR request shows Journear Passport's approval window, none is signed automatically ([section 8, NEAR](#near)).
- `hana.exportKey('near')` exports the NEAR key as `ed25519:…`.
- `HanaAddresses.near` is optional in the types: it is missing only while Journear Passport's vault is older than this SDK (during a
  deployment), and `hana.near` then refuses requests with 4100. New types: `NearSignTransactionParams`,
  `NearSignDelegateActionParams`, `NearSignMessageParams`, `NearRelayParams` and their results, `NearNetwork`.
- A test app signs NEAR testnet only (4100 `mainnet_not_allowed`); new refusal reasons `near_block_unknown`,
  `near_network_mismatch`, `near_relayed_delegate`, `near_key_unknown`, `near_delegate_nonce_used`,
  `near_delegate_nonce_stale`, `near_delegate_nonce_too_large`, `near_delegate_expiry`, `near_delegate_test_app_action`,
  `near_delegate_test_app_receiver` and (with `api_unavailable`) `near_rpc_unavailable` and `near_rpc_single_provider`;
  `relay` and `activate` pass on the API's codes in `data.reason` ([section 8, NEAR](#near-errors)).
  `@hana-id/core/near` builds NEAR's bytes (`encodeNearDelegateAction`, `encodeNearTransaction`, …) and picks a
  delegate action's nonce (`nearDelegateNonce`).
- Journear Passport's relay (gasless calls, testnet) sends only zero-deposit function calls to the receivers Journear allowlists; ask
  Journear to add your contract ([section 8, NEAR](#near-relay)).
- Not yet NEAR: auto-approve policies (every NEAR request asks the user), the identity token's `wallets` (still
  Stellar and EVM; prove a NEAR account with `hana.near.signMessage`) and the React hooks (use
  `useHana().client.near`). The partner portal's Users page and Passport Home show a user's NEAR account once they sign
  in through SDK 0.4.0; Passport Home's "Move this wallet" offers the NEAR key too.

**Upgrading from 0.3.1 to 0.4.0:**

1. Replace the four tarballs (or the ones you use) together, and check them against the new `SHA256SUMS`.
2. If you use NEAR's gasless calls, add Journear Passport's API origin to your CSP `connect-src` (sandbox-dev:
   `https://hana-id-api-sandbox-dev.tingtc.workers.dev`; [section 5](#5-your-page-origins-csp-popups)).
3. `hana.addresses`, `login()`'s result and `accountsChanged` now carry a third key, `near`, for a user who signs in
   through 0.4.0. Code that reads `stellar` and `evm` is unaffected; code that checks the object's keys exactly, or
   stores it whole, should expect `near` (optional in the types: it is missing while Journear Passport's vault predates NEAR).
4. Nothing else: the Stellar and EVM calls, the identity token and the auto-approve policies behave as in 0.3.1.


**0.3.1** (after 0.3.0; same environments: `sandbox-dev`). **Nothing to change**: code written for 0.3.0 builds and
runs as it is. Replace all the tarballs you use together (they depend on each other at `^0.3.1`).

- `disconnect` now says when Journear Passport signed this device out: `{ code: 4900, reason: 'signed_out' }` (the user signed the
  device out from Journear Passport's own page, used `revokeOtherDevices()` on another device, signed in to your app again in
  another tab of this device, or your app's settings ended the session). The vault is fine: you may want to show
  "You were signed out, log in again" for it rather than a reload message ([section 3](#3-create-the-client)).
  Without `reason`, `disconnect` means what it did before. New types: `HanaDisconnect` (the event) and
  `DisconnectReason`.
- `launcher` now has `clickable`: `true` for Journear Passport's button the user must click ("Review in Journear Passport", "Sign in with
  Journear Passport", an export), `false` for the short "Signed by Journear Passport under …" notice after an auto-signed request and whenever
  it is hidden. If you point users at the button, do it only when `visible && clickable`
  ([section 5](#5-your-page-origins-csp-popups)).
- The mainnet demo's refusal reasons include `mainnet_demo_wrong_destination` in the types (a Sodax deposit, bridge or
  swap that would send funds anywhere but the user's own wallets, [section 12](#12-test-and-live-keys)).
- `@hana-id/core` also exports what Journear Passport's own pages use (`evmChainInfo`, `KNOWN_EVM_MAINNETS`, the
  `@hana-id/core/home` layouts); your app needs none of them.

Arrived from Journear Passport's side with every SDK release, no upgrade needed: an open tab of your app that was signed out from
Journear Passport's own page ends its session within about a minute while it is in use, and the vault checks again before each
signature you ask the user to approve and each cached identity token ([section 4](#4-log-in-log-out), "Signed out
from Journear Passport"); a request refused for that rejects with 4900 and `data.reason: 'signed_out'` (show the same signed-out
notice for it).

### Testnet quick start (Sodax)

**Sodax has no testnet.** Its hub is Sonic mainnet and every Sodax chain is a mainnet, while a test app signs for test
networks only. So with a test key you can integrate everything around the swap, but no Sodax swap, deposit or bridge
completes until Journear Passport's mainnet launch (live keys), unless Journear switches the sandbox **mainnet demo**
on for your test app (below the table). What works today, with the demo off:

| | With a test key (`pk_test_…`) |
|---|---|
| Sodax quotes, and building an intent with `createIntent({ raw: true })` | yes: read-only calls against mainnet, nothing signed |
| The adapters' signing, sending and receipts | yes, with ordinary testnet transactions (Base Sepolia, Stellar testnet, …) |
| Signing a Sodax transaction (any mainnet chain) | no: `4100` `mainnet_not_allowed` ([section 12](#12-test-and-live-keys)) |

**The mainnet demo, for a named test app.** On sandbox, Journear staff can switch a capped real-money exception on
for one test app at a time: it then signs on Base, Arbitrum and Stellar's public network, at most $9.99 per
transaction, each request through Journear Passport's window ([section 12](#12-test-and-live-keys), "Journear's sandbox
mainnet demo"). It is off by default, you can't set it in the portal, and it doesn't exist in production: ask
Journear. Journear's hosted demo has it on, and Journear switches it on for the Sodax pilot's app. With it on, a Sodax swap, deposit or
USDC bridge from those three networks completes with your test key.

1. Get a **test app** on `sandbox-dev` ([section 1](#1-your-app-and-the-partner-portal)) (Journear sets it up), with your
   origins: each exact origin your app runs on
   (`https://app.example.com`, staging, previews) plus `http://localhost:<port>` for development. Copy the publishable
   key `pk_test_…` from the app's page.
2. Install the tarballs above (web, core, react if you use React, sodax and the `@sodax/types` your `@sodax/sdk` uses).
3. Allow `https://hana-id-vault-sandbox-dev.tingtc.workers.dev` in your CSP `frame-src`, and your RPCs in
   `connect-src` ([section 5](#5-your-page-origins-csp-popups)).
4. Create the client with `environment: 'sandbox-dev'`, and bind the adapters to test networks for the parts you can
   test end to end (the Stellar testnet, EVM testnets such as Base Sepolia (84532) or Sonic testnet (14601)):

   ```ts
   const hana = createHana({
     publishableKey: 'pk_test_…',
     environment: 'sandbox-dev',
     evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 },
     stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },
   });
   const stellarProvider = createSodaxStellarProvider(hana, {
     networkPassphrase: 'Test SDF Network ; September 2015',
     horizonUrl: 'https://horizon-testnet.stellar.org',
     sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
   });
   const evmProvider = createSodaxEvmProvider(hana, { chainId: 84532, rpcUrl: 'https://sepolia.base.org' });
   ```

   A test app may list mainnet chains in `evm.chains` too (`createHana` accepts them, and reads such as `eth_call`
   work there); only signing and switching to them are refused ([section 11](#11-sodax-adapter)).
5. Call `hana.login()` from a click; quote and build intents with Sodax; send testnet transactions through the
   adapters. Sodax's own mainnet swaps through Journear Passport wait for live keys.

## 3. Create the client

```ts
import { createHana } from '@hana-id/web';

const hana = createHana({
  publishableKey: 'pk_test_…',
  environment: 'sandbox-dev',
  // optional: only if you use EVM chains
  evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 },
  // optional: only if you use Stellar
  stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },
  // optional: where the vault iframe goes (default document.body)
  container: document.body,
  // optional (SDK 0.7.0): false turns off the SDK's screen-reader status (section 4, "Your own loading state")
  announce: true,
});

await hana.ready; // the vault is up and the status is known (a reload has already been restored)
hana.status;      // 'logged_out' | 'unlocking' | 'logging_in' | 'logged_in' | 'error'
hana.addresses;   // { stellar: 'G…', evm: '0x…', near: '6e5e…' } or null
hana.supportId;   // 'HANA-XXXX-XXXX' while logged in, or null (section 4, "Support ID")
```

Create one client per page and keep it. `hana.destroy()` turns the wallet off on the page: it removes the iframe and
its listeners (for example on an SPA unmount) and doesn't log the user out. To turn it on again, create a new client
([Turning the wallet off and on](#turning-the-wallet-off-and-on)).

RPC, Horizon and Soroban RPC URLs (`evm.chains[].rpcUrl`, `stellar.horizonUrl`, `stellar.sorobanRpcUrl`, and the
Sodax adapters' `rpcUrl`, `horizonUrl`, `sorobanRpcUrl`) must be `https://` for a `pk_live_` key; plaintext `http://`
is accepted only on `localhost` and other loopback hosts (a local node), and for `pk_test_` keys anywhere. URLs with
credentials (`https://user:key@…`) are refused for every key. `hana.testApp` says which rule applies.

`environment` names the Journear Passport deployment. The client takes the Journear Passport origins from its own build, so no configuration
can point it at another vault. `sandbox-dev` (testnet) uses:

| | Origin |
|---|---|
| `vaultOrigin` | `https://hana-id-vault-sandbox-dev.tingtc.workers.dev` |
| `authOrigin` | `https://hana-id-auth-sandbox-dev.tingtc.workers.dev` |

Events:

```ts
hana.on('statusChanged', (status) => {});
hana.on('accountsChanged', (addresses) => {}); // { stellar, evm, near } or null
hana.on('sessionExpired', () => {});            // the session reached its limit: log in again
hana.on('disconnect', ({ code, reason }) => {}); // 4900; reason 'signed_out': Hana signed this device out (log in again), else the vault is gone
hana.on('walletLoadingChanged', (loading) => {}); // SDK 0.7.0: hana.walletLoading changed (section 4, "Your own loading state")
hana.on('loginProgress', ({ stage }) => {});    // 'popup_connected' | 'email_code' | 'passkey' | 'token' | 'linking' | 'chain' | 'wallet_found' | 'wallet_new' | 'key_pending' | 'done'
hana.on('launcher', ({ visible, label, clickable }) => {}); // Hana's button or notice is shown or hidden; clickable: the user must click it ("Review in Journear Passport", …)
hana.on('autoApproved', ({ kind, chain, contract, function: fn }) => {});
hana.on('persistenceChanged', (persistence) => {}); // 'none': this login won't survive a reload (see "Sessions")
hana.on('linkChanged', ({ provider, status, effectiveAtMs }) => {}); // a sign-in method added, activated or removed (section 4)
hana.on('supportIdChanged', (supportId) => {}); // 'HANA-XXXX-XXXX' or null (section 4, "Support ID")
hana.on('destroyed', () => {});                 // hana.destroy() ran (SDK 0.5.0); the last event
```

`disconnect` is always code 4900. With `reason: 'signed_out'` (SDK 0.3.1 or later) Journear Passport ended this device's
session: the user signed the device out from Journear Passport's own page, or used "log out other devices"
(`revokeOtherDevices()`) on another device, or signed in to your app again in another tab of this device, or your
app's settings ended it (persistence turned off, the origin removed). The vault is fine: show "You were signed out,
log in again", not "reload". Without `reason` the vault doesn't say why: the vault connection may be gone (then
`hana.status` is `'error'`: reload, or create the client again), or the session ended another way (another tab of your
app logged out, the session expired on Journear Passport's side, a stored session that couldn't be opened, a tab of an older Journear Passport
build ended it). When `hana.status` is `'logged_out'`, the vault is fine and a new login is all that's needed. The
request that was waiting when it happened (a signature, an export) rejects with 4900 and the same `data.reason:
'signed_out'`, so show one message for both. Your own `logout()` sends no `disconnect` (only `accountsChanged` with
null), and neither does a disconnect from a wallet library, which is the same sign-out.

`loginProgress: passkey` (SDK 0.8.0) means the device is asking the user for their passkey (its own sheet is up). An
older SDK never gets it.

`loginProgress: wallet_found` and `wallet_new` (SDK 0.7.0) come after `chain` when Journear has switched instant
sign-in on: a returning wallet was recognised ("Loading your wallet…"), or this is a first sign-in ("Creating your
wallet…"). Use them only to word the wait: they carry no address, and the sign-in can still fail. An older SDK never
gets them.

`loginProgress: key_pending` means a new sign-in key isn't active yet
(it goes live within minutes): the vault waits up to 30 s and tries once more, then reports `chain` again. Show
something like "Almost ready…". If the retry is refused too, the
login rejects with `api_unavailable`; ask the user to sign in again in a few minutes.

**Words for each step.** The SDK has no ready-made words for `loginProgress` (or React's `loginStage`): `stage` is a
code, so map it to your own text. For a step you don't know (a later release may add one), show "Signing in…",
never the code. Suggested:

| `stage` | When | Suggested words |
|---|---|---|
| `popup_connected` | the Journear Passport window opened | "Signing in…" |
| `google` | the user went to another sign-in page | "Continue in the window" |
| `email_code` | a code was emailed | "Check your email for a code" |
| `passkey` | the device asks for the passkey (SDK 0.8.0) | "Use your passkey" |
| `token` | the sign-in was accepted | "Signing in…" |
| `linking` | this sign-in joins two sign-in methods | "Signing in…" |
| `chain` | the window's part is done; the wallet loads (the window usually closes now) | "Loading your wallet…" |
| `wallet_found` | a returning wallet was recognised | "Loading your wallet…" |
| `wallet_new` | a first sign-in | "Creating your wallet…" |
| `key_pending` | up to 30 s while Journear switches on a new sign-in key | "Almost ready…" |
| `done` | the wallet is ready; `login()` resolves next | "Signed in" |

`hana.ready` rejects with `vault_unavailable` when the vault doesn't load. The SDK gives the vault frame 5 s to answer
(the vault says `connected` as soon as it has checked your page). A frame still loading at 5 s gets 5 s more; a frame
that loaded but didn't answer within 1.5 s of loading is replaced once (SDK releases after 0.2.0; 0.2.0 waits the full
5 s). A vault that answered then has 20 s to finish starting (restoring a session waits on one Journear Passport API call). On any
failure the SDK removes the frame. `error.data.reason` says which part failed:

| `data.reason` | What happened | Usually |
|---|---|---|
| `csp_frame_src` | your page's CSP blocked the frame (detected at once, no retry) | `frame-src` ([section 5](#5-your-page-origins-csp-popups)) |
| `no_answer` | the frame loaded but the vault never answered, in either of two frames; `data.origin` and the message name the page origin that was checked (SDK releases after 0.2.0) | your page's origin (or a page framing it) isn't exactly one of your app's allowed origins (often a dev server that moved to another port), or the key is unknown or suspended: the vault page refuses to be framed and says nothing, by design |
| `frame_timeout` | the frame didn't load within 10 s | the network, or Journear Passport's page Workers slow to answer |
| `ready_timeout` | the vault answered but didn't finish starting within 20 s | the Journear Passport API slow or unreachable |
| `frame_replaced` | something navigated the vault frame before it was ready | another script on your page |

`data.attempts` is how many frames were tried. `hana.readyTimings` (test apps) has a `retry` stage when the second
frame was used. A page whose origin isn't one of your app's origins, or an unknown or suspended key, fails with
`no_answer` about 3 s after the client is created (two frames, each given 1.5 s after it loads; about 10 s with SDK
0.2.0). Journear Passport can't tell your page which of these it was (the vault refuses without saying why, so that a framing page
learns nothing about a key or an origin), so check the origin first: `data.origin` against the app's **Web addresses (origins)** tab.

**Dev servers that change port.** Vite (and most dev servers) moves to the next free port when its own is taken, and
`http://localhost:5174` is not `http://localhost:5173`: the page then runs on an origin your app doesn't allow. Pin the
port so a busy one fails loudly instead, and allow exactly that origin (or, for a test app, the `http://localhost:*`
wildcard):

```ts
// vite.config.ts
export default defineConfig({ server: { port: 5173, strictPort: true } });
```

Also check that `localhost` reaches your server: a server listening on IPv6 only (`[::1]:5173`) answers a browser's
`localhost:5173` before one on `127.0.0.1:5173`, so another process can hold "your" origin.

### Turning the wallet off and on

SDK 0.5.0. A page can turn Journear Passport off with `hana.destroy()` and on again with a new `createHana` (a wallet
kit's switch, a settings page, a `HanaProvider` remounted with a new `key`, or React's strict mode, which mounts
twice). The order doesn't matter: the new client may be created before or after the old one is destroyed.

- **The old client is gone for good.** From the first moment of `destroy()`, `hana.ethereum` rejects every request
  with `4900` (`eth_chainId` and reads too, also a call made from one of its own listeners); it then emits
  `accountsChanged []` and `disconnect` (`4900`) and keeps nothing of the client. `destroyed` fires, the last event
  (`hana.destroyed` is then `true`). The user is still signed in: the new client finds the session as a reload would.
- **EVM wallet lists need nothing from you.** EIP-6963 has no "wallet gone" event, and lists such as wagmi's keep the
  first announcement of each `uuid`. So Journear Passport has one announcement per page and environment, the same for
  every client: `hana.eip6963`, `{ info, provider }`, frozen (`null` without `evm`). Its `provider` forwards to the
  `hana.ethereum` of the newest client that is still on, else the next newest; while the wallet is off it rejects with
  `4900`. wagmi lists "Journear Passport" once, through the same connector, so don't reset its EIP-6963 store or
  remove the connector. Its connection ends when the wallet goes.
- **When the wallet comes back** with the user still signed in, wagmi connects again by itself, as it does for an
  unlocked browser extension (wagmi does the same on a plain reload of the page). A "Disconnect" through wagmi signed
  the user out (SDK 0.5.1), so after one there is no session to come back to. A "Disconnect" of your own that doesn't
  go through wagmi leaves the user signed in: keep your own flag then, and don't show the wallet as connected.
- **While the wallet is off,** wagmi still lists that connector (its `id` is `hana.eip6963.info.rdns`), and
  connecting through it fails with `4900` and the message "Journear Passport is turned off on this page.". To hide it,
  leave the connector with that `id` out of the list you show; a kit that can't filter its list shows that error when
  the entry is clicked.
- **One entry per environment.** Two clients alive at once on one page and one environment (two apps, or two keys)
  share it: it is the newest one's, and the older client is reachable through its own `hana.ethereum` only (wagmi
  keeps one connector per wallet anyway). Switching to another app with the same environment moves the same wallet
  entry to the new app: wagmi's connector then reports the new app's account. Two environments have two entries.
- **What you built on `hana.ethereum` itself** (viem's `custom(hana.ethereum)`, ethers' `BrowserProvider`, a connector
  you created with it) belongs to that client: build it again on the new `hana.ethereum`, or once on
  `hana.eip6963.provider`, which follows the newest client. The two answer the same, but they are different objects.
- **The entry is shared by everything on the page** (wagmi and any other library listening to it): on it, remove only
  your own listeners (`removeListener`), never `removeAllListeners()`, which would also remove theirs. Its events go
  to every listener in one order, one at a time; a listener may fire during `createHana` itself. Don't switch chains
  from a `chainChanged` listener in reaction to another listener doing the same: two such listeners keep the page
  busy switching back and forth.

The `uuid` is random, kept in memory for the page's lifetime and never stored: a reload, another tab or another site
gets a new one, so it can't be used to recognise a user across pages. Turning the wallet off and on changes no address.

### Testing your integration

- Tests that call `createHana()` need a browser-like environment: jsdom or happy-dom (Vitest:
  `test: { environment: 'happy-dom' }`; Jest: `testEnvironment: 'jsdom'`). In plain Node it throws.
- A hand-made fake `window` needs at least `document.createElement` (the SDK adds a frame and a hidden status
  `div`), `document.body`, `addEventListener` / `removeEventListener` on the window and its `document`, the window's
  `dispatchEvent`, and `localStorage` (without it, a sign-out doesn't hold across a reload).
- Journear Passport doesn't load in a test, so `hana.ready` rejects (`vault_unavailable`), but only after about 5 to
  10 s: don't await it in tests. Test your screens against a stand-in for `@hana-id/web` that sends the same events,
  and try real sign-in by hand on sandbox-dev.

## 4. Log in, log out

```ts
button.addEventListener('click', async () => {
  try {
    const { stellar, evm } = await hana.login(); // call it directly in the click handler, before any await
  } catch (e) {
    // e is a HanaError: e.code is a number (4001, …) or a string ('login_cancelled', 'login_timeout', …)
  }
});
```

- **Call `login()` synchronously in a user click.** It opens the popup before anything else, while the browser
  still allows popups. If the browser blocks it anyway, the vault shows a "Sign in with Journear Passport" button (bottom right)
  and the call resolves once the user clicks it and signs in. That costs the user one more click.
- Already logged in: `login()` resolves at once. `hana.cancelLogin()` ends a pending one.
- **After `cancelLogin()`, the Journear Passport window may stay open**. The SDK
  closes it only if it hadn't loaded yet. That's fine: nothing the user does in it can sign them in any more; if they
  carry on, it says "Sign-in stopped" or closes. Don't try to close it yourself or wait for it. A new `login()` opens
  a new window. Journear's card has no Cancel button: your page's Cancel is how your page stops a sign-in.
- <a id="a-repeat-login-joins"></a>**A repeat `login()` joins the running sign-in** (SDK 0.7.0; with 0.5.3 or
  earlier a second `login()` replaces the first, which rejects with
  `login_cancelled`). A user who clicks your Sign in or Connect button again while a sign-in runs no longer starts
  over. The repeat call opens no window and resolves or rejects exactly as the first call does (the same addresses,
  or the same error). `eth_requestAccounts` and `hana.stellar.getAddress()` go through `login()`, so a wallet kit's
  second Connect joins too. What the user sees: while the Journear Passport window is still open, it comes to the
  front; once it has closed itself and the wallet is loading, Journear's card says "Almost ready…". A repeat call
  still **replaces** the running sign-in (the first rejects with `login_cancelled`) in three cases: it names another
  `method` or `emailHint` than the running one (a call with no options never does); the running one is still waiting
  for a click on "Sign in with Journear Passport" because its window was blocked (your new call has a click, so it
  can open the window); or the window was closed by the user and the sign-in is not yet past it. `cancelLogin()`
  ends the sign-in for every call that joined it. So keep your Sign in button enabled while `status` is
  `logging_in`: a second click is harmless.
- <a id="signing-while-the-wallet-loads"></a>**Signing while the wallet loads waits for the wallet** (SDK 0.7.0;
  with 0.5.3 or earlier such a call fails with `4100`). After the Journear Passport window has closed
  itself and before `login()` resolves (the `loginProgress` stage `chain` has been seen), a signing call no longer
  fails. Every signing method does this: `hana.stellar.sign*`, `hana.near.sign*`, `hana.signRaw`,
  `hana.evm.sendSponsored`, `hana.requestAutoApprove`, and on `hana.ethereum` `personal_sign`,
  `eth_signTypedData_v4`, `eth_signTransaction`, `eth_sendTransaction` and `wallet_sendCalls`.
  `hana.prepareApproval()` opens the window in the same way. What happens:
  - Called in a click, the approval window opens in that click and says "Almost ready…". When the wallet is ready the
    same window shows the request. Nothing is sent to be signed before that, and the user still has to approve.
  - With no window (no click, or a popup blocker) the call waits too. Journear's card says "Almost ready…", and the
    request goes to the "Review in Journear Passport" button when the wallet is ready.
  - The call has no time limit of its own. It ends when the sign-in ends.
  - It rejects with `4100` and `data.reason: 'signin_ended'` if the sign-in fails, is cancelled (`cancelLogin()`,
    `logout()`) or is replaced by another `login()`. `data.signin` is the sign-in's own error code, for example
    `login_cancelled` or `api_unavailable` (`hana.evm.sendSponsored` gives the reason only). Its window closes.
  - It rejects with `4001` if the user closes the waiting window (`data.reason: 'window_closed'`, SDK 0.9.0). The
    sign-in carries on.
  - An address you pass that is not the signed-in wallet's is refused with `4100` once the wallet is ready, as it is
    for a signed-in user. An `eth_sendTransaction` or `eth_signTransaction` is refused (`-32602`) if your page
    switched chains while it waited.
  - At most 100 calls wait at once; one more rejects with `4100` (`data.reason: 'too_many_waiting'`).
  - Before the wallet is loading (the user is still in the sign-in window) and on a signed-out page, nothing
    changes: `4100`.
  So you can enable your Sign and Send buttons as soon as the sign-in window closes.
- <a id="your-own-loading-state"></a>**Your own loading state** (SDK 0.7.0).
  - `hana.walletLoading` is `true` while the wallet loads: from the moment the sign-in window has done its part
    (`loginProgress: chain`) until the sign-in ends, however it ends. A sign-out meanwhile (`logout()`, a
    disconnect) ends it at once: when `logout()` resolves, `status` is `logged_out`, `walletLoading` is `false`, and
    `login()` has rejected with `login_cancelled` and `data.reason: 'logout'` (show nothing for it). From Journear
    Passport's side, with every SDK version; before, the page looked signed in for a few seconds more. It is `false` while the user is still in the
    sign-in window, when signed in and when signed out. `status` stays `logging_in` throughout. The
    `walletLoadingChanged` event gives the new value at each change. Use it to show your app as signed in
    ("Usable while it loads", below); keep your Connect button enabled (a repeat `login()` joins).
  - `await hana.walletReady()` gives the wallet's addresses once there is a wallet. Signed in: at once. While a
    sign-in runs: when it finishes, or it rejects with that sign-in's error. Signed out with no sign-in running: it
    rejects with `4100`. It never opens a window and never starts a sign-in.
  - **Usable while it loads** (what the demo app does). When `walletLoading` turns `true`, show your app as signed
    in and let people use it. An action that needs the wallet opens Journear's window in the click and waits.
    If your page then announces "signed in" itself, pass `announce: false` so screen readers hear one status:

    ```ts
    signButton.onclick = async () => {
      const ticket = hana.prepareApproval(); // in the click: the window opens and says "Almost ready…"
      try {
        const { evm } = await hana.walletReady();
        await hana.ethereum.request({ method: 'personal_sign', params: [message, evm] });
      } catch (e) {
        ticket.cancel(); // closes the window if it was not used
        throw e;
      }
    };
    ```

  - **Screen readers.** The SDK adds one visually hidden status element to your page, beside its iframe. It says
    "Signing in…" when the wallet starts loading and "Signed in." when it is ready. If the loading sign-in fails
    and Journear's own card is not there to say so, it says "Sign-in didn’t finish.". The last two are emptied
    after 5 seconds, and "Signed in." at once when the user is signed out. It says nothing while Journear's card
    is on show (the card speaks for itself), and nothing when your page ends the sign-in itself. If your page
    announces sign-in itself, turn it off: `createHana({ announce: false })`. The element has no styles a
    Content-Security-Policy would block.
- **A closed popup**. A user who closes the Journear Passport popup while it waits for them (at any
  sign-in step) ends the sign-in: within about 2 seconds `login()` rejects with `login_cancelled` and
  `data.reason: 'popup_closed'`, and the status is `logged_out` again. Moving between sign-in pages is never a close,
  and a slow popup is never cancelled. A popup closed while Journear Passport finishes on its own (the NEAR
  transaction after the sign-in) doesn't stop the sign-in: `login()` resolves as usual. A popup closed before it connected
  is `coop_blocks_popup` at once; one that never connects is `login_timeout` with `data.stage: 'connect'` after 15 s.
- <a id="the-window-closes-before-login-resolves"></a>**The window closes before `login()` resolves** (live on
  sandbox-dev since 2026-12-10; every SDK release, nothing to change in your code to get it). Once the sign-in reaches its last step
  on NEAR (`loginProgress: chain`), the Journear Passport window closes itself, unless it has something to ask or
  show the user (a sign-in method linked to the wallet, a link made by this sign-in, the email-sharing screen of an
  app that asks at sign-in). The wallet then finishes in the background, a few seconds more, and `login()` resolves
  when it is ready, as before. Meanwhile Journear's card (the vault's 320×72 frame at the bottom right, below) says
  "Loading your wallet…" and hides when the wallet is ready. That is the quiet card (on sandbox-dev since
  2026-12-10), for releases before 0.7.0; before it the card also said "Creating your wallet…" for a first
  sign-in, could show the wallet's shortened addresses, and said "Your wallet is ready" for 3 seconds. **From SDK
  0.7.0 on the card shows nothing while the wallet loads**: your page's own loading state is what
  the user sees. With any SDK the quiet card never shows an address, and says "Almost
  ready…" if the user asks to sign in again, and "Taking a bit longer…" after 12 seconds. What this means for your
  page:
  - **A closed window means neither "signed in" nor "cancelled".** Wait for `login()`. After the window has
    closed itself, the user can no longer cancel the sign-in by closing it; your Cancel (`cancelLogin()`) still works.
  - **Draw your loading state at `loginProgress: chain`** (and on `wallet_found` or `wallet_new` with SDK 0.7.0,
    when your environment sends them): your signed-in screen with a loading wallet, not the sign-in buttons.
  - **`login()` can still reject after the window is gone** (a network failure, `wallet_check_failed`). The card then
    says "Sign-in didn’t finish." with a "Try again" button (the `launcher` event's label is "Try signing in again";
    a tap opens a new sign-in window; its result reaches your page as `accountsChanged` and `statusChanged`, not
    through the `login()` that rejected), or "Sign-in stopped." with a "Sign in again" button. (Once the signer contract's
    next version is live in your environment, one more card exists: "A sign-in was removed." with a "Sign in again"
    button, when a sign-in was refused because one of the wallet's sign-in methods
    had just been removed; `login()` rejects with `api_unavailable` or `derive_failed` and
    `data.reason: 'session_cut_off'`.) The card goes after 30
    seconds, at a sign-out, or when a sign-in succeeds: `login()`'s rejection is your lasting signal. Show your
    sign-in buttons again.
  - **Don't load a new page until `login()` resolves.** Leaving the page in those seconds loses the sign-in (no money
    is involved; the user signs in again).
  - **Don't cover the card** ([section 5](#5-your-page-origins-csp-popups)): it is where the user sees the wallet
    loading and, rarely, that the sign-in stopped.
  - **Nothing of the wallet is kept for the card.** Before the quiet card (on sandbox-dev since 2026-12-10), Journear Passport's frame kept
    the wallet's shortened addresses in its own storage in that browser and showed them in the card at the next
    sign-in. The quiet card removes that: the stored copies are deleted the next time the frame runs on your site,
    and the card shows no address. Your page was never told any of it. `login()` and `accountsChanged` remain the
    only source of addresses for your code.
  - If a browser won't let the window close itself, it says "Almost done. You can close this window. Your wallet is
    loading in the app."
- <a id="a-sign-in-outside-a-click"></a>**A sign-in outside a click.** `login()` (and `eth_requestAccounts`, the Stellar
  Wallets Kit module's `getAddress()`, `linkAccount()`) called outside the user's click never opens the window, even
  where your site allows popups (SDK 0.5.2): Journear Passport shows its "Sign in with Journear Passport" button on your
  page, and `status` is `logging_in` until the user clicks it or cancels. So a wallet library that restores a
  remembered connection when the page loads should check `hana.addresses` first (after `await hana.ready`): `null`
  means signed out, so forget the connection and don't call `getAddress()`, `eth_requestAccounts` or `login()`.
- **An unfinished login.** A user who leaves the popup open without finishing leaves `login()` pending. Keep the page
  usable meanwhile (`status` is `logging_in`; offer a Cancel that calls `cancelLogin()`). After 5 minutes the vault
  ends it: `login()` rejects with `login_timeout` and `data.stage: 'pending'`.
- A first login takes several seconds after the user has signed in (one NEAR transaction plus the MPC; estimated
  6.5–7 s, to be measured on testnet). Show progress with `loginProgress`. A reload needs one API call (estimated
  0.1–0.3 s).
- **Sessions.** With the default `'session'` persistence the wallet survives reloads and new tabs for 23 h 50 min
  after the sign-in, whether the user comes back in between or not. Then `sessionExpired` fires and the user signs in
  again. The session's `expiresAtMs` is the sign-in plus the session limit. (Earlier the defaults were 12 h, and 2 h
  without use. Every existing app was moved to the new defaults with this change. A user who was signed in when it
  went live keeps the end they had, at most 12 hours after their sign-in, and gets the new limits at their next
  sign-in.) You can set shorter limits, including a shorter idle limit, in the partner portal
  ([section 7](#7-app-settings)): on a shared or public computer a user who doesn't sign out leaves the wallet usable
  by the next person for as long as these limits allow, so choose them for where your users are. An open tab that
  sends the vault no request that uses the key (a signature, an export, revoking other devices, an auto-approve
  consent request) for 2 hours, or for your idle limit if that is shorter, drops its key from memory; polling status
  or addresses doesn't count. Your page sees nothing (status, addresses, `expiresAtMs` and auto-approve status keep
  answering, and no event fires), and the next request that uses the key restores it with one API call, as a reload
  does, while the session is still alive on Journear Passport's side: all day with the default limits, and until
  your idle limit otherwise. The idle limit counts from when the user last opened your app or approved something;
  a request from a tab left alone doesn't count as use (with an idle limit of 2 hours or less, a tab left that long
  needs a new sign-in). If
  Journear Passport's API can't be reached for that call, the request fails with `api_unavailable` and
  `data.reason: 'share_unconfirmed'`; the user stays signed in, and the same request works once the API answers. With `'none'`, every page
  load is a new login, and an open tab's session ends after 2 hours without such a request (or your idle limit, if shorter). If the browser blocks storage (some private modes), the vault falls back to `'none'` and
  `hana.warning` is `storage_unavailable`. The same if the browser's storage fails while a saved sign-in is being
  opened at page load: the page starts signed out with that warning, and a sign-in then lasts for that tab only. `login()` resolves as soon as the wallet is ready; the vault then saves
  the session for reloads in the background (one API call). If that fails, the wallet keeps working in this tab,
  `hana.persistence` becomes `'none'` (with a `persistenceChanged` event; `useHana()` re-renders), and the next page
  load needs a new login; a reload within that moment after `login()` resolved is a new login too.
- **Signed out from Journear Passport.** A user can sign a device out of your app from Journear Passport's own page (for a lost or stolen
  device). A tab of your app already open there can't sign after about a minute, and ends its session within about a
  minute while it is shown and in use (a few minutes in a tab nobody is using, at once when a hidden tab is shown
  again, or at its next signature or identity-token request; a tab nobody has used for 2 hours has stopped asking and
  ends at that next request): your page gets `accountsChanged` with no addresses and
  `disconnect` (code 4900, `reason: 'signed_out'` in SDK 0.3.1 or later), then shows signed out; tell the user
  to log in again, no reload is needed. A signature waiting for approval in that moment rejects with 4900 and
  `data.reason: 'signed_out'` (with every SDK release: it comes from the vault). To do this the vault asks Journear Passport's
  API about once a minute while a wallet is open in a shown tab in use, every 5 minutes when nothing happens there, and
  before each signature you ask the user to approve and each cached identity token. If Journear Passport's API can't be reached for
  more than 3 minutes, such a request fails with `api_unavailable` and `data.reason: 'share_unconfirmed'` before any
  popup; the user stays signed in, and the same request works again once the API answers. With `'none'` there is no
  device to sign out (each page load is its own login).
- **Email login**. In an email-only app `hana.login()` goes straight to the email step. An app with more methods
  shows a chooser. The email path
  asks for the address, mails a 6-digit code, and the user types it into the same Journear Passport popup (never into your page).
  To skip the chooser, pass the method; to prefill the address you already know, pass `emailHint`:

  ```ts
  await hana.login({ method: 'email', emailHint: 'ada@example.com' }); // still in the click
  ```

  In React, `useHana().login({ method: 'email' })` takes
  the same options (SDK releases after 0.2.0, [section 10](#10-react)). A method your app doesn't
  offer rejects with `login_method_unavailable`; bad options reject with `-32602` before any popup opens.
  With SDK 0.8.0, `{ method: 'passkey' }` opens the window on its passkey step, for an app Journear has turned
  passkeys on for (`emailHint` goes only with `'email'` or no method).
  `loginProgress` adds `email_code` (the code was sent) and `linking` (this login joins two sign-in methods). The popup handles wrong and expired codes, "Resend code"
  and "Use a different email" itself; if the user then cancels, `login()` rejects with `code_invalid`,
  `challenge_expired`, `rate_limited` or `login_cancelled`. Your page never sees the address unless you passed it.
- <a id="sign-in-methods-and-links"></a>**Sign-in methods and links** (an app with email). What the user sees, by
  case (Journear Passport decides every case; your page only sees the result):

  | The user… | They see | Result |
  |---|---|---|
  | has neither wallet | the usual sign-in | a new wallet for that method |

  While a link is pending, signing in with the
  pending method fails with `link_pending` (`data.effectiveAtMs`: when it opens the wallet). The user can cancel it
  from the Journear Passport popup's banner at their next sign-in. An email that waits to join a wallet can
  also cancel it itself: its refused sign-in leaves the popup open on the waiting link, with **Cancel this link** (one
  more code to the address) and **Keep the link**. Your `login()` has already rejected with `link_pending` by then;
  nothing else reaches your page. A method linked to someone's wallet (it opens that wallet but isn't its first
  sign-in) is asked, before its sign-in opens the wallet, whether to keep the link or remove itself (not for a link
  Journear made by itself). **That was me** (not asked again about that link in that
  browser), or **Remove this link** then **Sign in to move money out**: `login()` goes on as usual. **Remove this link** then
  **Yes, remove it**: `login()` rejects with `login_cancelled` and `data.reason: 'link_remove'`,
  and the popup finishes the removal (one more check that it's them); a later sign-in with that method opens a new wallet
  of its own. Otherwise the popup closes itself once the sign-in reaches its last step on NEAR ("The window closes
  before `login()` resolves" above).
  - `await hana.account()` → `{methods: [{provider: 'email', status: 'active' | 'pending', effectiveAtMs,
    root}]}`: the wallet's own method (`root: true`) and the ones linked to it. With SDK 0.8.0, `provider` can also be
    `'passkey'` (only ever `root: true`), and the answer adds `passkeyRemoval` (null, or the passkey's removal:
    `{effectiveAtMs, requestedByKind, inForce, final}`, [release notes, 0.8.0](#release-notes)). No identifiers, no addresses. Calls
    within 5 s of a read share it. After a login, a link or a banner's action the vault reads afresh, and a call made
    then waits for that read, so it always includes the change; if that read fails, the call fails with
    `api_unavailable` (try again) rather than answer the list from before. When a sign-in method is removed or a
    waiting one cancelled in another tab or window of your app, the next call in this one reads afresh too. **Show
    pending methods to the user** ("An email will be able to open this wallet from …") and tell them to sign in to
    cancel it if it isn't theirs: the mailbox of a pending email may be an attacker's.
  - `hana.on('linkChanged', ({provider, status, effectiveAtMs}) => …)`: a method was added (`pending` or `active`),
    became active, or was `removed`. It fires after a login that linked, at the first `account()` call of a session
    for each pending method, and whenever `account()` sees a change.
  - `await hana.linkAccount({ method: 'email' })`, in a click like `login()`: adds a sign-in method with
    another address (for example a work email). The Journear Passport popup signs in the new method, then the
    wallet's own; the link opens the wallet after 24 h (`{provider, status: 'pending', effectiveAtMs}`). It rejects
    with `link_refused` (`data.reason`: `provider_taken`, `account_full`, `already_linked`, `has_wallet` when that
    method already opened a wallet of its own, `links_unavailable`, `wrong_account` when the wallet's own sign-in was
    another account) before any transaction.
    On a wallet made with a passkey (SDK 0.8.0 or later), the new method is the wallet's backup: the popup says
    "Add a backup?", signs in the new method, then asks for the wallet's passkey (a backup can't add another backup),
    and shows the result itself. More reasons: `unsupported` (the passkey is being removed, your app no longer offers
    passkeys, or the browser can't use passkeys), `wrong_account` (another passkey answered); `busy` while one of your
    signing requests waits; `login_cancelled` when the user cancels. After a failure the popup shows why, and the
    call settles when the person closes the popup (at most 5 minutes; at once if the user signs out). Meanwhile
    another `linkAccount()` or `requestEmailSharing()` is not refused with `busy`. `api_unavailable` with `data.reason: 'link_unknown'`: the answer was
    lost and the chain doesn't show the link yet; read `hana.account()`.
- <a id="support-id"></a>**Support ID** (SDK 0.2.0 or later). While a user is logged in,
  `hana.supportId` is their Support ID, `HANA-XXXX-XXXX` (`useHana().supportId` in React; `supportIdChanged` when it
  changes; null when logged out). It is the short form of the identity token's `sub` (section 15), so it is the same
  wherever the user's `sub` is (on most apps, every app of your scope; on an app with its own `sub`, that app only)
  and for every sign-in method of the user's account, and your backend can compute it from the `sub` it stores (`supportIdFromSub`, [section 15](#15-identity-token-your-backend)). It carries no address, email or account name, and it isn't a credential: Journear's staff change
  nothing on a code alone. Show it where your users look for help, put it in your diagnostics, and give it to Journear
  when you escalate, with the error `code`, its request ID (`error.requestId`, section 13), when it happened and the
  app; Journear's support finds the user, their logins and sessions by it, and a failed request by its request ID (Journear Passport
  keeps no user id on failed requests), whether it is your app's own Support ID or the one the user's wallet has for
  all its apps. The Journear Passport
  approval popup also shows it in its details ("More details"), so a user can read it out. It comes from Journear Passport's API with the
  session: `null` for a session saved before this release (until the user's next login) and on an environment that
  can't compute it. An SDK older than 0.2.0 never receives it (the vault gives older SDKs exactly the answers they
  know). <a id="address-mismatch-reports"></a>If a user tells you Passport Home warned them that Journear's records show
  a different address for their wallet ("Check before you send"), or that it stopped because their wallet doesn't
  match its records, forward it to Journear at once, with their Support ID and when it happened: Passport Home tells
  them to contact your support team (on a wallet several partners' apps share, it sends them to Journear support). Journear's staff are alerted automatically too; your report links it to the
  person. Tell the user to use only the addresses Passport Home shows after "Show my addresses", never one from an
  email or a message.
- `await hana.logout()` signs this app out on this device, in every tab, for every chain. It sends no transaction. It
  finishes once this device is signed out (the saved sign-in gone, every tab told), without waiting for Journear
  Passport's servers, which are told right after; so a reload or a new page straight after it stays signed out. It
  rejects only if the browser keeps the saved sign-in and the servers can't be reached (`storage_unavailable`,
  `logout_incomplete`; 0.5.1's notes). A
  wallet library's disconnect does the same: the Stellar Wallets Kit module's `disconnect()`, and on EVM
  `wallet_revokePermissions` for `eth_accounts`, which wagmi's `disconnect` sends (SDK 0.5.1). At the next sign-in the
  user can pick another account.
- `await hana.revokeOtherDevices()` signs the user out of your app everywhere else. It works only within 5 min of a
  fresh login, so offer it right after one.
- `await hana.exportKey('stellar' | 'evm' | 'near' | 'solana' | 'sui')` lets the user take their key elsewhere. Journear Passport shows a button; the key
  appears only in a top-level Journear Passport window, after a fresh sign-in (for email, a new code) and a typed confirmation, in three steps (Verify, Understand, Export), and never reaches your page. A wallet with linked methods exports its one
  shared key, whichever method the user signs in with; a pending method exports nothing. That window keeps the key for 5 minutes at most, and erases it as soon as the user's session in your
  app ends (`logout()`, revoke, expiry); exporting again starts over with a new sign-in. Stellar keys export as `S…`, EVM keys as `0x…` hex, NEAR keys as `ed25519:…` (SDK 0.4.0), Solana keys as the 64-byte base58 secret key Phantom and `solana-keygen` import, Sui keys as `suiprivkey1…` (each where it is on, below). There is no recovery phrase. Each export is a NEAR
  transaction Journear pays for, so one account can export at most 3 times an hour per app (`rate_limited` after that).
  A shown key hides again after 60 seconds. Continue, Show key and Copy key need the user's own deliberate click (the
  approval window's guard), and Show key and Copy key work only once the user has ticked a box saying no one can see
  their screen. Journear Passport records each export (user, app, chain, time; never the key) for its support staff.
  Offer an "Export private key" entry in your account screen that calls `exportKey`: export is how users keep their
  funds if Journear Passport's key service ever can't derive their key, so don't hide it. No SDK method returns a key.

### Addresses before sign-in finishes (opt-in)

A returning user's sign-in can take a few seconds after they pick their account. With SDK 0.7.0, your page can get
their wallet's addresses during that wait, so it can start loading balances. **These addresses are not yet
confirmed**: they come from an earlier sign-in's records, checked on NEAR, but this sign-in's key has not confirmed
them yet. Almost always it does; if it doesn't, you are told to drop them.

**Three switches, all off by default.** Nothing is sent unless all three are on:

1. Journear's environment switch (Journear's staff);
2. your app's setting: ask Journear staff to switch it on for your app, after you accept the rules below;
3. your code asks for them: `createHana({ …, unconfirmedAddresses: 'read-only' })`.

**The rules you accept** (until `unconfirmedAddressesEnd` says `confirmed`):

- **Do not show an unconfirmed address as a deposit address**, and never ask anyone to send funds to it.
- **Do not let users copy it**: no copy button, no selectable text, no QR code, no link to a block explorer.
- Show only its shortened `display` (`0x3623…fE72`), with a "still loading" mark.
- Use the full address (`readOnlyAddress`) only to read: balances, token lists, history.
- Never sign with it, put it in a transaction, or keep it after the sign-in ends.
- At `confirmed`, switch to the addresses `login()` and `accountsChanged` give (they are the same, now confirmed). At
  `discard`, drop everything you loaded for them and show your plain "signing in" state.

The SDK's types and objects help you keep these rules, but they can't keep them for you: each address is an
`UnconfirmedAddress` object, not a string. Where a parameter is typed as a string, TypeScript refuses it; anywhere
else (plain JavaScript, `any`, a wallet library), a call that wants an address string is refused when it runs, because
the object isn't one. Its text forms (`String(a)`, template strings, `JSON.stringify`) give only the shortened
`display`; the full address is only in `a.readOnlyAddress`, and nothing stops your code from copying that somewhere. A
debugger, or `console.log` of the object itself, may still show the full address: don't log these objects. Unconfirmed addresses never appear in `login()`'s result, `accountsChanged`, `hana.addresses`,
`eth_accounts` or any wallet adapter.

```ts
import { type UnconfirmedAddress, createHana } from '@hana-id/web';

const early = createHana({ publishableKey: 'pk_test_example', environment: 'sandbox-dev', unconfirmedAddresses: 'read-only' });

early.on('unconfirmedAddresses', ({ attempt, addresses }) => {
  const evm: UnconfirmedAddress | undefined = addresses.evm;
  if (!evm) return;
  // Show `display` only, marked as still loading, with nothing to copy.
  showLoadingWallet(`${evm.display} (still loading)`);
  // The full address, for reading a balance only.
  void prefetchBalance(attempt, evm.readOnlyAddress);
});

early.on('unconfirmedAddressesEnd', ({ attempt, outcome }) => {
  if (outcome === 'discard') dropPrefetched(attempt);
  // 'confirmed': early.addresses already holds the same addresses as plain strings: use those from now on.
});
```

- Every `unconfirmedAddresses` is followed by exactly one `unconfirmedAddressesEnd` with the same `attempt`, before
  `login()` settles. `hana.unconfirmedAddresses` holds the open one, or null.
- `confirmed` comes only once `hana.addresses` already holds the signed-in addresses (right after their
  `accountsChanged`), so your page always has one or the other while the sign-in finishes, never neither.
- `discard` has no reason: `login()`'s own result or error says what happened. The SDK also sends `discard` itself
  when the connection to Journear Passport is lost, when you call `destroy()`, and when a new `login()` starts.
- Only some chains may be there (one, two or all three): use what you get.
- Your page may be signed in already (another wallet): `hana.addresses` stays that wallet's until the new sign-in
  finishes. The unconfirmed ones are only in the event and `hana.unconfirmedAddresses`.
- An older Journear Passport, an app Journear hasn't switched on, or a first sign-in: no event. Your page works as
  without the option.
- If an address your page was sent turns out not to be the wallet's own, the sign-in stops: `discard` first, then
  `login()` rejects with `wallet_check_failed` (no money was moved; the user signs in again). It has never happened
  in testing, but handle it.

### When sign-in doesn't finish

`login()` rejects with a `HanaError`. Most of these are the user's own choice, so don't show them as a failure. Show
`userMessage` where you show something (SDK 0.5.0; [section 13](#user-message)), and keep the sign-in buttons.

| `code` (`data.reason`) | What happened | What your page does |
|---|---|---|
| `login_cancelled` (none, or `popup_closed`) | The user closed the Journear Passport window while it was waiting for them, or your page called `cancelLogin()` or a `login()` that replaced it ([section 4](#a-repeat-login-joins)). A window that closed itself at the chain step is never a cancel | nothing, or a quiet "Sign-in cancelled" |
| `login_cancelled` (`logout`) | The user signed out (your `logout()`, a wallet library's disconnect, or a sign-out in another tab of your site) while the sign-in ran, for example while the wallet was loading. It ends at once | nothing: your sign-out shows its own result |
| `login_cancelled` (`link_remove`) | This sign-in method was linked to someone's wallet, and the user chose to remove it. The window finishes the removal | show `userMessage` as information. Next time this method opens a new wallet of its own |
| `link_pending` (`data.effectiveAtMs`) | This method waits to join a wallet. For an email, the window offers to cancel the link | say when it can open the wallet; until then the user signs in the other way |
| `popup_blocked`, `coop_blocks_popup`, `login_timeout` | The window didn't open or connect, or the sign-in was left unfinished | `userMessage`, and a way to try again |
| anything else | | `userMessage` |

```ts
import { HanaError } from '@hana-id/web';

signInButton.addEventListener('click', () => {
  // No await before login(): the Journear Passport window opens in this click.
  hana.login().then(onSignedIn, (e: unknown) => {
    const reason = e instanceof HanaError ? (e.data as { reason?: unknown } | undefined)?.reason : undefined;
    if (e instanceof HanaError && e.code === 'login_cancelled' && reason !== 'link_remove') return; // the user stopped
    showNote(e instanceof HanaError ? e.userMessage : 'Something went wrong. Try again.');
  });
});
```

## 5. Your page: origins, CSP, popups

| Requirement | If not met |
|---|---|
| The page's origin is one of your app's origins, exactly (scheme, host and port; pin your dev server's port, [section 3](#3-create-the-client)) | the vault doesn't load (`vault_unavailable`, `no_answer`) |
| CSP `frame-src` (or `child-src`/`default-src`) allows `vaultOrigin` | `vault_unavailable` at once (an enforced violation is detected; report-only is fine) |
| CSP `connect-src` allows your own EVM RPC (and Horizon / Soroban RPC for Sodax) | your RPC calls fail; the SDK calls them from your page |
| CSP `connect-src` allows Journear Passport's API origin (sandbox-dev: `https://hana-id-api-sandbox-dev.tingtc.workers.dev`) if you use `hana.near.relay` or `hana.near.activate`, and the NEAR RPC you read from | `api_unavailable` ("Journear’s relayer could not be reached"); the SDK calls the API from your page |
| Popups allowed for your site | the "Sign in with Journear Passport" button fallback (`popup_blocked` if you cancel) |
| `Cross-Origin-Opener-Policy` is not `same-origin` (`same-origin-allow-popups` and `unsafe-none` are fine) | `coop_blocks_popup` |
| Every page that frames yours is also one of your origins (`frame-ancestors` checks all ancestors) | `vault_unavailable` |
| A web address marked "only inside your other web addresses" (a widget's) is shown only inside another of your web addresses, never on its own | `vault_unavailable` (opened on its own, or inside a page you don't list) |
| `login()` and `eth_requestAccounts` run in a click | one extra click (the fallback button). A sign-in started outside a click (a library restoring a connection when the page loads, for example) never opens the window, even where your site allows popups |
| Signing calls run in a click, before any `await` (or after `hana.prepareApproval()`) | one extra click per signature (the "Review in Journear Passport" button) |

Not supported: another sign-in script on the same page, which the
SDK warns about in the console; in-app browsers (Instagram, TikTok, … webviews), where sign-in may not work; pages with COOP `same-origin`. A page with `Cross-Origin-Embedder-Policy: require-corp` is
untested: the vault frame sends no COEP header, so such a page may refuse to embed it.

The vault's button (sign-in fallback, "Review in Journear Passport", export) is a fixed 320×72 px Journear Passport frame at the bottom right
of the viewport, dark in both colour schemes. Don't cover it: whenever the popup couldn't open in the click (and for every export), users can't
continue without it. On sandbox-dev since 2026-12-10, it is also Journear's card while a sign-in finishes after
its window closed. Since the quiet card (on sandbox-dev since 2026-12-10) its `launcher` labels are: "Loading your
wallet…" (releases before 0.7.0 only; from 0.7.0 on nothing shows while the wallet loads), "Almost ready…" once the
user has asked to sign in again while the wallet loads ([section 4](#a-repeat-login-joins)), "Taking a bit
longer…" after 12 seconds (all `clickable: false`; a button that needs a click, such as "Review in Journear
Passport" for a signature you ask for right after `login()` resolves, shows over them at once), and, if the
sign-in fails then, "Try signing in again" (the frame says "Sign-in didn’t finish." with a "Try again" button) or
"Sign-in stopped" (`clickable: true`). Before that deploy (sandbox-dev today) the frame also shows the wallet's
shortened addresses, says "Still loading your wallet. This is taking longer than usual." after 20 seconds and "Your
wallet is ready", and a failure says "Sign-in didn’t finish. Tap to try again.". The `launcher` event's `label`
carries only those fixed
words, never an address. The `launcher` event tells you when it
shows, if you want to point at it: prompt the user to click only when `visible && clickable`. The same frame also
shows short notices that need no click ("Signed by Journear Passport under {label}" for about 3 seconds after each auto-signed
request, section 9): those arrive with `clickable: false`. `clickable` is in SDK 0.3.1 or later; with 0.3.0 or
earlier the field is absent, and a notice can't be told from a button.

Removing an origin from your app signs out the users who signed in there.

## 6. Google client: shared or your own

| | Shared (default) | Your own |
|---|---|---|
| Setup on your side | none | a Web OAuth client in **your** Google Cloud project |
| Google's consent screen shows | Hana | your app |
| Who can obtain tokens that open your users' wallets | only Journear Passport's pages, for your origins | also anyone your client trusts (see below) |
| Addresses | the same in both modes, for the same scope and Google account | |

Both modes put users in your app's own scope, so another app never gets your users' keys. The path holds no client
ID, so you can start shared and move to your own client later without changing anyone's address. Google gives one
account the same `sub` across clients, both within one Google Cloud project and across two projects (tested with a
personal and a Workspace account).

**Your own client.** In Google Cloud console → APIs & Services → Credentials, create an OAuth client ID of type "Web
application":

- **Authorized redirect URIs**: exactly `{authOrigin}/login/callback`, and nothing else. For sandbox-dev that is
  `https://hana-id-auth-sandbox-dev.tingtc.workers.dev/login/callback`.
- **Authorized JavaScript origins**: none.
- On the OAuth consent screen, add Journear Passport's domain as an authorized domain.

Then add it to your scope: in the portal, an app's **Login & sessions** tab links to the **Wallet settings** page
(your scope's), whose **Add your own Google client** steps take a client proof: a helper page you
download, host on one of the client's origins and sign in on once, whose token becomes public on chain (use a team
account). The addition is timelocked by Journear Passport's contract. Return the client to the settings above (remove the helper's
redirect URI and origin) once the change is proposed. Only an on-chain owner can propose it
([section 1](#on-chain-owners)), and this is the only way to add one: Journear doesn't register a client ID you send,
because nothing would prove it is yours. Once your own client is in, an on-chain owner can turn Journear's shared login off
on the same page. The token's audience then picks your scope. If your scope also holds iOS or Android clients, which can't run Journear Passport's web flow, set the web one as the
app's **Google web client** on **Login & sessions**. A scope with a client of its own always signs in through it.

Journear can't see your Google client's settings. Any JavaScript origin, extra redirect URI or native app on your client
can obtain tokens for it with any nonce, and so derive your users' keys, so an XSS on one of those origins puts your
users' wallets at risk. Keep the client exactly as above, or use the shared client.

### Setting up with Google sign-in

**What to send Journear**, besides what `partner-start-here.md` lists:

- **The Google account of each person who will own your organisation** (up to 5). Each gets an emailed invite and signs
  in to the partner console with that Google account. Journear adds these accounts to its Google test list (below),
  without which Google blocks the console sign-in. The owners Journear registers can change your app's security settings,
  and stay able to until another owner removes them, even after leaving your organisation: name only people who should.
  The owner's own address is fine as the security contact.
- **Which sign-in your users will use**: email for now (below).

**Sign-in for your testers: use email for now.** Journear's shared Google sign-in is in Google's testing mode: Google lets
through only the accounts Journear adds to its list by hand, and shows anyone else "Access blocked: … has not completed
the Google verification process". So for your testers, use **email sign-in**: they type their address in Journear
Passport's window and get a 6-digit code.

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

**What you get back.**

- **The invite email**, "You're invited to {organisation} on Journear Passport": click **Sign in with Google to accept**
  with the Google account it was sent to. The link works once, for that address only, for 7 days from when Journear
  created it.
- **The partner console**: `https://hana-id-console-sandbox-dev.tingtc.workers.dev` (later visits:
  **Sign in with Google** at `/signin`). This address will change when Journear moves to its permanent addresses.
  Console sessions last 12 hours, ending after 2 hours without activity.

**In the console.** Changes that matter ask you to **Confirm with Google**. Adding an origin (or an auto-approve policy)
is confirmed with Google. Approving happens in the console, after a fresh Google sign-in. During the pilot Journear
also adds your Google test users.

### Email and Google together

**Email login** is off until an owner turns it on for your app in the portal
([section 1](#1-your-app-and-the-partner-portal)). With email on, `hana.login()` shows a chooser in the Journear Passport
popup: "Continue with Google" or "Continue with email". To skip the chooser, pass the method:

```ts
await hana.login({ method: 'google' }); // still in the click
```

In React: `<button onClick={() => login({ method: 'google' })}>Continue with Google</button>`.

The user picks a Google account. Google and email with the same verified address open the **same** wallet, once email
sign-in is live in your app (automatic linking; [Sign-in methods](#sign-in-methods-and-links) in section 4).

What the user sees with Google, by case:

| The user… | They see | Result |
|---|---|---|
| signs in with Google, and an email wallet exists for that Gmail address (or a Workspace address Google hosts) | nothing extra; the popup may show "You can now sign in with Google too" | the email wallet's addresses; Google is linked at once |
| signs in with Google, and an email wallet exists for an address Google doesn't host | "This email already has a wallet": **Link and continue** (a code to `a…@domain`) or **Sign in with email** | the email wallet either way; linked only after the code |
| signs in with email, and a Google wallet exists for that address | "This email belongs to a wallet you created by signing in with Google": **Link and continue** or **Sign in with Google**, then Google | the Google wallet's addresses; the email joins it at once (Google-hosted) or after 24 h (other addresses: a pending banner with **Cancel this link**) |
| signs in with Google for the first time with this Google client | Google's one sign-in screen, which also lists "Email address" (Journear Passport asks for it there); a returning user sees only Google's account chooser | as above |
| cancels that Google screen | the Journear Passport popup goes back to its chooser: "Google sign-in was cancelled.", with **Continue with Google** and **Continue with email** (only **Continue with Google** when you called `hana.login({ method: 'google' })`; or, if the Google step started from "This email belongs to a wallet you created by signing in with Google", that screen's choices again) | `login()` keeps waiting: Google again or email signs in as usual; closing the popup there rejects with `login_cancelled`, never `google_error` |
| signs in with Google, has no wallet yet, and Google's answers name two different Google accounts | **Sign in with email instead** or **Try Google again** (Google's "share your email address" for the account they signed in with) | an email wallet, or Google again; Cancel rejects with `login_cancelled` (`data.reason: 'google_account_mismatch'`, or `'email_consent_declined'` after declining that screen) |

When we recognise a user's email, we take them to the wallet they already have. We can't recognise someone who used
Google before email sign-in was live in your app, until they sign in with Google again. Signing in with email first
gives them a new, empty wallet. So turn email on before your first users.

**Methods and links.**

- `await hana.linkAccount({ method: 'google' })` adds Google as a sign-in method (a second Google account, for example).
  `hana.account()` and `linkChanged` then name the `provider` `'google'`. On a wallet made with a passkey, the backup
  offered can be "Add Google as backup".
- A method linked to someone's wallet is not asked to keep or remove the link when it is a Gmail address linked
  automatically to its own Google account. Removing a link takes one more code, or Google.
- A user whose email code doesn't arrive can sign in with Google, when they linked it.

**The window and your page.**

- `loginProgress` stage `google`: the user went to Google ("Continue in the Google window"). With email on, it fires only
  when the user goes to Google. `key_pending` happens when Google has just started signing with a new key that Journear
  Passport hasn't activated yet.
- A closed popup, one exception to "within about 2 seconds": a popup closed within a few seconds of reaching Google's
  page. Journear Passport can't tell that close from an identity provider's Cross-Origin-Opener-Policy switching the
  window, so it waits up to about 90 seconds for the sign-in to finish there; if it doesn't, `login()` rejects with the
  same `login_cancelled` and `data.reason: 'popup_closed'`. (A popup closed within a few seconds of reaching Google's
  page ends sooner than an unfinished login, in about 90 seconds, with `login_cancelled`.)
- The next sign-in after a sign-out or a disconnect shows Google's account chooser, so the user can pick another account.
- Not supported: Google Identity Services (the "Sign in with Google" button or One Tap) on the same page, which the SDK
  warns about in the console; and in-app browsers, where Google refuses to sign in (`disallowed_useragent`).

- **Faster sign-in for linked accounts.** (SDK releases since 0.7.0, on sandbox-dev since
  2026-12-14.) A Google sign-in that opens a wallet linked to an email no longer waits for the email check, from the
  second sign-in on a browser. Measured on sandbox-dev: about 8 s from Google's answer
  to a ready wallet, down from about 10 to 11 s.

**Errors.**

| `code` (`data.reason`) | What happened | What your page does |
|---|---|---|
| `login_cancelled` (`email_consent_declined`, `google_account_mismatch`) | A new Google user didn't share their email address with Journear Passport, then cancelled | offer email sign-in |

| Code | Meaning | What to do |
|---|---|---|
| `google_error` | Google returned an error (`data.error`), or Journear Passport couldn't check Google's answer (`tokeninfo_unavailable`, `tokeninfo_client_mismatch`, `tokeninfo_invalid`, `google_account_mismatch`, `invalid_response`). The user cancelling Google's sign-in screen is not one: the popup goes back to its chooser, and closing it there is `login_cancelled`. `access_denied` remains only where Journear Passport has no screen to go back to (a login in an environment without Journear Passport's email service, or the fallback Google request a Google-only app makes when Google's tokeninfo can't be reached) | retry; with `access_denied`, the user declined |
| `no_google_client` | Your scope has no usable Google client | ask Journear |

`login_cancelled` also covers a user who cancelled Google's sign-in screen and then closed the Journear Passport popup on the screen it went back to; `data.reason: 'email_consent_declined'` or `'google_account_mismatch'`: a new Google user refused Google's email permission (or chose another Google account there) and cancelled Journear Passport's explanation. For these reasons offer email
sign-in.

**Settings** (**Login & sessions** in the portal):

| Setting | Values | Default |
|---|---|---|
| Google web client | your scope's web client, when it has several | the first one |

It takes effect when you confirm it with Google.

**Your own Google client.**

- With your own Google client, your client's settings are part of your users' security.
- An app on its **own Google client** can read the address from Google whatever the user chooses here; the sheet
  says so.

**Login timings.** The sign-in step of `hana.lastLogin.timings` ([section 12](#12-test-and-live-keys)) is, for Google,
`google` (the user and Google's pages, plus the relay's network legs), `firstLoad` and `firstPrep` (when the sign-in
asks Google for the email permission first, token_first: the window's page that took Google's first answer, its load
and its work; absent when a returning browser signs in first, switched on, not yet deployed) and `callbackRedirect`,
`callbackFetch`, `callbackBoot`, `callbackPrep`.

For a Google sign-in of an app with email sign-in, `verify` also holds a check with Journear's email service (about
2 seconds), unless the user is a returning one whose wallet two NEAR providers confirm: that sign-in does not wait for
the check, which then runs in the background. `standing` (inside `verify`) is how long the two providers took to
answer, and `matchLate` is how long the background check took, when it had answered by the time the wallet was ready.
Nothing changes for your code: the same events, the same result, sooner.

## 7. App settings

You set these per app in the partner portal: **Login & sessions** for the first three, **Signing** for raw signing and the policy ([section 1](#your-apps-page)):

| Setting | Values | Default |
|---|---|---|
| Persistence | `'session'` (the wallet survives reloads under a server-held share) or `'none'` (every page load logs in) | `'session'` |
| Session limit | 1 h to 23 h 50 min; on `sandbox-dev`, up to 6 days 23 h 50 min (7 days less 10 minutes) | 23 h 50 min |
| Idle limit | 15 min to the session limit | the session limit (23 h 50 min) |
| Raw signing | `'off'` or `'approval'` | `'off'` |
| Auto-approve policy | none, or a policy ([section 9](#9-auto-approve-policies)) | none |

Persistence and the limits take effect when you confirm them. Loosening a signing
setting takes effect after a delay (24 h in production; 60 s on sandbox-dev), counted from when the change is
announced by email to your security contacts, as for an origin ([Allowed origins](#allowed-origins); you can cancel it
until then): raw signing `'approval'` (live apps only: a test app never signs raw), and setting or changing a policy. Tightening takes effect at once for new page loads: raw signing `'off'`, and removing a policy.
In a tab that is already open, a removed policy stops auto-signing within 10 s ([section 9](#9-auto-approve-policies)),
and raw signing `'off'` refuses raw requests within 10 s too (the vault re-reads the setting before each one).

## 8. Signing

Every signing request goes through the user. The Journear Passport popup decodes the request bytes itself, so your page can't
misdescribe them. Under your app's name, logo and website it starts with one short title built only from those bytes ("Send 0.1 NEAR to
bob.testnet", "Use stamps.testnet", "Sign a message"; your app is named in the header above, not in the
title), any red or amber line right under it, then a "What changes" card when Journear Passport can read exactly what
moves: "You send", "They get", "You get" or "You allow" rows (an EVM coin or ERC-20 send, a listed token's
`transferFrom` from the user, an allowance of a token on Journear's reviewed list (`approve`, `increaseAllowance`,
EIP-2612, DAI and Permit2 signatures), collectible transfers and `setApprovalForAll`, NEAR transfers, `ft_transfer`,
`ft_transfer_call`, `nft_transfer` and `nft_approve`, NEAR attached to a call, Stellar payments, account creation,
path payments, Soroban token transfers and approvals, several steps when each is one of these, and sponsored calls)
with the recipient, spender or program written out whole; then the user's account, the network and the most the
network fee can be as rows (since 2026-12-07). The window's header shows your app's logo (or its first letter in a
tile), its name and website, and "2 of 3" when more requests are waiting (on sandbox-dev, where the queue line is on, D1056 and D1070,
also "2 more after this." and, from the second request in the window on, "New request."; the count is what was
waiting when that request was shown, so requests you send one after the other show no line on the first). An address or key in a
sentence is shortened (`0x3333…3333`) and written out whole once, in its own labelled row right under it (two that
look alike are numbered "account 1", "account 2"). Every warning is
always in view, the red ones right under that sentence: changes to who controls the account, raw signing, and any request that lets someone spend the
user's tokens (an ERC-20 `approve` or `increaseAllowance`, `setApprovalForAll`, EIP-2612 and Permit2 signatures, a
Soroban token `approve`, NEAR's `nft_approve`), red when the amount has no limit, with the spender named when Journear
Passport has verified its contract. The technical details (nonces, hashes, gas, the full list of operations or
actions, raw arguments, typed-data trees, the user's Support ID) are folded behind **More details**, which the user can
always open. When the popup can't explain a request in plain words (a function it doesn't recognise, typed data other
than a permit it knows, a Soroban call that isn't a token transfer or approval or that authorizes anything else, a
liquidity pool deposit or withdrawal, more steps than it lists, raw bytes) it says so above the details in plain words,
for example "Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject
it.", in red when what it can't read could move funds or control with no visible limit; for raw signing,
"Signing this could hand over your whole account and everything in it. Reject it unless you know exactly why you’re
signing." The details stay folded in every case until the user opens them. Every word is plain, for people who don't
know crypto: no "gas", "contract" or "testnet" outside the details. Token amounts carry a symbol only for the few
tokens Journear has reviewed (USDC and EURC where Circle publishes them, wrapped NEAR), with a line that it is the real one; anything else reads "N units of an unlisted token" with a line telling the user to check
the amount in your app, so describe amounts in your own page too. **Reject** and **Approve** are below.
The popup stays open for 15 s after an answer, so a follow-up request (`restoreFootprint`, a
re-sign, a trustline) appears there without another click. Meanwhile it says "Approved" or "Rejected" and counts down,
with a Close now button. Each follow-up still needs its own Approve. Reject, closing the
popup, or 5 min without an answer gives `4001`; after those 5 min the popup closes by itself. From SDK 0.9.0 the
`4001` says which in `data.reason`: `'rejected'`, `'window_closed'` or `'timed_out'` ([section 13](#13-errors)).
Reloading the popup doesn't: the request shows again. The popup says
"Approved" only once Journear Passport has taken the approval; an approval that came too late, or after your page was
closed or navigated away, says "Not approved" (and your app gets `4001` if it is still there to get it). If your page
is slow to answer (for example a phone has paused its tab), the popup says "Still checking" and points the user to
your app, where the real result arrives.

**Call the SDK directly in your click handler**. Every signing method (`hana.stellar.sign*`, the Stellar
Wallets Kit module, `personal_sign`, `eth_signTypedData_v4`, `eth_signTransaction`, `eth_sendTransaction`,
`hana.near.sign*`, `hana.signRaw`, `hana.requestAutoApprove`, the Sodax adapters) opens the approval popup synchronously, the moment you
call it, while the browser still treats the click as a user gesture:

```ts
signButton.addEventListener('click', () => {
  // No await before the call: the popup opens in this click.
  hana.ethereum.request({ method: 'eth_sendTransaction', params: [tx] }).then(onSent, onError);
});
```

- **Prepare before the click.** Build the transaction, fetch the quote and simulate when the user enters the amount,
  not in the click handler. `eth_sendTransaction` may fill gas and fees itself; that happens after the popup is open.
- **Safari blocks popups after an `await`.** If the handler must await something first, call `hana.prepareApproval()`
  at its top: it opens the popup now, and the next signing call uses it. If you end up not signing, call the ticket's
  `cancel()` (or leave it: an unused popup closes itself after 8 s). While the wallet is still loading after a
  sign-in, the window opens too and says "Almost ready…"
  ([section 4](#signing-while-the-wallet-loads)); its 8 s start when the wallet is ready.

  ```ts
  button.addEventListener('click', async () => {
    const ticket = hana.prepareApproval();   // first, before any await
    try {
      const quote = await getQuote();
      await hana.stellar.signTransaction(quote.xdr);
    } catch (e) {
      ticket.cancel();                        // closes the popup if nothing used it
      throw e;
    }
  });
  ```
- **Sequential signatures reuse the window.** A second request while the popup is open (an approve then a swap, a
  re-sign) goes to the same window, with its position ("2 of 2" beside your app's name); no new popup opens.
- **Auto-approved requests.** Under a policy the user accepted, the popup opens in the click and closes at once
  without showing anything, then the signature returns.
- **Without a click** (a call from a timer, or after the browser dropped the gesture), nothing opens: the vault shows
  its "Review in Journear Passport" button (bottom right) and the call resolves after the user clicks it and approves. The same
  happens when a popup blocker refuses the window.

The Approve button arms only after the request has been on screen for 1 s and the window has had focus for 1 s, then
a mouse move, a tap, or Tab or an arrow key. The gesture that arms it doesn't approve, so a tap-only user taps twice;
clicking in place without moving the mouse, Enter and Space never arm it. That stops clickjacking and double-click
tricks. Message and raw requests (`personal_sign`, `stellar_signMessage`, `near_signMessage`, `signRaw`) show the
message first, then a line that signing means agreeing to it ("Read all of this. Sign only if you agree. It counts everywhere, not
only in {App}.", your app named as the window names it; that the signature counts on every network, real-money ones included, is in "More details"
for a message the window reads, and in view for one it can't read or raw signing): they are valid
wherever the key is. For a test app that line also carries the test-app advice. Typed data that names no network says,
in amber, that it may work on any network, and a test app's note says the signature isn't limited to test money. Every
request window of a test app has a small "Sandbox" badge at the right edge of the box with your app's name; its other note about test money
("Test app: test money only. Don't keep real money in this account.") is under **More details**, except on a relayed
NEAR call (`hana.near.signDelegateAction`), where it stays in view. The consent screen of a
test app says that Journear Passport signs only for test networks (for a test app with Journear's mainnet demo on, it
says what the demo signs instead). The consent screen names the EVM chains Journear Passport knows ("Sepolia (test network)", with "network no.
11155111" beside it) and gives native amounts their unit ("0.001 ETH"); a chain it doesn't know shows as its number.

### What your users see

Journear Passport's windows are the same in every app, so your support team can describe them. You can't change them,
and you don't need to: your app's name and logo (**Branding**, [section 1](#your-apps-page)) are the only parts that
are yours.

- **The sign-in window** signs the user in, then shows its progress. A sign-in method linked to
  someone's wallet is first told that both sign-ins open the same wallet, and asked **That was me** or **Remove this link** (which asks before it removes the link, and lets the user sign in once first to move money out); a pending link shows a banner with a small **Cancel
  this link** button (alone on the sign-in that just made the link; at later sign-ins, "Don't recognise it?" before
  it). The sign-in a wallet was made with sees each other sign-in with "Don't recognise it?" and a small **Remove it**
  button, which asks before it removes anything: as a banner at every sign-in for 7 days after it was added, then as
  one quiet line until the user presses Done on it in that browser.
- **The approval window** starts with your app's name, logo and website, then one short title about what your app
  asks for ("Send 0.1 NEAR to bob.testnet"). A risk is always in view, in red or amber, right under that title; then
  what changes ("You send 0.1 NEAR", the recipient whole), the account, the network, and the most the network fee can
  be. The technical details are folded under **More details**. When Journear Passport can't
  tell what a request does, it says so and advises: "If you're not sure, reject it."
- **Reject** and **Approve** sit at the bottom. Approve works only after the window has been on screen and in focus for
  a moment, then a mouse move, a tap or a key press, so a stray double-click can't approve. Until then a line under
  the buttons says what turns Approve on ("Approve turns on when you move your mouse.", "Approve turns on after one tap
  on the screen."). After an answer the window
  says "Approved" or "Rejected" and stays open 15 seconds for a follow-up request. Coming later (built, switched off
  in every environment, D1049): on a window with a red risk, **Reject** becomes the main button and the other reads
  **Approve anyway**, in the same places; your app gets the same answers (`4001` on Reject).
- **A network fee row** in the main view means the user pays it. A fee the user doesn't pay (a sponsored action, a
  relayed NEAR action) is only behind **More details**, first: "Network fee: Free. Sponsored by {your app's name}."
  Who pays today: when Journear's relayer sends it, Journear pays and records the cost against your app, and your app
  isn't charged for it during the pilot; a NEAR action your app relays itself is paid by your app.
  A sponsored action's first one also says, in view, that it turns on free network fees for their account, that their
  address stays the same, and that they still approve every action ([Gas sponsorship](#gas-sponsorship-not-live)).
- **A test app** has a small "Sandbox" badge at the right edge of its name's box on every request (and on its row in Passport Home), and "Test app: test money only.
  Don't keep real money in this account." under **More details** (in view on a relayed NEAR call); on a message, raw
  signing or typed data that names no network, it says in view instead that the signature isn't limited to test money
  (with Journear's mainnet demo on, typed data's note advises keeping only small amounts).
- **Journear's own demo contracts** read in plain words when a request is exactly one of their reviewed calls (the
  stamps contract's `collect`, the demo guestbook's `add_message`, on the environment's locked accounts): "Your App
  wants to collect the Arrival stamp for you", "It uses **Journear demo stamps** (…, checked by Journear)." Any other
  call, to your contracts too, reads as described above: the contract and the method, and for a relayed call the amber
  "This is done in your name." line. Your own words reach the window only as request labels ([below](#request-labels-your-words-in-the-approval-window)),
  in a box of their own after everything Journear says.
- **When something fails** inside a Journear Passport window, it says what happened and what to do, with "Error code
  (for support): …" at the end. Your page gets the same `code` in the error.
- **A window that didn't load** (the connection dropped while it opened, for example a Wi-Fi change) reloads itself
  once. If that fails too, it shows "Couldn’t load." and a **Try again** button. Your page needs nothing new: the call
  waits as it always has, and ends the usual ways (the user presses Try again and goes on, closes the window, or the
  time runs out). The same holds when the connection drops just as a sign-in window finishes: it tries once more by
  itself, then shows the same line and button.

### Request labels: your words in the approval window

**What they are.** Request labels are your own words for your app's requests. When a user approves a request that is
exactly one you described, the approval window adds a box under everything Journear says:

```
Coffee Club says: pay for [order] [1042] to [Coffee Club till]
These are Coffee Club's words, not Journear's.
```

Journear writes the sentence: the verb and the joining words are Journear's, your phrase and the request's own values
are set apart. For a payment, Journear ends the sentence with the name you gave the account it goes to, after its own
joining word: "to" (pay, send, donate, deposit, repay, lend), "from" (buy) or "with" (stake, bid), as "pay to Coffee
Club till" with no phrase. Those are the only verbs a payment can use: sell, borrow, withdraw, unstake and swap would say
the money comes the other way. Journear's own To line, above your box, still shows the
account's full address. Your words never replace, soften or move Journear's lines or warnings; amounts, recipients and
the fee always come from the request itself. A request that doesn't match your description never shows your words.

**Where.** Open your app, then the **Request labels** tab. Labels belong to the app's scope (the apps that share your
users' wallets); each set is attached to the apps you choose, and users see your words under the name of the app they're using. Anyone in your
organisation can read the tab; only an owner who is also an on-chain owner of the scope can propose or remove labels,
and any owner can cancel a waiting change.

**Not switched on yet.** Journear hasn't switched request labels on in any environment yet. Until it does, the tab says
"Request labels aren’t switched on here yet. You can prepare and preview them." You can fill in the form and see the
preview; proposing waits until they are on.

**Labels for programs are tied to their code.** Labels for **payments to your Stellar accounts** (classic payments)
need nothing more. Labels for a **NEAR program** or a **Soroban contract** name the code they describe, and show only
while the request runs exactly that code:

- **A NEAR program**: when a user approves a call to it, Journear reads the program's code hash on the NEAR network itself
  and shows your words only if it is the code hash your labels name. If it can't be read, users see Journear's plain
  window (no line about your labels). From a live app, a call someone else sends for your user always shows Journear's
  plain window: your words show only on the user's own transactions. The form's **Read it from the network**
  shows the code deployed at the account now, for you to check before **Use this code hash**.
- **A Soroban contract**: your words show only for a transaction your user signs in full whose own list of what it
  reads and writes (its footprint, from your simulation) names your Wasm hash as its only code; the network won't run
  such a transaction on other code. It must be sent from your user's own account (not an account you pay from, and not
  wrapped in a fee bump). A call your user only authorizes for someone else to send (an authorization entry), or one
  that also runs another contract's Wasm, shows Journear's plain window. Functions of Stellar's built-in asset
  contracts that change anything can't be labelled. A verb that says nothing moves
  (such as join or vote) shows only when the transaction can change nothing but your contract's own stored data.
- **Upgrading your program**: once the code changes, your users see an amber line instead of your words ("Coffee Club
  describes this kind of request, but this one doesn't match, …") until new labels with the new code hash go live after
  their wait. Propose the new labels first, and upgrade soon after they go live.

**Writing them: a form, not JSON.** The editor is a form; you never have to write the document by hand. For
payments, **See an example** fills a new form with a made-up coffee shop (an account named "Coffee Club till", "pay for
the order", an order number as the memo, XLM only, at most 50 XLM, a 0.01 XLM network fee) to show how it works. It
leaves the account itself empty: add one of your own Stellar accounts before you can review. If you've already typed
something, the page asks before it replaces it. While any of the example is left, the page says it is an example:
replace the name, the phrase and the limits with yours too. A NEAR program or a Soroban contract has no example, since its labels need your own account and
code.

1. **What your labels describe**: payments to your Stellar accounts, a NEAR program (its account and code hash) or a
   Soroban contract (its contract id and Wasm hash). The network is your app's: test apps describe the test networks.
2. **Apps**: the apps these labels are for (1 to 8).
3. **Your accounts**: the accounts your requests pay or name, each with its **Name shown to users** (up to 32
   characters, held to the same rules as your phrase). A payment shows your words only when it goes to one of them, and
   then ends with that account's name. For a program, an account value in your sentence shows as its name alone, and
   in a row as its name with the full address under it. For a payment, your phrase and your longest account name
   together can be at most 40 characters, since the sentence shows both. Two names can't read the same ("Coffee Club
   till" and "Coffee Club tiIl"), and a test or example account whose secret key is public (such as one made from a
   seed of one repeated byte) can't be listed. The review page and the security email list every account with its
   name and full address, and say when one is renamed or changed.
4. **For each request**: the verb, from Journear's list (add, bid, book, borrow, buy, cancel, check in, collect, create,
   deposit, donate, join, leave, lend, list, pay, redeem, register, remove, renew, repay, sell, send, sign up, stake,
   subscribe, swap, unstake, unsubscribe, vote, withdraw; a verb that says nothing moves, such as "collect", can't
   describe a request that moves money); your phrase (up to 30 characters, plain words, as "order" or "the stamp");
   when it matches (for a payment: the memo it carries, the assets, the highest amount and the highest network fee;
   for a program: the NEAR it attaches, the most gas, every argument and its limits); the values users see (in the
   sentence, or as up to 3 rows under it: a payment's memo label, as "Order", shows to users as its own line, with the
   memo under it, only when the memo isn't in your sentence); and the sentence's order.
5. **Advanced**: the document's text (`journear-labels/1`), if you'd rather edit it. The form follows when it can show
   what you wrote, and says so when it can't.

Every problem shows beside the field that caused it as you type, in the same words Journear's servers use. The rules,
in short: plain Latin letters, digits, spaces and a few marks; no links, no amounts or account-like text, no "you" or
"your", no claims ("free", "safe", "verified", "official", "guaranteed", "refund", …), no negations ("no", "never",
"nothing", …), no words for the people in a payment or for money coming back in a phrase or an account's name ("me",
"us", "user", "this", "sender", "back", "return", "undo", …), no "says", and in an account's name no outcomes ("paid",
"done", "success", …) or authorities ("police", "government", "tax office", "customs", "court", …), no names of Journear or of tokens, networks, wallets and exchanges, and no crypto jargon from Journear's
plain-words list.

**The preview.** Beside the form (under it on a phone) is the approval window itself, drawn by Journear's own window
code with made-up values, in light or dark, at a phone's width, marked "Example: not a real request". For a NEAR
program or a Soroban contract: **A call that matches** (your box) and **The same call after a code change** (the amber
line). For payments: **A payment that matches** (your box),
**A payment that doesn't match** (no words from you, and an amber line: "Coffee Club describes this kind of request,
but this one doesn't match, so Journear isn't showing Coffee Club's description. If you're not sure what this does,
reject it.") and **A payment to an account not in your list** (a red line: "This isn't one of the accounts Coffee Club
has listed for payments. If you expected to pay Coffee Club, don't approve.").

**Before you describe payments.** The editor shows these where they apply; read them:

- **List only accounts that only you control, never a shared deposit address.** An exchange's or anchor's deposit
  address, where the memo picks who is credited, would let a tampered page get your words on a payment that credits
  someone else.
- **A payment description turns money to anyone else red.** With one, every time a user's money goes to an account that
  isn't in your list, Journear shows your users a red warning: paying someone, a swap that pays someone else, creating
  an account for someone, closing the account into another one, and sending a claimable balance. If your app's users
  also pay other people, think twice before adding one.
- **A muxed form (M…) of a listed account counts as that account.**
- **Set a highest network fee.** Without one, a payment with an unusually high fee still shows your words (Journear's
  own line always shows the fee). The editor offers 0.01 XLM.

**Proposing.** **Review the change** shows what changes for users (lines added, changed or removed against what they
see now) and what they would see; Confirming (a fresh sign-in, bound to exactly this document) proposes
it. Journear then emails your organisation's security contacts, and the change **goes live after the security delay
that follows the email (24 hours on production deployments) unless someone cancels it; Journear may block it if it
would mislead users.** The page and the email name your environment's delay. If Journear reviews your organisation's
changes, the page says so: a change then goes live only after Journear allows it, at the earliest the security delay
after the email, and lapses if it isn't allowed within 7 days of that time.

**On the tab**, each set of labels shows its state: **Live** (and what users see now), **Waiting for the email**
(Journear sends it to your security contacts, usually within a few minutes),
**Goes live {time}**, **Held for Journear's review** (a waiting change shows what it changes for users), and for the last 14 days the changes that ended: **Blocked by
Journear** with Journear's note, **Cancelled**, **Lapsed**, **Replaced**, **Removed**. **Switched off by Journear**
means your users see the plain window for those requests; ask Journear security before changing them. While Journear
has switched your organisation's labels off, nothing can be proposed.

- **Cancel this change** stops a waiting change at once (no fresh sign-in); what users see now stays.
- **Remove these labels** (a fresh sign-in) is immediate and final: users see the plain window from then on. To use
  labels again, propose new ones, which wait again.

**Refusals**, in the page's words: labels not switched on here; switched off by Journear ("ask Journear security
before proposing new ones"); a change already waiting ("cancel it first"); the limits (at most 16 sets of labels per
organisation, 64 KiB of documents, 32 KiB per app, 10 proposals a day); a version conflict ("Your request labels changed
while you were working … Reload"); an owner who isn't an on-chain owner of the scope.

**An example** (what the form writes for the box above, on a test app):

```json
{
  "schema": "journear-labels/1",
  "context": { "stellar": { "networkPassphrase": "Test SDF Network ; September 2015" } },
  "metadata": { "addressBook": [{ "account": "GBBQ…5TZP", "name": "Coffee Club till" }] },
  "display": {
    "formats": {
      "payment": {
        "call": { "memo": "text", "feeAtMost": "100000" },
        "intent": { "verb": "pay", "object": "order" },
        "sentence": ["verb", { "word": "for" }, "object", { "field": "memo" }],
        "fields": [{ "path": "memo", "label": "Order", "format": "orderNumber" }]
      }
    }
  }
}
```

(`GBBQ…5TZP` stands for your account's full G… address.) A NEAR program's labels describe a method, for example
`collect` with a `stamp` argument and a list of values ("fare_paid" → "Fare paid"), read as "Stamp Trail says: collect
the stamp “Fare paid”" once Journear shows NEAR labels.

### Stellar

```ts
const { address } = await hana.stellar.getAddress();           // logs in if needed (call it from a click)
const { signedTxXdr, signerAddress } = await hana.stellar.signTransaction(xdr, {
  networkPassphrase, // optional: defaults to createHana({ stellar })
  address,           // optional: must be the user's address (4100 otherwise)
});
const { signedAuthEntry } = await hana.stellar.signAuthEntry(preimageXdr); // base64, 64 bytes
const { signedMessage, signerAddress } = await hana.stellar.signMessage('hello'); // SEP-53, approval every time
await hana.stellar.getNetwork();                                          // from createHana({ stellar })
```

You build, simulate and submit transactions yourself. Journear Passport only signs. Fee-bump envelopes are signed as given.

**Stellar Wallets Kit** (1.9.x, which Sodax's `wallet-sdk-react` uses, and 2.x):

```ts
import { HanaIdModule } from '@hana-id/web/stellar-wallets-kit';

const kit = new StellarWalletsKit({ network, modules: [new HanaIdModule(hana), ...otherModules] });
```

The module's `productId` is `'hana-id'`; the picker shows its `productName`, "Journear Passport", and the Journear mark.

<a id="stellar-wallets-kit-ids"></a>**Its id in a host that matches by name (0.5.0).** Some wallet kits find a wallet
by part of its id or name: Sodax's wallet kit, asked for Hana Wallet (the browser extension) as `'hana'`, also takes
any wallet whose id contains "hana", so `'hana-id'` is taken for Hana Wallet, and a "Connect Hana" button opens
Journear Passport's sign-in instead. In such a host, pass the other id from the start:

```ts
import { HanaIdModule, JOURNEAR_PASSPORT_MODULE_ID } from '@hana-id/web/stellar-wallets-kit';

new HanaIdModule(hana, { productId: JOURNEAR_PASSPORT_MODULE_ID }); // 'journear-passport'
```

Choose it once: kits and hosts may store the id to restore the user's wallet after a reload, so changing it later
makes returning users pick the wallet again (and a host that named `'hana-id'` in its code, as `selectedWalletId`,
must change too). A `productId` is 3 to 64 lower-case letters, digits, `-` or `.`, and never `'hana'` or
`'io.hana.wallet'` (Hana Wallet's). The EVM side has no such option: EIP-6963's `rdns` comes from Journear Passport's
own web address (see [EVM](#evm-eip-1193)).

`isAvailable()` is true once the vault is up, `getAddress()` logs in when
needed (with the button fallback when SWK's own awaits cost the popup, or when it's called outside a click, as a kit
restoring a remembered connection on page load does: signed in, it answers silently), the sign methods open the approval popup in
your click the same way, `disconnect()` is `hana.logout()` (Stellar Wallets Kit 2.x calls it from its own
`disconnect()`; 1.9.x's `disconnect()` only forgets the address, so call `hana.logout()` yourself there). Errors are
SWK's `{code, message, ext}`, with `4001` for a rejection and the Journear Passport code in `ext`. SWK's shape has no
`data`, so a `4001` there doesn't say why (`hana.stellar.sign*` do: `data.reason`). Journear Passport only signs, so
`submit: true` is refused.

### EVM (EIP-1193)

`hana.ethereum` is an EIP-1193 provider, announced through EIP-6963 as "Journear Passport" (`info.name`, with the
Journear mark as `info.icon`; `info.rdns` is unchanged) when you pass `evm` to `createHana`. The announcement is
`hana.eip6963` (SDK 0.5.0): its `provider` forwards to `hana.ethereum` and stays the same when the wallet is turned off
and on ([Turning the wallet off and on](#turning-the-wallet-off-and-on)):

```ts
// viem
const wallet = createWalletClient({ chain: baseSepolia, transport: custom(hana.ethereum) });
// ethers
const provider = new BrowserProvider(hana.ethereum);
// wagmi: the injected connector discovers it through EIP-6963 (name "Journear Passport")
```

| Method | Behaviour |
|---|---|
| `eth_requestAccounts` | logs in if needed (from a click; the button fallback otherwise) |
| `eth_accounts` | `[address]` or `[]` |
| `eth_chainId`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` | among `evm.chains`; another chain is `4902`. A test app switching to or adding a mainnet chain gets `4100` (`data.reason: 'mainnet_not_allowed'`) |
| `eth_sendTransaction` | the SDK fills nonce, gas and fees from your RPC, the user approves, and the SDK broadcasts through the RPC of the chain it was filled on (even if the chain is switched during the approval). Sends run one at a time per chain, and a filled nonce is never below one past the last one this page broadcast, so back-to-back sends get consecutive nonces |
| `eth_signTransaction` | the SDK fills a missing nonce, gas and fees from your RPC as for `eth_sendTransaction` (fields you set are kept as given; a `chainId` must be the current chain), the user approves, and you get the signed raw transaction; nothing is broadcast. It isn't queued with sends, and its nonce comes from the RPC's `pending` count (never below one past this page's last `eth_sendTransaction`), so set `nonce` yourself when you sign several before broadcasting them |
| `personal_sign`, `eth_signTypedData_v4` | approval. A `personal_sign` of a bare 32-byte hash follows raw signing's rule ([Raw signing](#raw-signing)) |
| `wallet_getCapabilities`, `wallet_sendCalls`, `wallet_getCallsStatus` | EIP-5792, for sponsored actions only (SDK 0.5.0; [Gas sponsorship](#gas-sponsorship-not-live)); `5710` on a chain without them |
| `wallet_revokePermissions` | `[{ eth_accounts: {} }]` signs the user out of your app on this device, in every tab, exactly as `hana.logout()` does (the one session, so Stellar and NEAR too), and returns `null` (SDK 0.5.1). wagmi's `disconnect` sends it, so its next `connect` opens the sign-in window instead of coming back silently. No window opens for it. Naming only other permissions changes nothing (`null`: Journear Passport gives a site no other); malformed params are `-32602`; with the wallet turned off it is `4900` and signs nothing out |
| `eth_sign` and other signing or wallet methods (`wallet_requestPermissions` and `wallet_getPermissions` too: wagmi then goes on with `eth_requestAccounts`) | `4200` |
| read-only methods (`eth_call`, `eth_getBalance`, …) | forwarded to the current chain's `rpcUrl` |
| `eth_sendRawTransaction` | forwarded to the current chain's `rpcUrl` (it broadcasts a transaction you already hold signed; Journear Passport signs nothing) |

The RPC you configure is trusted for liveness and ordering: it fills fees and nonces, answers reads and broadcasts,
so use a provider you trust, over https (required for `pk_live_` keys). The hash `eth_sendTransaction` returns is the
one your RPC reports.

One key covers every EVM chain. Contract creation (an empty `to`) works with approval, but no policy ever
auto-approves it. Errors are `ProviderRpcError` with numeric codes. A sign-in that didn't complete is `4001`, and the
Journear Passport code is in `error.data.code`; when the user closed the sign-in window, `error.data.reason` is
`'window_closed'` too (SDK 0.9.0). A signature's `4001` carries `error.data.reason` as on `hana.*`
([section 13](#13-errors)). Logging out emits `accountsChanged []`, as wallets do, and so does a
disconnect (`wallet_revokePermissions`). A sign-in or approval window open at that moment ends as with
`hana.logout()`: the waiting `eth_requestAccounts` rejects with `4001` (`login_cancelled`), a waiting signature with
`4900`. `eth_accounts` and `eth_requestAccounts` made while any sign-out runs (`logout()`, a disconnect) wait for it,
at most 5 seconds, so a connect right after a disconnect is a new sign-in (it may then need the button fallback, as
after any await).

**Gas sponsorship (not live).** `eth_sendTransaction` is never sponsored; ask for a sponsored action by name with
`hana.evm.sendSponsored` or EIP-5792 `wallet_sendCalls` (next section).

<a id="gas-free-actions-not-live"></a>

### Gas sponsorship (not live)

SDK 0.5.0 or later. **Not live:** no environment offers it yet; Base Sepolia (84532) comes first. Until Journear turns
it on, `hana.evm.sponsoredChains` is `[]`, `sponsorship()` answers `{ available: false, reason: 'chain_not_enabled' }`
without asking anyone, and `sendSponsored()` refuses with `4100` (`chain_not_sponsored`) before any window. So you can
ship the code now, behind `sponsorship()`, and keep your usual path for everyone else.

**What it is.** A sponsored action runs contract calls from the user's own EVM address, and Journear pays the network
fee (the "gas" a network charges to run a transaction). Your users need no ETH. You and Journear's staff call this
gas sponsorship; your users never read "gas": Journear Passport's window and the SDK's `userMessage` say "free
network fee" ("Network fee: Free. Sponsored by {your app's name}."). The first action also sets the account
up for it, in the same approval: an EIP-7702 authorization (the account keeps its address and its key, and lets
Journear's reviewed account helper contract run the batches the user approves).

**Off by default.** Before it works for your app:

- Ask Journear to turn it on for your app, and to add each contract and function your app will call (the contract's
  address, the function's 4-byte selector, and if you like the exact call data). Journear staff keep this list; there is
  no portal setting. A call that isn't on it is refused (`call_not_sponsored`, `target_not_allowed`).
- Base Sepolia only, for test apps. Calls send no ETH (`value` left out or 0).
- Allow Journear Passport's API origin in your CSP `connect-src` (sandbox-dev:
  `https://hana-id-api-sandbox-dev.tingtc.workers.dev`), for `sponsorship()` ([section 5](#5-your-page-origins-csp-popups)).

**1. Ask whether it is available**, and show the button only then. `sponsorship(chainId)` needs no sign-in, but the
action does, so set the button up once the user is signed in. Called before `hana.ready`, it waits for it: the SDK
learns the chains there. On a slow connection that can take up to about 35 seconds (the vault frame gets one retry,
up to 15 seconds, then 20 seconds to finish starting), so show a neutral state meanwhile, never "not available". If
`hana.ready` fails, it rejects with the same code (`vault_unavailable`). `wallet_getCapabilities` waits the same way.

```ts
import { userMessageFor } from '@hana-id/web';

const BASE_SEPOLIA = 84532;
const MY_CONTRACT = '0x1111111111111111111111111111111111111111'; // a contract Journear added for your app
const CHECK_IN = '0x183ff085'; // the call data: fixed in your code, never from user input or the URL

/** The SDK's plain sentence for anything `hana.evm` rejected with. */
const say = (e: any): string => e?.userMessage ?? userMessageFor(e?.code, e?.data);

/** Offered to your app, but not right now: show the button disabled, with the reason. */
const NOT_NOW = ['budget_exhausted', 'app_budget_exhausted', 'paused', 'sponsorship_paused', 'not_available'];

async function setUpButton(): Promise<void> {
  const s = await hana.evm.sponsorship(BASE_SEPOLIA).catch(() => null); // rejected: Journear couldn't be asked
  checkInButton.hidden = !s || (!s.available && !NOT_NOW.includes(s.reason ?? '')); // not offered here: no button
  checkInButton.disabled = !s?.available;
  note.textContent = s && !s.available ? userMessageFor(4100, { reason: s.reason }) : ''; // "… used up for today …"
}

await hana.ready; // sponsoredChains is known from here on
if (hana.status === 'logged_in') await setUpButton();
hana.on('accountsChanged', (a) => (a ? void setUpButton() : (checkInButton.hidden = true)));
```

It resolves `{ available, reason?, remainingToday? }`. `reason` (type `SponsorshipReason`; the known ones are
`SPONSORSHIP_REASON_NAMES`), when `available` is false: `chain_not_enabled` (not
offered on this network), `app_not_sponsored` (not turned on for your app), `paused` (Journear paused it),
`budget_exhausted` (today's budget, your app's or the environment's, is used up) or `not_available` (no reason given).
`remainingToday` is your app's own budget left today, in wei, as a decimal string. It rejects only when Journear can't
be asked: `api_unavailable`, `rate_limited` (60 requests a minute per IP address, across every app) or `4100`.

**2. Send it in the click**, like `login()`: the approval window opens in the click. A rejection in the window (`4001`)
is the user's choice, not an error.

```ts
checkInButton.addEventListener('click', () => {
  checkInButton.disabled = true;
  // No await before sendSponsored: the approval window opens in this click.
  hana.evm
    .sendSponsored({ chainId: BASE_SEPOLIA, calls: [{ to: MY_CONTRACT, data: CHECK_IN }] })
    .then(({ transactionHash }) => showDone(transactionHash)) // showDone, showQuiet, showNote: your own UI helpers
    .catch((e: any) => (e?.code === 4001 ? showQuiet(say(e)) : showNote(say(e))))
    .finally(() => (checkInButton.disabled = false));
});
```

A refusal with `data.transactionHash` may still have run: link it, so the user can look before trying again.

- `calls`: 1 to 8 in the SDK (an environment may allow fewer: `too_many_calls`), run in order, all or nothing. Each
  has `to`, `data` (a function call, 4 to 8,192 bytes) and no ETH. The answer is `{ transactionHash, status:
  'executed' }` once the calls ran on the chain: seconds after the user's Approve, so don't put a short timeout on it.
- The `transactionHash` is Journear's relayer's transaction, which came back from Journear's API after it waited for
  the receipt. Confirm it yourself on your own RPC (`eth_getTransactionReceipt`) or an explorer.
- Every action asks the user. No auto-approve policy covers it.
- Privacy: while an action is prepared, the Journear Passport page asks the network's public endpoints about the user's
  account, so those providers see the account's address and the user's IP address.

**Limits** to design around (planned for the first test period, and they may change):

| Limit | Planned | When it is reached |
|---|---|---|
| Network | Base Sepolia only | `chain_not_sponsored`, `chain_not_enabled` |
| Per user | 30 actions a day (UTC) | `rate_limited` |
| One action | at most 4 calls | `too_many_calls` |
| Time to approve | the approval is valid for at most 5 minutes; approve within about 4 | `deadline_passed` (nothing sent) |

Also: one action at a time per user and network (a second is refused with `busy`, `sponsor_in_flight`, until the
first ends), and a daily budget per app and per environment (`app_budget_exhausted`, `budget_exhausted`). When a limit
is reached, send the user's action the usual way, or ask them to try later.

**What users see:** Journear Passport's usual approval window, with the calls' own summary and warnings, no fee row
and, the first time only, "One-time setup: this also turns on free network fees for your account on Base Sepolia.
Your address stays the same and you still approve every action." The details (folded) start with "Network fee: Free.
Sponsored by {your app's name}.", then name the account helper, the relayer and the time the approval is valid until.

**EIP-5792 with viem** (or wagmi): `sendCalls` on `hana.ethereum` sends the same sponsored action. Put the chain in
`createHana({ evm: { chains } })`. `getCapabilities` shows `atomic: supported` on the chains Journear sponsors, and
nothing elsewhere. It doesn't know about your app's list or today's budget: ask `hana.evm.sponsorship()` for that.

```ts
import { createWalletClient, custom } from 'viem';
import { baseSepolia } from 'viem/chains';

const wallet = createWalletClient({ chain: baseSepolia, transport: custom(hana.ethereum) });

async function batchesOffered(account: `0x${string}`): Promise<boolean> {
  const capabilities = await wallet.getCapabilities({ account, chainId: baseSepolia.id });
  return capabilities?.atomic?.status === 'supported';
}

sendButton.addEventListener('click', () => {
  const account = hana.addresses?.evm as `0x${string}` | undefined;
  if (!account) return;
  // sendCalls resolves once the user approved and the calls ran (not as soon as the request is accepted).
  wallet
    .sendCalls({ account, calls: [{ to: MY_CONTRACT, data: CHECK_IN }] })
    .then(({ id }) => wallet.waitForCallsStatus({ id }))
    .then((result) => showDone(result.receipts?.[0]?.transactionHash ?? ''), (e: unknown) => showNote(userText(e)));
});
```

- Version `2.0.0` only. `atomic: true`: the delegate reverts the whole batch if any call fails. Your own batch `id` is
  kept (`5720` if you send it twice); without one the SDK makes a random one.
- `getCallsStatus` reads the receipt from your chain's RPC: `100` (pending) until it has it, then `200`, or `500` for a
  failed batch. `5730` for an id this page didn't send (it remembers the last 256).
- Refused before any window: `5700` for a capability not marked `optional`, `5710` for a chain without gas
  sponsorship, `5740` for more than 8 calls; `-32602` for a call with ETH or a contract creation. A refusal after that is
  the same error as `sendSponsored`'s, as a `ProviderRpcError` (numeric code; Journear Passport's string code, when it
  has one, in `data.code`). viem wraps it: `userText` in [section 13](#user-message) finds the sentence.

<a id="gas-free-errors"></a>**Errors.** `sendSponsored` and `sponsorship` reject with a `HanaSponsorError` (a
`HanaError`). Show `userMessage`. `code` is `4001` (the user rejected), `4100` (refused), `busy`, `rate_limited`,
`session_ended` or `api_unavailable`, and `data` is `EvmSponsorErrorData`, each field only in its exact shape:
`reason`, `status` (the HTTP status of Journear's answer), `requestId`, `retryAfterS` (wait at least this long),
`transactionHash` (a batch was sent), `callIndex` (the call that would fail, from 0), `retryable`, `chainId`.
`data.reason` is typed `SponsorReason`, and `SPONSOR_REASON_NAMES` lists the known ones. Through EIP-5792 the error
is a `ProviderRpcError` whose `data` is `EvmSponsorProviderErrorData`. Branch on `code` and `data.reason`, never on
the text: the sentences below are today's `userMessage`, and they may be reworded at any time.

| `data.reason` | What happened | `userMessage` |
|---|---|---|
| `chain_not_sponsored`, `chain_not_enabled`, `sponsorship_unconfigured` | Not offered on this network | Free network fees aren’t offered on this network. |
| `app_not_sponsored`, `call_not_sponsored`, `target_not_allowed`, `value_not_allowed`, `too_many_calls`, `invalid_request` | Not turned on for your app, a call that isn't on your app's list, or calls Journear Passport can't use | Journear doesn’t pay network fees for this action. |
| `delegated_elsewhere` | Another wallet app set the account up with its own helper | Your account was set up by another wallet app, so Journear can’t pay network fees for it. Nothing was sent. |
| `budget_exhausted`, `app_budget_exhausted` | Today's budget is used up | Journear’s free network fees for this app are used up for today. Try again tomorrow. |
| `not_available` | Journear said no, without a reason | Free network fees aren’t available for your account right now. Try again later. |
| `gas_too_high`, `batch_too_large` | The action costs more than Journear pays for one | This action is too big for free network fees. |
| `sponsor_in_flight`, `account_busy` | Another action of this user is still going through | Your last action is still going through. Wait for it to finish, then try again. |
| `clock_wrong` | The device's clock is too far off | Your device’s clock is wrong. Set it to the right time, then try again. |
| `bad_answer` | Journear's answer failed the vault's checks | Journear couldn’t get this action ready. Nothing was sent. Try again later. |
| `deadline_passed`, `deadline_out_of_range`, `stale_session_proof` | The approval took too long | This took too long, so nothing was sent. Please try again. |
| `no_evm_account` | The session has no EVM address | Journear can’t do this with your current sign-in. Sign in again, then try again. |
| `session_ended` | The session ended | Your sign-in has ended. Sign in again, then try again. |
| `reverted`, `not_executed` (`transactionHash`) | Sent, but a call failed, so the calls changed nothing | The action didn’t go through. Your account’s one-time setup may still have been done. Nothing else changed. |
| `simulation_reverted` (`callIndex`) | A call would fail: check that call | This action would fail, so it wasn’t sent. Nothing changed. |
| `timeout` (`transactionHash`) | Sent, not confirmed yet | Your action was sent but isn’t confirmed yet. Check again in a minute before you try again. |
| `unknown_outcome`, `outcome_unknown` | Journear can't tell whether it was sent | Journear couldn’t tell whether your action went through. Check before you try again. |
| `nonce_stale`, `authorization_nonce_stale`, `delegation_required` | The account changed while the action was prepared | Your account changed while this was getting ready. Nothing was sent. Please try again. |
| `in_progress`, `proof_replayed` | The same action is already being sent | This action is already being sent. Wait a moment, then check before you try again. |
| `account_unrecorded` | Journear is still recording the account (just after sign-in) | Journear is still setting up your account. Try again in a few seconds. |
| `rate_limited` | Too many actions (`retryAfterS`) | Too many actions right now. Wait a moment and try again. |
| `too_many_failures` | Too many failed actions today | Too many actions failed today. Try again tomorrow. |
| `api_unavailable`, `relayer_unavailable`, `evm_rpc_unavailable`, `near_unavailable`, `audit_unavailable`, `directory_unavailable`, `rate_limiter_unavailable`, `config_unavailable`, `internal_error` | Journear's side can't send it now | Journear couldn’t send this action right now. Try again later. |
| `paused`, `sponsorship_paused` | Journear paused it | Free network fees are paused right now. Try again later. |
| `gas_price_too_high` | The network's fees are above Journear's cap | Network fees are too high right now. Nothing was sent. Try again in a few minutes. |
| `relayer_busy` | Journear's relayer is busy | Journear is busy with other actions right now. Nothing was sent. Try again in a few seconds. |
| `account_mismatch` | Not the signed-in account | This isn’t the account you’re signed in with. Nothing was sent. Sign in again, then try again. |
| `session_not_visible` | The sign-in isn't recorded yet | Journear is still finishing your sign-in. Try again in a few seconds. |
| `missing_session_proof`, `bad_session_proof`, `invalid_session_signature`, `bad_wallet_proof`, `scope_mismatch` | The sign-in couldn't be checked | Journear couldn’t check your sign-in, so nothing was sent. Sign in again, then try again. |
| `account_pending` | The account has other transactions waiting on the network | Your account has other actions waiting on the network, so this one couldn’t go through. Wait a moment, then try again. |

A rejection (`4001`) and an error without a sponsorship reason get the usual sentences (section 13). With a
`transactionHash`, look the transaction up before asking the user to try again. When a refusal says the action isn't
offered or the budget is used up, the user can still do the same thing the usual way, paying the fee themselves.

### NEAR

SDK 0.4.0 or later. **What the user gets:** one NEAR account per user in your app's scope, next to their Stellar and
EVM addresses and from the same login. It is an **implicit account**: its id is the 64 lowercase hex characters of its
Ed25519 public key. Like the other addresses it is the same on every device, different in another partner's app, and
different between your test and live apps. It starts with no NEAR, and it exists on chain only once something creates
it (an implicit account is created by its first transfer). The user needs no NEAR to start: Journear Passport's relay creates the
account and pays the gas of gasless calls ([Journear Passport's relay](#near-relay)). Only an ordinary transaction needs NEAR in
the account, for its gas.

```ts
hana.near.accountId;   // '6e5e4e30…f35000ab' (64 hex), or null while logged out
hana.near.publicKey;   // 'ed25519:8RqFZBso…', or null
hana.addresses;        // { stellar, evm, near } while logged in, else null
```

`hana.near.accountId` is `hana.addresses.near`. Both are missing (`null`, and no `near` key) only while Journear Passport's vault is
older than the SDK, during a deployment; every `hana.near` call then rejects with `4100`.

| Call | What | Popup | Resolves |
|---|---|---|---|
| `hana.near.signDelegateAction({ network, delegateAction })` | signs a NEP-366 delegate action (a meta transaction: someone else sends it and pays the gas) | yes | `{ signature, signedDelegateAction }` |
| `hana.near.relay({ network: 'testnet', signedDelegateAction })` | sends a signed delegate action through Journear Passport's relay, which pays the gas | no | `{ transactionHash, status: 'executed' }` |
| `hana.near.activate()` | creates the user's account on testnet if it doesn't exist yet | no | `{ created, accountId, accessKeyNonce?, blockHeight?, transactionHash? }` |
| `hana.near.signTransaction({ network, transaction })` | signs an ordinary transaction, which the account pays for | yes | `{ signature, signedTransaction, hash }` |
| `hana.near.signMessage({ message, recipient, nonce, callbackUrl? })` | signs a NEP-413 message ("sign in with NEAR") | yes | `{ accountId, publicKey, signature }` |

Every signature needs the user's Approve in Journear Passport's window: **no NEAR request is ever signed automatically**, and no
auto-approve policy covers NEAR. Call the three sign methods in your click handler before any `await`, like the other
signing methods ([above](#8-signing)). Bytes go in as a `Uint8Array` or its standard base64, and come back as base64.
`network` is `'testnet'` or `'mainnet'`: NEAR's bytes name no network, so you say which one and Journear Passport checks it
(below). A test app signs for testnet only (`4100`, `data.reason: 'mainnet_not_allowed'`).

**Your page's CSP.** `relay` and `activate` call Journear Passport's API from your page: allow its origin in `connect-src`
(sandbox-dev: `https://hana-id-api-sandbox-dev.tingtc.workers.dev`), with the NEAR RPC you read from
([section 5](#5-your-page-origins-csp-popups)). Without it both reject with `api_unavailable` ("Journear’s relayer could
not be reached").

**Quick start: a gasless call.** The whole flow, writing to Journear's demo guestbook on testnet
(`hana-id-guestbook-dev1.testnet`, a contract sandbox-dev's relay accepts; `add_message({ text })`, no deposit). The
bytes come from `@hana-id/core/near`, which you already install, so no NEAR SDK is needed. Prepare before the click,
sign and relay in it:

```ts
import { HanaError } from '@hana-id/web';
import { nearImplicitPublicKey, utf8 } from '@hana-id/core';
import { encodeNearDelegateAction, nearDelegateNonce } from '@hana-id/core/near';

const GUESTBOOK = 'hana-id-guestbook-dev1.testnet'; // on sandbox-dev's relay allowlist
const RPC = 'https://test.rpc.fastnear.com'; // any testnet RPC (rpc.testnet.near.org is deprecated)

async function rpc(method: string, params: unknown) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await res.json();
  // A failed query answers either `error` or (older nodes) `result.error`.
  if (body.error || typeof body.result?.error === 'string') throw new Error(JSON.stringify(body.error ?? body.result.error));
  return body.result;
}

/** A Journear Passport refusal's `data.reason`, if it has one. */
function reasonOf(e: unknown): string | undefined {
  const data = e instanceof HanaError ? e.data : undefined;
  return typeof data === 'object' && data !== null && 'reason' in data && typeof data.reason === 'string' ? data.reason : undefined;
}

/** Retries while Journear Passport hasn't recorded a new login's NEAR account yet (near_account_unrecorded), for about 20 s. */
async function whileUnrecorded<T>(call: () => Promise<T>): Promise<T> {
  for (let waited = 0; ; waited += 1000) {
    try {
      return await call();
    } catch (e) {
      if (reasonOf(e) !== 'near_account_unrecorded' || waited >= 20_000) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** The key's nonce and a recent final height. The first time for an account, activate() creates it if it is new. */
const activated = new Set<string>();
async function readKey(accountId: string): Promise<{ keyNonce: bigint; blockHeight: bigint }> {
  if (!activated.has(accountId)) {
    const a = await whileUnrecorded(() => hana.near.activate());
    activated.add(accountId);
    if (typeof a.accessKeyNonce === 'string' && a.blockHeight !== undefined) return { keyNonce: BigInt(a.accessKeyNonce), blockHeight: BigInt(a.blockHeight) };
  }
  // A key created a moment ago can take a block or two to show here (an UNKNOWN_ACCESS_KEY error): read again.
  const key = await rpc('query', { request_type: 'view_access_key', finality: 'final', account_id: accountId, public_key: hana.near.publicKey });
  return { keyNonce: BigInt(key.nonce), blockHeight: BigInt(key.block_height) };
}

/** add_message({ text }) on the guestbook as a delegate action: no deposit, 10 Tgas, valid for about 6 minutes. */
async function guestbookDelegate(text: string): Promise<Uint8Array> {
  const accountId = hana.near.accountId!;
  const { keyNonce, blockHeight } = await readKey(accountId);
  return encodeNearDelegateAction({
    senderId: accountId,
    receiverId: GUESTBOOK,
    actions: [{ type: 'functionCall', methodName: 'add_message', args: utf8(JSON.stringify({ text })), gas: 10_000_000_000_000n, deposit: 0n }],
    nonce: nearDelegateNonce({ keyNonce, blockHeight }),
    maxBlockHeight: blockHeight + 600n,
    publicKey: { type: 'ed25519', bytes: nearImplicitPublicKey(accountId) },
  });
}

// Before the click: when the user has typed the message (build it again once it is more than a minute old).
const delegateAction = await guestbookDelegate('gm from Journear Passport');

// In the click, with no await before it: Journear Passport's window opens, then Journear Passport's relay sends it and pays the gas.
button.addEventListener('click', () => {
  hana.near.signDelegateAction({ network: 'testnet', delegateAction })
    .then(({ signedDelegateAction }) => hana.near.relay({ network: 'testnet', signedDelegateAction }))
    .then(({ transactionHash }) => onSent(transactionHash), onError);
});
```

1. **Activate.** A brand-new user's account doesn't exist on chain yet, and Journear Passport refuses to sign a test app's delegate
   action for it (`near_key_unknown`). `hana.near.activate()` asks Journear Passport's relay to create it (a zero-value transfer
   from Journear Passport's relay account; no popup, the user pays nothing) for the logged-in user's own account. It resolves
   `created: true` when it created the account now and `created: false` when it already existed, so calling it again
   is harmless; `accessKeyNonce` (a decimal string, or `null` if the account exists without this key) and
   `blockHeight` are what the relay read, ready for `nearDelegateNonce`. Either can be missing (the relay couldn't read
   the new key back): then read `view_access_key` yourself, as `readKey` does. Call it once per account and session,
   before the click (when the gasless button appears or the user starts typing), not at every login: every request
   counts against your app's per-minute activation limit, and every account created against its daily one
   ([below](#near-relay)). You can sign the first delegate action straight after `activate()` resolves: the new account
   takes a block or two to show everywhere on NEAR, and Journear Passport waits for it (up to about 10 seconds, with
   "Loading the request…" in its window, before anything is signed) instead of refusing. Tell the user meanwhile, for
   example "Setting up your account… this takes a few seconds the first time." A window opened with `prepareApproval`
   before activating closes itself if no request reaches it within 8 seconds; activation plus this wait can pass that
   on a slow day, and the request then waits behind the "Review in Journear Passport" button: one more click for the
   user, not an error.
2. **Right after a login**, Journear Passport may not have recorded the user's NEAR account yet (it does so in the background,
   usually within a second, at most about 15 s). Until then `activate` and `relay` reject with `4100`, `data.reason:
   'near_account_unrecorded'` and `data.retryable: true`: retry for about 20 s, as `whileUnrecorded` does.
3. **Build** the delegate action with the key's nonce and the height from that read. `nearDelegateNonce` picks the
   nonce (below); `maxBlockHeight` 600 blocks ahead is about 6 minutes at testnet's 1.7 blocks a second (Journear Passport's
   relay takes at most 1,000 ahead). Build it again once the read is more than a minute old, so it can't expire
   while the user reads Journear Passport's window.
4. **Sign and relay** in the click. `relay` resolves once every receipt succeeded: `transactionHash` is the relay's
   transaction (base58; open it on a testnet explorer). The contract sees the user's account as the caller
   (`predecessor_account_id`), not Journear Passport's.

Several delegate actions from one read get the same nonce, and only the first can run: pass the previous one's nonce
as `lastUsed` (`nearDelegateNonce({ keyNonce, blockHeight, lastUsed })`), or read the key again.

**What Journear Passport checks before the window opens** (so a refusal costs the user no click). The delegate action's sender and
key must be the user's (`4100` otherwise). For a **test app**, a delegate action names no block hash, so Journear Passport ties it
to testnet another way, reading testnet's RPC (both of the environment's providers, when it has two):

- the account must exist there with this key (`near_key_unknown`: activate it first). An account created a moment ago
  that NEAR already shows (but not yet on both providers' final blocks) is waited for, up to about 10 seconds, before
  this refusal; an account that doesn't exist at all is refused at once;
- the nonce must be above the key's current one (`near_delegate_nonce_used`), above (testnet's height − 10,000) ×
  10^6 (`near_delegate_nonce_stale`: the key's nonce + 1, as near-api-js picks, is usually too low) and below height ×
  10^6 (`near_delegate_nonce_too_large`). `nearDelegateNonce({ keyNonce, blockHeight })` from `@hana-id/core/near`
  picks one that passes: the key's nonce + 1, or (height − 100) × 10^6 if that is higher. The key's nonce moves up to
  it once the action runs, and later transactions and delegate actions simply continue from there;
- `maxBlockHeight` must be ahead of testnet's height by at most 10,000 blocks (`near_delegate_expiry`);
- it may only call contracts or send NEAR, to a `*.testnet` account other than the user's own
  (`near_delegate_test_app_action` for any other action: AddKey, DeleteKey, DeleteAccount, DeployContract,
  DeployGlobalContract, UseGlobalContract, Stake, CreateAccount; `near_delegate_test_app_receiver` for another
  receiver).

Why the last rule: nearcore runs a delegate action on any network whose own height lies between its nonce / 10^6 and
its `maxBlockHeight`, and the bounds above pin that to a window of at most 20,000 blocks around testnet's height when
it was signed. Mainnet, about 53 million blocks behind testnet in November 2026 and growing at the same rate, passes
through that window about a year later: whoever kept the signed action (your page can) could submit it there then, if
the user's implicit account exists on mainnet with the same key. A `*.testnet` account doesn't exist on mainnet (only
the `registrar` account could create `testnet` there), so such a replay calls nothing. Live apps are not restricted
this way. **Never fund or use a test app's addresses on mainnet**, and tell your users the same: the keys come from
Journear Passport's testnet MPC. For a test app Journear Passport asks both of the environment's NEAR providers; an environment with only one
fails closed (`api_unavailable`, `data.reason: 'near_rpc_single_provider'`), and so does an unreachable RPC
(`api_unavailable`, `near_rpc_unavailable`: try again).

**Who pays in a delegate action** (nearcore's rules, whichever relayer sends it): the relayer's transaction pays the
gas and prepays every deposit and transfer in the delegate action; on success those go to their receivers, and if an
action fails its NEAR is refunded to the user's account. So the user's balance goes down only for what acts on the
account itself: deleting it (everything), staking (locked), publishing a global contract (burnt), a call to a contract
on the user's own account (it decides what it moves: the popup says "Unknown") and fees spent through a function-call
key the action adds (up to its allowance). The actions run as the user's account, so a contract they call acts in the
user's name (it can move tokens the user holds there). The approval window says so: no fee row in view, and behind
**More details** "Network fee: Free. Sponsored by {your app's name}." (whoever relays it: the window can't tell who);
for every call an amber "This is done in your name. {contract} can use anything you keep with it." (except Journear's own
reviewed demo calls, which say in plain words that they move no money or tokens); NEAR the action attaches
or sends is in its own row, "NEAR it sends, not from your account"; a "NEAR leaving your account" row says what it
costs: "None of your NEAR." for a plain call, "None of your NEAR. It can move tokens you hold." when a call can move
tokens the user holds, or the NEAR that leaves. For a live app it also says, in amber, that the approval could be used on the other NEAR
network if the account exists there.

<a id="near-relay"></a>**Journear Passport's relay** (`hana.near.relay`, `POST /v1/near/relay`; `hana.near.activate`,
`POST /v1/near/activate`). Testnet only, and running on sandbox-dev. Both are checked against your publishable key and
your page's origin like every `/v1` call, need no session, and act only for a NEAR account Journear Passport has recorded for a
user of your app (one who signed in through SDK 0.4.0 or later). The relay sends a delegate action only if:

- every action in it is a **function call with no deposit** (no transfers, keys, deploys or stakes, even where Journear Passport
  would sign them), at most 4 of them, the signed action at most 4,096 bytes;
- it calls an **allowlisted receiver**. The allowlist is the environment's, shared by every app on it; on sandbox-dev
  it holds only Journear's two demo contracts, the guestbook `hana-id-guestbook-dev1.testnet` and the passport stamps
  `hana-id-stamps-dev1.testnet`. **To relay calls to your own contract, ask Journear to add its account** (a
  `*.testnet` account for a test app). Until then, the user signs the same way and any NEP-366 relayer of your own
  can send `signedDelegateAction` (it is the standard borsh `SignedDelegateAction`), or the user pays for an ordinary
  transaction (below);
- its calls attach at most **10 Tgas** together on sandbox-dev (the guestbook's `add_message` burns about 1.45);
- its nonce is above the key's (and above any this relay already sent for the account) and below (testnet's height +
  1) × 10^6, and its `maxBlockHeight` is at least 3 and at most **1,000 blocks** ahead of testnet's height (stricter
  than the 10,000 Journear Passport's window allows: about 10 minutes).

Journear Passport's relay account pays the gas and the activations; relays and activations are not billed to your app during the
pilot. Limits on sandbox-dev (a refusal is `rate_limited` unless the table says otherwise; the message names the
limit):

| Limit | Relays | Activations |
|---|---|---|
| Per NEAR account | 10 a minute, 50 a day | 5 requests a minute |
| Per user (all their NEAR accounts) | 200 a day | 2 a day |
| Per app | 120 a minute, 2,000 a day | 60 requests a minute, 200 a day |
| Per IP address, across every app | 30 a minute | 10 a minute |
| Across the environment | 200 a minute, 10,000 a day | 300 requests a minute, 1,000 a day |
| NEAR spent per day | 1 NEAR per app (`rate_limited`, `data.reason: 'app_budget_exhausted'`), 5 NEAR across the environment (`api_unavailable`, `relay_budget_exhausted`) | (the same budgets) |

Days are UTC days. A relay of one small call costs the relay about 0.0002 NEAR; an activation about 0.0071 NEAR. Every
activation request is counted per minute, including one for an account that already exists; only a created account
counts toward the daily activations.

**An ordinary transaction.** The account pays its gas, so it needs NEAR first (a transfer to the account id; testnet
faucets send it). Build the transaction before the click: the key's next nonce and a recent block hash come from any
NEAR RPC. This sample uses `@near-js/transactions` (near-api-js's encoder); `encodeNearTransaction` from
`@hana-id/core/near` makes the same bytes. Sign it in the click, then broadcast it yourself:

```ts
import { PublicKey } from '@near-js/crypto';
import { actionCreators, createTransaction, encodeTransaction } from '@near-js/transactions';
import { baseDecode } from '@near-js/utils';

// Before the click: the key's nonce and a recent final block (view_access_key returns both).
const signer = hana.near.accountId!;
const signerKey = PublicKey.fromString(hana.near.publicKey!);
const key = await rpc('query', { request_type: 'view_access_key', finality: 'final', account_id: signer, public_key: signerKey.toString() });
const tx = createTransaction(signer, signerKey, GUESTBOOK, BigInt(key.nonce) + 1n,
  [actionCreators.functionCall('add_message', { text: 'gm' }, 30_000_000_000_000n, 0n)], baseDecode(key.block_hash));

button.addEventListener('click', () => {
  hana.near.signTransaction({ network: 'testnet', transaction: encodeTransaction(tx) })   // no await before it
    .then(({ signedTransaction, hash }) => rpc('send_tx', { signed_tx_base64: signedTransaction, wait_until: 'FINAL' }).then(() => hash))
    .then(onSent, onError);
});
```

`signTransaction` returns `{ signature, signedTransaction, hash }`: base64 of the 64-byte signature, base64 of the
borsh `SignedTransaction` (what `send_tx` takes) and the base58 transaction hash. The transaction's signer and key
must be the user's (`4100` otherwise). Journear Passport checks the network you name against the block hash: a `testnet`
transaction's must be a testnet block (`near_block_unknown` otherwise; if Journear Passport can't reach NEAR testnet it refuses
with `api_unavailable`, `data.reason: 'near_rpc_unavailable'`), and a `mainnet` one's must not be
(`near_network_mismatch`). Use a block hash under a day old (NEAR's own rule). A transaction that relays someone
else's delegate action (a `Delegate` action) is refused (`near_relayed_delegate`): its signer would prepay every
deposit inside it. Transactions with a priority fee (`TransactionV1`) and actions newer than `UseGlobalContract` are
refused, and a request is at most 192 KiB of base64.

**Sign in with NEAR (NEP-413).** A signature that proves the user holds the account, for your backend. It moves
nothing and names no network, so a test app may ask for it, and it is how your backend learns the NEAR account today:
the identity token's `wallets` don't list it yet ([section 15](#whats-in-it)).

```ts
// From your backend, before the click: 32 random bytes (base64) it will accept once.
const challenge = { message: 'Sign in to Guestbook', recipient: 'guestbook.example', nonce: 'qhK4GqbpzrcBGQhpVwbIqWjl8MB6uQRL9oB0LqkNWwQ=' };

button.addEventListener('click', () => {
  hana.near.signMessage(challenge)   // resolves { accountId, publicKey, signature }
    .then((signed) => fetch('/api/near-sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(signed) }), onError);
});
```

Your backend rebuilds NEP-413's payload (`u32le(2^31 + 413)` ‖ borsh `{ message, nonce, recipient, callbackUrl }`),
verifies `signature` (base64, Ed25519) over its sha256 with the account's key, checks that `publicKey` is the
account's (an implicit account is its key), and accepts the nonce only once. With `@hana-id/core` on Node 22:

```ts
import { base64Decode, nearImplicitPublicKey, nearPublicKeyString } from '@hana-id/core';
import { encodeNep413Message, nep413Hash } from '@hana-id/core/near';

/** Your backend: true when `signed` is the NEAR account's answer to the challenge you issued (check its nonce once). */
export async function verifyNearSignIn(
  signed: { accountId: string; publicKey: string; signature: string },
  issued: { message: string; recipient: string; nonce: string; callbackUrl?: string },
): Promise<boolean> {
  const key = nearImplicitPublicKey(signed.accountId);   // an implicit account is its key; throws for any other id
  if (nearPublicKeyString(key) !== signed.publicKey) return false;
  const digest = nep413Hash(encodeNep413Message({ message: issued.message, nonce: base64Decode(issued.nonce), recipient: issued.recipient, callbackUrl: issued.callbackUrl ?? null }));
  const publicKey = await crypto.subtle.importKey('raw', key, 'Ed25519', false, ['verify']);
  return crypto.subtle.verify('Ed25519', publicKey, base64Decode(signed.signature), digest);
}
```

`recipient` and `callbackUrl` are one line of visible text each (at most 1,024 bytes); Journear Passport's window shows the
recipient first, flags one that isn't your page's host, and writes out a recipient with characters outside plain
ASCII (look-alikes). `nonce` is 32 bytes (`-32602` otherwise).

**What the approval window shows** (decoded by Journear Passport from the bytes, never from your description): one plain
title first ("Send 0.1 NEAR to bob.testnet", "Use your-contract.testnet": the method's name is in the details; an `ft_transfer`'s receiver and amount and an `nft_transfer`'s item are read from its JSON arguments), the
network and whether Journear Passport checked it, the fee line (a relayed action's free fee only in the details), and the NEAR leaving the account (including what
publishing a global contract burns: 0.0001 NEAR per byte of code). Behind **More details**: sender and receiver, every
action (a call with its method, attached deposit, gas in Tgas and its arguments as escaped JSON, or hex when they aren't
JSON, always in full); arguments that aren't JSON open the details from the start. Adding or removing a key,
deleting the account and deploying or setting a contract change who controls the account: they are shown under a red
warning; so are a call to a contract on the user's own account and a global contract's burn.

<a id="near-errors"></a>**Errors.** The sign methods reject like every signing call: `4001` when the user declines,
closes the window or lets it time out, and Journear Passport's refusals before the window as below. `relay` and `activate` turn
the API's answer into a `HanaError`: HTTP 429 is `rate_limited`, `origin_not_allowed` and `app_suspended` keep their
code, any other 4xx is `4100` and any 5xx is `api_unavailable`; for each, `data.reason` is the API's code,
`data.status` the HTTP status and `data.requestId` its request ID (quote it to Journear, [section 13](#13-errors)), and
a nonce refusal adds `data.accessKeyNonce` (the nonce the relay holds the key at, a decimal string).

From the release after 0.4.0, `data` (type `NearRelayErrorData`) also carries, when the API sent them:

- `data.transactionHash`: the base58 hash of the transaction the relay sent, on a refusal that came after the send
  (`timeout`, `contract_rejected`, `delegate_rejected`, `near_rejected`, `near_error`, and a `relayer_busy` whose
  transaction was dropped);
- `data.nearReason`: NEAR's own reason for a `delegate_rejected` (`expired`, `invalid_nonce`, `nonce_too_large`,
  `access_key`, `invalid_signature`, `sender_mismatch` or `account_missing`);
- `data.retryAfterS`: the API's `retry-after` in whole seconds (rate limits, budgets, `near_account_unrecorded`,
  `relayer_busy`, `relayer_unavailable`).

Each is passed on only in its exact shape; anything else in the answer is left out. When the SDK can't reach Journear
Passport's API (your CSP, the network, no answer in 60 s) it rejects with `api_unavailable` and no `data.reason`.
Retrying a relay with
the same `signedDelegateAction` is always safe: NEAR never runs one delegate action twice (its nonce), and the relay
answers a copy it may already have sent with `delegate_nonce_used` without counting it.

| Code, `data.reason` | From | Meaning | What to do |
|---|---|---|---|
| `4100` (no reason) | SDK | not logged in, or Journear Passport's vault predates NEAR (`hana.near.accountId` null) | log in; after a deployment, reload |
| `-32602` | SDK | a malformed argument (`network`, bytes that aren't base64, a nonce that isn't 32 bytes, `relay`'s `network` not `'testnet'`) | fix the call |
| `4100` (no reason), `invalid_request` | vault | the bytes name another signer or key, or don't decode | build them for `hana.near.accountId` and `publicKey` |
| `4100` `mainnet_not_allowed` | vault | a test app asked to sign for `mainnet` | use testnet |
| `4100` `near_block_unknown`, `near_network_mismatch` | vault | the transaction's block hash isn't a block of the network you named | read a recent block from that network's RPC |
| `4100` `near_relayed_delegate` | vault | the transaction carries someone else's delegate action | relay through a relayer, not the user's account |
| `4100` `near_key_unknown` | vault | a test app's delegate action for an account that doesn't exist on testnet yet, or one created a moment ago that still didn't show everywhere after about 10 seconds | `activate()` first; just activated: ask the user to wait a few seconds and try again |
| `4100` `near_delegate_nonce_used`, `near_delegate_nonce_stale`, `near_delegate_nonce_too_large`, `near_delegate_expiry` | vault | the nonce or expiry doesn't fit testnet's current key and height | read the key again, build with `nearDelegateNonce` and 600 blocks |
| `4100` `near_delegate_test_app_action`, `near_delegate_test_app_receiver` | vault | a test app's delegate action does something other than call or pay a `*.testnet` account | change the call |
| `api_unavailable` `near_rpc_unavailable`, `near_rpc_single_provider` | vault | Journear Passport couldn't check the request on NEAR testnet | try again later; report the second |
| `origin_not_allowed`, `app_suspended`; `4100` `missing_key`, `unknown_app`, `scope_conflict` | relay | as for every call to Journear Passport's API: your page's origin, your app's state or its publishable key | [section 13](#13-errors) |
| `4100` `near_account_unrecorded` (`data.retryable`) | relay | Journear Passport hasn't recorded this user's NEAR account for your app yet (usually just after a login) | retry for about 20 s; if it persists, log in again |
| `4100` `delegate_nonce_used` | relay | the relay or the chain has seen this nonce or a higher one: another tab, an earlier attempt, or a retry of one already sent | if the call must not run twice, check its effect on chain first; then build above `data.accessKeyNonce` and ask the user to approve again |
| `4100` `delegate_nonce_too_large`, `delegate_expired`, `block_height_too_far` | relay | the nonce is above testnet's height × 10^6, or `maxBlockHeight` is under 3 or over 1,000 blocks ahead | read the key again and rebuild |
| `4100` `action_not_allowed`, `deposit_not_allowed`, `receiver_not_allowed`, `gas_too_high` | relay | outside what the relay sends (above) | change the call, or ask Journear to allowlist your contract |
| `4100` `bad_request`, `bad_delegate`, `bad_delegate_signature`, `sender_not_implicit` | relay | not a signed delegate action of a Journear Passport account | send `signDelegateAction`'s `signedDelegateAction` as it is |
| `4100` `account_not_activated`, `access_key_missing` | relay | the account doesn't exist on testnet, or doesn't hold the user's key | `activate()`; with `access_key_missing`, the key was removed and the relay can't act for the account |
| `4100` `already_relayed` | relay | the same signed action is being relayed right now | wait for the first answer |
| `4100` `contract_rejected` | relay | the call ran and failed; the message is the contract's error (`data.transactionHash`: the transaction) | the nonce is used: fix the call and sign a new one |
| `4100` `delegate_rejected` | relay | NEAR refused the delegate action itself (its nonce, expiry, key or signature; `data.nearReason` says which) | read the key again, rebuild and sign a new one |
| `rate_limited` (`rate_limited` or `app_budget_exhausted`) | relay | one of the limits above | back off for `data.retryAfterS` seconds; budgets reset at 00:00 UTC |
| `api_unavailable` `timeout` | relay | the relay's transaction was sent, but its outcome didn't settle in 30 s | it may still run: look up `data.transactionHash` (below) or check its effect on chain before signing again; after `maxBlockHeight` it can no longer run |
| `api_unavailable` `relayer_busy`, `relayer_unavailable`, `near_unavailable`, `directory_unavailable`, `rate_limiter_unavailable` | relay | Journear Passport's relay or its NEAR RPC is busy or unreachable | retry the same `signedDelegateAction` after `data.retryAfterS` or a second or two (a `delegate_nonce_used` then means it may have been sent, above) |
| `api_unavailable` `near_rejected`, `near_error`, `relay_budget_exhausted`, `relayer_unconfigured` | relay | NEAR refused the relay's transaction, its outcome is unknown, the environment's daily budget is spent, or the relay is off | check on chain (`data.transactionHash`, when there is one); report it to Journear Passport with `data.requestId` |

A relay that timed out may still land: show the user it was sent, with a link to its transaction, rather than an
error (SDK after 0.4.0; with 0.4.0 `data.transactionHash` is missing, and Journear finds it from `data.requestId`):

```ts
import { HanaError, type NearRelayErrorData } from '@hana-id/web';

/** A relay refusal's transaction that may still land (a `timeout`), as an explorer link; null for any other error. */
function stillConfirming(e: unknown): string | null {
  const data = e instanceof HanaError && typeof e.data === 'object' && e.data !== null ? (e.data as NearRelayErrorData) : null;
  return data?.reason === 'timeout' && data.transactionHash !== undefined ? `https://testnet.nearblocks.io/txns/${data.transactionHash}` : null;
}
```

<a id="near-not-yet"></a>**Not supported yet:**

- **Auto-approval.** Every NEAR request asks the user; policies have no NEAR rules.
- **Journear Passport's relay for any contract.** Only allowlisted receivers (above): ask Journear, or use your own relayer.
- **Mainnet for test apps**, and Journear Passport's relay on mainnet at all: it runs on testnet only.
- **NEAR in the identity token.** Its `wallets` stay Stellar and EVM, so a backend that checks their shape keeps
  working; prove the NEAR account with `signMessage` (above).
- **React hooks.** `useWallet` and `useHana().exportKey` take `'stellar'` and `'evm'` only: read
  `useHana().addresses?.near` and call `useHana().client?.near` and `client.exportKey('near')`
  ([section 10](#10-react)).
- **Named accounts.** Journear Passport signs only as the user's implicit account, so it can't sign for a named account
  (`alice.testnet`) the user creates; nor `TransactionV1` (priority fees).

**Key export.** `hana.exportKey('near')` exports the key as `ed25519:<base58>` (near-cli and NEAR wallets import that
form), with the same safeguards as the other chains ([section 4](#4-log-in-log-out)).

### Solana (off for now)

**Solana is off in every environment for now.** Journear will tell you when it is on for yours. Until then
`hana.addresses` has no `solana`, `hana.solana.address` is `null` and every Solana call fails with `4100`. It needs
an SDK of 0.9.0 or later.

**What the user gets:** one Solana address per user in your app's scope, from the same login, with its own key (not
the Stellar or NEAR one). Like the other addresses it is the same on every device, different in another partner's
app, and different between your test and live apps. It starts with no SOL. Journear keeps it on the user's record
with their other addresses: your console's Users page and the user's Passport Home show it.

```ts
hana.solana.address;     // '8gc3JG9t…DtXap' (base58), or null
hana.solana.publicKey;   // its 32 bytes, or null
hana.addresses;          // { stellar, evm, near, solana } where Solana is on
```

| Call | What | Popup | Resolves |
|---|---|---|---|
| `hana.solana.signTransaction({ network: 'devnet', transaction })` | signs a plain SOL send or a token send on devnet (`'mainnet'` is refused for your app, below) | yes | `{ signature, signedTransaction }` |
| `hana.solana.signTransaction({ network, transaction, sodaxData })` | `sodaxData` (optional, from 0.10.0): a Sodax deposit's details, `0x` and lowercase hex, at most 8 KiB; sent only when given. Refused (4100 `solana_other_program`) beside any other transaction; no Sodax deposit from Solana is signed yet | yes | as above |
| `hana.solana.tokenSend({ mint, to, amount, decimals, recentBlockhash, network? })` | builds a token send for `signTransaction` (sends nothing; `network` `'devnet'` by default) | no | the unsigned transaction (`Uint8Array`), synchronously |
| `hana.solana.signMessage({ message })` | signs readable text, or an off-chain message for the user alone | yes | `{ signature, signedMessage, publicKey }` (bytes) |
| `hana.solana.offchainMessage(text)` | builds the version 1 off-chain message of `text` for the user alone | no | bytes for `signMessage` |

**Mainnet (SDK 0.10.0 and later).** `network: 'mainnet'` is accepted by the SDK, for Journear's own sandbox mainnet
demo only ([section 12](#12-test-and-live-keys)). For your app, test or live, Journear Passport refuses it with `4100`
and `data.reason: 'mainnet_not_allowed'` before any approval is shown ("Journear doesn’t sign on Solana mainnet yet.").
`tokenSend` takes the same optional `network` (`'devnet'` by
default): on `'mainnet'` it checks mainnet's tokens (Circle's mainnet USDC), and a token of the other network is
`solana_other_network`.

For now Journear signs **two kinds of Solana transaction on devnet: a plain SOL send, and a token send** (below). A
plain SOL send is one System Program
transfer from `hana.solana.address` (its fee payer and only signer) to another account, in a legacy or v0
transaction without lookup tables, as `SystemProgram.transfer` of `@solana/web3.js` or `getTransferSolInstruction` of
`@solana/kit` makes it. Anything else is refused before the window opens (`4100`, `data.reason` says why:
`solana_other_program`, `solana_not_one_instruction`, `solana_not_a_transfer`, `solana_lookup_tables`,
`solana_other_fee_payer`, `solana_other_signers`, `solana_send_to_self`, `solana_zero_amount`). Token sends (open
the recipient's token account if needed, then `TransferChecked`, classic Token program; below) are signed only in an
environment where Journear checks them first: the window keeps Approve off for a few seconds while two providers
confirm the send does exactly what it shows, and keeps it off if they can't ("Check again"). Elsewhere
one is refused with `solana_token_check_off` (or a `solana_token_*` reason when the send itself is wrong).

`transaction` is the serialized transaction (`tx.serialize({ requireAllSignatures: false })`), as a `Uint8Array` or
its base64. Its recent blockhash must be a current devnet one: get it from a devnet RPC just before. Journear checks it
on devnet before the window opens (`4100`, `solana_blockhash_unknown`, for a mainnet or stale one). It resolves the
signature (base58, the transaction's id) and the signed transaction (base64), which you send yourself with
`sendTransaction` on a devnet RPC. Every signature needs the user's Approve: **no Solana request is ever signed
automatically.** Call it in your click handler before any `await`, like the other signing methods
([above](#8-signing)). The window shows the amount, the recipient and the network fee.

Before the click, build the transaction with `@solana/web3.js`: `connection = new Connection('https://api.devnet.solana.com')`,
`from = new PublicKey(hana.solana.address)`, `{ blockhash } = await connection.getLatestBlockhash()`, then
`tx = new Transaction({ feePayer: from, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: from,
toPubkey: new PublicKey(to), lamports: 1_000_000 }))`. In the click:

```ts
button.onclick = async () => {
  const { signedTransaction } = await hana.solana.signTransaction({
    network: 'devnet',
    transaction: tx.serialize({ requireAllSignatures: false }),
  });
  await connection.sendRawTransaction(Uint8Array.from(atob(signedTransaction), (c) => c.charCodeAt(0)));
};
```

**Token sends aren't on yet.** They need Journear's check (above), which isn't on in any environment yet: until
Journear tells you it is on for yours, `signTransaction` refuses every token send before the window opens (`4100`,
`solana_token_check_off`). You can build and test your code now.

A token send moves a token such as USDC from the user to another wallet. Journear signs one shape only: one
transaction that first opens the recipient's token account if they don't have one yet (they need one to receive the
token), then sends the token. So who receives it is always in what the user signs. Opening an account costs the
user a small one-time setup fee in SOL; if the account already exists it costs nothing more.

`hana.solana.tokenSend` builds that transaction for you, so you need no Solana library:

| Argument | What |
|---|---|
| `mint` | the token's mint address (base58). USDC on devnet is `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
| `to` | the recipient's **wallet** address (base58), not their token account |
| `amount` | in the token's smallest units, 1 up to 2^64−1: `1_000_000n` is 1 USDC (6 decimals). A `bigint`, a safe integer `number` (up to 2^53−1) or a string of digits |
| `decimals` | the token's decimals, as its mint states them (6 for USDC and EURC) |
| `recentBlockhash` | a current devnet blockhash, from `getLatestBlockhash()` just before |

It returns the unsigned transaction as a `Uint8Array` (pass it straight to `signTransaction`). It is synchronous and
sends nothing: it reads no network and signs nothing. It throws `-32602` for arguments of the wrong form, with one of
these messages: `tokenSend takes { mint, to, amount, decimals, recentBlockhash }`, `amount must be a whole number of
units above 0`, `decimals must be 0 to 255`. It throws `4100` (`data.reason` as below) for a send Journear would
refuse anyway, so you find out before the click; and `4100` while logged out or where Solana is off.

If you build the transaction yourself instead, it must be exactly that shape: the Associated Token Account program's
`CreateIdempotent` (or `Create`) for the recipient, then the Token program's `TransferChecked` from the user's own
token account, as `createAssociatedTokenAccountIdempotentInstruction` and `createTransferCheckedInstruction` of
`@solana/spl-token` make them, with the user the fee payer and only signer, and nothing else in it (no compute
budget or memo step). Anything else is refused before the window opens (`4100`, `data.reason`):

| `data.reason` | Why |
|---|---|
| `solana_token_no_recipient` | a bare `TransferChecked` or `Transfer`, without the open step |
| `solana_not_a_token_send` | any other token instruction or layout (an approval, a close, a burn, several sends) |
| `solana_token_2022` | a transaction that calls the Token-2022 program (not signed for now, PYUSD among them). `tokenSend` doesn't refuse a Token-2022 mint: it builds the send under the classic Token program, which would fail if sent, and Journear's check of the send keeps Approve off |
| `solana_token_wrapped_sol` | wrapped SOL (send SOL as a plain SOL send) |
| `solana_token_other_source` | the tokens don't come from the user's own token account |
| `solana_token_wrong_account` | the receiving account isn't the recipient's own |
| `solana_token_bad_recipient` | the recipient is the mint, a program or a token account: tokens sent there are lost |
| `solana_token_wrong_decimals` | the wrong decimals for a token Journear lists (USDC, EURC) |
| `solana_token_send_to_self`, `solana_token_zero_amount` | to the user's own address, or 0 units |
| `solana_token_check_off` | token sends aren't on in this environment yet |

A token Journear doesn't list still works: the window shows its amount as "units of an unlisted token". Before the
click, with the same devnet `connection` as above:

```ts
const { blockhash } = await connection.getLatestBlockhash();
const tokenTx = hana.solana.tokenSend({
  mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', // USDC on devnet
  to: recipient,                                       // their wallet address
  amount: 2_500_000n,                                  // 2.5 USDC
  decimals: 6,
  recentBlockhash: blockhash,
});
```

In the click, as for a plain SOL send:

```ts
tokenButton.onclick = async () => {
  const { signature, signedTransaction } = await hana.solana.signTransaction({ network: 'devnet', transaction: tokenTx });
  await connection.sendRawTransaction(Uint8Array.from(atob(signedTransaction), (c) => c.charCodeAt(0)));
  console.log('sent', signature);
};
```

A blockhash is good for about a minute: build the transaction again if the user waits longer before the click.

**Messages.** `hana.solana.signMessage({ message })` signs `message` (a `Uint8Array`, or a string signed as its UTF-8)
exactly as given: Journear adds no prefix, as every Solana wallet signs a message, and `signedMessage` is always
exactly the bytes you sent. A message whose text (an off-chain message's body) is 32 bytes, or only a 32-byte hash in
hex, counts as raw signing ("A message that is a hash counts as raw signing", below). On Solana a message is signed the same way as a transaction, so Journear signs only two
kinds, 1 to 65,535 bytes:

- **Readable text**: plain text the user can read in the window, as it will be signed. Not text that starts with a
  tab or a line break, holds invisible or direction-changing characters, a line break that is a lone `\r`, a mark
  that encloses or strikes through a letter, four or more accent marks on one letter, or holds the user's raw public key bytes
  (the address in base58 is fine).
- **An off-chain message** (the `\xffsolana offchain` form, version 0 or 1) whose only signer is
  `hana.solana.address` and whose body is readable text. `hana.solana.offchainMessage(text)` builds a version 1 one for
  you.

Anything else is refused before the window opens (`4100`, `data.reason` says why): `solana_message_empty`,
`solana_message_too_long`, `solana_message_not_text` (bytes that aren't readable text: hex or binary messages aren't
signed), `solana_message_could_be_transaction`, `solana_message_reserved`, `solana_offchain_unsupported`,
`solana_offchain_other_signers` (a message others must also sign), `solana_sign_in_other_address` (a "Sign In With
Solana" message whose first line isn't exactly the header below, or whose second line isn't exactly
`hana.solana.address`). A "Sign In With Solana" message (first line
`example.com wants you to sign in with your Solana account:`, then the user's address) shows "{App} wants you to sign in to example.com", with
a warning when that isn't your page's site. The window shows the whole text. A message is never signed automatically;
call it in your click handler before any `await`:

```ts
button.onclick = async () => {
  const { signature, signedMessage, publicKey } = await hana.solana.signMessage({ message: 'Sign in to Example' });
  // Your server checks it with any Ed25519 library: signature over signedMessage by publicKey.
  await verifyOnServer(signature, signedMessage, publicKey);
};
```

**Key export.** `hana.exportKey('solana')` exports the key as base58 of its 64 bytes (seed, then public key), the form
Phantom and `solana-keygen` import.

### Sui (off for now)

**Sui is off in every environment for now.** Journear will tell you when it is on for yours. Until then
`hana.addresses` has no `sui`, `hana.sui.address` is `null` and every Sui call fails with `4100`. It needs an SDK of
0.9.0 or later.

**What the user gets:** one Sui address per user in your app's scope, from the same login, with its own key (not the
Stellar, NEAR or Solana one). Like the other addresses it is the same on every device, different in another partner's
app, and different between your test and live apps. It starts with no SUI. Journear keeps it on the user's record with
their other addresses: your console's Users page and the user's Passport Home show it.

```ts
hana.sui.address;        // '0x666b9116…f5962ef1' ("0x" and 64 lowercase hex), or null
hana.sui.publicKey;      // its 32-byte public key (a Uint8Array copy each read), or null; SDK releases after 0.8.0
hana.addresses;          // { stellar, evm, near, sui } where Sui is on
```

| Call | What | Popup | Resolves |
|---|---|---|---|
| `hana.sui.signTransaction({ network: 'testnet', transaction })` | signs a plain SUI send on Sui testnet (`'mainnet'` is refused for your app, below) | yes | `{ bytes, signature, digest }` |
| `hana.sui.tokenSend({ coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch, network? })` | builds a token send for `signTransaction` (sends nothing; `network` `'testnet'` by default) | no | the transaction's bytes (`Uint8Array`), synchronously |
| `hana.sui.signPersonalMessage({ message })` | signs readable text as a Sui personal message | yes | `{ bytes, signature }` (base64) |

**Mainnet (SDK 0.10.0 and later).** `network: 'mainnet'` is accepted by the SDK, for Journear's own sandbox mainnet
demo only ([section 12](#12-test-and-live-keys)). For your app, test or live, Journear Passport refuses it with `4100`
and `data.reason: 'mainnet_not_allowed'` before any approval is shown ("Journear doesn’t sign on Sui mainnet yet.").
`tokenSend` takes the same optional `network` (`'testnet'` by
default): on `'mainnet'` `gasPayment` must list SUI coins, as a send paying its fee from the address balance
(`gasPayment: []`) names testnet (`-32602`, "gasPayment must list SUI coins on mainnet: the fee from the address
balance is for testnet only"); a token of the other network is `sui_other_network`.

For now Journear signs **one kind of Sui transaction: a plain SUI send on Sui testnet.** That is one split of the gas
coin and one transfer of the new coin to another address (`tx.splitCoins(tx.gas, [amount])` then
`tx.transferObjects([coin], to)` in `@mysten/sui`), sent from `hana.sui.address`, which also pays the fee from its own
SUI coins and is the only signer. Anything else is refused before the window opens (`4100`, `data.reason` says why:
`sui_other_sender`, `sui_sponsored`, `sui_no_gas_payment`, `sui_too_many_gas_coins`, `sui_other_network`,
`sui_move_call`, `sui_not_a_send`, `sui_other_inputs`, `sui_send_to_self`, `sui_zero_amount`). Messages are below.
Token sends come later: no env has them yet, so one is refused with `sui_token_check_off` (or a `sui_token_*` reason
when the send itself is wrong; `coinWithBalance` builds a shape that will stay refused, `sui_token_no_type`). Where an
env turns them on, the approval window keeps Approve off until its two-provider check agrees the send does exactly
what it shows, about a second.

`transaction` is the built transaction (`await tx.build({ client })`), as a `Uint8Array` or its base64. Its gas coins
must be the user's Sui testnet coins: build it from a testnet RPC just before. Journear checks them on Sui
testnet before the window opens (`4100`, `sui_gas_unknown`, for coins that don't exist there, such as mainnet ones; a coin spent since you built
the transaction is not caught, and the transaction then fails on chain). The fee (and the send) may also come from the
user's SUI address balance, as `tx.build` arranges when the address has one: nothing changes for you. It resolves the bytes (base64,
exactly what you sent), the signature (base64, Sui's serialized form) and the digest (the transaction's id), which you
send yourself with `executeTransaction` on a testnet RPC. Every signature needs the user's Approve: **no Sui request is
ever signed automatically.** Call it in your click handler before any `await`, like the other signing methods
([above](#8-signing)). The window shows the amount, the recipient and the most the fee can be (the gas budget).

Before the click, build the transaction with `@mysten/sui`: `client = new SuiGrpcClient({ network: 'testnet', baseUrl:
'https://fullnode.testnet.sui.io:443' })`, `tx = new Transaction()`, `tx.setSender(hana.sui.address)`,
`const [coin] = tx.splitCoins(tx.gas, [1_000_000])`, `tx.transferObjects([coin], to)`, then
`bytes = await tx.build({ client })`. In the click:

```ts
button.onclick = async () => {
  const { bytes: signed, signature } = await hana.sui.signTransaction({ network: 'testnet', transaction: bytes });
  await client.executeTransaction({ transaction: Uint8Array.from(atob(signed), (c) => c.charCodeAt(0)), signatures: [signature] });
};
```

**Sui token sends aren't on yet.** They need Journear's check of the send, which isn't on in any environment yet:
until Journear tells you it is on for yours, `signTransaction` refuses every token send before the window opens
(`4100`, `sui_token_check_off`). You can build and test your code now.

A token send moves a token other than SUI, such as USDC, from the user to another address. Journear signs one shape
only: the user's coins of the token merged into one if there are several, then one call to Sui's own
`0x2::pay::split_and_transfer<T>`. So the token, the amount and the recipient are all in what the user signs. The fee
is in SUI, from the user's SUI coins or their SUI address balance. The shape `@mysten/sui` builds by default
(`coinWithBalance`, or `splitCoins` of a token coin then `transferObjects`) names no token, so it is refused.

`hana.sui.tokenSend` builds that transaction for you, so you need no Sui library to build it (you still read the
coins and the gas price from a testnet RPC):

| Argument | What |
|---|---|
| `coinType` | the token's type, `0x…::module::NAME`. USDC on Sui testnet is `0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC` |
| `to` | the recipient's address, `0x` and 64 hex characters (a shorter one is refused, never padded) |
| `amount` | in the token's smallest units, 1 up to 2^64−1: `1_000_000n` is 1 USDC (6 decimals). A `bigint`, a safe integer `number` (up to 2^53−1) or a string of digits, as are the numbers below |
| `coins` | the user's coins of the token, 1 to 32, that together hold at least `amount`: `{ objectId, version, digest }` each, as `listCoins` lists them |
| `gasPrice` | in MIST: the reference gas price (`getReferenceGasPrice`) |
| `gasBudget` | the most the fee may be, in MIST (the window shows it as the max fee): `10_000_000n` is 0.01 SUI |
| `gasPayment` | the user's SUI coins that pay the fee (at most 32), or `[]` when the user's SUI is in their address balance instead (`getBalance` shows it as `addressBalance`) |
| `epoch` | the current epoch (`getCurrentSystemState`), needed only when `gasPayment` is `[]`: the transaction is then valid in this epoch and the next |

It returns the transaction's bytes as a `Uint8Array` (pass them straight to `signTransaction`). It is synchronous and
sends nothing: it reads no network and signs nothing. It throws `-32602` for arguments of the wrong form, with one
of these messages: `tokenSend takes { coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }`, `amount
must be a whole number of units above 0`, `coins must be 1 to 32 object references`, `epoch is needed when gasPayment
is empty`. It throws `4100` (`data.reason` as below) for a send Journear would refuse anyway, so you find out before
the click; and `4100` while logged out or where Sui is off. Sending the whole balance works: the user keeps an empty
coin.

Before the click, with the same testnet `client` as above:

```ts
const USDC = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
const owner = hana.sui.address as string;
const { objects: usdcCoins } = await client.listCoins({ owner, coinType: USDC });
const { objects: suiCoins } = await client.listCoins({ owner });
const { referenceGasPrice } = await client.getReferenceGasPrice();
const tokenTx = hana.sui.tokenSend({
  coinType: USDC,
  to: recipient,                   // their address
  amount: 2_500_000n,              // 2.5 USDC
  coins: usdcCoins.slice(0, 32),   // together at least the amount
  gasPrice: referenceGasPrice,
  gasBudget: 10_000_000n,          // at most 0.01 SUI
  gasPayment: suiCoins.slice(0, 1),
});
```

In the click, as for a plain SUI send:

```ts
tokenButton.onclick = async () => {
  const { bytes: signed, signature } = await hana.sui.signTransaction({ network: 'testnet', transaction: tokenTx });
  await client.executeTransaction({ transaction: Uint8Array.from(atob(signed), (c) => c.charCodeAt(0)), signatures: [signature] });
};
```

If you already use `@mysten/sui`, you can build the same transaction with it instead; `tx.build` then fills in the
gas. Journear signs a fee paid from at most 32 SUI coins (`sui_too_many_gas_coins`), and `tx.build` may pick up to
256 for a user with many small ones: then pass yours with `tx.setGasPayment(suiCoins.slice(0, 32))`.

```ts
const tx = new Transaction();
tx.setSender(owner);
const ids = usdcCoins.slice(0, 32).map((c) => c.objectId);
if (ids.length > 1) tx.mergeCoins(ids[0], ids.slice(1));
tx.moveCall({ target: '0x2::pay::split_and_transfer', typeArguments: [USDC], arguments: [tx.object(ids[0]), tx.pure.u64(2_500_000n), tx.pure.address(recipient)] });
const recipeBytes = await tx.build({ client });
```

Anything else is refused before the window opens (`4100`, `data.reason`):

| `data.reason` | Why |
|---|---|
| `sui_token_no_type` | a token coin split and sent with no step that names the token (`coinWithBalance`, `splitCoins` then `transferObjects`) |
| `sui_token_no_amount` | a whole coin sent with no amount (`transferObjects` of a coin, `pay::join_vec_and_transfer`) |
| `sui_token_address_balance` | the token comes from the user's address balance, not their coins (not signed yet) |
| `sui_token_is_sui` | the token is SUI (send SUI as a plain SUI send) |
| `sui_not_a_token_send` | a `split_and_transfer` with anything else in the transaction: extra steps or inputs, a coin listed twice or also paying the fee |
| `sui_token_too_many_coins` | more than 32 coins |
| `sui_token_bad_recipient` | the recipient is one of the transaction's coins, the token's own package, or a Sui system address (below `0x10000`): tokens sent there are lost |
| `sui_token_send_to_self`, `sui_token_zero_amount` | to the user's own address, or 0 units |
| `sui_coin_unknown` | the coins aren't the user's on Sui testnet at that version (build it again from a testnet RPC) |
| `sui_token_check_off` | token sends aren't on in this environment yet |

A token Journear doesn't list still works: the window shows its amount as "units of an unlisted token".

**Messages.** `hana.sui.signPersonalMessage({ message })` signs `message` as every Sui wallet signs a personal
message (Sui's personal-message intent, so the signature can never be a transaction's). `message` is a `Uint8Array`,
or a string signed **as its UTF-8 text** (unlike `signTransaction`, where a string is base64), 1 to 65,535 bytes. It
resolves `{ bytes, signature }`, both base64, the Wallet Standard's `sui:signPersonalMessage` shape: `bytes` is always
exactly what you sent; check it with `verifyPersonalMessageSignature(message, signature)` from `@mysten/sui/verify`.
A message of 32 bytes, or only a 32-byte hash in hex, counts as raw signing ("A message that is a hash counts as raw
signing", below). Journear signs **readable text only**: plain text the user can read in the window, as it will be signed (Tamil,
Hindi, Thai and Arabic included). Not text that holds invisible or direction-changing characters, blank-looking
spaces, a line break that is a lone `\r`, a mark that encloses or strikes through a letter, or four or more accent
marks on one letter. Anything else is refused before the window opens (`4100`, `data.reason` says why):
`sui_message_empty`, `sui_message_too_long`, `sui_message_reserved` (text starting with `hana-id`),
`sui_message_not_text` (bytes that aren't readable text: hex or binary messages aren't signed; also a sign-in message
whose first line isn't exactly the header below, or names no site), `sui_sign_in_other_address` (a sign-in message
whose second line isn't exactly `hana.sui.address`). A sign-in message (first line
`example.com wants you to sign in with your Sui account:`, then the user's address) shows "{App} wants you to sign in to example.com", with a
warning when that isn't your page's site. The window shows the whole text. A message is never signed automatically;
call it in your click handler before any `await`:

```ts
button.onclick = async () => {
  const { bytes: message, signature } = await hana.sui.signPersonalMessage({ message: 'Sign in to Example' });
  // Your server checks it with @mysten/sui: verifyPersonalMessageSignature(message bytes, signature, { address }).
  await verifyOnServer(message, signature, hana.sui.address as string);
};
```

**Key export.** `hana.exportKey('sui')` exports the key as `suiprivkey1…`, the form Sui wallets and the `sui` CLI
import.

### Raw signing

Off by default, and never available to a test app (`pk_test_…`): a raw digest can be a mainnet transaction's hash,
so a test app's `signRaw` is `4100` (`data.reason: 'raw_not_allowed_for_test_apps'`) whatever its setting. With raw
signing set to `'approval'` for a live app:

```ts
await hana.signRaw({ chain: 'stellar', bytes });   // Ed25519 over ≤ 4 KiB → { signature } (64 bytes)
await hana.signRaw({ chain: 'evm', digest });      // secp256k1 over 32 bytes → { signature } (r‖s‖v, v ∈ {27, 28})
```

An on-chain owner of your scope turns it on, on the **Signing** tab ([section 1](#on-chain-owners)); any owner turns
it off. The user always approves raw requests, under a red warning that raw signing can authorize any transaction on that
chain. No policy ever covers them. Ask for it only if a standard method can't do the job. With raw signing off,
`signRaw` is `4100` (`data.reason: 'raw_sign_off'`), also in a tab opened before it was turned off. Bytes in Journear Passport's
own signing domains are never raw-signed: Stellar bytes starting with `hana-id`, and the session's identity
wallet-proof digest on EVM, are `4100` (`data.reason: 'raw_reserved_domain'`) before any popup. If the vault can't
confirm the setting with Journear Passport's API (it re-reads it at most every 10 s), the request fails with `api_unavailable`
rather than going ahead.

**A message that is a hash counts as raw signing.** A `personal_sign`, `hana.stellar.signMessage`,
`hana.solana.signMessage` or `hana.sui.signPersonalMessage` of exactly 32 bytes (whatever they read as), or of text
that is only a 32-byte hash in hex (`0x` and 64 hex digits, or the 64 digits alone, any case, spaces around it
ignored), can authorise anything a contract ties to that hash, so it follows the rule above. So does a Stellar message
that is exactly a 32-byte hash in standard base64 (44 characters ending in `=`; unlike hex, nothing around it is
ignored, so a space or line break makes it an ordinary message); a Solana or Sui message that is exactly 32 bytes
written in base58, with nothing around it (a bare Solana address included, so don't ask the user to sign an address
on its own); and a Solana off-chain message whose text is one of these: a test app gets `4100` (`data.reason: 'hash_message_not_allowed_for_test_apps'`) whatever its settings
(Journear Passport refuses it for every SDK release; releases after 0.8.0 refuse it before any window opens); a live app gets `4100` (`data.reason: 'hash_message_off'`) unless raw signing is set to
`'approval'`, and then the user approves it under raw signing's red warning. The signature itself doesn't change. Any
other message signs as before: sign readable text (an EIP-4361 sign-in message, say) rather than a bare hash.

A message whose length varies, for example a template with a counter, name or amount, will sometimes be exactly 32 bytes and then be treated as a blind hash, on every chain above, so don't sign variable-length messages that can hit 32 bytes. The fail-closed error a caller of any of these four methods can get is `raw_sign_unconfirmed` ("Could not confirm that raw signing is on for this app").

## 9. Auto-approve policies

By default every signature needs the popup. An auto-approve policy lets matching requests be signed without one, for
example repeated deposits into your contract. It needs two opt-ins:

1. **You** set a policy for your app. It takes effect after the delay (24 h; 60 s on sandbox-dev).
2. **Each user** accepts that exact policy once, in a Journear Passport popup that shows your app, your verified origin, the
   policy's label, every contract (its name, short address and explorer link: see "Contract names" below), the
   functions, the address rule and the limits. A changed policy asks every user again. On sandbox-dev (on there since
   D1070; off in every other environment, D1058): a shorter window that shows the limits, each network ("Tokens: No limit", as no
   policy caps a token amount), each contract by name and how many of its functions can send to anyone, with your
   label, the function names, exact amounts and explorer links under **More details**. Your app gets the same answer.

Until both happen, matching requests simply get the normal popup. The vault, not your page, checks every request
against the policy, so an injected script on your page can do no more than the policy allows.

**How to set one.** An on-chain owner of your scope ([section 1](#on-chain-owners)) writes the policy as JSON (below) and pastes it on your app's **Signing** tab in the portal:
**Check and preview** runs the same validator the vault uses, lists any problem and shows the consent screen your users
will see; Proposing it then announces it, and it takes effect after the delay. One
policy change can wait at a time. You can run the validator yourself first:

```ts
import { validateAutoApprovePolicy } from '@hana-id/core/policy';
const r = validateAutoApprovePolicy(JSON.parse(text), { sessionTtlMs: 12 * 3_600_000 }); // { ok, policy } or { ok: false, problems }
```

Removing a policy (**Remove the policy** on the Signing tab) is immediate for new page loads. A tab that is already open re-reads the
policy in force (`GET /v1/app`) before an auto-sign whenever its last check is 10 s old or more, and every 60 s in the
background, so a removed or changed policy auto-signs nothing more within 10 s; if that re-read fails, the request
gets the popup. A changed policy is treated as no policy until the page reloads, and then needs the users' consent.

**Example** (validated against `@hana-id/core`; the addresses are placeholders):

```json
{
  "v": 1,
  "label": "Deposits on Example Vault",
  "maxConsentMs": 43200000,
  "limits": { "perDayCount": 20 },
  "stellar": {
    "networkPassphrases": ["Test SDF Network ; September 2015"],
    "maxFeeStroops": "200000",
    "contracts": [
      {
        "id": "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526",
        "name": "Example Vault",
        "functions": [{ "name": "deposit" }, { "name": "withdraw", "addressArgs": "self-or-listed" }]
      },
      {
        "id": "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ",
        "name": "USDC",
        "functions": [{ "name": "approve" }]
      }
    ],
    "changeTrustAssets": ["USDC:GABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQHGPC"]
  },
  "evm": {
    "chains": [
      {
        "chainId": 84532,
        "maxValueWei": "50000000000000",
        "maxValueWeiPerDay": "1000000000000000",
        "maxFeeWei": "50000000000000",
        "contracts": [
          {
            "address": "0x1111111111111111111111111111111111111111",
            "name": "USDC",
            "selectors": [{ "selector": "0x095ea7b3", "signature": "approve(address,uint256)", "addressArgs": "self-or-listed" }]
          },
          {
            "address": "0x2222222222222222222222222222222222222222",
            "name": "Example Vault",
            "selectors": [
              { "selector": "0xb6b55f25", "signature": "deposit(uint256)" },
              { "selector": "0x00f714ce", "signature": "withdraw(uint256,address)", "addressArgs": "self-or-listed" }
            ]
          }
        ]
      }
    ]
  }
}
```

| Field | Rule |
|---|---|
| `label` | ≤ 80 characters, shown to the user |
| `maxConsentMs` | how long one acceptance lasts: 1 min up to your session limit (it also ends with the session, on logout, or when the user stops it) |
| `limits.perDayCount` | auto-signed requests per user per UTC day, 1 to 500, counted per device |
| `stellar.networkPassphrases`, `maxFeeStroops` | the networks, and the most fee one transaction may pay |
| `stellar.contracts[].functions[]` | Soroban functions by name; the whole authorization tree must stay inside listed contracts and functions |
| `stellar.changeTrustAssets` | `CODE:ISSUER`: `changeTrust` is the only classic operation a policy can cover |
| `evm.chains[]` | per `chainId`: `maxValueWei` per transaction and `maxValueWeiPerDay` of native spend, where spend is the value **plus the maximum fee** (gas limit × max fee per gas, or gas price); `maxFeeWei` caps the fee alone per transaction. So `maxValueWei` must be at least `maxFeeWei` (the validator refuses less: such a rule could never auto-approve a call at its fee cap), even if your calls send no value (the example allows fees only: 20 calls at up to 0.00005 ETH). The consent screen shows these as "Maximum value plus network fees, per transaction / per day". On Hedera (chain 295) these limits are in weibars (18 decimals, as Hedera's JSON-RPC relay counts HBAR), not tinybars (8 decimals), though other tools list HBAR with 8: 1 HBAR is `"1000000000000000000"` |
| `evm.chains[].contracts[].selectors[]` | the 4-byte `selector` and its canonical `signature`; calldata must decode against it |
| `evm.chains[].typedData` | `(verifyingContract, primaryType)` pairs for EIP-712 (permit-style signatures are never covered by default) |
| `addresses` (either chain) | extra addresses allowed as call arguments |

**The address rule.** With `addressArgs: 'self-or-listed'` (the default), every address argument, at any depth of the
Soroban call tree or the ABI-decoded calldata, must be the user's own address, a listed contract or an `addresses`
entry. That is what stops an injected script from sending funds or allowances to itself through an allowed
function. `'any'` must be set explicitly, and the user sees "can send to any address". The validator refuses
`'any'` on approve-, transfer-, send-, permit- and ownership-style functions, and on execute-style ones (`execute`,
`multicall`, `aggregate`, `call`, `batch…`, `delegatecall`, `upgradeTo` and the like), which run calls described in
their arguments. It also requires `addressArgs` on every EVM function that takes an address. Arguments where an
address could hide unseen (`bytes`, `string`, `bytes20`–`bytes32`, `uint160`/`int160`, at any depth of arrays and
tuples; on Stellar `Bytes`, `BytesN` and `String`) are never auto-approved under either rule: the validator refuses
such EVM functions, and the vault sends any Stellar call carrying them to the popup. They need a protocol decoder.
Note that 160-bit integers include Permit2's `uint160` amounts, so Permit2 `PermitSingle`/`PermitBatch` typed data
and calls with a `uint160` argument (Uniswap v3's `sqrtPriceLimitX96`) always get the popup. Wider integers
(`uint256`) are treated as amounts.

**Never covered, whatever the policy says:** raw signing, `personal_sign`, Stellar messages, EVM contract creation,
`eth_sign`, Stellar classic operations other than a listed `changeTrust`, fee-bump envelopes, and anything the
vault can't fully decode. Operations that change who controls a Stellar account (a `setOptions` that adds,
re-weights or removes a signer or changes a threshold or the master weight, and `accountMerge`) are refused first
(`account_control`), and the popup shows them under a red "changes who controls a Stellar account" warning:
don't build flows that need them. **Not covered in the pilot:** calls whose instructions travel in opaque bytes, such as
routers, multicall, bridges and Sodax swaps (`AssetManager.transfer`, `sendMessage`). Those always get the popup until
a protocol decoder for them ships. Token amounts other than native value are not capped in the pilot, so keep
`perDayCount` small.

**Contract names on the consent screen.** The `name` you give a contract is shown as yours: "{name} · named by
{your app name}". A contract on Journear Passport's verified list shows "✓ {verified name}" instead, and your name for it isn't
shown. If your name for any other contract reads like a verified name or mentions a verified protocol (say "Sodax
Router" on an address that isn't one of Sodax's verified contracts), the screen flags it ("— not the verified Sodax
Asset Manager", "— not a verified Sodax contract") and warns the user at the top. Check marks are removed from your
names. Every contract also shows its short address (`0x348B…7Bc3`) and a "View on {explorer}" link for its chain
(Etherscan, Basescan, SonicScan, StellarExpert and others, test networks included; a chain Journear Passport has no explorer for
shows the address alone). The verified list starts with Sodax's mainnet contracts (its Sonic hub contracts; asset
managers and bnUSD on the EVM spokes and Stellar; Connection contracts on Hedera, Kaia and Robinhood Chain), each
confirmed by two Sodax sources that agree, and Journear's own demo check-in contract on its test chains.

**Getting a contract verified.** Ask Journear, with the chain, the address and the protocol's own official sources for
it: a page of the protocol's documentation that lists the address, and/or a published, version-pinned package of the
protocol (its SDK config) that contains it. Journear adds the entry only after confirming the address from those sources
(two that agree, where they exist), records them with the entry, and ships it in a Journear Passport release: the list is built
into Journear Passport's popup, not read from the API, so it can't be changed for one app. Your own contracts can be verified the
same way, under your protocol's name.

Your page can use:

```ts
await hana.requestAutoApprove();   // opens the consent screen now → { granted, policyId?, expiresAtMs? }; 4100 without a policy
await hana.autoApproveStatus();    // { policyId, label, expiresAtMs, used: { count, native } } or null
await hana.revokeAutoApprove();    // the user can also stop it from any Hana popup
```

Without `requestAutoApprove()`, the first matching request shows the consent screen. A request that doesn't match
gets the normal popup, which tells the user why it wasn't auto-approved. After each auto-signed request the vault
emits `autoApproved` and its button briefly shows "Signed by Journear Passport under {label}": a notice, not a prompt, so the
`launcher` event for it has `clickable: false` (SDK 0.3.1 or later) and there is nothing for the user to click.

Journear Passport records each consent on its API, so auto-approve can't be turned on while the API can't record it. After the
user presses Allow, `requestAutoApprove()` rejects with `api_unavailable` (`data.reason` is `consent_not_recorded`,
`data.granted` is `false`) rather than granting, within about 15 seconds of the press even when the API doesn't
answer (the consent window then says "Not allowed. Automatic approvals weren't turned on."; it says "Allowed" only
once the consent is saved); it rejects the same way, with `consent_unconfirmed`, when Journear Passport can't
confirm a consent the user already gave. A matching request in the same situation just goes to the normal popup. Treat the rejection like any other failure: offer it again later; the user's Allow isn't remembered. If the user
stops auto-approve in Journear Passport on another device, an open tab stops auto-signing within about 10 seconds, and a Journear Passport popup
appears for the next matching request. Requests go to the popup the same way while Journear Passport's API can't be reached; your
page needs no code for this.

**Auto-approve asks for your user now and then.** After 2 hours with no approval from the user (or your app's idle
limit, if that is shorter), auto-approve pauses. The next request it would have signed shows the normal approval
window, with one extra line: "Auto-approve is paused. Approving this turns it back on." The user presses Approve,
the request is signed, and auto-approve goes on. The user stays signed in and is not asked to allow auto-approve
again.

If your page sends several requests at the same moment while auto-approve is paused, the user is asked about each
one that is already waiting, one after the other in the same window. Requests you send after the user has approved
are signed without asking. If the user declines, nothing changes and the next request asks again.

What counts as an approval: the sign-in, Approve on a request, or Allow on the consent screen. Auto-signed requests
don't count, and neither does opening or reloading your page, because your page can do those with nobody there.

Your page needs no code for this. The request resolves when the user approves, and rejects with `4001` if they
decline, like any request that shows the window. If you send it outside a click, the user sees the "Review in
Journear Passport" button first, as for any request that needs approval. `autoApproveStatus()` still returns the
consent while this happens. The 2 hours can run up to 10 minutes long or short; with `'none'` persistence they are
exact.

## 10. React

`@hana-id/react`:

```tsx
import { HanaProvider, useHana, useIdentityToken, useWallet } from '@hana-id/react';

<HanaProvider config={{ publishableKey: 'pk_test_…', environment: 'sandbox-dev', evm, stellar }}>
  <App />
</HanaProvider>;

function SignIn() {
  const { status, addresses, persistence, error, supportId, login, logout, exportKey } = useHana();
  return (
    <>
      <button onClick={login}>Sign in</button> {/* login must run in the onClick, with no await before it */}
      <button onClick={() => login()}>Sign in</button>
      <button onClick={() => login({ method: 'email' })}>Continue with email</button>
    </>
  );
}

const { address, signer } = useWallet('stellar'); // signer is hana.stellar
const { address, provider } = useWallet('evm');   // provider is hana.ethereum (EIP-1193)
const { identityToken, refresh, error } = useIdentityToken(); // for your backend, kept fresh (section 15)
```

- `HanaProvider` creates one client, also under strict mode, and destroys it on unmount. It reads `config` once; to
  switch app or environment, remount it (a `key`); EVM wallet lists keep one entry
  ([Turning the wallet off and on](#turning-the-wallet-off-and-on)).
- `login(options)` takes `hana.login()`'s options (`{ method, emailHint }`; `method: 'passkey'` with SDK 0.8.0,
  [section 4](#4-log-in-log-out)); the event
  `onClick={login}` passes is ignored (SDK releases after 0.2.0; with 0.2.0, `login` ignores every argument: use
  `useHana().client.login({ method })`). Bad options reject with `-32602` before any popup.
- A failed login (popup closed, `4001`, `popup_blocked`, `login_cancelled`) is in `useHana().error`. The promise
  `login()` returns is already marked handled, so `onClick={login}` never raises an unhandled rejection; if you
  `await` or `.catch` it, you still get the rejection. `logout()` and `exportKey()` reject as usual and their
  failures aren't in `error`: handle them (`onClick={() => logout().catch(report)}`).
- NEAR (SDK 0.4.0) has no hook yet, and `useWallet` and `useHana().exportKey` take `'stellar'` and `'evm'` only:
  `useHana().addresses?.near` is the account, and `useHana().client` (null until the provider has mounted its client)
  gives `client.near` and `client.exportKey('near')` ([section 8, NEAR](#near)).
- Server rendering (Next.js): the modules are `'use client'`, and the client is created in an effect, so a server
  render shows the initial state (`status: 'unlocking'`, no addresses, `signer` / `provider` null) and never touches
  `window`.
- `useHana().unconfirmedAddresses` (SDK 0.7.0) is `hana.unconfirmedAddresses`: the open sign-in's addresses before
  its key confirms them, beside and never inside `addresses`, or null. Only with `unconfirmedAddresses: 'read-only'`
  in the config and your app switched on ([section 4](#addresses-before-sign-in-finishes-opt-in)); `@hana-id/react`
  has no component that shows addresses, so the same rules apply to yours: `display` only, marked as still loading,
  nothing to copy, never a deposit address until confirmed.
- `useHana().loginStage` (SDK 0.7.0) is the running sign-in's last `loginProgress` step, else null; `wallet_found` /
  `wallet_new` let you word the wait ("Loading your wallet…" / "Creating your wallet…"); `passkey` (SDK 0.8.0)
  while the device asks for the passkey.
- Passkeys (SDK 0.8.0) have no hook of their own: `login({ method: 'passkey' })`, and `useHana().client.account()`
  for `passkeyRemoval`.
- `useHana().walletLoading` (SDK 0.7.0) is `hana.walletLoading`: true while the wallet loads
  ([section 4](#your-own-loading-state)); it re-renders once per change. `useHana().walletReady()` is
  `hana.walletReady()`. The screen-reader status is the client's: pass `announce: false` in `config` to turn it off.
- React 18 and 19 are both supported (peer dependency `^18 || ^19`); the test suite runs on both, and the source
  typechecks against `@types/react` 18 and 19.

## 11. Sodax adapter

`@hana-id/sodax` (optional), typed against `@sodax/types` 2.4.0 (SDK releases after 0.8.0; after 0.2.0 up to 0.8.0 against 2.2.0; 0.2.0 against 2.1.0):

```ts
import { createSodaxEvmProvider, createSodaxStellarProvider } from '@hana-id/sodax';

const stellarProvider = createSodaxStellarProvider(hana, { networkPassphrase, horizonUrl, sorobanRpcUrl }); // IStellarWalletProvider
const evmProvider = createSodaxEvmProvider(hana, { chainId: 8453, rpcUrl });                              // IEvmWalletProvider, one per spoke chain
```

- The Stellar provider signs through `hana.stellar` (fee-bump allowed) and sends to Soroban RPC.
  `signAndSendTransaction(rawTx)` signs as `rawTx.from`: a transaction built for another account is refused (4100)
  before any popup. `waitForTransactionReceipt` polls Horizon every 2 s for 60 s.
- The EVM provider is bound to one chain, which must be in your `evm.chains` (it throws otherwise). It refuses a
  `from` other than the user's address, and an `expectedChainId` (`@sodax/sdk`'s second argument since 2.2.0) other than its
  chain (`4902`, `data.reason: 'expected_chain_mismatch'`, before any popup; SDK releases after 0.2.0), then fills, gets
  the user's approval and broadcasts. Filling and broadcasting use
  the `evm.chains` RPC; `rpcUrl` is for receipts and must be the same chain: the provider checks its `eth_chainId`
  once, before the first transaction is signed, and refuses another chain with `4902` (`data.reason:
  'receipt_rpc_wrong_chain'`). If that RPC can't be reached for the check, the send fails with nothing signed
  (`-32603`, `receipt_rpc_unreachable`); the next send checks again.
- `waitForTransactionReceipt` (EVM) polls `rpcUrl` every 2 s for 180 s. RPC faults and receipts that don't parse
  are retried until the deadline, never reported as a failed transaction, since the transaction is already
  broadcast; only `receipt_timeout` ends it. The receipt is passed through leniently, as viem does (a null `type`,
  an unknown `status` or missing optional fields stay as the node sent them).
- Call the providers' `sendTransaction` / `signTransaction` / `signAndSendTransaction` from your click: the EVM
  provider opens the approval popup before its own chain check and queue, and the Stellar provider signs at once, so
  the popup opens in that click. If your handler awaits a Sodax quote first, call `hana.prepareApproval()` before it
  ([section 8](#8-signing)).
- A Sodax swap can need several signatures (`restoreFootprint`, a re-sign, a trustline). The approval popup's 15 s
  keep-open covers them in one session of clicks. Sodax swaps can't be auto-approved yet (see section 9).
- **What you can test with a test key.** Sodax runs on mainnet only (it has no testnet), while pilot keys are
  testnet-MPC keys, so no Sodax transaction can be signed with a test app: the vault and the SDK refuse it with `4100`
  (`data.reason: 'mainnet_not_allowed'`, [section 12](#12-test-and-live-keys)). Through the EVM adapter the approval
  popup opens in the click and closes again at once when the refusal comes (the adapter opens it before switching
  chains). You can test Sodax quotes and intent building (`createIntent({ raw: true })`, read-only against mainnet), and
  the adapters with ordinary testnet transactions. Real Sodax swaps through Journear Passport wait for Journear Passport's mainnet launch (live
  keys), or run under the sandbox mainnet demo once Journear has switched it on for your test app ([section 12](#12-test-and-live-keys)). The adapter
  is tested against mocks of `@sodax/sdk`'s call patterns, not end to end.
- **Build before the click.** `sodax.swaps.swap()` awaits allowance checks and a simulation before it signs, which
  costs the click its popup. Build the intent's transaction when the user enters the amount (`createIntent({ raw: true
  })`), then hand it to the provider in the click: `evmProvider.sendTransaction(tx)` opens the approval popup at once.
- **Solana and Sui (SDK releases after 0.8.0).** Two more entry points, `@hana-id/sodax/solana` and
  `@hana-id/sodax/sui`, hold Journear Passport's Solana and Sui wallet for Sodax apps: an entry in the Solana
  and Sui wallet lists of Sodax's wallet kit, and a provider for apps that call `@sodax/sdk` themselves. Solana devnet
  and Sui testnet only, and plain and token sends only: Sodax's own actions on these chains (swaps, bridges, loans)
  stay refused. Each entry exports its network's wallet-list chain id (`SODAX_SOLANA_CHAINS.devnet` is
  `'solana:devnet'`, `SODAX_SUI_CHAINS.testnet` is `'sui:testnet'`). Importing `@hana-id/sodax` loads neither.
  `@hana-id/sodax/sui` uses your app's own `@mysten/sui` (an optional peer, `^2.23.2`): add it to your app's
  dependencies, since an optional peer isn't installed for you. Without it the Sui entry still imports; signing
  through it will reject with `-32603` and "@hana-id/sodax/sui needs @mysten/sui installed".
- **The Solana wallet list (SDK releases after 0.8.0).** `registerSodaxSolanaWallet(hana, { network: 'devnet' })`
  from `@hana-id/sodax/solana` puts Journear Passport in every Solana wallet list on the page that reads the Wallet
  Standard, Sodax's wallet kit among them, and returns `{ wallet, unregister }`. Call it once after `createHana`,
  only where Journear has told you Solana is on. Connect signs the user in (from a click) and gives their Solana
  address; a silent connect opens nothing; where Solana is off it rejects with `4100`. Disconnect forgets the account
  in that list only: the user stays signed in. It signs one transaction (legacy or v0) or one message per call, on
  `solana:devnet` only, each in the approval window; `signAndSendTransaction` and `signIn` aren't offered (the wallet
  adapter sends through your app's own connection). The wallet adapter's `sendTransaction` takes the chain from your
  connection's RPC URL, which must contain `devnet` (`https://api.devnet.solana.com` does); another URL makes it ask for mainnet, which
  it refuses before the wallet sees the request. Only a plain SOL send or a token send is signed: anything else,
  every Sodax swap, deposit or message among them, is refused before any window with `4100` and the same
  `data.reason` and words as `hana.solana.signTransaction` ([section 8](#8-signing); Sodax's calls are
  `solana_not_one_instruction`). Sodax itself runs on Solana mainnet, which Journear doesn't sign for your app yet, so
  in a live Sodax app the wallet is listed and its sends are refused. From 0.10.0 it also takes
  `network: 'mainnet'` (listed on `solana:mainnet`, the RPC URL then a mainnet one), for Journear's own demo only:
  your app's mainnet requests are refused with `mainnet_not_allowed`. After `unregister()` every request to the wallet
  object is refused with `4900`, whoever still holds it; a request whose window is still open then, or when the
  list disconnects or another user signs in, is refused when the window answers.
- **The Sui wallet list (SDK releases after 0.8.0).** `registerSodaxSuiWallet(hana, { network: 'testnet', grpcUrl })`
  from `@hana-id/sodax/sui` puts Journear Passport in every Sui wallet list on the page that reads the Wallet
  Standard, Sodax's wallet kit (`@mysten/dapp-kit`) among them, and returns `{ wallet, unregister }`. `grpcUrl` is
  your app's Sui testnet gRPC node (for example `https://fullnode.testnet.sui.io:443`): the wallet builds your app's
  transaction there with your `@mysten/sui`, and refuses a node of another network (`-32603`, "grpcUrl is not a Sui
  testnet node") or one that takes over 20 s (`-32603`, "The Sui node at grpcUrl did not answer in time"; the next
  call tries again). Call it once after `createHana`, only where Journear has told you Sui is on. Connect and
  disconnect behave as for Solana (above); where Sui is off connect rejects with `4100`. Its account carries the
  user's Sui address and public key, on `sui:testnet` only. `sui:signTransaction` and `sui:signPersonalMessage`, one per
  call, each in the approval window; `signAndExecuteTransaction` isn't offered, and dapp-kit's own
  `signAndExecuteTransaction` needs it (no fallback): sign with dapp-kit's `signTransaction`, then execute through your
  own client. Only a plain SUI send or a token send (`hana.sui.tokenSend` builds one) is signed: anything else, every
  Sodax swap, deposit or message among them, is refused before the vault with `4100` and the same `data.reason` and
  words as `hana.sui.signTransaction` ([section 8](#8-signing); Sodax's calls are `sui_move_call`), and another chain
  with `sui_other_network`. Sodax itself runs on Sui mainnet, and dapp-kit lists only wallets on the app's network,
  so a mainnet Sodax app doesn't list a testnet wallet. From 0.10.0 it also takes
  `network: 'mainnet'` (listed on `sui:mainnet`, `grpcUrl` then a mainnet node), for Journear's own demo only: your
  app's mainnet requests are refused with `mainnet_not_allowed`. `unregister()` and requests in flight behave as for Solana. Needs `@mysten/sui` 2.x in your app
  (`-32603` otherwise: "@hana-id/sodax/sui needs @mysten/sui installed", or "… needs @mysten/sui 2.x (^2.23.2)" for
  another major version).
- **The Solana provider (SDK releases after 0.8.0).** For an app that calls `@sodax/sdk` itself:
  `createSodaxSolanaProvider(hana, { network: 'devnet', rpcUrl })` from `@hana-id/sodax/solana` is an
  `ISolanaWalletProvider` to pass as `walletProvider` (`network: 'mainnet'` from 0.10.0, for
  Journear's own demo only, as for the wallet list). `rpcUrl` is your app's Solana devnet RPC: the provider checks
  its `getGenesisHash` once, before its first signature, broadcast or read, and refuses another network (`-32603`,
  "rpcUrl is not a Solana devnet node", or "… mainnet node" for a mainnet provider); each RPC call has a 20 s limit, and a fault is retried on the next call.
  `getWalletAddress()` signs the user in (from a click); `getWalletBase58PublicKey()` gives the address or `4100`.
  `buildV0Txn(instructions)` signs, as Sodax's interface says: it compiles a v0 message (the user pays, no lookup
  table) and runs the vault's rule on it first, so anything Journear doesn't sign is refused with `4100` before any
  network call or window, in the same `data.reason` and words as `hana.solana.signTransaction` (Sodax's own calls:
  `solana_not_one_instruction`). Only then does the approval window open; the provider fetches a fresh blockhash and
  `hana.solana` signs. `signAndSendTransaction({ from, data })` refuses a `from` other than the user's (`4100`), then
  signs the same way and broadcasts. `sendTransaction(bytes)` only broadcasts ("Solana RPC refused the transaction",
  `-32603`, with the node's code and message in `data`); its failures carry the transaction's `data.signature`, so
  after a timeout you can look it up before signing again. `signAndSendSodaxDeposit(built.value)` (0.10.0, mainnet only, for Journear's own demo) takes a Sodax
  deposit built in Sodax's raw mode and returns `{ signature, relayData }` for Sodax's relay; Journear Passport doesn't
  sign one yet, so for now it ends in `4100`. `waitForConfirmation` polls every 2 s for 60 s, then
  rejects with `data.reason: 'receipt_timeout'`. `getAssociatedTokenAddress` needs no network; `getBalance` and
  `getTokenAccountBalance` read `rpcUrl`. `dispose()` ends it: every call then rejects with `4900`, and a request
  still running ends at once, except one waiting on the user in the approval window, which rejects with `4900` once
  they answer. A signature is never returned or broadcast after `dispose()`, a sign-out or another user's sign-in. A failure after the signature carries `data.signature`, as the transaction may still land.
- **The Sui provider (SDK releases after 0.8.0).** `createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl })`
  from `@hana-id/sodax/sui` is an `ISuiWalletProvider`. `signAndExecuteTxn(txn)` takes the wallet list's path: the
  approval window opens in the call, your transaction is built with your `@mysten/sui` on `grpcUrl` (checked to be
  the provider's network, Sui testnet, or mainnet from 0.10.0 for Journear's own demo only; 20 s per
  node call), the vault's rule runs (Sodax's own calls: `sui_move_call`, the window then closes
  at once), `hana.sui` signs, and the provider executes it on `grpcUrl`. It resolves the digest; a transaction that
  fails on chain rejects with `-32603` "Sui transaction … failed on chain: …" and `data.digest`, as does any failure
  after the signature. `viewContract` only simulates (nothing is signed, no window) and `getCoins` lists 10 coins,
  both in Sodax's shapes. `getWalletAddress()` and `dispose()` behave as for Solana. Needs `@mysten/sui` 2.x, as the
  Sui wallet list does.

## 12. Test and live keys

| | `pk_test_…` | `pk_live_…` |
|---|---|---|
| Where | sandbox envs (testnet), the pilot | the production MVP (mainnet), after the audit; not issued yet |
| Loopback origins (`http://localhost:…`) | allowed, in `local*`/`sandbox*` envs only | never |
| Login result | carries per-stage `timings` (`hana.lastLogin.timings`, below); the handshake and unlock's are `hana.readyTimings` | no timings (`hana.readyTimings` is null) |
| Direct API calls from your page (`/v1/sessions`, `/v1/derive`) | only in sandbox envs, for Journear's test tooling | never |
| Networks | test networks only: any Stellar network but the public one, and the EVM chains below | any |

A test app's keys come from the testnet MPC, which can lose or leak them, so its vault refuses anything a mainnet would
accept (`4100`, `data.reason: 'mainnet_not_allowed'`, before any popup or policy): a Stellar transaction or auth entry
for `Public Global Stellar Network ; September 2015`, an EVM transaction on a chain outside the list below, and typed
data whose domain names such a chain. `eth_sendTransaction`, `eth_signTransaction` and switching to or adding such a
chain are refused by the SDK the same way. Raw signing is refused for test apps altogether
([section 8](#8-signing)). Messages and typed data without a `chainId` name no network and are not refused; don't use
them to move mainnet funds from a test app either.

EVM chains a test app may use: Sepolia (11155111), Holesky (17000), Hoodi (560048), Base Sepolia (84532), Arbitrum
Sepolia (421614), OP Sepolia (11155420), Sonic testnet (14601), BNB Smart Chain testnet (97), Polygon Amoy (80002),
Avalanche Fuji (43113), and local chains 31337 and 1337 (`TEST_EVM_CHAINS` in `@hana-id/core`). Ask Journear to add
another testnet. The old Sonic Blaze testnet (57054) no longer runs and is not on the list.

**Sonic testnet (14601).** The window names it "Sonic (test network)" and its coin S, and the consent screen links
its contracts to `testnet.sonicscan.org`; Sonic mainnet (146) is refused for a test app like every mainnet. Keyless RPCs that answer
from a browser: `https://rpc.testnet.soniclabs.com` (Sonic Labs) and `https://sonic-testnet-v2.drpc.org` (dRPC); test
S from `https://testnet.soniclabs.com/account`. Sonic charges 10% of the gas a transaction leaves unused (seen on
testnet), so don't
pad the gas limit: leave `gas` out and the SDK fills it from `eth_estimateGas` as is. Sodax has no contracts on
Sonic testnet: it tests signing, sending and receipts, not Sodax swaps.

**Journear's sandbox mainnet demo (off unless Journear switches it on for your app).** Journear runs its Sodax demo on sandbox under an
exception that its staff switch on per test app: off by default, on for Journear's hosted demo and, by arrangement, for a named partner test app (the Sodax pilot's; ask Journear, the portal has no setting for it). Such an app may sign on Base (8453), Arbitrum (42161) and Stellar's public network (Sonic, 146, too from SDK 0.10.0, once Journear switches it on in your environment), at most $9.99 per transaction (fee
included); a Sodax swap or USDC bridge from them may pay out on Solana or Sui to the user's own address there (only
where the environment has that chain on, and with SDK 0.9.0 or later; nothing is signed on Solana or Sui; `mainnetDemo` is unchanged); every request through Journear Passport's window with a red "Real money, test system" banner, the request's value and
the wallet's balance. You can't switch it on yourself, and in production it doesn't exist. What the SDK shows of it (SDK
0.2.1; the `prices` field and `mainnetDemoKnown` need a current vault), so a page built on it knows where it stands:

- `hana.mainnetDemo`: `null` when off or not known yet; for an app with the demo on `{evmChains,
  stellarNetworkPassphrase, txCapUsd: '9.99', txCapUsdMicros, pricesReviewedAt, pricesValidUntilMs, prices}`, from the
  vault (`mainnetDemoChanged` when it changes, the prices included), `evmChains` being `[8453, 42161]` for SDK 0.9.0 or later and `[8453]` for an older SDK (it takes only Base, so there the demo stays on Base). Arbitrum in the demo needs SDK 0.9.0 or later. Only then does `hana.ethereum` let those chains through.
- **Off or not known yet:** `hana.mainnetDemoKnown` is false until `hana.ready` resolves, then true: from then a null
  `mainnetDemo` means the demo is off for this app. A page that reads it at first render must wait for `ready`
  (the vault announces the demo before `ready`, so the state is final at that moment). In React, `useMainnetDemo()`
  returns `{ demo, known }`.
- **Prices:** `hana.mainnetDemo.prices` is `{ source, atMs, assets: { ETH, XLM, USDC, EURC, SOL, SUI, S, USDT } }`,
  each asset `{ usd: '2251.7985', usdMicros: '2251798500', source }` (`SOL`, `SUI`, `S` and `USDT` from 0.10.0, and
  only once Journear Passport's side is current; an older SDK gets the first four). `source` (`live` or `fixed`) is per
  asset, and the top-level one is `live` only when every asset listed is. Live prices are CoinGecko's market price plus 5%, rounded up, within a floor and a
  ceiling per asset; `fixed` is Journear's reviewed table, used per asset when no live price is available. `atMs` is the
  oldest live price's time, or null when none is live. `prices` is null with a vault older than this SDK. Value what
  you're about to send, plus the transaction's maximum fee in the native asset, at these prices and compare with
  `txCapUsd` to know before the click what the vault will accept: they are the same numbers the vault uses.
- A refusal is `4100` before any window: `mainnet_demo_over_cap`, `mainnet_demo_unknown_call`,
  `mainnet_demo_unpriced`, `mainnet_demo_wrong_destination` (a Sodax deposit, bridge or swap that would send funds
  anywhere but the user's own wallets: another hub wallet, recipient or destination chain),
  `mainnet_demo_prices_stale` (only once the fixed prices a request depends on are past their date),
  `mainnet_demo_low_minimum` (a Sodax swap whose minimum output is worth less than 80% of its deposit, checked only
  when both assets' prices are `live`; with either on the fixed table there is no such check, and a swap that starts or
  ends on Sonic is refused, `mainnet_demo_unknown_call`); any other mainnet
  stays `mainnet_not_allowed`. `data.usd` and `data.capUsd` are strings such as `"$12.40"`,
  always rounded up to the cent; compare numbers with `usdMicros`, not these. A `mainnet_demo_low_minimum` refusal's
  `data` has `inputUsd` (the deposit, rounded up) and `minimumUsd` (the minimum, rounded down), exact dollars such as
  `"1.04895"`, `minimumPercent` (rounded down, such as `"8.99"`) and `floorPercent` (`"80"`); its `userMessage` is
  "This swap could return much less than it takes." To stay clear of it, set the swap's slippage so the minimum is
  at least 80% of what goes in at `prices`. If Journear Passport can't confirm the demo is
  still on, the request fails with `api_unavailable` and `data.reason: 'mainnet_demo_unconfirmed'` (try again).
- What the demo can value (everything else is `mainnet_demo_unknown_call`, or `mainnet_demo_unpriced` for an
  unlisted asset):

  | Network | Request | Counted toward the $9.99 |
  |---|---|---|
  | Base | any transaction | its maximum fee (`gas × maxFeePerGas`), in ETH |
  | Base | plain send (`to`, no calldata) | the `value` in ETH |
  | Base | ERC-20 `transfer`, `transferFrom` or `approve` of USDC or EURC | the amount (an approval counts as what it lets the spender take: an unlimited approval is refused) |
  | Base | Sodax asset-manager deposit, native or USDC/EURC, with Sodax's own hub calls (a swap's, delivered to the user's own wallet on the destination chain, into ETH, USDC or EURC on Base or XLM, USDC or EURC on Stellar, with no partner fee, delivery hook or named solver, not partly fillable, and with a deadline at most an hour away, so no limit orders), no hub calls, or Sodax's USDC ⇄ USDC bridge to Stellar (to the user's own Stellar wallet). Every deposit must go to the signing address's own Sodax hub wallet, which the Sodax SDK does for you | the deposited amount |
  | Stellar public network | any transaction | its fee, in XLM |
  | Stellar public network | `payment` of XLM, Circle USDC or EURC; `createAccount` | the amount |
  | Stellar public network | `changeTrust` for a listed asset | nothing (it moves no funds) |
  | Stellar public network | Sodax asset-manager `transfer` deposit (a swap's, on the same terms as on Base, no hub calls, or Sodax's USDC ⇄ USDC bridge to Base, to the user's own EVM wallet). Every deposit must go to the signing account's own Sodax hub wallet, which the Sodax SDK does for you | the deposited amount |

  Refused: contract creation, any other contract or calldata, typed data (including `Permit`), Stellar auth entries,
  fee-bumps, path payments and any other operation. The fee always counts, so aim a little under the cap.
- Stellar's network is per call: the passphrase passed to `hana.stellar.signTransaction` (the Sodax Stellar provider's)
  wins, the approval window shows it, and `hana.stellar.getNetwork()` still reports `createHana`'s.

A test app and a live app never share a scope. Your staging and production apps therefore give the same
user **different addresses**. Wallets made with test keys are disposable.

**Login timings (test apps).** `hana.lastLogin.timings` holds consecutive stages, in ms, that add up to the login's
time: `open`, `wait`, `app` (`GET /v1/app`), `keygen`, `popup`,
`authCheck`, then the sign-in step, then `relayHeld`, `verify`, `scopeWait`, `chain`, `decrypt`, `finish`, `port`. The
sign-in step depends on the method: `choose` when the popup showed its method chooser; for email, `emailLoad` (the email screen's load), `emailEntry` (typing the address), `emailStart` (the
code request), `emailCode` (waiting for the mail and typing the code), `emailVerify` (checking the code) and
`emailRelay` (the relay's network legs); for a passkey (SDK 0.8.0, where the app offers it),
`passkeyPrompt` (the device's passkey sheets) and `passkey` (the rest of that step, with the relay's network legs),
and none of the others. Breakdown values that aren't added: `appRtt`, `appServer`,
`appServerGate`, `appServerSettings`, `appServerChain` (inside `app`), `scopeCheck`, `accessRead`, `matchRtt` (inside
`verify`, a sign-in that waited for the email check), `standing`, `matchLate`,
`chainPrep`, `loginRtt`, `loginServer*`, `vault`.

## 13. Errors

`hana.*` methods reject with a `HanaError {code, message, data?}`. The EIP-1193 provider maps string codes to numbers
(the Journear Passport code stays in `data.code`), and the SWK module maps them to SWK's shape.

<a id="user-message"></a>**What to show your user: `userMessage`** (SDK 0.5.0). `message` is for
you: it names the CSP, origins, keys and reasons a developer needs, stays as it is, and is not meant for your users.
Every `HanaError` and `ProviderRpcError` also has `userMessage`, one or two short plain sentences for the person using
your app: what happened, whether anything was done, and what to do ("You rejected this in Journear Passport, or closed
it. Nothing was approved."; "This app is a test version, so Journear Passport lets it use only test networks. Nothing
was signed."). The SDK works it out from `code` and `data.reason` alone, never from `message` or other text that
arrived, so it is safe to show as text; it holds no code and no chain words. A code it doesn't know gets "Something went
wrong in Journear Passport. Try again." Match on `code` and `data.reason`, never on either text: both may be reworded.
Libraries that wrap provider errors (viem, wagmi, ethers) may drop the field, and the SWK module's errors don't carry
it: there, call `userMessageFor(code, data)` (exported by `@hana-id/web`) with the Journear Passport code (`data.code`,
or SWK's `ext[0]`). A few reason names are both a NEAR relay's and a sponsored action's (`gas_too_high`,
`app_budget_exhausted`, `timeout`, `relayer_busy`, …). The errors' own `userMessage` knows which; `userMessageFor`
reads them as the sponsored action's unless you pass `'near_relay'` as its third argument. The NEAR relay's reasons,
the NEAR refusals and a stopped sign-in have sentences of their own. A NEAR relay refusal that can come after its
transaction went out (`relayer_unavailable`, `relayer_busy`, `near_unavailable`, `contract_rejected`, `timeout`,
`near_error`) tells the user to check before trying again: a new signature could run the request twice. Every
sentence may be reworded at any time: branch on `code` and `data.reason` only.

One function covers every case: Journear Passport's own errors, the provider's, one that viem, wagmi or ethers wrapped
(they keep the original as `cause`), and the SWK module's:

```ts
import { HanaError, ProviderRpcError, userMessageFor } from '@hana-id/web';

/** The sentence to show your user for anything a Journear Passport call rejected with. */
function userText(e: unknown): string {
  for (let x: unknown = e, depth = 0; typeof x === 'object' && x !== null && depth < 5; depth++) {
    if (x instanceof HanaError || x instanceof ProviderRpcError) return x.userMessage;
    const ext = (x as { ext?: unknown }).ext; // the SWK module's { code, message, ext: [code, requestId?] }
    if (Array.isArray(ext) && typeof ext[0] === 'string') return userMessageFor(ext[0], undefined);
    x = (x as { cause?: unknown }).cause;
  }
  return 'Something went wrong. Try again.';
}

payButton.addEventListener('click', () => {
  hana.ethereum.request({ method: 'eth_sendTransaction', params: [tx] }).then(onSent, (e: unknown) => {
    errorBox.textContent = userText(e); // as text, never as HTML
    console.warn(e); // code, message and data, for your logs
  });
});
```

An error that came from an answer of Journear Passport's API (a refusal, or a sign-in that gave up after one: `rate_limited`,
`api_unavailable`, `token_invalid`, `link_refused`, `identity_unavailable`, `session_ended`, `4900` from
`revokeOtherDevices()`, …) carries that request's ID in `data.requestId` (SDK 0.2.0 or later):
`error.requestId` on a `HanaError` (null without one), `data.requestId` on the EIP-1193 provider's errors too, and
`ext[1]` on the SWK module's. It is 8–64 letters, digits and `-` (e.g. `8d1f2c3a4b5e6f70-SIN` or a UUID), names one
request and nothing else, and is not secret. An error that never reached the API has none: a check in the SDK or the
vault (not logged in, a wrong address, a mainnet for a test app), the user's cancel or rejection, a network failure,
a refusal at the sign-in step. Signing has none either (it never calls the API); key export's errors are shown in the export
window, not returned.

| Code | Meaning | What to do |
|---|---|---|
| `4001` | The user rejected, closed the popup, or let it time out. From SDK 0.9.0, `data.reason` says which when it is known: `'rejected'`, `'window_closed'` or `'timed_out'` ([below](#why-not-signed)) | nothing; let them retry |
| `4100` | Not logged in, wrong address, or not allowed for this app (raw signing off, no policy, a mainnet for a test app: `data.reason`) | log in, or check the call |
| `4200` | Unsupported method (`eth_sign`, …) | use a supported method |
| `4900` | The session or the vault is gone. `data.reason: 'signed_out'`: Journear Passport signed this device out (Journear Passport's own page, `revokeOtherDevices()` on another device, a newer sign-in in another tab of this device, or your app's settings), and the vault is fine. Without it: the vault connection is gone (frame replaced, `hana.status` `'error'`), or the session ended another way (a logout in another tab, its end on Journear Passport's side, a stored session that couldn't be opened), where the vault is fine (`hana.status` `'logged_out'`) | with `signed_out`, or with `hana.status` `'logged_out'`, ask the user to log in again (no reload); with `'error'`, create the client again or reload |
| `4902` | EVM chain not in `evm.chains` | add it to `createHana` |
| `vault_unavailable` | The vault didn't load (one automatic retry; `data.reason`: `csp_frame_src`, `no_answer`, `frame_timeout`, `ready_timeout`, `frame_replaced`, [section 3](#3-create-the-client)) | check `frame-src`, your origins (`no_answer`'s `data.origin` against the portal's **Web addresses (origins)** tab), the network. A wrong origin or key takes about 3 s to report (`no_answer`; about 10 s with SDK 0.2.0) |
| `popup_blocked` | The browser blocked the popup and the sign-in was cancelled | call `login()` in a click |
| `coop_blocks_popup` | The popup closed before it connected (COOP `same-origin`, or the user closed it at once) | fix COOP |
| `login_timeout` | The popup never connected (15 s, `data.stage: 'connect'`), or the sign-in was left unfinished for 5 min (`data.stage: 'pending'`: the popup left open) | retry |
| `login_cancelled` | `cancelLogin()`, or a `login()` that replaced this one ([section 4](#a-repeat-login-joins)), or the user closed the Journear Passport popup (`data.reason: 'popup_closed'`: within about 2 s; sometimes up to 90 s), or the user cancelled the email step; `data.reason: 'link_remove'`: the user chose to remove this sign-in method from the wallet it was linked to (it will open a wallet of its own next time) | don't show it as a failure; for `link_remove` show `userMessage` ([section 4](#when-sign-in-doesnt-finish)) |
| `login_method_unavailable` | `login({method})` named a method your app doesn't offer (email not turned on) | offer the other method |
| `code_invalid`, `challenge_expired` | Email login: the user cancelled after a wrong or expired code | let them retry |
| `link_pending` | This sign-in method is waiting to join a wallet (`data.effectiveAtMs`: when it can open it) | show when; the Journear Passport window says what to do (an email's window offers to cancel the link) |
| `link_refused` | The sign-in methods can't be linked (`data.reason`); `login()` with the wallet's own method still works | offer the other method |
| `token_invalid`, `token_has_pii` | The sign-in failed Journear Passport's checks | retry; report it if it persists |
| `config_mismatch` | Journear Passport's pages disagree about the signer, scope or client, or the scope doesn't match the on-chain registry (`data.reason: 'scope_mismatch'`) | report it to Journear; never retry around it |
| `wallet_check_failed` | Instant sign-in: an address your page was sent early, marked "not yet confirmed", differed from the one the key derived; the sign-in was stopped and its session ended. No money was moved. Only for apps that receive early addresses | throw away the early addresses (the `discard` end comes first); show `userMessage` ("The sign-in stopped to keep your wallet safe. No money was moved. Please sign in again."); the user signs in again. Once deployed, the error's `message` is "Sign-in stopped. We stopped it to keep your wallet safe. No money was moved." and Journear's card shows "Sign-in stopped." with "Sign in again" |
| `ckd_failed`, `derive_failed`, `pairing_failed`, `address_mismatch` | The key couldn't be produced (`derive_failed` with `data.reason: 'link_restart'`: a linking login was interrupted and its session revoked; `'webcrypto_unsupported'`: the browser has no Ed25519 in WebCrypto, so Journear Passport can't make the sign-in's session key: Chrome and Edge before 137, Firefox before 129, Safari before 17; `'webcrypto_failed'`: the browser refused to make the key, `data.error` the platform error's name; both in a login, `linkAccount()` and the export window's sign-in) | the user logs in again; with `webcrypto_unsupported`, ask them to update the browser or use another |
| `session_consumed` | Someone replayed the login transaction first | the vault offers "Continue signing in" |
| `rate_limited`, `app_suspended`, `origin_not_allowed`, `api_unavailable` | From Journear Passport's API (`rate_limited` also after 3 key exports of one account in an hour), or NEAR's RPC couldn't be read. `api_unavailable` with `data.reason`: `mainnet_demo_unconfirmed` (Journear's sandbox mainnet demo couldn't be confirmed on, section 12), `email_match_unavailable` (Journear Passport's email service didn't answer for a new user), `path_unconfirmed` (a linked sign-in method's wallet couldn't be confirmed on both of Journear Passport's NEAR providers), `path_disputed` (they disagree: report it), `share_unconfirmed` (a signature or an identity token: Journear Passport's API couldn't confirm for 3 minutes that this device is still signed in, "Signed out from Journear Passport" in section 4; or it couldn't be reached when a tab left unused for 2 hours needed its key back, "Sessions" in section 4. The user stays signed in either way and nothing was signed: try again in a few seconds, as its `userMessage` says from SDK 0.5.3) | back off, or contact Journear |
| `near_*` reasons, and the codes of `hana.near.relay` and `hana.near.activate` | NEAR: refusals before Journear Passport's window, and Journear Passport's relay (`4100`, `rate_limited` or `api_unavailable` with the API's code in `data.reason`) | the table in [section 8, NEAR](#near-errors) |
| `storage_unavailable` | The Journear Passport popup couldn't store what its next step needs (blocked or full browser storage). From `logout()` with `data.reason: 'logout_incomplete'`: the browser kept the saved sign-in and Journear Passport couldn't be reached; the user is signed out in that tab | ask the user to allow site data, or try another browser; after a `logout_incomplete`, let them sign out again |
| `busy` | An export is already running, or a sponsored action of the same user (`data.reason: 'sponsor_in_flight'`) | wait |
| `identity_unavailable` | `getIdentityToken()`: Journear Passport's API or signer is unavailable, or this browser couldn't keep the session (`data.reason: 'no_share'`) | retry later |
| `session_ended` | `getIdentityToken()`: the Journear Passport session is over (`sessionExpired` fires too; `data.reason: 'signed_out'` when Journear Passport signed this device out), or ends within 30 s (`data.reason: 'session_ending'`) | treat as logged out |

<a id="why-not-signed"></a>**Why a request wasn't signed: a `4001`'s `data.reason`** (SDK 0.9.0). A request that
showed Journear Passport's window and wasn't approved rejects with `4001`, as it always has, and from SDK 0.9.0 its
`data.reason` says why:

| `data.reason` | What happened |
|---|---|
| `'rejected'` | The user pressed **Reject**. |
| `'window_closed'` | The window closed, or went away, with the request on show and no answer. A sign-in window the user closed during `eth_requestAccounts` (`data.code: 'login_cancelled'`) and a waiting window closed while the wallet loads are this too. It means the window closed while the request was on show, not that the person saw it. |
| `'timed_out'` | 5 minutes passed without an answer. A Reject, an Approve or a close that comes after those 5 minutes is this too. |
| none | Unknown: Journear Passport's window or service before this release, a page on an older SDK, or a cause none of the three names. Never read it as a Reject. |

Read it on `error.data?.reason`: a `HanaError` (`hana.stellar.*`, `hana.near.*`, `hana.solana.*`, `hana.sui.*`,
`hana.signRaw`, `hana.evm.sendSponsored`, the Sodax adapters) and a `ProviderRpcError` (`hana.ethereum`) both carry
it; the Stellar Wallets Kit module's errors don't (SWK's shape has no `data`), and a library that wraps provider
errors (viem, wagmi, ethers) may drop `data`. The SDK keeps only these three names; `USER_REJECTED_REASONS` and the
type `UserRejectedReason` are exported from `@hana-id/web`. Whatever ended the request first decides: a Reject that
arrives as the window closes is `'rejected'` if Journear Passport took it first, `'window_closed'` if it saw the
window closed first. Reloading the window is no end: the request shows again. Journear Passport closing its own
window (after an answer, at the 5 minutes, at a sign-out, which is `4900`) never makes it `'window_closed'`. The
`code`, `message` and `userMessage` are the same for all three, so code that checks `code === 4001` works as before.
From SDK 0.10.0 a `4001` with no reason has `userMessage` "Not signed. Try again.".

```ts
hana.stellar.signTransaction(xdr).catch((e: unknown) => {
  if (e instanceof HanaError && e.code === 4001) {
    const why = (e.data as { reason?: string } | undefined)?.reason; // 'rejected' | 'window_closed' | 'timed_out' | undefined
    note.textContent = why === 'timed_out' ? 'Not signed: the request timed out.' : 'Not signed: rejected or window closed.';
  }
});
```

<a id="getting-help"></a>**Getting help.** When a user reports a problem, send Journear the user's Support ID
(`hana.supportId`, section 4) and the failed call's request ID (`error.requestId`; keep the last few in your
diagnostics, as the hosted demo's "Copy diagnostics" does), with the error `code`, when it happened (with the time
zone) and the app. The Support ID finds the user, their logins and sessions; the request ID finds the failed request
itself, which Journear can't find from the user alone. Neither is a credential: no one can act on the user's wallet with
them.

<a id="email-codes"></a>**A user who can't get an email code.** What your support team can tell them:

- **"The code never arrived."** Look in the spam or junk folder for mail from Journear Passport
  (`team@hanawallet.io`; on testnet "Journear Passport (testnet)"). Wait 30 seconds, then choose **Resend code** (2
  resends at most). A code works for 10 minutes. If it still doesn't come, Journear may have stopped mailing that
  address: after a bounce (a full or closed mailbox) or after its mail was marked as spam. The sign-in window doesn't
  say so, so nobody can find out from it which addresses are stopped.
- **"Too many attempts."** The address had too many codes or wrong tries. It works again after 00:00 UTC at the latest.
- **Meanwhile** the user can sign in another way only if they linked one. Another
  email address opens a different wallet.
- **Ask Journear for help**: send the app, when it happened (with the time zone), what the user saw, your support case
  reference, and the user's email address, privately (never in a shared channel), once the user agrees. Journear then
  mails that address one of two emails, and only whoever reads that mailbox can use it:
  - "Unlock your Journear sign-in", for too many attempts. The user opens its link **in the browser where they use your
    app**, presses **Unlock my email**, then signs in to your app with that email in the same browser within 24
    hours. It doesn't cover Passport Home yet.
  - "Confirm your email to get Journear sign-in codes again", when codes never arrive. The user presses **Yes, this is
    my email**, then signs in as usual.

  Each link works once, within 24 hours, and nothing happens until the user presses the button. A user who didn't ask
  for it can ignore it. The pages tell the user to "ask the app's support to send a new email" when a link was used or
  expired, or when the user still can't sign in: that is you, so ask Journear again. The unlock needs private
  browsing off. Journear can send each at most once a day and 3 times in 30 days for one address. These pages
  are on sandbox-dev since 2026-12-01.

## 14. Security notes for integrators

- Your page never holds a key, a CKD secret or a sign-in token, and no message to it carries one. Don't try to get
  them; build on addresses and signatures.
- An XSS on your page can start a login, read addresses and queue signature requests. It can't sign anything without
  the user's Approve, except requests inside a policy the user accepted, up to its limits. Keep policies tight.
- Your page holds a handle to the approval popup it opens, as it does for any popup: it could navigate or close it,
  but the popup takes nothing from your page, and users should trust only a window whose address bar shows Journear Passport's
  `authOrigin`.
- Sandbox third-party iframes (ads, widgets, embeds): give them `sandbox` without `allow-top-navigation` and, unless
  they need it, without `allow-scripts` and `allow-same-origin` together. An unsandboxed frame can navigate its
  sibling frames, the Journear Passport vault frame included, and put its own page where the "Review in Journear Passport" launcher was. The
  SDK hides the vault frame and emits `launcher {visible: false}` as soon as its document is replaced (status
  `error`, 4900), but a frame that can do this can also overlay your page, so don't give third parties that power.
- A malicious browser extension can do anything the user can, including reading an exported key. No web wallet
  design prevents that.
- Testnet pilot keys are disposable. Until the address freeze, Journear may still change what a key derives from, and
  each such change gives every user new addresses.

## 15. Identity token (your backend)

Your backend can learn **who** the user is in your app, **which wallets** they hold and **which Journear Passport session** a
request belongs to, without calling Journear Passport and without a wallet signature: ask the page for an identity token and verify
it on your server against Journear Passport's published keys. It is the Journear Passport
counterpart of Privy's identity token (see "Migrating from Privy" below).

```ts
const token = await hana.getIdentityToken(); // string, or null while logged out
await fetch('/api/session', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
```

- **Silent.** No popup, no user activation: call it from any handler, an effect or a timer. It doesn't count as
  activity, so polling it never keeps a session alive.
- **Cached.** The vault keeps one token per session, shared by every tab of that session; a new one is minted when
  less than 5 minutes remain. `getIdentityToken({ maxAgeMs })` forces a fresh one when the cached token is older
  (30 s minimum, 1 h maximum): use it before a sensitive action, with `maxAgeSec` on your server.
- **Events.** `hana.on('identityTokenChanged', (token) => …)` fires after every mint (in this tab or another tab of the
  session) and with `null` at logout, expiry, revocation or a newer login. `hana.identityToken` is the last one.
- **Errors.** `getIdentityToken()` resolves `null` while logged out; it rejects with `identity_unavailable` (Journear Passport's API
  or signer is down, or this browser couldn't keep the session in an app that keeps logins: `data.reason: 'no_share'`;
  retry later), `session_ended` (the session is over: `sessionExpired` fires too; `data.reason: 'signed_out'` when
  Journear Passport signed this device out, `'session_ending'` when less than 30 s remain) or `rate_limited` (more than 10 mints a minute for one session or 30 for one user, or your
  app's own identity-token quota: 10 × your plan's per-minute rate a minute and your plan's daily rate an hour, apart
  from the quota your logins and unlocks use).
- **React.** `const { identityToken, refresh, error } = useIdentityToken();` mints on first use while logged in, keeps
  the token fresh (a timer at `exp` − 5 min, only while the page is visible) and re-renders on `identityTokenChanged`.
  `refresh({ maxAgeMs })` gets one now.

### What's in it

An ES256 JWT (`typ: hana-identity+jwt`, `kid` = the key's RFC 7638 thumbprint), valid for at most 1 hour and never
past the Journear Passport session:

| Claim | Value |
|---|---|
| `iss` | `{Hana API}/v1/identity` (sandbox-dev: `https://hana-id-api-sandbox-dev.tingtc.workers.dev/v1/identity`; a stable Journear Passport hostname replaces it before any partner goes live) |
| `aud` | your app id (`app_…`), not your publishable key |
| `sub` | `u1_…` (25 characters): the user's ID in your app, stable, the same for every login method of their account and after a key rotation; never the sign-in provider's own ID. Usually it is the same for every app that shares your scope (and so the user's wallet), even another company's, and different everywhere else. An app that joins a wallet several partners share gets a `sub` of its own instead: an ID for each user that no other app sees, although the wallet (and so `wallets`) is the same on all of them. Either way, key users on `sub` in your app and always check `aud`, so a token minted for another app is never taken as yours. It is also the user's User ID on the partner portal's **Users** page (on a wallet several partners share, the page shows the wallet's own User ID), and their Support ID `HANA-XXXX-XXXX` is its short form, which you can compute yourself to show beside your own records ([Support ID from the `sub`](#support-id-from-sub)) |
| `sid` | `s1_…`: one per Journear Passport session, shared by its tabs and reloads, new at every interactive login, never repeated |
| `iat`, `exp`, `jti` | seconds; `exp` ≤ `iat` + 3600 and never past the session's end; `jti` is random |
| `wallets` | `[{chain: 'stellar', address: 'G…'}, {chain: 'evm', address: '0x…'}]`, a real JSON array; the holder of this Journear Passport session proved control of each address's key (a signature bound to this session and app). Stellar and EVM only: the user's NEAR account isn't listed (SDK 0.4.0 changes nothing here); prove it with `hana.near.signMessage` ([section 8, NEAR](#near)) |
| `login_methods` | the account's login providers, sorted (for example `["email"]`; `["passkey"]` for a passkey wallet, SDK 0.8.0) |
| `email`, `email_verified` | only for a user who shared their address with your app on Journear Passport's sheet ("Email sharing" below): the verified address and `true`. Absent otherwise. Key users on `sub`, not on the address (it can change, and a user can stop sharing) |
| `given_name`, `family_name` | only for a user who shared their name with your app from Passport Home ("The user's name" below), each only when set: the first and last name as the user typed them (at most 50 characters each, one line). Absent otherwise. A display name, not an identity: never key anything on it |

### Email sharing

You see a user's email only after they share it with your app, on Journear Passport's sheet: your app's name and the exact address,
**Share email** / **Not now**. Nothing is mandatory: "Not now" always continues. Your app's **email sharing** setting
(in the partner portal, on the app's **Login & sessions** page) decides when Journear Passport asks:

| Setting | Journear Passport asks |
|---|---|
| Off (default) | never; tokens never carry an email |
| When the app asks (`on_request`) | only when you call `hana.requestEmailSharing()` (e.g. from your own "Use my email" button) |
| At first login (`at_login`) | once per user and app, at their first login, in the sign-in window before `login()` resolves; and from `requestEmailSharing()` |

```ts
// In a click handler, synchronously (it opens Hana's window, like login(); outside a click, the button on your page
// asks for the click first).
const state = await hana.requestEmailSharing(); // 'granted' | 'declined' | 'dismissed' (the window was closed)
const token = await hana.getIdentityToken(); // with `email` when granted
```

- Once shared, every new identity token carries `email` and `email_verified: true`; `emailStatus` on Journear Passport's side says
  why a token has none. The **Users** screen of the partner portal shows the address (an Email column, "Not shared"
  otherwise) and finds a user by the full address, only among addresses shared with your org's apps.
- **Rarely, a session has no address** and `requestEmailSharing()` answers `no_address`. Journear Passport checks
  the user's address in the background while the wallet loads, and that check has normally finished seconds before
  `login()` resolves. When it is unusually slow, `login()` waits up to 2.5 seconds more for it (apps set to ask on
  request), then resolves; the address is added when it arrives, as long as your page is still open. If the page
  reloads or leaves first, that session has no address until the user's next sign-in: handle `no_address` as above
  (ask the user to sign in again). A user who already shares their email still gets `email` in tokens. In an app
  without email sign-in the check starts when the sign-in finishes, so `requestEmailSharing()` in the first couple
  of seconds after `login()` can answer `no_address`: try again a moment later, and avoid reloading the page in
  that time if you plan to ask.
- The consent is per app and per account (a linked account has one), for one address: a user who later signs in with
  another address (a linked email) is asked again for that one.
- **Stopping.** The user can stop sharing on the sheet (`requestEmailSharing()` when it is already shared shows "Stop
  sharing") or from the approval window's account line. New tokens and your console then lose the address at once;
  tokens you already received keep it until they expire (≤ 1 h), and the address you stored is yours to delete (your
  terms with Journear require deleting it on request).
- **Required if you use auto-approve.** Users of an app with an auto-approve policy may never see the approval window,
  so if email sharing is on you must give them a visible control (for example "Manage email sharing") that calls
  `requestEmailSharing()`, or they have no way to stop sharing.
- `hana.on('emailSharingChanged', (state) => …)` fires (`'granted'` or `'declined'`) when the user changes it on this
  device; call `getIdentityToken()` again. Errors: `email_sharing_unavailable` (`data.reason`: `off` when your setting
  is off, `no_address` when Journear Passport has no address for this session: ask the user to sign in again, `unavailable`), 4100
  when logged out, `busy` during a sign-in. React: `const { request, state, error } = useEmailSharing();` with
  `<button onClick={request}>`.
- SDK 0.3.0 or later (the event and the hook; older SDKs never get the event).

### The user's name

Users can set their own first and last name on Passport Home, Journear's own page, both optional, and choose app by app whether
to share it. Nothing is shared until they turn it on for your app, and they can stop or change it there at any time.
There is no setting on your side and nothing you can ask for: you get the name when the user shared it.

```ts
const profile = await hana.getProfile(); // null while logged out
// { givenName: 'Ada', familyName: 'Lovelace' }, or { givenName: null, familyName: null } when nothing is shared
hana.on('profileChanged', (profile) => render(profile)); // only when the name changes (or at logout: null)
```

- **From the identity token.** The SDK reads `given_name` and `family_name` from the token the page already has: no
  popup, no extra request. In the page, treat it as display data; on your server, read the claims from a token you
  verified ("Verify it" below).
- **When a change shows.** A name the user edits, shares or stops sharing reaches your page at its next identity token:
  up to about 55 minutes later while a token is cached, sooner with `hana.getProfile({ maxAgeMs: 60_000 })` (the same
  `maxAgeMs` as `getIdentityToken`). `profileChanged` fires when a newer token carries a different name. Your
  portal's **Users** screen shows the change at once (a Name column, "Not shared" otherwise).
- **Show it as text.** It is what the user typed (any script, at most 50 characters a part, no control or invisible
  characters), so put it in the page as text, never as HTML. Either part may be missing: some users set only one.
- **Stopping.** A stop removes the name from new tokens and your portal at once; tokens you already received keep it
  until they expire (≤ 1 h), and a copy you stored is yours to delete on request, as for a shared email.
- React: `const { profile, refresh, error } = useProfile();`. Errors are `getIdentityToken()`'s.

What `wallets` proves, and what it doesn't: the session's holder controls each key. It is **not** proof that the
address is the Journear Passport-derived wallet of that `sub`: a user who tampers with their own vault can attach another key they
control (never someone else's address), and one address can appear under several `sub`s (a key the user exported and
reuses elsewhere, an old key after a rotation). So never treat wallet → `sub` as unique, for example for per-wallet
credits or sign-up bonuses: key those on `sub`, and dedupe wallets yourself. If a request must come from one exact
wallet, keep checking that the wallet that authenticated it is in `wallets` (`assertWallet` below).

### Verify it (Node, `jose`)

The JWKS is at `{iss}/jwks.json` (cached 10 minutes; `jose` refetches on an unknown `kid`), the discovery document at
`{iss}/.well-known/openid-configuration`. **For anything of value, pin the key thumbprints** (`HANA_IDENTITY_PINS`
below: each key's thumbprint is also its `kid` in the JWKS): the JWKS is served by Journear Passport's infrastructure, and a pinned
verifier refuses a key whoever controls it publishes, where a verifier that only trusts the URL accepts it until Journear
notices and removes it.

The verifier's three settings, per environment. None is a secret; take the pins from this guide (or from Journear, out of
band), never from the JWKS itself:

| Setting | sandbox-dev |
|---|---|
| `HANA_APP_ID` | your app's id, from the app's page in the partner portal (**App ID**) |
| `HANA_IDENTITY_ISSUER` | `https://hana-id-api-sandbox-dev.tingtc.workers.dev/v1/identity` |
| `HANA_IDENTITY_PINS` | `17xAVaTfgwnOkdwq1uOmwHR31pPKB90xw5oGN5HcBgY,_MjNZC3lmy9Xk6LI1mbGVbvtoIfDN557VBZG7DXVQ-g` (the active key and its standby) |

**The verifier refuses to start without all three.** If `audience` were `undefined` (an unset `HANA_APP_ID` on a new
deploy, a typo), `jose` would skip the audience check entirely and accept a valid Journear Passport token minted for any other
partner's app. The code below checks every setting when it loads and throws with the setting's name: an app id that
isn't `app_…` (a publishable key pasted by mistake), a non-`https` issuer, and pins that aren't thumbprints. Pinning is
required the same way: set `HANA_IDENTITY_PINS=jwks-only` to trust the JWKS URL alone, so that a missing variable
never silently drops it. Journear tests this exact code against a local issuer on every change:

```ts
import { calculateJwkThumbprint, createRemoteJWKSet, errors, exportJWK, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

// Not secrets: the app id is on your app's page in the partner portal, the issuer and its key thumbprints in the
// partner guide. All three are required, and the verifier refuses to start without them: with no app id, jose would
// skip the audience check and accept a token minted for any other app.
function setting(name: string): string {
  const value = (process.env[name] ?? '').trim();
  if (!value) throw new Error(`${name} is not set: the Hana identity-token verifier refuses to start without it`);
  return value;
}
const HANA_ISSUER = setting('HANA_IDENTITY_ISSUER'); // e.g. https://<hana api>/v1/identity
const HANA_APP_ID = setting('HANA_APP_ID'); // app_…
if (!/^app_[A-Za-z0-9]{1,64}$/u.test(HANA_APP_ID)) throw new Error('HANA_APP_ID must be your app id (app_…), not a publishable key');
const issuerUrl = new URL(HANA_ISSUER); // throws on a malformed URL
if (issuerUrl.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(issuerUrl.hostname)) {
  throw new Error('HANA_IDENTITY_ISSUER must be an https:// URL');
}

// The issuer's key thumbprints (comma-separated; each is also its kid). A key that isn't one of them is refused even
// if Hana's JWKS lists it, so a key published by whoever controls Hana's servers never verifies here. Hana announces
// scheduled rotations 14 days ahead. `jwks-only` trusts the JWKS URL alone (not for anything of value); a missing
// value is refused rather than read as "no pins", so pinning can't be dropped by a forgotten variable.
const PINS = setting('HANA_IDENTITY_PINS');
const HANA_PINS = PINS === 'jwks-only' ? [] : PINS.split(',').map((s) => s.trim()).filter(Boolean);
if (PINS !== 'jwks-only' && (HANA_PINS.length === 0 || !HANA_PINS.every((p) => /^[A-Za-z0-9_-]{43}$/u.test(p)))) {
  throw new Error('HANA_IDENTITY_PINS must be key thumbprints (43 base64url characters each, comma-separated) or jwks-only');
}

// Caches the keys for 10 minutes and refetches on an unknown kid (at most every 30 s).
const remoteKeys = createRemoteJWKSet(new URL(`${HANA_ISSUER}/jwks.json`));
const hanaKeys: JWTVerifyGetKey = async (header, token) => {
  const key = await remoteKeys(header, token);
  // Judged by the key itself, never by its kid (anyone can put a pinned kid on another key).
  if (HANA_PINS.length && !HANA_PINS.includes(await calculateJwkThumbprint(await exportJWK(key)))) throw new errors.JWKSNoMatchingKey();
  return key;
};

export interface HanaIdentity {
  userId: string; // sub: stable per user in your app
  sessionId: string; // sid: one per Hana session (device)
  wallets: { chain: 'stellar' | 'evm'; address: string }[];
  email: string | null; // only if the user agreed to share it with you
  loginMethods: string[];
  issuedAt: number; // seconds
}

export class HanaTokenError extends Error {
  constructor(readonly code: 'expired' | 'invalid' | 'stale') {
    super(code);
  }
}

export async function verifyHanaIdentityToken(token: string, opts: { maxAgeSec?: number } = {}): Promise<HanaIdentity> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, hanaKeys, {
      issuer: HANA_ISSUER,
      audience: HANA_APP_ID, // mandatory: a token for another app must fail
      algorithms: ['ES256'],
      typ: 'hana-identity+jwt',
      requiredClaims: ['sub', 'sid', 'iat', 'exp', 'wallets'],
      clockTolerance: 30,
      ...(opts.maxAgeSec ? { maxTokenAge: opts.maxAgeSec } : {}),
    }));
  } catch (e) {
    if (e instanceof errors.JWTExpired) throw new HanaTokenError(opts.maxAgeSec && e.claim === 'iat' ? 'stale' : 'expired');
    throw new HanaTokenError('invalid'); // fail closed
  }
  const wallets = Array.isArray(payload.wallets) ? (payload.wallets as HanaIdentity['wallets']) : [];
  return {
    userId: payload.sub!,
    sessionId: payload.sid as string,
    wallets,
    email: payload.email_verified === true && typeof payload.email === 'string' ? payload.email : null,
    loginMethods: Array.isArray(payload.login_methods) ? (payload.login_methods as string[]) : [],
    issuedAt: payload.iat!,
  };
}

// Bind the token to the request's wallet when the wallet also authenticated (e.g. a signed challenge):
export function assertWallet(identity: HanaIdentity, chain: 'stellar' | 'evm', address: string): void {
  const ok = identity.wallets.some((w) => w.chain === chain && (chain === 'evm' ? w.address.toLowerCase() === address.toLowerCase() : w.address === address));
  if (!ok) throw new HanaTokenError('invalid');
}
```

Rules:

1. Always check `aud` (your app id), `iss`, `typ` and `alg` (pinned to ES256); take keys from the JWKS URL, never a key
   named in the token's header; and for anything of value (credits, payouts, account access) pin the thumbprints,
   judged on the key itself (`calculateJwkThumbprint`), never on its `kid`. Refuse to start when the app id or the
   issuer is missing or empty: most JWT libraries, `jose` included, skip a check whose expected value is undefined.
2. Key users by `sub`, not by email or address, and only together with your `aud`: a `sub` is unique within one app,
   and on a wallet several partners share each app gets its own. To know one user across two of your own sites, use
   one app with both web addresses, not two apps. Store `sid` to run one session per device and to block a signed-out
   `sid`; a new interactive login always brings a new `sid`. Unlinking a login method later gives a different wallet
   and so a different `sub`: to you that is a different user.
3. The token is evidence of identity at `iat`, not your session: run your own session and end it when your page
   reports a Journear Passport logout (`statusChanged`, `identityTokenChanged(null)`). For sensitive actions require a fresh token
   (`maxAgeSec` here, `maxAgeMs` on the page).
4. Never log tokens; treat them like any bearer credential (≤ 1 h, your app only).
5. On `expired`, answer 401 with a distinct code: the page calls `getIdentityToken()` again and retries once (`null`
   means the user is logged out). On `invalid`, answer 401 and never fall back to "no token".
6. Verifying takes under 1 ms once the JWKS is cached.

Other languages: any JOSE/OIDC library works with the same checks: compact JWS, `alg` ES256 only, a key from the JWKS
by `kid`, `typ` `hana-identity+jwt`, `iss`, `aud`, `exp` (and `iat` for freshness), with up to 30 s of clock skew.

<a id="support-id-from-sub"></a>**The Support ID from the `sub`.** The Support ID `HANA-XXXX-XXXX` the SDK shows
(`hana.supportId`) is computed from the `sub` alone, with no key:

1. Take the 22 characters after `u1_` and decode them as unpadded base64url (RFC 4648 section 5): 16 bytes.
2. Take the first 5 bytes (40 bits) and write them in Crockford base32, most significant bit first, 5 bits per
   character: exactly 8 characters from `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (uppercase; no I, L, O or U; no padding).
3. Write `HANA-`, the first 4 characters, `-`, the last 4.

Test vector: the `sub` `u1_ASNFZ4mrze8BI0VniavN7w` encodes the bytes `0123456789abcdef0123456789abcdef`; its first 5
bytes `01 23 45 67 89` give `04HMASW9`, so its Support ID is `HANA-04HM-ASW9`. In JavaScript, `@hana-id/core` exports
the same function the SDK and Journear Passport use (SDK releases after 0.2.0):

```ts
import { supportIdFromSub } from '@hana-id/core'; // or '@hana-id/core/support-id', which pulls in nothing else
supportIdFromSub('u1_ASNFZ4mrze8BI0VniavN7w'); // 'HANA-04HM-ASW9'; a TypeError for anything that isn't a sub
```

**Key rotation.** Journear publishes a standby key next to the active one, and both are pinned from the start: an
emergency switch to the standby needs nothing from you either way. A scheduled rotation adds a key 14 days ahead of
using it (24 h on testnet), announced to your security contact: add its thumbprint to your pins in that window. A
compromise that exposes both keys means a fresh key you must pin at once (Journear tells you); until you do, a pinned
verifier refuses the new tokens (fail closed) rather than accepting an attacker's.

**Who watches the JWKS.** Journear's independent watchdog, on its own Cloudflare account (sandbox-dev excepted), reads the
JWKS every 5 minutes, and a probe outside Cloudflare reads it every 3 hours (paused while Journear Passport runs on testnet only); either alerts Journear if it ever lists a key
whose thumbprint Journear didn't pin, private key material, or a discovery document with another `issuer` or `jwks_uri`.
That is detection, not prevention, and only of an attacker who serves the same JWKS to everyone: someone who controls
Journear Passport's servers can show the watchdog and the probe a clean JWKS and your verifier another, or publish a key between
two reads. A verifier that only trusts the JWKS URL accepts such a key until Journear notices and removes it (and its
cache expires, ≤ 10 min). Pinned thumbprints are the only defence that doesn't depend on Journear noticing.

### Migrating from Privy

| Privy | Journear Passport |
|---|---|
| access token `sid` | `sid` (same semantics; a Journear Passport session lasts ≤ 23 h 50 min, used or not, by default) |
| `sub` (`did:privy:…`) | `sub` (`u1_…`, per scope, or per app on a wallet several partners share). Users get new wallets with Journear Passport; map existing users to new `sub`s yourself |
| `iss: "privy.io"` | `iss: "{Hana API}/v1/identity"` |
| `aud: <Privy app id>` | `aud: app_…` |
| access + identity token, one key pasted from Privy's dashboard | one identity token, keys from the JWKS URL (and thumbprints pinned from this guide) |
| `linked_accounts` (stringified JSON) | `wallets` (a JSON array), `login_methods` |
| `linked_accounts[type=wallet, chain_type=stellar / ethereum].address` | `wallets[chain=stellar / evm].address` |
| `getAccessToken()`, `getIdentityToken()`, `useIdentityToken()` | `hana.getIdentityToken()`, `useIdentityToken()` |
| `privy-id-token` cookie | a header you send (`Authorization: Bearer`); Journear Passport sets no cookie |
| refresh token | none: the live Journear Passport session refreshes |
