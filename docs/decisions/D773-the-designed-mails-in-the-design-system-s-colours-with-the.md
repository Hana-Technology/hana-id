### D773. The designed mails in the design system's colours, with the Journear lockup
- Date 2026-11-12 · Status: asked for by the user (D765); the details decided while building, for the user to confirm · Built: `packages/brand/src/email.ts` (`MAIL_COLOURS`, `MAIL_FONT`, `MAIL_MONO`, `MAIL_LOGO_ALT`), `scripts/mail-logo.ts`, `mail/journear-mail-logo.png`, `src/mail-logo.ts`, `apps/files`, `apps/email-issuer/src/`, `apps/admin/src/email/`, `envs/sandbox-dev.json` (`email.from`); tests `packages/brand/test/email.test.ts`, the issuer's and the admin's mail tests · Amends D670, D685, D700, D704
- Decision:
  - **Look:**
    - Colours and shapes: teal primary, ink and the neutrals. Buttons are 48 px with an 8 px radius, cards 12 px, the heading 24 px.
    - Callouts are the system's inline alerts, with a 3 px left rule so their kind survives a client that drops backgrounds.
    - There is no orange in the mails.
    - Fonts: IBM Plex Sans and Mono lead the system stacks, and no web font is loaded.
    - The gradient rule is gone.
  - **Logo:** the Journear lockup PNG (296 × 88, shown at 148 × 44) on a light plate, at `/brand/journear-mail-logo-<sha16>.png`, alt "Journear Passport".
  - **Footers:** user mails end "Sent automatically by Journear Passport. Journear never asks you to approve anything from an email." Partner and staff mails keep their footer, with the names changed.
  - **Subjects:** the prefix is `[Journear Passport <env>]`. The Passport Home mails' subjects and headings are renamed.
  - **Unchanged:** the text parts (except the names), the no-auto-linking technique, the 90 KB digest budget, and AA in both schemes.
  - **Sender:** the From display name is "Journear Passport" (testnet: "Journear Passport (testnet)"). The address and domain are unchanged, and the change takes effect after `gen` and a deploy.
- **User actions:**
  - Staff mail and pager filters keyed on "[Hana ID" need updating.
  - If SendGrid refuses the new display name, revert it in the manifest.
  - The display name no longer matches the `hanawallet.io` domain.
- Address impact: none.


Superseded by: `packages/brand/src/logo.ts`, `logo/`, `mail/`: The supplied new mark (a teal card and an orange bracket, `MARK_CARD`/`MARK_BRACKET`), the lockup laid out as the supplied file with ink type, everything outlined, from `packages/brand/src/logo.ts` (D789) (was: D765: the mark (a rounded frame and an orange chevron, `MARK_FRAME`/`MARK_CHEVRON`, a 106 × 100 viewBox); D770's badge, D773's mail logo and D774's wallet-picker icon drawn with it; the lockup's type teal and its "PASSPORT" live text)
