### D874. Passport Home lists the ways to sign in to each app's wallet, read-only, with where each can be cancelled or removed
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19** (build "a place to see and manage" the links, the
  reviewer's suggestion after D864 and D865); the details below **decided while building, to confirm**; the list as
  the hand test showed it **confirmed by the Tech Lead 2026-11-23** (hand-tested on the local stack: "I just tested
  passport home, looks ok."; "confirm the batch"), the parts not seen still open (the dated note at the end) · Built:
  `packages/web/src/auth/home-sign-ins.ts` (`signInModel`, `mayCancel`, `mayRemove`, `pointerFor`, `SIGN_IN_TEXT`,
  `startHomeSignIns`), `home-page.ts` (mounted on each app's page, between "Devices and auto-approve" and "Your name"),
  `css/home.css`; tests `packages/web/test/auth/home-sign-ins.test.ts`, `home-page.test.ts`, `plain-words.test.ts`,
  `apps/e2e/tests/home-sign-ins.spec.ts` (three browsers)
- Note 2026-11-23 (D893): the section is on each wallet's page (its heading an `h2` under "Wallet details"), and its
  intro reads "The sign-ins that open this wallet." (was "…open your wallet in this app."); the sign-in window's
  pointer to it ("…in Passport Home, under “Ways to sign in”.") is unchanged and still true.
- Decision:
  1. **Where and when**: each app's page in Passport Home has a section "Ways to sign in", collapsed behind **Show ways
     to sign in**. Only that press reads the chain: `get_identity` and `get_account` of the signed-in Home identity in
     that app's scope, side by side, on the env's `rpc` (its `rpcFallback` if it fails), the whole read capped at 20 s.
     The answer is kept in the page's memory for this Home sign-in, per app (back on the app later: shown, nothing read;
     **Show again** reads again); a sign-out or another account drops it. Nothing new is stored in the browser, nothing
     goes into the address, and no API endpoint is called. A failed or slow read: an amber box "Passport Home couldn't
     check the ways to sign in. Nothing was changed. Try again in a moment.", the code `sign_ins_unreadable`, **Try
     again**. Once the Home sign-in has ended, nothing is read ("Sign in to Passport Home again…").
  2. **What it shows**, from the chain alone: the wallet's own sign-in (the account root, or the identity itself when it
     is in no account and has a wallet) and every added one, active or waiting. The chain holds identity keys (hashes)
     for added sign-ins and the root as `(provider, sub)`, whose `sub` is Google's number or the issuer's pseudonymous
     `e1.` id: never an address. So the signed-in one is named in full (an email account by the address Home holds in
     memory, masked once the sign-in ends, D689; Google as "Your Google account", D678) with the badge "You're signed in
     with this now", and every other only by its kind ("Another email address", "A Google account", "Another way to
     sign in") with its date. No lookup reveals anyone's address. Facts per line: the root "The wallet was made with this
     sign-in, so it can't be removed."; an active one "Opens this wallet since {date}."; a waiting one (amber badge
     "Waiting") "Starts opening this wallet on {date}. Until then, it can't be used to sign in to this app.". How it was
     added, from `Member.auto` only (the chain records nothing else, D865 item 2): an automatic Google member "Added
     automatically at a sign-in. This usually happens when it uses the same Gmail or Google Workspace address as this
     wallet's email."; an automatic email member (case B is always a code and "Link and continue") "Added at a sign-in,
     after a code was sent to this email address."; `auto` false "Added by hand in the app, after both sign-ins were
     checked.". With more than one: "Each of these opens the same wallet. Whoever holds any of them can use the money in
     it." Always: "Passport Home can show these, but can't cancel or remove them yet." and, with others, "Journear
     doesn't show the addresses of your other sign-ins, only what kind they are." No wallet in the app: "You don't have a
     wallet in this app yet." The two views must describe one account with this identity in it (keys recomputed, root
     and member state agreeing), else the read counts as failed.
  3. **Read-only: no Cancel or Remove in Home**. The contract needs a fresh token of the acting sign-in whose nonce is
     that change's `link_change` nonce, relayed by `POST /v1/link/cancel` or `/unlink`. Those relays are app-gated (a
     publishable key and, from the auth origin, `x-hana-parent-origin` among that app's origins); Home has no app key
     and no partner page, and claiming one would misstate who asks and bill the app. The email issuer's Home route
     (D616) mints only `identity` and `derive` codes, and its normal route needs a publishable key. Home's identity
     token (its nonce commits to the Home key) and a stolen Home session can do nothing here. So doing it in Home needs
     an API change (a Home-gated relay route that checks the same `link_change` proof) and an issuer change (a Home
     `link_change` kind); the Tech Lead's brief said to stop and report that part. Nothing was weakened: no new path.
  4. **Where each change can be made today** (`pointerFor`), only where the contract allows the viewer (`mayCancel`:
     the waiting one itself, or any active sign-in; `mayRemove`: the root, or the member itself; never the root, so a
     wallet always keeps a way in): a waiting email, viewed by itself, "Didn't set this up? Sign in to this app with
     this email and choose Cancel this link. If you're not sure, cancel it." (D864); a waiting one viewed by an active
     sign-in, "Didn't add it? Sign in to this app the way you signed in here, and choose Cancel this link. If you're not
     sure, cancel it." (D259's banner); a waiting Google account viewed by itself (no window offers it), "This can be
     cancelled only from the wallet's other sign-ins, in this app. If you didn't set this up, don't add money to that
     wallet."; an added sign-in viewed by itself, "To remove it, sign in to this app with it and choose Remove this
     email (Remove this Google account) when asked. It then no longer opens this wallet, and signing in with it opens a
     new, empty wallet of its own." with "If you added money to this wallet, move it out first. It stays in this
     wallet." and "If you're not asked, Passport Home can't remove it for you yet." (D865; an automatic Gmail link, or
     "Don't ask again on this device", isn't asked); an added sign-in viewed by the root within the banner's 7 days,
     "Didn't add it? Sign in to this app the way you signed in here, before {date}, and choose Remove. If you're not
     sure, remove it."; after them, amber, "Passport Home can't remove it, and the sign-in window offers that only in
     the first 7 days. If you don't recognise it, move your money out of this wallet and tell the app's support."; an
     added sign-in viewed by another added one, "Only the sign-in this wallet was made with, or this sign-in itself, can
     remove it.". Risks (a waiting link, a sign-in nothing can remove now) are in amber boxes; the rest is plain text.
     `BANNER_REMOVE_MS` equals the vault's `RECENT_LINK_MS` (a test).
