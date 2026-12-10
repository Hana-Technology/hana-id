### D600. The app a link named is never moved out in that page load, the user's own included
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`linkScope`), `home-export.ts` (`homeExportRoute`) · From H8's independent security review (M1) · Amends D575 and D576
- Problem: `/home?appId=<an app the victim uses>` opened the user's own funded wallet's page, where the section was offered with no caution about the link. A phisher could send it with "press Move this wallet and paste the key here".
- Decision: for the app the page's link named, whether or not it is the user's, the section offers no sign-in in that page load, however the user gets to the app's page (the link, the list, a search, after signing in again). It says: "You came to this app through a link. Hana Home never moves a wallet out from a link, because a link can come from anyone. If you want to move this wallet, open Hana Home yourself, without the link, and find the app in your list or by its name." Addresses and the Support ID still show, and the availability sentence doesn't mention the move there.
- Cost: a user who followed an honest "Manage in Hana Home" link has to open Hana Home again without it to move that wallet. H12's own links should not carry `appId` if they are meant to lead to the move.
- Address impact: none.

