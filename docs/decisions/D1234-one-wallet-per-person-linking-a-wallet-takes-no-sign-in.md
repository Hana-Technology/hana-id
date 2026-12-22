### D1234. One wallet per person, linking: a wallet takes no sign-in unchecked, and a waiting link opens nothing
- Date 2026-12-22 · Status: **built on `feat/one-wallet-1e-server` (API and email service), not deployed; the pages come separately** · Branch: `feat/one-wallet-1e-server`
- **Decision.** How adding a sign-in to a wallet (`POST /v1/link`) follows D1227 ("no new wallet until we have looked").
  1. **The same check as a new wallet.** An add asks the email service last, beside its own limits: the added sign-in is
     the mark, the account's root the wallet it joins. The switch means what it means at `/v1/login`. A refusal frees the
     two tokens again, so the page can send the same request after a question or a second try.
  2. **An account without a wallet takes no sign-in** while the check is on: `409 wallet_not_open`. NEAR decides, at the
     final block and on both providers, never a mark; no certain answer is `502 near_unavailable`. While the check is not
     on, such an add goes through as before, and the account's own sign-in is marked or listed beside the added one.
  3. **A link that waits is reported to nobody.** Its mark says "used, end unknown" until the hourly job finds the link
     started. If it is cancelled, the address's other sign-in opens a wallet once the token of that link has ended.
  4. **Adding Google needs its address** (`google_address_needed`), and adding an email may ask "Used Google here
     before?"; the "No" is `noGoogleHere: true` in the body, only with an email token as `newJwt`, never relayed.
  5. **A code at an address whose Google sign-in waits to be linked** gets no token while the check is on: `verify`
     answers `409 link_pending`. An email sign-in that waits **itself** still gets its token: it opens nothing (the API and the
     contract refuse it), and the window needs it to offer "Cancel this link".
- **Details settled while building.**
  - The page tells the email service a Google address with `google-seen`. `google-record` can't: it wants an ID token
    made for the session, and the token of a link is made for the link.
  - An app without Google refuses to add a Google sign-in as it refuses it at sign-in: `403 login_method_disabled`,
    before the check.
  - A refused add still costs one of the account's adds (3 a minute, 20 a day), as a refused login costs one of the quota.
  - Cancel and unlink never read the switch: a hostile link can be cancelled whatever state the check is in.
- **Why.** An added sign-in is another door to a wallet: unchecked, its address could already lead to another one. And a
  link to an account without a wallet leaves nothing that says the account's own sign-in was used, so the person's other
  sign-in would look new and open a second wallet.
- **Rejected.** Marking the account's side instead of refusing it while the check is on: that wallet would open later, by a
  sign-in nobody checks then. Reporting "has a wallet" for a waiting link: a cancelled one would keep the person's other
  sign-in out for good. Refusing the code of an email sign-in that waits itself: it takes the cancel offer away.
- **Limits accepted.** A link made straight on the contract isn't checked, as in D1231. Adding an email to a passkey's
  wallet whose own Google sign-in has no known address asks about that very account; "No" goes on.
- Address impact: **none**.

Amends: D1230, D1231
