### D1068. Passkeys on sandbox-dev: switch-on choices (staff test app, Passport Home now, commands built, the two risks accepted)
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** (four questions asked in chat, from the
  passkey go-live checklist's decisions D2 to D7; D1, what merges first, was met by the 2026-12-15 deploy: PRs 390,
  393, 394 and 397 are on sandbox-dev) · Branch: `docs/passkey-switch-on-decisions`
- **Decision.**
  1. **Which app:** passkeys go on first for a **new staff-only test app** on sandbox-dev, not the public hosted demo
     (anyone who opens the demo could make a passkey wallet). The demo keeps `google,email`.
  2. **Passport Home: now.** Passport Home takes passkey sign-in at switch-on: the exit client
     `("passkey","hana-home")` is added on chain, after the watchdog's `pinnedExitClients` gains it and that watchdog is
     deployed (an unpinned exit client is critical).
  3. **Commands are built, not hand steps:** an admin CLI command that sets an app's `login_methods` to include
     `passkey` (gap G1: today only a hand D1 statement can), a command that adds a scope's passkey client (gap G2:
     `propose_change` `AddClient {provider: "passkey", aud: "passkey:<scope>"}`, then `execute_change`), and `gen`
     binding the API to the email issuer whenever the manifest has both `passkey` and `emailIssuer` (gap G3: today no
     deploy command passes `--issuer-binding`, so removal notices stop after every deploy). Each with tests.
  4. **Accepted for staff testing:** passkeys made on the `workers.dev` auth host stop working when testnet moves to
     `passport-staging.hanawallet.io` (D966 decision 10), and the test app's text says its passkeys are temporary; a
     passkey sign-in fails whenever either of the two NEAR providers (fastnear, drpc) is down or throttled.
- **Why.** A staff-only app keeps strangers' passkey wallets off a host whose passkeys are known to be temporary.
  Commands with tests replace one-off statements a second person would otherwise have to read, and partners will need
  the same steps (piece 7). Passport Home now tests the whole path at once; its pin goes first so the watchdog never
  sees an unpinned exit client.
- **Rejected.** The public demo first (open to anyone, on a temporary passkey domain). Passport Home later (fewer
  steps, but the exit path would go untested). By hand this once (faster, but the issuer binding would need a hand
  redeploy after every deploy). Waiting for the staging domain or a third NEAR provider (blocks staff testing on
  points that only matter for real users).
- Address impact: **none** (the wallet path already takes the `passkey` provider, D964; nothing derived changes).
