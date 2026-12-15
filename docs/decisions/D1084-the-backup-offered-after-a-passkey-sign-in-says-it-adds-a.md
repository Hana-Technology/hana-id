### D1084. The backup offered after a passkey sign-in says it adds a backup: Add a backup?, Signed in to, Add Google as backup
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15 (option 1 of the design); built on
  `feat/passkey-two-buttons`, not merged, not deployed** · Branch: `feat/passkey-two-buttons` · Relates to D1027
  (W12, W13, W15, W16), D1038, D1083
- **Decision.** The Tech Lead answered "yes" on 2026-12-15 to the question "Shall I build the two buttons as A and the
  backup screen as option 1?" (option 1: "Words only"). The offer of a backup after a passkey sign-in (the email
  step's follow-up mode at `/login/email`, `email-page.ts` `showBackupOffer`, offered as D1038 says) reads:
  1. Title **"Add a backup?"** (W12 as a question; it was "Add a backup").
  2. The box **"Signed in to {App} at {address}"** (it was "Signing in to"): the sign-in is done at that moment, as the
     window's own "Signed in" says.
  3. The buttons **"Add Google as backup"** and, when the app has email, **"Add email as backup"** (they were
     "Continue with Google" and "Continue with email").
  4. Unchanged: the warning "If you lose this passkey, you lose this wallet. Nobody can get it back." (W13; W14 for a
     passkey only on this device), **"Not now"** (W15), **"Don't ask again"** (W16, from the second showing), the
     layout, when it is offered, and everything after a choice (the screens that follow keep W12 "Add a backup" and
     "Signing in to").
  5. Only this screen. The sister screens (the backup offered at sign-up, "Continue with email", and the app's own
     "add a sign-in" window for a passkey wallet, "Continue with Google" or "Continue with email") keep their words
     until the Tech Lead decides on them.
- **Why.** The old screen read as one more sign-in: its box said "Signing in to" and its button "Continue with
  Google". The question mark, "Signed in to" and a button that says what it adds tell the person they are signed in
  and are being offered a second way in. The warning stays word for word: it is true until a backup works.
- **Rejected.** Option 2, "Signed in" as the title, the box "Your wallet in {App} at {address}" and a bold "Add Google
  as a second way in?" (clearest, but one more line to read). Option 3, no offer on the first passkey sign-in in a
  browser (fastest first sign-in, but until the next one nobody is told that a lost passkey is a lost wallet).
- Address impact: **none**. No path, key or derivation input changes; wording only.

Amends: D1027, D1038
