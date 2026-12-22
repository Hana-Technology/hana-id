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
     account and no waiting link. Our own clock can only say "not yet".
  4. **No certain answer, no new wallet**: NEAR unreadable, the providers disagree, more than 8 other sign-ins, or more
     than 1.8 s.
  5. **"Every wallet of this scope has a mark"** lives in the API's database and comes with each check. The email
     service never guesses it; without it, every sign-in known at the address is read on NEAR.
  6. **While the check is not on, nothing changes.** An email login goes by `email_hints` with its old query: its own
     scope, the latest four, 180 days for an address Google doesn't host. Off and report behave alike.
     `email_hints` is therefore written until **every** environment has the check on. Only with the check on does an
     email login go by `google_addresses`, with no time limit and in every scope. Only then does `google-match` take an app
     without email login (else 403 as ever), and does `google-record` store the address before it answers (else after).
     Reporting needs neither: `google-record` and `google-seen` give it the addresses.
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
  - In report, the reasons come in one order, from the marks alone: has a wallet, in use, no address, a Google wallet with
    no known address. So report may count a little too many.
  - A Google sign-in that doesn't share its address is refused as today (400) unless the check is on; then it is told so.
  - With the check on, an app without email login can be told of a match. No token, code or mail comes before its person says "Link and
    continue".
  - A sign-up's backup address that has a Google wallet gets no token, only while the check is on.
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
