### D623. An email account's address stays in Home's memory for its sign-in; later codes go to it without asking again
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`emailAddress`), `home-export.ts` (`startEmailCode`)
- Decision: after an email sign-in the page keeps the address (memory only, dropped on sign-out or another account); "Sign in again" and the per-app code send to it with one button and no field. "Use a different email" is offered only on the first sign-in.
- Why: the per-app code must come from the same mailbox (the API also requires the same `sub`); asking again would only add a way to get it wrong.
- Note 2026-11-10 (D678): the header now shows this address ("Signed in as …").

