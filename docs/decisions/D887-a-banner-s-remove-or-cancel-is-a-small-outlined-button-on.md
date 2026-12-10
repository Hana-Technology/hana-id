### D887. A banner's Remove or Cancel is a small outlined button on its own line, after "Don't recognise it?"
- Date 2026-11-23 · Status: **decided by the Tech Lead 2026-11-23**: the button and its question (hand test of flow E:
  "I was testing around 6 in Step 2 but didn't notice the 'Remove'. where was it?"; to the proposal "a small button,
  plus 'Didn't add it?' in front of it": "yes let's do it"), then the question's words, after PR 108's review ('Change
  to "Don't recognise it?"'); the labels, the accessible names, the outline, the same treatment for the other two
  banners and the matching sentences decided while building, **to confirm** · Amends D875 (item 2's line, item 5's
  Home sentences) and D881 (item 9's advice after a removal that can't be checked), with a row of "Superseded or
  amended" · Built: display only, no vault, API, issuer or contract change and nothing new in the vault's notices:
  `packages/web/src/auth/email-page.ts` (`BANNER_ACTION_TEXT`, `showBanners`' `actionLine`, `showChangeResult`'s
  advice), `packages/web/src/auth/css/sign-in.css` (`p.banner-action`, `div.older-links`),
  `packages/web/src/auth/home-sign-ins.ts` (`SIGN_IN_TEXT`, `pointerText`); tests
  `packages/web/test/auth/email-follow.test.ts` ("D887", and the D875 and D881 blocks), `home-sign-ins.test.ts`,
  `apps/e2e/tests/fixtures.ts` (`seenText`, `actionUnderSentence`), `home-sign-ins.spec.ts`, `linking.spec.ts`,
  `google-cancel.spec.ts`, `hand-browser.spec.ts` (case A now goes on to the email's next sign-in); docs
  `architecture.md`, `operations.md` (hand-test flows A, D, E and F), `integration.md`, `apps/e2e/README.md`.
- Context: D875's older line ended its sentence with **Remove** drawn as a link (`button.link`: the link colour,
  underlined, no box), as D259's banners end theirs with **Remove** and **Cancel this link**. Looking for it on
  purpose, the Tech Lead didn't see it.
- Decision:
  1. **The older line**: the sentence as before ("An email address also opens this wallet, since {date}." / "A Google
     account …"), alone in its paragraph. Under it, on its own line: "Don’t recognise it?" and the design system's
     small outlined button **Remove it** (`jp-btn jp-btn-secondary jp-btn-sm`: 32 px high with a mouse, 44 px on a
     touch screen from the tokens). With two older lines each sentence has its own pair under it (8 px between a
     sentence and its pair, 16 px between lines). The muted note and **Done** follow as before; Done stays the one
     primary button (large, filled, last). The line has no box, colour, icon or amber.
  2. **The question** (the Tech Lead's choice after review): "Don’t recognise it?" rather than "Didn’t add it?",
     because it is true in every case the window can't tell apart: the person added the sign-in, it was added
     automatically (a Google account with the wallet's own address, D119, which the notice doesn't mark), or someone
     else added it. "Didn’t add it?" was untrue for the automatic link (the email's next sign-in read "A sign-in method
     was added: Google on {date}. Didn’t add it?" after the person had just signed in with Google), where Passport
     Home already asked "Don’t recognise this Google account?". British "recognise", as everywhere in the product.
  3. **The names** (WCAG 2.5.3, after review): a button's accessible name starts with its visible words, then what it
     changes, in a visually hidden span inside the button (`.sr-only`, given its own rule in `sign-in.css`):
     **Remove it** is "Remove it (the email address)" / "Remove it (the Google account)"; **Cancel this link** is
     "Cancel this link for the email address" / "… for the Google account"; the just-added **Remove** is "Remove the
     email address from this wallet" (the confirmation's own question, D881). So a voice user's "Click Remove it"
     matches, and a screen reader's list of buttons tells two lines apart. Each button is also described by its
     sentence (`aria-describedby`). No `aria-label`. Each hidden part starts with a space and a word or a bracket:
     Chromium puts a space before an absolutely positioned child's text, so a colon came out "Remove it : the …".
  4. **The outline** (after review): the system's secondary button draws its border in `--jp-border-strong`, 1.83:1
     against the window in light and 1.65:1 in dark, under the 3:1 a control's edge usually needs; being seen as a
     button is the point here. These buttons only (not the system's secondary button) take `--jp-fg-faint`, the
     system's stronger control border (what an input and a secondary button show on hover): 3.01:1 in light, 3.99:1
     in dark against the window.
  5. **The other two banners, the same way** (decided while building): the first-7-days banner ("A sign-in method was
     added: {email | Google} on {date}.") and the waiting banner ("An email will be able to open this wallet from
     {date}." / "A Google account will …") keep their sentence, box and icon; the action moves to its own line under
     the sentence, inside the box: "Don’t recognise it?" and **Remove it**, and "Don’t recognise it?" and **Cancel
     this link**. Why: the same link-in-a-sentence, so the same reason to miss it; one pattern for the three; Passport
     Home asks the same question before telling people to press these buttons.
  6. **A way to sign in this sign-in just added** (`fresh`: the "You can now sign in with … too" screen, and a waiting
     link `linkAccount` or "Link and continue" just made): the small button alone on its own line, no question (the
     person just did it): **Remove** (without the question in front, "it" would point nowhere) or **Cancel this
     link**.
  7. **Unchanged**: Remove still opens D881's confirmation first ("Remove the … from this wallet?", **Remove it** /
     **Go back**), so a mis-press costs nothing; Cancel still doesn't ask (D881). What Done writes and when a line
     counts as seen are D875's (only Done). The button ids (`banner-unlink-{i}`, `banner-cancel-{i}`, `banner-done`).
  8. **The words that point to them match**, and Passport Home marks a button's name with quotation marks, as it does
     elsewhere ("choose “Share my name”", "under “Ways to sign in”"):
     - "Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not
       sure, remove it." (was "Didn’t add it? … choose Remove. …"; "If you’re not sure" kept: still the natural next
       step for someone unsure whether they recognise it);
     - the automatic Google link: "Don’t recognise this Google account? Sign in to this app the way you signed in
       here, and choose “Remove it”." (D865's softer words; no push to remove);
     - "Don’t recognise it? Sign in to this app the way you signed in here, and choose “Cancel this link”. If you’re
       not sure, cancel it.";
     - "Once you press “Done” in the sign-in window, that browser stops offering to remove it. Not offered? Try
       signing in in a private window.";
     - the waiting email's own row "Didn’t set this up? Sign in to this app with this email and choose “Cancel this
       link”. …" and an added sign-in's own row "… choose “Remove this email” when asked. …": only the quotation marks;
     - the result after a removal that can't be checked: "Sign in to {app} again. If the {kind} still opens this
       wallet, you’ll see it there with a button to remove it." (was "with Remove").
     A unit test ties Home's sentences to the window's labels and question word for word.
  9. **Left as they are** (a different question, not the banners'): the notice mail's "Not you?" (to the email's
     holder: did you link it); the waiting email's own screen (D864) "Didn’t do this? Cancel the link." and Home's
     "Didn’t set this up?" for the same row (about starting the link, asked of the email that waits); the member's
     own screen (D865) "If you don’t recognise it, …" / "If you didn’t set this up, …"; the removal's result "Didn’t
     add it yourself? Someone else may have used this wallet while it was added." (D881: about the risk after
     removing). The mail's "shows the new sign-in with a button to remove it" and the older line's note already match.
- Why: findable, not louder. An outline gives it the shape people scan for when they look for a button; the question
  says who it's for and points at it. Small and neutral keeps Done the obvious next step and keeps the line from
  reading as a warning (D875's reason for a quiet line: most people did add the sign-in, and a loud line at every
  sign-in trains them to press Done unread).
- Trade-off: a button catches the eye more than a link and adds a line per action (two older lines: about 90 px more;
  the 480 × 640 sign-in window still shows Done without scrolling). The question leans a little toward removing;
  the confirmation step is the guard.
- Rejected: a box, colour, icon or amber around the older line (louder; a warning look for what most people did
  themselves, against D875); Remove in red (danger only behind a confirmation, `ui.ts` `BTN`); a full-size button
  (competes with Done); keeping the link and only adding the question (the link inside text was what got missed);
  "… Remove" after the question (reads as a list; "Remove it" answers it); a name that is only "Remove it" (two
  lines' buttons can't be told apart out of context); an `aria-label` that doesn't start with the visible words
  (a voice user's "Remove it" wouldn't match); "Didn’t add it?" (untrue for an automatic link; replaced by the
  Tech Lead); an "automatic" flag in the notice so the window could ask differently (not display-only: a new notice
  field, which an older window refuses during a deploy, D875 (e)); restyling the system's secondary button for
  every page.
- Address impact: none (display only; no path, key or derivation input changes).
- To confirm: (1) the words **Remove it**, **Cancel this link**, and **Remove** alone on a sign-in just added; (2)
  the names "Remove it (the email address)", "Remove it (the Google account)", "Cancel this link for the email
  address", "Cancel this link for the Google account", "Remove the email address from this wallet"; (3) the same
  treatment, the question included, on the first-7-days and waiting banners; (4) Home's quotation marks around
  button names, and "If you’re not sure, remove it." / "… cancel it." kept after "Don’t recognise it?"; (5) the
  stronger outline (`--jp-fg-faint`) on these buttons only; whether every secondary button should get a 3:1 edge is a
  design-system question for later; (6) the small size (32 px with a mouse, 44 px on touch) and its 12 px label
  (13 px on touch).


Amends: D259, D875, D881
