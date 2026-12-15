# Verified on 2026-12-15: `feat/passkey-switch-on-commands`

- `docs/operations.md`: new section "Switching passkeys on (sandbox-dev)" (the staff test app on a new scope, the switch-on branch, the watchdog pin deployed first, the passkey address, the providers check, the exit client, the scope's passkey client, the deploy, the app's methods, checks and switching off) checked against `scripts/admin.ts` and its libs; the admin list gains `app:settings --passkey`, `scope:add-passkey-client` and `exit-clients:add`; "Removing a passkey: the API's part" step 3 and the 0048 paragraph match `gen-wrangler.ts` `issuerBindingOf` and `admin-settings.ts` (D1069; not merged, not run)
- `docs/security.md`: the staff passkey switch, the scope's passkey client command and `exit-clients:add` rows, and the notice binding following the passkey switch, checked against the code and tests named in them (D1069)
- `docs/api.md`: `GET /v1/app`'s passkey paragraph and the `apps.login_methods` row name the staff switch and its `passkey.login_on` / `passkey.login_off` rows (D1069)
- `docs/architecture.md`: the removal notice's binding is written by `gen` with the passkey block or `--issuer-binding` (D1069)
- `envs/README.md`: the `passkey` block also binds the API to the email issuer (D1069)
