# Verified on 2026-12-22: `feat/email-only-settings`

- `docs/api.md`: `GET /v1/app` for an email-only app, `updateSettings`, `turnOff`, `createApp`, "Sign-in methods", `google_not_available`, `ADD_GOOGLE_TO_EMAIL_ONLY`, `SCOPE_REGISTRATION`, the owner action's cost, `scopeSignIn`, `googleRemovalWarning`, a Google token refused for an app without Google and the sign-in mail's conditions, against the code and tests of this branch (not merged, not deployed)
- `docs/operations.md`: "An email-only app", the onboarding table's step 4 and the admin CLI's `app:create`, `app:settings --login-methods` and `scope:register --email-only` (the votes that reject a stale proposal), the notice's undo, and the live smoke, Stamp Trail and demo steps that now use the command, against the CLI and its tests on a simulated chain; no command was run against a real env (not merged, not deployed)
- `docs/architecture.md`: the change table's scope registration and sign-in methods rows, against the code (not merged, not deployed)
- `docs/security.md`: an email-only app has Google really off, what holds for the wallet settings, and a Google token needs an app with Google, against the API's rules and the contract's `admin_register_scope`, `propose_change` and client checks as read (not merged, not deployed)
- `apps/admin/README.md`: the "Register a scope" panel's Email only choice, against the panel and its tests (not merged, not deployed)
- `apps/api/README.md`: the owner actions that would let Google into an email-only scope, against the precheck and its test (not merged, not deployed)
- `envs/README.md`: `addGoogleToEmailOnly`, against the manifest schema and the generator's test; off in every env (not merged, not deployed)