- Why: the Tech Lead asked for one place to see who can open a wallet. D619/D553 (Home keeps nothing, takes no owner
  proof) are kept: the list is public chain data read on a press and held in memory only. Acting needs proofs Home
  can't get without new server routes; pointing to the flows that already require them keeps the security bar.
- For the Tech Lead: (a) whether to build Home's Cancel and Remove: a Home-gated `POST /v1/home/link/{cancel,unlink}`
  that verifies the same fresh `link_change` token (Google re-sign-in with `max_age=0`, as Home's derive does; for
  email, an issuer Home route kind `link_change` over the commitment the page computes), prechecks as `links.ts` does,
  revokes the account's shares (D233) and bills the scope's org as `home_login` does (D586); without a device ticket
  (D619) a code drain on the mailbox would block it. (b) The gap this list makes visible: after the banner's 7 days
  the wallet's own sign-in can remove an added one nowhere (the contract allows it). (c) The words in item 4.
- **Note, decided by the Tech Lead 2026-11-23** (the Tech Lead's answers of 2026-11-23 to the coordinator's five numbered questions: "1 yes, 2 leave, 3 yes, 4 yes, 5 leave"; recorded on branch `feat/demo-plain-wording-2`): (a) **yes**: Cancel and Remove inside Passport Home will be
  built, **after** the Home restructure, in its Security tab, as its own security-reviewed change. Decided, not built.
- Rejected: Home calling the app-gated relays with an app's publishable key and a partner origin it doesn't have;
  reading the issuer's directory to name other sign-ins (would reveal someone else's address); reading on every Home
  load (cost, and Home reads no chain until asked); checking the views on both providers (one provider's word is
  trusted for what is shown, as the sign-in window's banners trust the vault's; nothing acts on it).
