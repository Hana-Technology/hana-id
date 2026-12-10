### D875. The wallet's own sign-in can remove an added sign-in at any age, from the sign-in window
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19** ("Drop the sign-in window's 7-day limit on Remove for
  the wallet's own sign-in"); the design below and the details under "To confirm" **decided while building, to
  confirm**; the removal at any age as hand-tested **confirmed by the Tech Lead 2026-11-23** (hand-tested on the local
  stack 2026-11-19 and 2026-11-23 with D881's screens: "Step 1 looks good.", "I carried on and it looks ok to me";
  "confirm the batch"), the split at the end of "To confirm" · Built: `packages/core/src/relay.ts` (`RECENT_LINK_MS`, `isRecentLink`, now the one value the vault, the
  sign-in window and Passport Home read), `packages/web/src/vault/login.ts` (`Afterword.banners`),
  `packages/web/src/auth/email-page.ts` (`showDone`, `showBanners`, `keepAnswer`, `olderLinkText`, `OLDER_LINK_NOTE`),
  `packages/web/src/auth/css/sign-in.css`, `packages/web/src/auth/home-sign-ins.ts` (`pointerFor`'s
  `remove_at_sign_in_once`; `BANNER_REMOVE_MS` removed), `apps/email-issuer/src/mail.ts` (`linkNoticeMail`); tests
  `packages/web/test/vault/linking.test.ts`, `packages/web/test/auth/email-follow.test.ts`,
  `packages/web/test/auth/home-sign-ins.test.ts`, `apps/email-issuer/test/mail-html.test.ts`,
  `apps/e2e/tests/home-sign-ins.spec.ts` (and the stack's `POST /__e2e/links/age`) · Amends D259 and D874 (item 4 and
  its amendment 3), with a row of "Superseded or amended"
- Context: D259 offered the wallet's own sign-in (the account's root) **Remove** for an added, active sign-in only in
  the 7 days after it started opening the wallet. After that nothing anywhere could remove it, though the contract
  (`unlink_identity`, links.rs) lets the root unlink at any time. D874's Home list had to say "Nothing can remove it
  now… move your money to a different wallet".
- What the code does today, which shaped the design: a sign-in's result reaches the app before the window's last word
  (`PendingLogin` calls `afterword` without awaiting it, then returns, `login.ts`); the vault's `Afterword` then waits
  in the background for the window's answer, at most `AFTERWORD_MS` (5 minutes, 25 s relay reads), only when it
  offered an action. The window is what stays open: with no banners it closes at once; with any banner it shows them
  until **Done** (`email-page.ts` `showDone`/`showBanners`). So a banner at every sign-in would never delay the app,
  but would hold the window open, one extra press, at every sign-in of every wallet with two ways in, forever.
