### D776. The sample partner site: only Journear's own elements are restyled
- Date 2026-11-12 · Status: scope **decided by the user 2026-11-12** ("the sample partner site itself should maintain Sodax styling … Only Hana ID related stuff gets restyled"); the details decided while building, for the user to confirm · Built: `hana-id-sample-partner` `feat/journear-design` (`src/journear/SignIn.tsx`, `journear.css`, `icons.tsx`, the status chip, the Signed out alert, the README)
- Decision:
  - **Restyled:** the sign-in card, in the login modal's look: Google first, then the email field, "Continue with email", and the "Secured by Journear Passport" badge. Also its notices, the Signed out alert, and the header status chip as a badge.
  - **Scoping:** the styles sit under `.jp-scope`, with no `:root` tokens, and a test checks the scoping.
  - **Fonts:** IBM Plex Sans 400 and 600 are self-hosted from Fontsource.
  - **Kept:** everything else keeps the Sodax look, with the new names in its text. Package names and symbols are unchanged.
  - Until the SDK is re-released and re-vendored, the vault iframe's title and the SDK's own messages in this sample still say Hana.

