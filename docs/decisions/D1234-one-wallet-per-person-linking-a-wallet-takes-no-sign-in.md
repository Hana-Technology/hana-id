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
  6. **Both methods of one address may be added to one wallet on the same day.** A sign-in that waits for the very account
     this attempt joins or opens doesn't stand in the way: whichever link is cancelled, the other's mark, link or wallet
     stops a second one. An email or Google account without a wallet opens it while its added sign-in still waits. Only when no
     login of the waiting sign-in can be under way: one mark, 5 seconds older than a final block that still shows it waiting, is the
     link's own; with more, every token must have ended. This changes D1230, where any waiting sign-in refused.
  7. **NEAR unread and a mark "has a wallet"**: its owner gets in without the check only if no mark stands against the
     sign-in, and the login leaves a mark. The old mark stays when a sign-in is removed from a wallet. This changes D1230.
  8. **A sign-in removed from a wallet a moment ago** (built on `fix/one-wallet-just-removed`). For 1 to 2 seconds the final
     block still shows it in there, while it can already open a wallet of its own. So "active member" alone proves nothing:
     - *The other sign-in* is an active member: it stands aside only if its newest mark is older than the final block. A
       login after its removal would have left a newer one. Otherwise `other_sign_in_in_use`, for some seconds. This
       holds for the account being joined, and for one this sign-in was removed from.
     - *The sign-in itself* is an active member. The API asks about a member only when it couldn't read NEAR, or when its
       newer block shows no membership. If it did read NEAR, the two differ: `unavailable`, right again in two seconds. If it
       didn't, the usual judgement runs and the login leaves a mark; whatever stands against it is then `unavailable`,
       never "use the other sign-in", since its owner most likely has this wallet. Nor is an email owner asked "Used Google
       here before?" because some Google wallet has no known address. That holds for one reading of NEAR: read again, and
       no longer a member, the person is asked.
     - A wallet of a sign-in's own is for good, so that one still passes at once, without a mark.
  9. **The clocks.** A mark has the email service's time, a block its producer's. A block counts as later than a mark only
     from 5 seconds on. The service's clock may so be up to 5 seconds behind; Cloudflare's are within milliseconds. A
     clock that is ahead only makes people wait longer, by as much as it is ahead.
- **Details settled while building.**
  - The question names the email being added, "Used Google here with the email you're adding?", and of a wallet that has a
    Google sign-in "Used another Google account here with the email you're adding?". Asked "Used Google here before?",
    their owners could give a true "Yes" about Google with another email, and then never add this one.
  - The page tells the email service a Google address with `google-seen`. `google-record` can't: it wants an ID token
    made for the session, and the token of a link is made for the link.
  - An app without Google refuses to add a Google sign-in as it refuses it at sign-in: `403 login_method_disabled`,
    before the check.
  - A refused add costs one of the account's own adds (3 a minute, 20 a day) and gives back the app's and everybody's place.
  - A wallet opened 1 to 2 seconds ago can get `wallet_not_open`: the page sends the same request once more after about 2 s.
  - Counts: `link` instead of `new`, and a link that waits its day is not `unknown` (`link_waits`).
  - Cancel and unlink never read the switch: a hostile link can be cancelled whatever state the check is in.
- **Why.** An added sign-in is another door to a wallet: unchecked, its address could already lead to another one. And a
  link to an account without a wallet leaves nothing that says the account's own sign-in was used, so the person's other
  sign-in would look new and open a second wallet.
- **Rejected.** Marking the account's side instead of refusing it while the check is on: that wallet would open later, by a
  sign-in nobody checks then. Reporting "has a wallet" for a waiting link: a cancelled one would keep the person's other
  sign-in out for good. Refusing the code of an email sign-in that waits itself: it takes the cancel offer away.
- **Limits accepted.** A link made straight on the contract isn't checked, as in D1231. Adding an email to a passkey's
  wallet whose own Google sign-in has no known address asks about that very account; "No" goes on.
  Somebody with both sign-ins in one wallet waits ("try again") while neither the API nor the email service can read NEAR. A
  second sign-in added within seconds of the first, before its link is in a final block and some seconds past its mark (about 7 in all), is told `other_sign_in_in_use`.
  An ordinary member is never asked about while the API reads NEAR, so none of point 8 reaches them. **While the API can't
  read NEAR**, an owner whose sign-in has a mark "has a wallet", with no mark of the address's other sign-in, gets in without
  any reading. Any other owner needs the email service's own reading of NEAR, and at most 8 Google accounts at the address
  (only those used in the scope count where every wallet has a mark). One whose sign-in opened the wallet then gets in,
  whatever else is at the address. A member waits ("try again") if:
  - the address's other sign-in has another wallet, or waits to join one;
  - that other sign-in is in the same wallet and signed in unread, or was added, within about the last 7 seconds;
  - it is in no wallet and its last login's end isn't known: until that login's token has ended (Google an hour, email 10 minutes);
  - in a scope where a wallet may have no mark: it has an account record with neither a wallet nor a mark.

  Any such owner waits while the email service can't read NEAR either, or its two providers differ. A Google owner is also
  told `google_address_needed` if Google's answer about the address doesn't arrive in time. An email
  owner is still asked "Used Google here before?" if a Google wallet has no known address, no mark says that their own
  sign-in has a wallet, and nothing else is known at their address: NEAR isn't read then. "No" goes on.

  **A login already on its way when its sign-in is removed.** Google is in wallet P and signs in. A member isn't checked, so
  that login leaves no mark. Google is removed from P before the login lands, so the login opens a wallet of Google's own.
  Email, with no wallet yet, signs in or is added to P before that wallet is in a final block: nothing shows it, and the
  person has two. The same with the two methods swapped. It takes a removal and two sign-ins (or a sign-in and an add) within
  about a second; if the first login is held up on its way, the time is longer, at most until its token ends. It was so before
  point 8: 2 of 4,000 simulated people in a run built to provoke it (one of them with a login held up for two minutes), 1 of
  6,000 in another. An owner's login that is unread and unasked (point 8) has the same second or two, beside a Google wallet
  with no known address.
- Address impact: **none**.

Amends: D1230, D1231
