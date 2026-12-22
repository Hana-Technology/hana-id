### D1227. One wallet per person: a new wallet opens only after we have looked for an existing one
- Date 2026-12-22 · Status: **decided by the Tech Lead (2026-12-22); Part 1 being built on `feat/one-wallet`** · Branch: `feat/one-wallet-1a`
- **Decision.** No new wallet opens until we have looked for the one the person already has. When we can't tell, we stop
  and ask; we never join on a guess. The Tech Lead's six answers:
  1. **The promise** is "never a second wallet for the same email address", with its known limits: a different address,
     or a Google account whose address has changed, can't be caught.
  2. **New users wait for the check.** In an app without email, a person's *first* Google sign-in waits about 1 to 2 s
     for it, and is refused while the email issuer is down. Returning users don't wait.
  3. **An email wallet found in a sister app** (same scope, email off in this app): **ask first**, never join silently.
  4. **Part 1 is built now**, in six pieces (1a to 1f) with its two small warnings (console and API). It has its own
     deploy after the Sonic release and before the Sodax handover, and merges into `next` only once the Sonic release
     branch is cut.
  5. **The strategy** is to prevent, plus one small "open your other wallet" screen; no picker between several wallets.
  6. **People who already have two wallets** aren't counted now. The small screen is built after the Sodax handover, and
     its wording approved then.
- **What it changes in earlier decisions.**
  - D122: kept, and now enforced. Its "two wallets can't arise" was wrong; that match records don't expire, as it said,
    is true again for every address.
  - D199: the 180 days for an address Google doesn't host end the *offer to join*, not the record. The deletion stops.
  - D248: the "residual per scope" it accepted (Google users from before email was turned on) ends for new scopes with
    Part 1, and `docs/mainnet-readiness.md` 7.1g with it.
  - D255: "refused when the match can't be checked" will cover every app, not only those with email, and the API will
    enforce it.
- **Part 1a, this branch:** the email issuer no longer deletes lapsed match records (`email_hints`), on an email login or
  on a Google one. Who is offered a join is unchanged: a lapsed record is never offered, because the address may have
  passed to someone else, and it never takes the place of one that counts. What a person sees after 180 days changes in
  a later piece. The first record could have lapsed on about 2027-05-02. No migration.
- **Why.** A second wallet looks like lost money and can never be merged. A deleted record is evidence that can't be
  recovered, so the deletion stops first.
- **Cost.** One small row per scope, address and Google account: the address only as a keyed code, with the Google
  account's number. The rows are kept with no end date; nothing deletes them, not even when a scope has no app left, nor
  an erasure request (`uid-erase` never covered them, and now says so). Before, a record of an address Google doesn't
  host went by itself some time after 180 days. Whether an erasure should remove them is open:
  `docs/mainnet-readiness.md` 9.8.
- **Rejected.** A picker of several wallets (a partner's app sees each wallet as another user, and one stolen sign-in
  would open them all); joining on weaker evidence (the wrong person is worse than an empty wallet).
- Address impact: **none**.

Amends: D122, D199, D248, D255
