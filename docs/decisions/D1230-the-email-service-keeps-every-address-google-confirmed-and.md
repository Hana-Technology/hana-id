### D1230. The email service keeps every address Google confirmed and one mark per attempt to open a wallet
- Date 2026-12-22 · Status: **built on `feat/one-wallet-1b`, not deployed; nothing calls the check yet** · Branch: `feat/one-wallet-1b`
- **Decision.** How the email service carries out D1227 ("no new wallet until we have looked"). It answers one question
  for the API, over a private binding, right before a login that would open a new wallet.
  1. **Addresses.** `google_addresses` holds every address Google confirmed for a Google account, as the email sign-in's
     keyed `sub`. A new address adds a row and replaces none, so an old address still leads to the wallet. Whether Google
     hosts the address (`hosted`) is what the **latest sighting** says, either way; an older request that lands late
     changes nothing. Only the one-off fill from `email_hints` differs: hosted if any of the pair's records says so.
  2. **Marks.** `wallet_marks` holds one row per attempt, written before the login is sent. Writing it and looking for
     the other method's marks are one database transaction, so of Google and email at the same moment one always loses.
  3. **A mark goes only on proof.** Its own attempt takes it back if it sent nothing. Any other mark is replaced only when
     the final block of **both** NEAR providers is later than its token's end and, read at that block, shows no wallet, no
     account with members and no waiting link. Our own clock can only say "not yet". An account record without members
     (a link proposed and cancelled before any wallet opened) is as empty as none: only a new token could use it. A
     login with one leaves its own mark. `/v1/link` leaves none for the account's side, so the linking piece must refuse
     `/v1/link` when the account's side has no wallet. **Not built yet**, and needed before the check is on.
  4. **No certain answer, no new wallet**: NEAR unreadable, the providers disagree, more than 8 other sign-ins (a
     login's own link doesn't count), more than 42 calls to NEAR (the Workers free plan fails a request's 51st outside call), or more than 1.8 s.
  5. **"Every wallet of this scope has a mark"** lives in the API's database and comes with each check. The email
     service never guesses it; without it, every sign-in known at the address is read on NEAR.
  6. **While the check is not on (off, report or closing), every sign-in ends as before.** An email login goes by
     `email_hints` with its old query: its own scope, the latest four, 180 days for an address Google doesn't host. So
     `email_hints` is written until **every** environment has the check on. What does differ meanwhile, all of it:
     - `google-match` and `google-record` also store the address in `google_addresses` (`google-record` after its answer);
     - `google-match` answers two more fields, `check` and `address`, and accepts `confirmed`, which then changes nothing;
     - `verify` reads the Google accounts it found side by side, no longer one after the other, and the address once;
     - a match record past its 180 days stays in the table; it counts as little as before;
     - four new routes exist: `google-seen`, and three only the API can call. In report, `wallet-check` writes marks and
       refuses nobody;
     - new log lines: `google_seen`, `address_write_failed`, `wallet_mark_left`.

     Only **on**: an email login goes by `google_addresses`, in every scope and with no time limit; a sign-up's backup is
     stopped by a Google wallet; `google-match` takes an app without email login (else 403) and says when Google doesn't
     share the address (else 400), and may answer without reading NEAR; the code of a link that such an app started is
     accepted; `google-record` stores the address before it answers; and `wallet-check` can refuse.
  7. **The window tells the email service first** (`google-seen`): Google's answer reaches the sign-in window about a
     second before the wallet page signs in. Google alone says whose the token is; every outcome has the same answer.
- **What it changes in earlier decisions.**
  - D122 and D199: with the check on, a match has no time limit. An address Google doesn't host can have changed hands, and
    its new owner is then sent to a Google sign-in that isn't theirs. The Tech Lead accepted that rare case; a "Not
    mine" answer comes in a later part, and needs `hosted`.
  - D255: "refused when the match can't be checked" is enforced here for every app, also one without email login.
  - D269: matching still never reads the user directory. One exception: importing wallets from before the check takes a
    Google account's address from it, only if Google had verified it.
  - D270: `google-record` also stores the address.
- **Details settled while building.**
  - The Google wallet a login is joining never makes that login's email be asked "Used Google here before?".
  - Nor is it asked in a login that joins the wallet the email sign-in itself already has, as NEAR shows it: no new wallet opens.
  - In report, the reasons come in one order, from the marks alone: has a wallet, in use, no address, a Google wallet with
    no known address. So report may count a little too many.
  - A Google sign-in that doesn't share its address is refused as today (400) unless the check is on; then it is told so.
  - With the check on, an app without email login can be told of a match. No token, code or mail comes before its person says "Link and
    continue".
  - A sign-up's backup address that has a Google wallet gets no token, only while the check is on.
  - `verify` reads the latest 10 Google accounts of an address: 44 calls with the first NEAR provider down. The login's own check looks at all of them.
- **Two refusals that never end by themselves.** Staff have no command for either; a wrong "nothing there" would open a
  second wallet.
  - An address at which more than 8 Google accounts were ever seen: no new email wallet there. Addresses are never deleted,
    so the number never goes down. Where every wallet has a mark (point 5), only accounts used in that very scope count.
    A shared mailbox can get there; one person hardly can.
  - Only where a wallet may have no mark: the other sign-in has an account record without members, no wallet and no mark: it was used here before the check.
    Without a mark there is no token's end to wait for. It ends when that sign-in is used again.
- **Accepted: a session opened but never used.** A session opened on NEAR without making its wallet can still make it with
  `derive_key` until the session ends, up to 7 days, though its token has ended and NEAR shows no wallet. The check can't
  see such a session. `/v1/login` does both at once, and the API's side of the check, built separately, refuses the
  two-step way for a new wallet (`/v1/sessions`, and `/v1/derive` with an unused session). A direct call to the contract
  is what is left.
- **Why.** Two sign-ins at the same moment can't be told apart by looking first and writing after; only one transaction
  can. And a login whose result we never learned may still open a wallet until NEAR itself is past its token's end.
- **Cost.** One small row per attempt and one per address and account, kept with no end date, without a readable address.
  `uid-erase` doesn't cover them (as `email_hints`, D1227; `docs/mainnet-readiness.md` 9.8). A login of unknown result makes
  the person's **other** method wait until its token ends: up to an hour for Google, 10 minutes for email.
- **Rejected.** Reading `google_addresses` with a 180-day filter while the check is off: it has no scope and more writers,
  so it would still differ from today. A limit on the private check: a refused check refuses a person's wallet. Marks
  that lapse by our own clock: NEAR's time can be behind it.
- Address impact: **none**.

Amends: D122, D199, D255, D269, D270
