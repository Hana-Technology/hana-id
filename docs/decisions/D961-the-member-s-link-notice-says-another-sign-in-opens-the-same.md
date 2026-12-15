### D961. The member's link notice says another sign-in opens the same wallet and may not be the user's, asks "That was me" or "I didn't do this", and remembers "That was me" for that one link in that browser; no time limit on the notice
- Date 2026-12-03 · Status: **decided** (the direction agreed with the Tech Lead 2026-12-03; the words, as amended
  after PR 192's security review, approved by the Tech Lead 2026-12-03 from the screenshots; open points (a)-(c)
  settled the same day, below; (d) stays open) · Built: `packages/web/src/auth/email-page.ts` (`memberWords`, `showMemberLink`, `showMemberConfirm`,
  `showMemberRemoved`, D864's "can't be cancelled any more" screen), `packages/web/src/auth/home-sign-ins.ts` (the
  `remove_own` line and `removeOwnNotAsked`); tests `packages/web/test/auth/email-follow.test.ts`,
  `packages/web/test/auth/home-sign-ins.test.ts`, `packages/web/test/vault/linking.test.ts`,
  `apps/e2e/tests/linking.spec.ts` (a real removal and a new link ask again in the same browser),
  `apps/e2e/tests/home-sign-ins.spec.ts`, `apps/e2e/tests/hand-browser.spec.ts`; screenshots
  `apps/e2e/tests/link-notice-shots.spec.ts` (with `HANA_SHOTS_DIR`) · Amends D865 (its words, and its amendment 1's
  three choices), with a row of "Superseded or amended"
- Context: the Tech Lead met D865's notice a month after a link he had made, at an unrelated sign-in, and couldn't
  tell whether it was a bug. "This Google account now also opens another wallet" said "now" of a month-old link and
  read as if a second wallet had appeared, when two sign-ins share one wallet; the big button, "Not now", stored
  nothing, so the notice came back at every sign-in; "Remove this Google account" sounded like deleting the Google
  account and didn't say what happens.
- What the notice is for (unchanged): it protects the person who holds the **member** sign-in (the email or Google
  account that joined a wallet made with the other sign-in). Someone who reads a mailbox once, or holds an address a
  Google account uses, can link it to a wallet they control; the mailbox's owner then signs in, maybe weeks later
  and maybe for the first time, and lands in that wallet: anything they put in it can be taken by the other person.
  The notice is the one place, before that wallet opens, where the member is told and can leave. That person is
  usually new to the app, and may read "a Google account" as their own: the words say it may not be. The wallet's
  own sign-in is protected by its banners (D259, D875), not by this notice.
