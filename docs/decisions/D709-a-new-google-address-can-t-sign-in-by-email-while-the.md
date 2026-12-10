### D709. A new Google address can't sign in by email while the account already has an email member (open)
- Date 2026-11-11 · Status: **open**, logged at the user's request; nothing decided · Built: nothing · Relates to
  D119, D122, D139, D199
- The case: a user's Google identity G is the account root and an old address E1 is already its email member. The
  user changes the Google account's address to E2 and logs in with Google, so the issuer records a hint `G ↔ E2`. An
  email login with E2 then finds the hint: G has the wallet and E2 has none (case B), but the account already has a
  sign-in method of the email kind (one per provider, `links.rs`), so the join isn't linkable
  (`apps/email-issuer/src/decide.ts` `linkable`). `verify` returns `googleWallet: true` with no `idToken` and no
  `linkTicket` (`apps/email-issuer/src/handlers.ts`, the case B lookup), and the popup shows only "This email belongs
  to a wallet you created by signing in with Google. Continue with Google to open it." (`packages/web/src/auth/email-page.ts`).
- Effect: E2 can't sign in by email in that scope until E1 is unlinked and E2 linked (explicit link, 24 h), and
  nothing tells the user why or how. E1 keeps working while the user still reads that mailbox (a changed Gmail address
  stays as an alternate).
- To decide: the popup's wording for this case (say an older email is already linked, point to unlink and link);
  whether Hana Home or the partner's UI should offer "replace the email sign-in" in one step; whether anything should
  change on the server. Any change to who can join or when needs a security review (it is the email issuer's power
  over Google wallets, D119).
- Address impact: none.

