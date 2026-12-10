### D692. A cached identity token is handed out only after the same share check (proposed)
- Date 2026-11-10 · Status: built from the review's Low 3; **confirmed by the user 2026-11-10** · Built: `checkedCachedIdentity`
- Decision: `hana_identityToken` answers from its cache only after D682's check (a `'live'` answer within a minute, else a check, else the 3-minute grace, else `share_unconfirmed`); `'revoked'` ends the session and the answer is nulls, as logged out. A dormant session is checked with the light read, which never unlocks it (D112). A mint needs no check (the API checks the share).
- Why: the token is a server-verifiable sign-in a partner's backend trusts for up to an hour; a hidden tab signed out from Home kept serving it. Cost: at most one light read a minute per tab, only when the page asks for a token.
- Limit: a token already handed out, or pushed to the page by `identityTokenChanged`, stays valid until it expires (as before).


Amends: D465, D662
