### D714. Users set an optional first and last name in Hana Home and share it per app; partners read it in identity tokens, the SDK and the console; staff see it in the admin
- Date 2026-11-11 · Status: asked for by the user ("a way for users to set their own name (i.e. first/last names) in
  Hana Home portal, and partners can read the names via SDK … this is an optional field"; "admins will see these names
  in the users list in admin portal, partners can also see in the users list in partner portal"). The user chose:
  sharing per app, turned on in Home, off by default; identity token claims plus a page method; a Name column on the
  partner console's Users screen. Details decided while building, **confirmed by the user 2026-11-12** · Built: hot-DB migration 0021
  (`home_profiles`, `name_shares`), `packages/core/src/identity.ts` (`normalizeProfileName`, `PROFILE_NAME_MAX`, the
  claims), `apps/api/src/home/profile.ts`, `identity/name.ts`, `identity/token.ts`, `directory/read.ts`,
  `rpc/admin.ts` (`profileNames`), `changes/retention.ts`, `scripts/lib/uid-erase.ts`; the Home page
  (`packages/web/src/auth`), the SDK (`getProfile`, `profile`, `profileChanged`; React `useProfile`), the console's and
  the admin's Users screens
- Decision:
  1. **Whose name.** The name belongs to the sign-in identity Home is signed in as (`home_profiles`, keyed by
     `(provider, sub)` as the wallet directory keys identities): one name per Google or email login, used in every
     scope. Both parts are optional, at least one set; each is NFC, trimmed, runs of spaces folded, 1–50 code points,
     one display-safe line (`normalizeProfileName`: no control, format, bidi, zero-width, private-use or variation
     character, refused rather than stripped). "Remove my name" deletes it and every share of it.
  2. **Sharing.** Per app × account (`name_shares`, keyed by the app and the account's User ID in its scope, as
     `email_consents`), turned on from the app's page in Home, off by default. Only for an app Home lists to anyone (not
     deleted, has had a login) and only once a name is set. The share holds no copy: the name is read through the
     identity that shared it, so an edit reaches every app at its next token and a removal ends them all. Any identity of
     the account may stop the account's share. A member-resolved account is confirmed on chain before a share or a stop
     (D661), as Home's other writes.
  3. **A linked login's share** (`via = 'member'`) counts only while the wallet directory lists that identity as a
     live member of the account and the share is no older than its link (`LIVE_NAME_SHARE`): an unlink stops the name
     at once, and linking again doesn't bring it back. A root's own share (`via = 'own'`) can't outlive its place,
     since the User ID is computed from it. Residual: an unlink whose directory sync failed leaves the row `active`
     (D661's case) until the account's next login sync; and a member row the directory wrote with no `effective_at`
     (a sync from `get_identity` alone) can't tell a relink, so an old share would count again after one.
  4. **Partners.** Identity tokens carry the OIDC claims `given_name` and `family_name`, each only when set and shared
     (after `email`). The SDK reads them from the token in the page: `hana.getProfile({maxAgeMs?})`, `hana.profile`,
     the `profileChanged` event (only when the name changes), React `useProfile()`. No vault or protocol change, so it
     works with every vault; a change in Home reaches an open page at its next mint (up to about 55 minutes with the
     vault's cache, sooner with `maxAgeMs`). The partner console's Users screen shows the name shared with one of the
     org's live apps in the user's scope (a Name column, "Not shared" otherwise).
  5. **Staff.** The admin's Users screen shows each identity's name whatever the user shared (staff see the address
     too): the issuer directory's rows get their names from the API through a new staff-only
     `AdminRpc.profileNames` (≤ 50 identities a call, one SELECT), and the wallet directory's users carry the account
     name (the root's, else the first identity's that has one) and each identity's.
  6. **Erasure and retention.** `uid-erase` deletes the account's name shares of the scope's apps, and each identity's
     name, with every share of it, once the wallet directory sees that identity in no other scope (the issuer's
     `user_emails` rule). The monthly retention job deletes the name shares of apps deleted 30+ days ago.
  7. **The screens.** Home's front page has a collapsed "Your name" section ("Show my name": the two optional inputs,
     Save, "Remove my name" after a confirmation, and the apps the name is shared with, each with "Stop sharing"); each
     app's page has a collapsed name-sharing part ("Share my name with {App}" / "Stop sharing my name"). A share or a
     stop acts at once, with no confirmation (it can be undone; the sentence after it says tokens already issued keep
     the name up to an hour); only removing the name asks first. An app's state is the account's share, whichever of its
     logins made it, so any login can see and stop it. The partner console's Users list and detail have a Name column
     ("Not shared"); a malformed name drops the row, as a malformed address does. The admin's Users list, detail, wallet
     users and Support ID lookup matches show names; its search now asks the issuer for at most 50 rows a page (was 100;
     the screen already sent 50) so one `profileNames` call covers a page.
- Security: the name is personal data the user typed. It leaves Hana only to an app the user shared it with, and is
  never logged by the API, the CLI or the admin. Every Home read and write is keyed by the verified Home identity or
  the User ID computed from it (root.ts), so a request can't name another user's rows. Names are shown as text only
  everywhere (and are display-safe by construction). The claims are unverified data in the page: a partner backend
  verifies the token.
- Rejected: a copy of the name per share (an edit would have to reach every copy, a removal could miss one); sharing
  with every app automatically, and a partner-triggered sheet like email's (the user chose per-app sharing in Home); a
  live push of a Home change to open partner pages (it would need the vault's status read to carry it; the next token
  is enough for an optional display name); keying the name by account (an account is per scope, and Home signs in as
  one identity).
- Address impact: none. Nothing here reaches the contract, a path, a key or the session nonce.

