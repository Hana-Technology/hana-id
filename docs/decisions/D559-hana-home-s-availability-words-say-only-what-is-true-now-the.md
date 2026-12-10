### D559. Hana Home's availability words say only what is true now; the account is compared by method and id; a request overtaken by a new sign-in shows nothing
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`coverageText`, `signedIn`, `request`) · From H7's security review · Amends D553 and D554
- Decision:
  - Words (replacing D554's): for the user's own app, "Does this wallet depend on the app?" with "Stays reachable" (signing in to the wallet would still work through Hana if the app stopped running), "Depends on the app", "Out of reach", "Not checked yet". For an app where Hana knows no wallet of theirs, "Would a wallet here depend on the app?" with "Supported", "Depends on the app", "Out of reach", "Not checked yet", each saying Hana has no wallet on record for them there. No sentence says "available", "open", "export" or "move": the page offers none of those yet. H8 revisits the words when export exists.
  - A new sign-in is "the same account" only if both the sign-in method and its id match (ready for email in H10, where two methods' ids must never be taken for one person).
  - A request whose sign-in has ended or been replaced before it answered shows no problem and is not sent again; an answer for another account is thrown away.
- Address impact: none.

