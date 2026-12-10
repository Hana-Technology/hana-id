### D555. The partner's link to Hana Home is `/home?appId=app_…`
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`linkedAppId`) · For D502 ("found … by its `appId` (the partner's link)")
- Decision: `/home?appId=<app id>` (exactly that one parameter, of the app id's form) opens that app's page after sign-in, with one `GET /v1/home/apps?appId=` read. Anything else in the query is ignored. The page never changes its own URL.
- Why: an app id is public and can't be walked (D502); nothing of the user's is in the link.
- Note 2026-11-23 (D893, the Tech Lead's "Back inside Home" of D888): the page now adds same-URL history entries when a
  view opens (`pushState` with no URL), each holding only an opaque marker, so the browser's Back returns to "Your
  wallets"; the URL still never changes, and the link still only chooses the wallet's page (it opens with an entry
  over the list).
- Address impact: none.

