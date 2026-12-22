### D1231. One wallet per person, the API: a new wallet is checked before it is sent, behind a staff switch
- Date 2026-12-22 · Status: **built on `feat/one-wallet-1c`, not deployed; the switch starts `off`** · Branch: `feat/one-wallet-1c`
- **Decision.** How the API carries out D1227 ("no new wallet until we have looked"), with the email service's part D1230.
  1. **Who is asked about.** At `POST /v1/login`: a Google or email sign-in that NEAR doesn't confirm a wallet for, and every
     login with a link (a passkey sign-up's backup too). A login without a link whose wallet NEAR shows is never asked about and
     never waits, in any state. When NEAR can't be read, somebody who has a wallet is asked about too.
  2. **No certain yes, no new wallet.** No answer in 2 s, no binding, an answer outside the contract, an unreadable switch:
     "try again". The check runs last, beside the app's quota; the login is sent only if both said yes.
  3. **"Nothing was sent" needs proof.** Only then is an attempt's mark taken back: the login never reached the relay, or no
     try on any key let a transaction out. Anything else leaves the mark, and the person's other sign-in waits.
  4. **The switch** is a row in the API's database: `off` (new wallets go on a list), `report` (marked and counted, nobody
     refused), `closing` (no new wallets, about a minute), `on`. Turning it on copies the list to the email service with
     the door closed. The first time, and after a reset, it must have been on report or closing for 70 minutes, and the
     hourly job must have sent every older sign-in of the directory. Each time, the contract's `unrecorded_wallets` must be
     false.
  5. **"Every wallet of this scope is known"** is said by the API: for a scope made while the check is on, or by staff for one
     nobody ever used. The email service then needs no read of NEAR.
  6. **The other doors open no new wallet**, whatever the switch says: `/v1/sessions`, an unused session at `/v1/derive`,
     Passport Home.
  7. **An app with email off takes an email token as a link**, only beside a Google sign-in and only while the check is on:
     that person was just told that their address has a wallet here. It may only join that wallet, never add an email
     sign-in to a Google one.
  8. **An hourly job** gives the email service the wallets from before the check, counts attempts with no known end, and
     raises an alert for a wallet the check never saw, for missing answers, and for a switch left off or closed.
- **What it changes in earlier decisions.** D544: Home refuses also when NEAR can't say whether a wallet exists (links not
  open). D1069: the API's binding to the email service is written wherever there is one, not only with passkeys. The smoke
  app's direct page signs in through `/v1/login`, into wallets that exist.
- **Details settled while building.**
  - A link that waits a day reports no result: one attempt has one mark id for both sign-ins, and the linked one opens no
    wallet yet. The hourly job reports it once it has started.
  - A check that said no still costs one of the app's quota: both are asked at once, so nobody waits for one after the other.
  - The job runs at :31, the only minute with room for its 5 calls.
  - The job keeps its place and raises `unmarked_wallet` in one transaction, and the email service names such a wallet again
    as long as the directory is all that told of it. A lost answer or a database outage delays that alert an hour. It is
    lost only if that person's sign-in goes through the check before then, or a reset comes in between.
  - A reset wins over whatever runs beside it: `one-wallet:on` and the job write only while the switch is the one they
    read or set themselves.
  - "Used Google here before?" can come up in every login with an email token, so its "No" is taken with one in either
    place. It isn't asked when the login joins the wallet that email sign-in already has: no new wallet opens then. NEAR
    has to show that wallet; a mark isn't enough, as it stays when a sign-in is removed from another one's account.
- **Not before the linking piece.** The check isn't switched on anywhere before `/v1/link` is checked too (piece 1e): a
  sign-in added there leaves no mark today.
- **Why.** Only the API knows what it sent, and only just before sending is it certain that nothing else will refuse the
  login. Asked earlier, marks of logins refused for another reason would keep people waiting.
- **Rejected.** Asking the email service whenever anybody signs in: a wait for everybody and an outage for everybody. An
  environment variable as the switch: it needs a deploy, and two servers could hold different values. Turning on without
  closing first: a login sent a moment earlier would be on no list.
- **Limits accepted.** A wallet or a link made straight on the contract, without the API, isn't checked. Two wallets opened while
  the switch is off stay two. Wallets from before contract v3 that never signed in again stay invisible: NEAR has no record
  of them, and neither has the directory. So do Google wallets opened after v3 but before the wallet directory began (on
  sandbox-dev 2026-11-03 to 2026-11-05; it was never filled in backwards) and not used since: NEAR has them, but
  nothing tells the email service which Google account to look for, so it can't even ask "Used Google here before?". A directory row that had no `sub` when the hourly job passed it (a member only the
  chain had named) is not sent when a later sign-in fills it in: that person has a wallet, and NEAR is still read for it
  wherever Google's address is known; only the question "Used Google here before?" can be missed.
- Address impact: **none**.

Amends: D544, D1069
