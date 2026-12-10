### D770. The end-user pages on the design system: the badge, confirm and sign, the 3-step export, Passport Home
- Date 2026-11-12 · Status: asked for by the user (D765); the details below decided while building, for the user to confirm · Built: `packages/web/scripts/build-auth-pages.ts` (`PASSPORT_BADGE`, `HOME_HEADER`), `src/auth/auth.css`, `src/auth/css/` (new), `src/auth/ui.ts`, `src/auth/toast.ts` (new), `render-approval.ts` (`amountHeadline`), `key-reveal.ts` (`EXPORT_STEPS`, `EXPORT_ACK`), `export-page.ts`, `login-page.ts`, `email-page.ts`, `home-*.ts`, `errors.ts`, `src/vault/launcher.ts`, `src/vault/*` (labels and messages); tests `packages/web/test/auth/*`, `test/vault/*`, the e2e specs · Amends D426 (the Hana bar), D268 and D430 (export), D110 and D471 (the approval popup's presentation)
- Decision:
  - **Popup shell:** a `.jp-modal` card. Beneath it sits a static footer badge, the Journear mark at 20 px (the logo's minimum, not the specimen's 14) and "Secured by Journear Passport". The badge sits outside `#app`, has no link, and has no partner-controlled content. It takes over the Hana bar's job of keeping our brand apart from the partner's name. Passport Home has a static lockup header instead.
  - **Theme:** popups follow the device's light or dark setting. They aren't forced `.jp-dark`, because each popup is its own browser window, not a modal inside the host page. The one element drawn inside host pages, the vault launcher, always uses Journear's dark ink surface.
  - **Sign-in:** Google is the primary provider and email the second; there is no passkey method. The email step's fields have labels above and are checked on blur, with the error taking the hint's place. The code stays one field, so one-time-code autofill and paste keep working.
  - **Approval (confirm and sign):**
    - An amount headline, "Sends …", appears only where one number says what moves: an EVM transfer with no call data on a named chain, one native XLM payment or account creation, or NEAR transfers only. A Stellar credit asset never gets a headline, because its code is its issuer's choice: anyone can issue "USDC" or "XLM". This followed the commit security review of 2026-11-12. The rows still show code and issuer.
    - The facts appear as mono key/value rows, with Reject (secondary) and Approve (primary).
    - The out-of-policy line is now a warning alert.
    - Guards, timings and facts are unchanged.
  - **Export, 3 steps:** Verify, then Understand (the typed EXPORT is kept), then Export. Show key and Copy key stay disabled until a box is ticked: "No one can see my screen, and I'll paste this key only into the wallet app I'm moving to." A scripted tick is refused, unticking hides a shown key, and the erase disables the box. Show key is the danger button; once the key is shown it becomes a secondary "Hide key". Everything D268 and D430 set is unchanged.
  - **Passport Home:**
    - Apps appear as cards. Devices, tabs and email sharing are setting rows.
    - Each Stop is a secondary button that opens the existing confirmation. The confirm button there is the page's only danger button.
    - A successful Copy shows a toast. Stop outcomes stay inline, because they say when the change reaches the device.
    - No sign-in-methods screen was added.
  - **Launcher labels** read "Sign in with / Add a sign-in method in / Share your email in / Export key in / Review in Journear Passport". Partners see them in the `ui` launcher event, but they are not identifiers.
  - **CSP:** unchanged. The bundled CSS holds exactly one `data:` URI, the select chevron, within the existing `img-src 'self' data:`, and a test pins it.
- **User action:** Google's consent screen shows the OAuth project's own app name. Rename it in Google Cloud so that "share your email address with Journear" matches.
- Address impact: none.


Superseded by: `packages/brand/src/logo.ts`, `logo/`, `mail/`: The supplied new mark (a teal card and an orange bracket, `MARK_CARD`/`MARK_BRACKET`), the lockup laid out as the supplied file with ink type, everything outlined, from `packages/brand/src/logo.ts` (D789) (was: D765: the mark (a rounded frame and an orange chevron, `MARK_FRAME`/`MARK_CHEVRON`, a 106 × 100 viewBox); D770's badge, D773's mail logo and D774's wallet-picker icon drawn with it; the lockup's type teal and its "PASSPORT" live text)
