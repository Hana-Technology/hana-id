### D1069. Passkey switch-on commands: app:settings --passkey, scope:add-passkey-client, exit-clients:add, gen binds the email issuer with a passkey block
- Date 2026-12-15 · Status: **built, not merged, not run anywhere** (the builder's choices for D1068 point 3; nothing
  here turns passkeys on: the manifest's `passkey` block is the later switch-on branch) · Branch:
  `feat/passkey-switch-on-commands`
- **Decision.** The commands D1068 point 3 asked for, and one more, as follows.
  1. **`admin <env> app:settings <app> --passkey on|off --reason "<why>" [--yes]`** (gap G1). An option of
     `app:settings`, alone, with a dry run and a reason, like `--early-addresses`. It adds or drops `passkey` in
     `apps.login_methods` and keeps the Google and email part (as the API's `withTokenMethods` keeps a passkey when a
     partner sets that part). `on` is refused unless the manifest has a `passkey` block, the env is a dev env
     (`local*`, `sandbox*`) on testnet, the app is a test app (`pk_test_`), and Google is among its methods (migration
     0048's CHECK), and for an app on a `demoScopes` scope without `--allow-demo-scope` (re-review of PR 413; a use is
     printed and its row's detail gets `demoScopeOverride: true`). `off` always works. It prints, read only, whether the scope's passkey client is on chain yet. The
     console's schema is unchanged: partners still set only `google` / `google,email` (piece 7 is not built).
  2. **Its `app_changes` row is a new kind, `passkey.login_on` / `passkey.login_off`**, with detail `{ loginMethods,
     reason }`, titled "Passkey sign-in turned on by Journear" / "turned off by Journear". Not `settings.changed`:
     the admin feed reads a `settings.changed` row that has `loginMethods` as email turned on or off, and would mail
     "Email login turned off" for `google,passkey`. The partner reads the row in the app's history (console Audit page
     and feed digest), so the reason is written for them, as for `passkey:stop:set`.
  3. **`admin <env> scope:add-passkey-client --scope <id> [--allow-demo-scope] [--yes]`** (gap G2), modelled on
     `scope:add-email-client`: dev envs (`local*`, `sandbox*`) on testnet with the manifest's `passkey` block only, and
     refused for a scope in the manifest's new optional `demoScopes` (`["s2"]` on sandbox-dev) without
     `--allow-demo-scope` (security review of PR 413). Any use of the override (re-review) needs `--reason`, prints
     `DEMO SCOPE OVERRIDE` and is recorded before anything is sent: a scope-level `app_changes` row
     `passkey.demo_scope_override` (new kind, titled "Passkeys allowed for the public demo by Journear"), read back,
     else nothing is sent; refused while paused, unless `get_passkey_config` has the env's auth origin pair in force
     (`<manifest passkey.rpId, else the auth origin's host> <authOrigin>`), and when the client is already there; signed
     by the scope's `Owner::Near` with the same key loader (`~/.near-credentials/<network>/`; the email command does not
     read `.secrets/` for the owner either); `propose_change({scope_id, auth: "Near", change: {AddClient: {provider:
     "passkey", aud: "passkey:<scope>"}}, client_proof: null})`, 0.01 NEAR, 100 Tgas, then `execute_change` once due
     (waited up to 10 minutes) and `get_scope` checked. The dry run prints the exact arguments.
  4. **`admin <env> exit-clients:add --provider <p> --aud <aud> [--member] [--approve-with] [--yes]`**, for Passport
     Home's `("passkey", "hana-home")` (D1068 point 2). `set_exit_clients` replaces the whole list and a client left
     out is retired for good (D483), so typing the list into `owner:call` could lose the Google or email exit client
     forever. The command reads `get_config` (in force and waiting), appends the one client, and refuses one not in
     the manifest's `watchdog.pinnedExitClients`, a passkey client other than `hana-home`, a passkey client with no
     passkey address in force, and a fifth client; it reads the list again before sending. After the security review
     of PR 413 it also refuses a client the **deployed** watchdog does not pin (its `/status` gains `exit.pinned`, read
     with the status token; unreadable refuses), and refuses while another `set_exit_clients` proposal is open (each
     freezes the whole list, so a second or stale one approved later would retire what the other added).
  7. **The scripts check a `set_exit_clients` list at every approval** (security review of PR 413). A council
     proposal freezes its list and the contract compares nothing, so `owner:vote` refuses to approve a
     `set_exit_clients` proposal whose list leaves out an exit client on chain at vote time (in force or waiting), and
     `owner:call set_exit_clients` refuses the same before proposing. An emergency removal (D483) names each client to
     drop with `--retire-exit-client "<provider> <aud>"`; a rejection is never refused. A vote cast outside the scripts
     is not checked: a contract-side `expected` list (as `set_passkey_origins` has) would close that, in a later
     contract upgrade.
  5. **`gen` binds the API to the email issuer whenever the manifest has both `passkey` and `emailIssuer`** (gap G3;
     amends D1021 point 4, "no deploy command passes it"). D1021 kept the binding off by default because removals were
     unreachable without the passkey switch ("It goes on with passkey sign-in"), and the issuer Worker must exist
     before a binding to it. Both still hold where the binding is now written: removals exist only with the switch on,
     and a `passkey` block needs `emailIssuer` (D1062), so a passkey env has its issuer. In a brand-new env with a
     `passkey` block, deploy the issuer before the API once (`deploy:env` deploys the API first). `--issuer-binding`
     keeps working for an env with an issuer and no block. `gen` prints `email issuer binding: EMAIL_ISSUER → <worker>
     (…)` when it writes the binding, and nothing when it does not.
  6. **The staff test app gets a new test scope, not the demo's `s2`.** Two gates then keep passkeys off the public
     demo instead of one (the scope's passkey client, and the app's `login_methods`), and the test app's passkey
     wallets are not the demo's wallets: on `s2` a demo visitor's Google or email sign-in could be the backup that
     opens a staff passkey wallet on the public page, and a passkey removal alarm or brake would be shared with the
     demo. Its only web address is `http://localhost:5174` (the demo page run locally with the test app's key), so
     only a staff machine can use it.
- **Why.** Commands with tests and dry runs instead of hand statements a second person must read (D1068); the exit
  list's whole-list replace is the riskiest step of the switch-on and has no `expected` check on chain; the partner
  feed must not tell a partner that email was turned off.
- **Rejected.** `--login-methods <list>` on `app:settings` (it would also let staff turn email on without the email
  feed's mail, and the console owns that part). Re-using `settings.changed` for the row (the feed's email mail, above).
  Leaving the exit client to `owner:call set_exit_clients` (a typo retires a client forever). Checking the pin only
  in the local manifest (the watchdog that matters is the deployed one). Hard-coding `s2` in the command (the manifest
  names the demo's scopes, so another env can list its own). Binding the issuer in
  every env that has `emailIssuer` (an env without passkeys has no removals to notify, and D1021's order for a new env
  still applies there). Scope `s2` for the test app (above). A second hosted demo Worker for the test app (the demo's
  Worker name is fixed per env, so it would replace the public demo).
- Address impact: **none** (no path or derivation changes; a new scope's wallets are new wallets).

Amends: D1021