- Decision (email member's words; a Google member's swap "email address" and "Google account"):
  1. **The notice.** Title "This email address and a Google account open the same wallet". Box (amber; blue when
     the link may have been automatic): "Since {date}, a Google account opens the same wallet as this email address.
     It may not be yours: we can't show which one. Anyone who can sign in with it can use the money in this wallet."
     ({date} is when the link started working on chain, `effective_at_ms`: for a link that waited 24 hours, when the
     wait ended.) Then "If you linked this email address to a Google account yourself, choose That was me. If you
     didn't, or you're not sure, choose I didn't do this. Nothing is removed until you confirm." The other sign-in is
     named by its kind only: the notice carries no address or account name, and nothing new is fetched to show one.
  2. **Two answers, of equal weight** (both outlined; no red on this screen): **That was me** goes on with the
     sign-in and stores `hana.ml.<linkId>` as D865's "Don't ask again on this device" did; under them, muted: "If you
     choose That was me, this browser won't ask about this link again." **I didn't do this** goes to the
     confirmation. "Not now" and the small "Don't ask again on this device" are gone.
  3. **The confirmation.** Title "Remove this email address from this wallet?"; red box "This email address will stop
     opening this wallet. Next time you sign in with it, you'll get a new, empty wallet. This wallet and its money
     stay with whoever can sign in with that Google account. Your email account itself is not affected."; then
     "Added money to this wallet? Whoever can sign in with that Google account can take it. Choose Sign in to move
     money out, send it somewhere only you control, then sign in again to remove it. Don't add more."; buttons **Yes,
     remove it** (red), **Sign in to move money out** (D865's "Not now", moved here: goes on with the sign-in and
     stores nothing), **Go back**; under them, muted, the check ("We'll send one more code to this email address to
     check it's you." / "Google will ask you to sign in again to check it's you."). All three buttons show without
     scrolling in the 480 × 640 sign-in window (checked in Chromium). From D864's "can't be cancelled any more"
     screen the sign-in has already ended, so that confirmation has no "Sign in to move money out" and no money line.
     The removal itself is unchanged: `{choice: 'remove'}`, the same `link_change` "unlink" proof, the same checks,
     the same `POST /v1/link/unlink`.
  4. **No time limit (departs from the agreed direction).** The direction proposed to stop showing the notice 30
     days after the link. Not built: a fixed end lets whoever made the link wait it out. The member may sign in for
     the first time months later (a member never had a wallet of its own, so its first sign-in is often its first
     visit), and would then land in the shared wallet without a word. It would also take away the member's only way
     to remove itself after the 30 days: Passport Home can't remove, and points the member to this notice (the
     wallet's own sign-in can remove it, but where this notice matters, that is the person who made the link). The
     repeat the Tech Lead met came from "Not now" being the main button; with "That was me" the main answer, the
     notice shows once per link per browser.
  5. **Kept per link**: `linkId` was already the vault's sha256 of the wallet's first sign-in's key, the member's key
     and the time the link started working on chain (`effective_at_ms`, D865 item 3), so a later link of the same pair
     (after a removal, an explicit link) or a link into another wallet has another id and asks again, in a browser
     that answered "That was me" before. The browser's clock plays no part. Nothing new is stored. Only script on the
     auth origin, or someone using the member's own browser, can set it: on a shared browser, whoever made the link
     could press "That was me" there themselves (another browser, a private window or a new link still asks).
  6. **A link that may have been automatic** (`how: 'automatic'`: a Google member of an email wallet when the vault
     can't rule out case A's silent same-address link): blue box with the same words; "This usually happens when that
     email address is your own Gmail or Google Workspace address, and only you can read its mail. If so, there's
     nothing to do. If not, or you're not sure, choose I don't recognise it. Nothing is removed until you confirm.";
     buttons **Only I read that email** and **I don't recognise it** (the page can't show the address, so the label
     states the one thing that makes the link safe, which the user can judge; alternative: "That's my own Gmail").
  7. **The same words around it**: the removal's outcomes and D864's "can't be cancelled any more" screen say "email
     address" and "whoever can sign in with", not "email" and "whoever holds"; "this wallet" before the choice, "that
     wallet" once removed.
  8. **Passport Home** tells a member who didn't link it: "Didn't link it yourself? Sign in to this app with it,
     choose "I didn't do this" (an automatic Google link: or "I don't recognise it"), then "Yes, remove it"." Nobody
     who made the link is told to say they didn't; such a person who wants it removed still has only "I didn't do
     this" to press (open point (d)). Its "Not asked?" line says the question may have been answered "That was me" in
     that browser before.
- Rejected: a 30-day end (item 4); an end counted from the first time a browser showed the notice (the risk is
  per person, not per browser, and it would still silence a new browser); naming the other sign-in's address (the
  page doesn't have it, and fetching it would be a new flow of another person's address); "That's my email address"
  for the automatic case (it can't be checked without the address, and is just as true when someone else also reads
  that mailbox).
- Settled 2026-12-03: (a) **no end on the notice** (item 4): put to the Tech Lead as "decided unless you object",
  with no objection. The reason is item 4's: a fixed end lets whoever made a link wait it out until the member's
  first sign-in, which may come months later, and leaves a member past the end no way to remove itself; the repeat
  the Tech Lead met came from "Not now", now gone. A later wish for an end needs a second person (whoever reviews
  security) to confirm that trade-off first, and the end judged in the vault on the chain's `effective_at_ms` and the
  API's clock, never the browser's. (b) **No notice in Passport Home or key export for now**: Home lists the sign-ins
  and points to this notice (item 8); export shows none. (c) **The automatic case's labels as built**: "Only I read
  that email" / "I don't recognise it" (item 6).
- Open for the Tech Lead: (d) whether "I didn't do this" should read "Remove this link" or similar, so a person who
  made a link and later wants it gone isn't asked to say they didn't make it.
- The notice's skip when a read of the member's identity failed (reported in PR 192's security review): fixed in
  D962.
- 2026-12-08: **deployed to sandbox-dev** with D962 (PR 192, in `develop` @ `11f0c820`; `operations.md` "What
  sandbox-dev runs"). Point (d) is still open (`roadmap.md`, open decision 9).
- 2026-12-15: point (d) **settled by the Tech Lead**: the answer reads "Remove this link", and the lines around it
  serve both someone who didn't make the link and someone who did and wants it gone (D1071).
- Address impact: **none.** No contract, key, path or derivation change.


Amends: D865