- Address impact: none (no path, key or derivation touched; no contract, API or issuer change).
- Amended after PR 98's independent review (2026-11-19, amended while building, to confirm; the review found the
  permission matrix right, the privacy clean and read-only confirmed). These replace item 1's read, item 2's and item
  4's words, and the "Rejected" line on two providers, where they differ:
  1. **Both providers must agree**: the four views are read on each provider alone (`near.independent()`, D263), side
     by side, 20 s in all; a list is shown only when both answer and give the same list (rows, roles, dates, how
     added). One down or no second provider: `sign_ins_unreadable`; a difference or a malformed answer:
     `sign_ins_disputed`; either way "Passport Home couldn't confirm the ways to sign in, so it shows none. Nothing was
     changed. Try again in a moment." and no list. A single lying or stale provider could otherwise hide an added
     sign-in. A date past the year 9999 (a u64 the page can't write) is a malformed answer; a failed read is never kept.
  2. **Lines that can lead nowhere say so**: an added sign-in's own removal reads "To remove it, sign in to this app
     with it and choose Remove this email [Remove this Google account] when asked. After that, it no longer opens this
     wallet, and signing in with it opens a new, empty wallet.", the money line, and "Not asked? Try signing in in a
     private window. If this was added automatically because both use the same address, you won't be asked." (an
     automatic same-address Google link is never asked, D865's `silent`; nor is a device that chose "Don't ask again on
     this device"). Where any line sends the user to sign in, the section says once: "If you're already signed in to
     this app, sign out of it first."
  3. **No advice that doesn't exist**: after the banner's 7 days, "Nothing can remove it now. If you don't recognise it,
     move your money to a different wallet that only you can open. Moving this wallet to another wallet app won't help."
     (app support and Journear staff can't remove a sign-in: the contract needs the acting person's token; moving the
     wallet out exports the same key, which the other sign-in still opens). The 7-day limit itself is unchanged here
     (whether to drop it is with the Tech Lead); a test still holds `BANNER_REMOVE_MS` to `RECENT_LINK_MS`.
  4. **Words**: "Each of these opens the same wallet, or will once it stops waiting. Anyone who can sign in with one of
     them can use the money in it."; an automatic Google member "Added automatically at a sign-in, because this Google
     account uses the same email address as this wallet." (case A always matches on the address; no hedge); a waiting
     Google account viewed by itself "Only the email this wallet was made with can cancel this. If you didn't set this
     up, don't add money to that wallet."
  5. **Tests**: the permission table is now copied from `links.rs`'s own lines, with a source check that fails if those
     lines change; the silent and "don't ask again" cases; agree, disagree, one down; the date overflow. The e2e guard
     checks every page of the sign-in origin, with two browser lines allowed by exact pattern (the D347 signal refused
     when its opener isn't a vault frame, Firefox's aborted font download).
- **Amended 2026-11-19 (D875):** item 4's and amendment 3's "after the banner's 7 days" line is replaced: the root is
  told where Remove still is ("Didn't add it? Sign in to this app the way you signed in here, and choose Remove. If
  you're not sure, remove it.", softer for an automatic Google link, and "Once you press Done in the sign-in window,
  that browser stops offering Remove. Not offered? Try signing in in a private window."), plain, not amber. The
  first-7-days row loses "before {date}". `BANNER_REMOVE_MS` is gone; Home reads core's `RECENT_LINK_MS`.
- **2026-11-23, the batch confirmation** ("confirm the batch"): **confirmed by the Tech Lead**: the section, its Show
  and Show again, and the lines and words the hand test showed for the wallet's own sign-in and an added one. **Still
  open**: the two "couldn't check / couldn't confirm" messages and the both-providers rule behind them (amendment 1);
  the lines only some viewers get (a waiting Google account viewing itself, an added sign-in viewing another, "Not
  asked? Try signing in in a private window."), which is the rest of (c) of "For the Tech Lead". (a) is decided (the
  note above); (b) was answered by D875.


Superseded by: `packages/web/src/vault/login.ts` `Afterword`, `packages/web/src/auth/email-page.ts` `showDone`, `home-sign-ins.ts` `pointerFor`, `apps/email-issuer/src/mail.ts`: At any age: past the 7 days the sign-in window shows the root one quiet line with Remove until Done is pressed on it in that browser, then closes by itself; Home and the mail point there (D875) (was: D259: Remove offered to the wallet's own sign-in only for 7 days after an added sign-in started (`RECENT_LINK_MS`); D874: after them Home says "Nothing can remove it now"; the active link notice mail says "Within 7 days")
