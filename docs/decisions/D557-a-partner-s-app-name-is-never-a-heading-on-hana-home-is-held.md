### D557. A partner's app name is never a heading on Hana Home, is held to the display-safety rule and cut to 60 characters; a linked app that isn't the user's doesn't open
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `home-api.ts` (`homeAppName`, `HOME_NAME_SHOWN`, `HOME_UNNAMED_APP`), `home-page.ts` (`appPage`, `loadFirst`) · From H7's independent security review (medium) · Amends D555
- Problem: `/home?appId=` made a partner's own words the landing heading on the auth origin. A partner could name its app "Hana security notice: wallet locked, restore at …" and send users the link.
- Decision:
  - A name is shown only if it passes `isDisplaySafeLine` (no control, direction-changing or invisible character) and is 1 to 200 characters; otherwise Hana's stand-in "Unnamed app" takes its place. The app stays listed: a user's wallet is never hidden by its app's name.
  - A shown name is cut to 60 characters and "…". The full name is nowhere in the page, including the "View …" button's label.
  - An app's page has fixed Hana headings ("App details", "App" or "Apps that share one wallet"); the name is a value inside the neutral box under them.
  - `/home?appId=` opens an app's page only when the app is the user's own (`mine`). For any other app the user lands on their own list, with the linked app below it under "The app from your link" and Hana's notice that it has no wallet on record for them there and that the name and address are the app's own.
- Left as is: names and origins still show in the list's cards, as text, in the neutral box that marks partner content on every auth page.
- Address impact: none.