- Decision:
  1. **The vault** sends the root, after every other banner, each active member past its first 7 days (judged on its
     server-corrected clock, as before), with **Remove**: the same `link_change` "unlink" nonce (fresh salt, the
     account's epoch), the same fresh-sign-in proof of the root's own method (Google with `login_hint`, or an email
     code over the commitment), the same `match` and the same `POST /v1/link/unlink`. Nobody else is sent an older
     member: a non-root identity gains nothing (it couldn't remove it; the contract and `mayRemove` are unchanged).
     Within the 7 days nothing changed.
  2. **The sign-in window** judges "older" from what it already gets, with no new field in the notice (`done`'s
     banner keys are checked exactly, so a new field would break an older window): active, not made by this sign-in,
     and not recent on the API's time from the relay read that brought it (`serverTimeMs`), the vault's clock too. An
     older one is not a banner: one plain line, no box, no colour, no icon, "An email address also opens this wallet,
     since {date}." (or "A Google account …") with **Remove**, and under the lines, muted, "After you press Done, this
     browser won't show this again. Passport Home lists the ways to sign in to your wallet."
  3. **Until Done, in this browser** (amended after PR 100's review): only pressing **Done** on a screen that shows an
     older line uses it up. It then stores the line's key in `localStorage` on the auth origin, `hana.ol.<hex sha256 of
     "hana-id/older-link/v1|{provider}|{effectiveAtMs}">` (as D865's `hana.ml.`): a hash of two public chain facts,
     which hides them from a casual look and nothing more. Drawing the line, pressing Remove (which may still fail or
     be abandoned: a `stop` such as `token_invalid`, a stale epoch, the API down, backing out of Google), the window's
     own close button, or the app closing the window store nothing, so the line is shown again at the next sign-in.
     When every banner left is an older line this browser has dismissed, the window behaves as with no banners (it
     says "Signed in" and closes, or goes on to D411's sharing sheet). Storage that can't be read or written shows the
     line every time (the safe side). With a recent banner on screen anyway, a dismissed older line is shown with it.
  3a. **What Done writes**: on any banner screen where an action was offered (an older line's Remove, or any banner's
     Cancel or Remove), Done, and the window that closes without showing anything, first write `{choice: 'keep'}` as
     the answer, which ends the vault's background wait at once instead of after 5 minutes of relay reads. The window
     waits for that write, at most `KEEP_WRITE_MS` (1.5 s), then closes anyway (the app's sign-in finished before).
     It can't race a Remove or Cancel: pressing either takes the window away to its proof (Google, or the code
     screen), so a Done on that screen means nothing was written to that slot's answer; the relay also takes only one
     write per slot (a second is `409 relay_used`, which the window ignores). The vault treats any answer that isn't
     a proof as "nothing to do". Before D875, Done wrote nothing for any banner.
  4. **The cap of 4 banners**: older members count against it and come last, so it would drop them first; it can't
     bind today, since an account holds at most 3 members (`MAX_MEMBERS`) and one per provider.
  5. **Passport Home**: the root viewing an added sign-in past its 7 days now reads, as plain text (no amber box),
     "Didn't add it? Sign in to this app the way you signed in here, and choose Remove. If you're not sure, remove it."
     (for an automatic same-address Google link, D865's softer words: "Don't recognise this Google account? Sign in to
     this app the way you signed in here, and choose Remove."), then, muted, "Once you press Done in the sign-in
     window, that browser stops offering Remove. Not offered? Try signing in in a private window." It counts as a line
     that sends the user to sign in (the section's "sign out of it first"). The first-7-days row drops its "before
     {date}" deadline (Remove keeps working after it) and reads as the older row's first sentence. Every other row's
     words are unchanged. `BANNER_REMOVE_MS` and its equality test are gone: Home reads core's `RECENT_LINK_MS` (a test
     checks Home holds no copy).
  6. **The notice mail** for an active link drops "Within 7 days, " and is true for a reader acting later: "Sign in to
     {app} the way you first signed in to this wallet. The Journear Passport sign-in window usually shows the new
     sign-in with a button to remove it. If it doesn't, “Ways to sign in” in Passport Home tells you how to remove it."
     (tests: it names no 7 days; Home's section title is the one the mail names).
- Why: the Tech Lead wants the dead end gone with no weaker proof; the contract always allowed it. A full banner at
  every sign-in would hold every sign-in of most two-way wallets (an extra press forever) and train people to press
  Done without reading; the first 7 days keep the loud notice, which is where a link nobody made shows up.
- Rejected: (a) dropping the 7-day filter alone (a full banner at every sign-in, holding the window every time);
  (b) a quiet line at every sign-in until "Don't show again on this device" (D865's member pattern): it still holds
  every sign-in until the user finds the opt-out; (c) a "remove a way to sign in" choice before signing in: the
  chooser is skipped for Google-only apps and `login({method})`, and the vault would need a new field from the
  window; (d) Home arming the next sign-in through the auth origin's storage: works only in the same browser, and
  Home stores nothing (D874); (e) a new `quiet`/`linkId` field on the banner: `isFollowNotice` checks banner keys
  exactly, so an older window would refuse the notice during a deploy; (f) Remove in Passport Home itself: an API and
  an issuer route (D874 item 3, still with the Tech Lead); (g) an auto-closing screen (a timed screen people can't
  read at their pace).
- Security: nothing weakened or added: same nonce, commitment, proof check, relay route and contract check; the
  window's storage only decides whether a line is shown, never what is removed (a planted or cleared key hides the
  line or shows it again in that browser; Home and every other browser still say where it is). A non-root sign-in is
  sent nothing new. No contract, API or issuer change.
- Address impact: none (no path, key or derivation changed).
- To confirm (decided while building; items 1, 3, 4 and 7 as amended after PR 100's review): (1) until Done, per
  browser, keyed by a hash of the line's kind and date: two wallets in one browser whose added sign-ins have the same
  kind and the same start time share a key (links in one NEAR block, or links whose start was set to the same
  changes-unlock time, can share a date), so Done on one dismisses the other there too; (2) no expiry: a browser never
  shows a dismissed line again (a periodic reminder, say every 90 days, was not built); (3) the words of the line, the
  note, Home's sentences and the mail's; (4) `KEEP_WRITE_MS` 1.5 s; (5) Home's softer words apply to an automatic
  Google link in the older row only; its first-7-days row keeps "If you're not sure, remove it." for every link
  (the loud period); (6) Done now writes `{choice: 'keep'}` on every banner screen that offered an action, the
  pending link's Cancel included (the vault stops waiting at once instead of after 5 minutes); (7) the window's own
  close button leaves the line to be shown again, so someone who always closes it that way sees it every time.
  **2026-11-23** ("confirm the batch"): the design as hand-tested (Remove offered to the wallet's own sign-in for an
  added one of any age, as a quiet line until Done) and the words of (3) that the hand test showed (the line, the
  note, Home's sentences, since reworded by D887) **confirmed by the Tech Lead**; still open: (1), (2), (4), (5), (6),
  (7) and the notice mail's words in (3).
- Note 2026-11-19 (D881): the line's Remove now asks first (Go back marks nothing seen) and ends on what became of it;
  a failed or unknown removal leaves the line to be shown at the next sign-in, as before.
- Note 2026-11-23 (D887): the line's Remove is no longer a link at the end of the sentence: under the sentence, on its
  own line, "Don’t recognise it?" and a small outlined **Remove it** (named "Remove it (the {email address | Google
  account})"); the first-7-days and waiting banners' actions the same. Item 5's Home sentences now read "Don’t
  recognise it? … and choose “Remove it”. …" and "Once you press “Done” in the sign-in window, that browser stops
  offering to remove it. …". What Done writes and marks is unchanged.


Amends: D259, D874
Superseded by: D887: Under the sentence, on its own line, "Don’t recognise it?" and a small outlined button, **Remove it** or **Cancel this link** (a just-added sign-in: the button alone, **Remove**), each named by its words and then what it changes; Home asks "Don’t recognise it?" (was "Didn’t add it?") and names buttons in quotation marks ("choose “Remove it”", "press “Done”"), "stops offering to remove it"; the advice "with a button to remove it" (was: D259/D875/D881: the sign-in window's banners end their sentence with a link-style **Remove** or **Cancel this link** (`button.link`); Home says "choose Remove" and "that browser stops offering Remove"; the unknown-removal advice "you’ll see it there with Remove")
