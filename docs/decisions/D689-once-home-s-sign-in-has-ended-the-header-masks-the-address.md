### D689. Once Home's sign-in has ended, the header masks the address
- Date 2026-11-10 · Status: from the security review (Low 4), **confirmed by the user 2026-11-10** · Built: `dom.ts` (`maskedAddress`), `home-page.ts` (`whoText`, `endSession`) · Amends D678
- Decision: when the sign-in ends (the "Sign in again" state), the header reads "Signed in as a•••@example.com": the first character of the local part (a whole code point, and only if it is a letter, digit, mark, punctuation or symbol), `•••`, then `@` and the domain in full. The page keeps the full address in memory, so "Sign in again" still sends its code there without asking (D623), and signing in again shows it in full. Sign-out, a reload and another account clear it as before. The "ends in about 2 minutes" warning still shows it in full.
- Why: an ended page can sit open and unattended; the full address is then shown to whoever passes for no use, while the domain and first letter are enough for its owner to recognise the account.
- Address impact: none.

