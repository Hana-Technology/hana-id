### D1084. The backup offered after a passkey sign-in says it adds a backup: Add a backup?, Your wallet in, Add Google as backup
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15 (option 1 of the design); confirmed by the Tech Lead
  2026-12-16 with two answers (below); built on `feat/passkey-two-buttons`, not merged, not deployed** · Branch:
  `feat/passkey-two-buttons` · Relates to D1027 (W12, W13, W15, W16), D1038, D1065, D1083
- **Decision.** The Tech Lead answered "yes" on 2026-12-15 to the question "Shall I build the two buttons as A and the
  backup screen as option 1?" (option 1: "Words only"), and on 2026-12-16 (relayed through the decisions session)
  answered the two questions the build left open: Q1 **A** (the box says "Your wallet in {App}") and Q2 **yes** (the
  same words on the other two backup screens). The screens that offer a passkey wallet a backup read:
  1. Title **"Add a backup?"** (W12 as a question; it was "Add a backup").
  2. On the offer after a passkey sign-in (the email step's follow-up mode at `/login/email`, `email-page.ts`
     `showBackupOffer`, offered as D1038 says), the box **"Your wallet in {App} at {address}"** (it was "Signing in
     to"). Not "Signed in to" (the first build's words): the offer can also show at `leave`, before the chain step has
     finished, so "Signed in to" could be untrue (the security review's open medium on PR 432; Q1, 2026-12-16). The
     screen shows where it shows today.
  3. The buttons **"Add Google as backup"** and, when the app has email, **"Add email as backup"** (they were
     "Continue with Google" and "Continue with email").
  4. The same title and buttons (Q2, 2026-12-16) on the backup offered at sign-up, between Create and Continue
     (`passkey-page.ts` `showSignupOffer`: "Add email as backup", also when it comes back after a refusal), and on
     the first screen of `hana.linkAccount()` for a passkey wallet (`login-page.ts`, the task's `backup`: the one
     method the app asked for). Their own boxes are unchanged: the sign-up's has none, the link's keeps "Adding a
     sign-in method in {App}".
  5. Unchanged: the warning "If you lose this passkey, you lose this wallet. Nobody can get it back." (W13; W14 for a
     passkey only on this device), **"Not now"** (W15), **"Cancel"** on the link's screen, **"Don't ask again"** (W16,
     from the second showing), the layout, when each is offered, and everything after a choice (the screens that
     follow keep W12 "Add a backup" and "Signing in to").
- **Why.** The old screens read as one more sign-in: the offer's box said "Signing in to" and every button "Continue
  with Google" or "Continue with email". The question mark and a button that says what it adds tell the person they
  are being offered a second way in. "Your wallet in" is true at every point the offer can show. One set of words on
  all three screens: the same choice reads the same wherever it is offered. The warning stays word for word: it is
  true until a backup works.
- **Rejected.** Option 2, "Signed in" as the title and a bold "Add Google as a second way in?" (clearest, but one more
  line to read). Option 3, no offer on the first passkey sign-in in a browser (fastest first sign-in, but until the
  next one nobody is told that a lost passkey is a lost wallet). "Signed in to {App}" in the box (Q1's other option):
  untrue when the offer shows at `leave`.
- Address impact: **none**. No path, key or derivation input changes; wording only.

Amends: D1027, D1038, D1065
