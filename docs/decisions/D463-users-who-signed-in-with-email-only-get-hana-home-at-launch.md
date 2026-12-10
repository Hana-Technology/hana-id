### D463. Users who signed in with email only get Hana Home at launch
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H10) · Amends D40, which named only shared
  Google login
- Decision: Home serves email identities at launch. The issuer gets a Home route whose gate is the scope's email client on
  chain, not an active app, because the normal gate needs an active app with email on (D434) and so refuses a suspended
  app's users.
- Options: (a) email users at launch; (b) Google only, email later.
- Why (a): otherwise those wallets have no exit once the app dies, against D41 and D431.


Amends: D40
