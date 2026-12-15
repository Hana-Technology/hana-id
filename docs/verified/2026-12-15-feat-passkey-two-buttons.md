# Verified on 2026-12-15: `feat/passkey-two-buttons`

- `docs/architecture.md`: the sign-in window's passkey step (the chooser's two passkey buttons from the start, the by-name screen "Sign in" with both buttons and W7, Create in its own click, W8 with "Sign in with a passkey" and "Use another way"), Home's one "Sign in with a passkey" button, and the later backup's offer screen ("Add a backup?", "Signed in to", "Add Google as backup", "Add email as backup") checked against `login-page.ts`, `passkey-page.ts`, `home-page.ts` and `email-page.ts` (D1083, D1084; not merged, not deployed)
- `docs/security.md`: the window's invariants: the two locks now cover both passkey buttons, and a new row for Create from the start (W7 and `excludeCredentials` the only guards, threat 18's residual) checked against `login-page.ts` `passkeyButtons` and `passkey-page.ts` `promptCreate`, `showExists` (not merged, not deployed)
- `docs/api.md`: `GET /v1/home/config`'s `passkeySignIn` names Home's button by its new words, "Sign in with a passkey" (not merged, not deployed)
- `docs/integration.md`: passkeys in 0.8.0: the window's two buttons ("Sign in with a passkey", "Create a passkey", "This makes a new, empty wallet."), and the suggested page button "Use a passkey" (no SDK change; not merged, not deployed)
- `docs/operations.md`: the sandbox-dev passkey switch-on checks name the new buttons ("Use a passkey", "Create a passkey", "Sign in with a passkey") and the W8 check (not merged, not deployed)
- `docs/passkey-spec.md`: sections 6.3, 6.12 and 6.13 say D1083 is confirmed and built on this branch, and record D1084's backup-offer wording (not merged, not deployed)
- `apps/demo/README.md`: the demo's passkey button reads "Use a passkey" (D1083), checked against `apps/demo/index.html` and `apps/demo/test/page.test.ts` (not merged, not deployed)
- `apps/e2e/README.md`: `demo-passkey-button.spec.ts` clicks the demo's "Use a passkey" (not merged, not deployed)
