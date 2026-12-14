# Verified on 2026-12-11: `feat/passkey-6-3-sdk`

- `docs/integration.md`: the 0.8.0 release notes (next release: `login({ method: 'passkey' })`, `'passkey'` as a provider, `passkeyRemoval`, the `passkey` stage, the new types, the token's `login_methods`) and sections 3, 4, 10 and 15 checked against `packages/web/src/client/client.ts`, `login.ts`, core's `protocol.ts` and the vault's `readAccount` (not merged, not deployed; the SDK still names 0.7.0)
- `docs/architecture.md`: "The vault's passkey sign-in" gate and `hana.account()` lines checked against `passkeyOffered`, `PasskeyLogin` in `vault/login.ts`, `readPasskeyAccount` and `passkeyRemovalOf` (not merged, not deployed)
- `docs/security.md`: the old-SDK row and "Passkey sign-in in the vault" checked against core's request checks, `passkeyOffered`, `readAccount`, `passkey-signin.test.ts` and the e2e `passkey-old-sdk.spec.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: 6.11's 6-3 as-built notes written against this branch's code and tests (not merged, not deployed)
- `packages/react/README.md`: the login options, `loginStage` `passkey` and the passkey bullet checked against `packages/react/src/hooks.ts` and its tests (not merged, not deployed)
- `packages/web/README.md`: the passkey lines under "Sign-in methods" checked against `client.ts` (not merged, not deployed)
- `apps/demo/README.md`: the passkey button checked against `apps/demo/src/page.ts`, `config.ts` and `demo-passkey-button.spec.ts` (not merged, not deployed)
- `apps/e2e/README.md`: the passkey stack and the two new specs checked against `src/stack.ts`, `src/server/chain.ts`, `src/server/api.ts` and the specs, both run in Chromium (not merged, not deployed)
