# Verified on 2026-12-14: `feat/passkey-link-piece1`

- `docs/architecture.md`: new section "A passkey wallet's owner cancels or removes a sign-in from the banner" checked against `vault/login.ts` (`Afterword`, `accountBanners`, `passkeyChange`), `auth/email-page.ts` (`startChange`, `promptPasskeyChange`), `passkey-device.ts` (`linkChangeChallenge`) and core `relay.ts` (`PasskeyChangeProve`); Home's passkey-viewer pointer lines and the passkey-backup "Not built" list updated (not merged, not deployed)
- `docs/security.md`: new invariants table for the passkey owner's banner Cancel/Remove checked against the vault check, the window's challenge, the tests and the e2e spec; Home's passkey-viewer row and D1045's limits updated (not merged, not deployed)
- `docs/passkey-spec.md`: dated note for D1059 piece 1 as built and the remaining pieces in order (not merged, not deployed)
- `docs/roadmap.md`: passkey row names D1059's five pieces and piece 1's branch (not merged, not deployed)
