### D629. A `derive` code needs the address's own Hana Home sign-in
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `handlers.ts` (`homeIdentityHolds`), `home-email.ts`, `home-export.ts`, `home-api.ts` (`token`) · From H10's security review (Low 2) · Amends D616
- Decision: `kind: 'derive'` must carry `identity`, a live Hana Home identity token this issuer minted: its JWS verifies with a published key, `iss` the issuer's, audience `hana-home`, not expired (60 s of skew, as the API), its issuance row's purpose `home` (a derive's `hana-home` token or a scope's token is refused), and `sub` the address's own. Otherwise `401 home_identity_invalid`, nothing mailed. `kind: 'identity'` takes no `identity`. The page sends its sign-in's token; on `home_identity_invalid` it ends Hana Home's sign-in and says so.
- Why: without it anyone could mail "open one of your wallets… its private key can be shown" to any address.
- Note: an email identity token lives 10 minutes (the issuer's token lifetime), while Hana Home's sign-in lasts 15: an email user's sign-in effectively ends after about 11 minutes, at the API as here.

