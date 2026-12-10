### D622. Email sign-in runs on `/home` itself, not in a `/login/email` child; `/home`'s policy gains the issuer
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `home-email.ts`, `home-page.ts`, `pages.ts`, `apps/api/src/pages/host.ts` · Deviates from the plan's "the `/login/email` mode for Home"; amends D551 and D583
- Decision: the address and code screens are part of `/home` (and of its "Move this wallet" section); the page calls the issuer directly. `/home`'s `connect-src` is the export window's list plus the issuer's origin, in an env with one.
- Why: a child window and the login relay exist for Google, which must answer a redirect URI; Hana Home is already on the auth origin, so a `/login/email` child would add a window, a message channel and a relay slot for nothing. The address and code still go to the issuer only (D230).
- Options: the `/login/email` mode the plan named (more moving parts, the same security, Home's CSP unchanged).
- Amended 2026-11-10 (D669, confirmed by the user 2026-11-10): a malformed `EMAIL_ISSUER_URL` no longer takes `/home` down.

