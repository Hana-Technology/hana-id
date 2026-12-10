### D461. Hana Home billing: a statement line while the app is active, Hana pays after it's gone
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H11) · Confirms D98's item 12 · Source:
  `docs/mainnet-readiness.md` 1.15
- Decision: as D98: an active app's Home derives appear on its org's statement as their own line ("Hana Home logins"), and
  Hana pays after the app is gone. The partner terms need wording for it (`docs/mainnet-readiness.md` 9.9).
- Options: (a) D98's; (b) Hana always pays; (c) record now, bill later.
- Why (a): it was the user's own call in D98, and it's cheap: `scopes.org_id` fills the ledger's required `org_id`, the
  `app_id` check is widened, and after exit the event goes to Hana's internal org.
- Limit: partners are charged for users leaving them, which is why the terms must say so.

- Note, 2026-11-09 (the user): a suspended app is not "active": Hana pays for Hana Home logins made while an app is
  suspended, for now. To discuss with colleagues before finalising.
- Built 2026-11-10 on `feat/hana-home-h11` (D585–D594, confirmed by the user 2026-11-10): the suspended rule is the `suspended` line of
  `HOME_PAYER` in `apps/api/src/home/billing.ts`, the one place to change it (D586).
