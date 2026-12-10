### D224. `usage-setup` and the binding: subcommands, SCRAM verifiers (amended by D403), re-runnable; capture optional on sandbox-dev
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`scripts/lib/usage-setup.ts`, `apps/api/scripts/gen-wrangler.ts`) ·
  Source: build plan "Setup steps" 3, 4 and 6
- Decision: `usage-setup <env> roles | hyperdrive | user-id-key [--yes]` (testnet only, dry run by default).
  `roles` writes each role's URL first (the owner's direct endpoint and database, `sslmode=require` only: Neon's
  `channel_binding` is dropped for Hyperdrive) and then sets `LOGIN PASSWORD` to a SCRAM-SHA-256 verifier computed
  locally (checked against RFC 7677's example), in one transaction, so Neon never sees the password; a re-run reuses
  the files' passwords. `hyperdrive` creates both configs with caching disabled and prints only names and ids (the
  role URL is a wrangler argument, briefly visible in the local process list). `user-id-key` never replaces the key
  file and sets the Worker secret through stdin. `gen --usage-hyperdrive-id <id>` binds `USAGE_DB`; later runs keep it
  for the same Worker and D1 database, `off` drops it. The binding needs no manifest `usage` block (sandbox-dev has
  none yet; the Hyperdrive names default to the spec's). The gitleaks config gains a rule for Postgres URLs with a
  password and the new secret files by name.
- Review fixes (2026-11-02): `gen` writes the binding's `localConnectionString` as an unroutable placeholder
  (`usage-ledger.local.invalid`), so `wrangler dev` runs and local capture fails open, logged. The Hyperdrive id is
  read only from wrangler's "Created new Hyperdrive … config: <id>" line (no line, no guessed id). The gitleaks rule
  matches passwords of 8 characters or more with an entropy floor of 3.0 (3.5 made anything under 12 unmatchable),
  stopwords for the repo's marked fakes. Creating the configs through the REST API (the password in an HTTPS body, not
  a process argument) is a before-production item (`docs/mainnet-readiness.md` 4.18). The step-8 SCRAM login check on
  sandbox-dev is an explicit gate in `docs/operations.md`.
- Why: the spec's steps, made safe to repeat after a stop, and M2 without waiting for the dashboard blocks.
- Amended 2026-11-05 by D403: Neon refuses a password that isn't plain text (`ALTER ROLE … PASSWORD '<SCRAM
  verifier>'` got "Neon only supports being given plaintext passwords" on sandbox-dev), so `roles` gives `LOGIN` by SQL
  and has Neon's API reset each password, written straight to the role file; every run resets both and replaces the
  files (no reuse), and checks each role logs in. The SCRAM verifier code and the step-8 SCRAM question are gone.
- Amended 2026-11-05 by D412: `hyperdrive` creates the configs through Cloudflare's REST API (the password in the
  HTTPS body, a Hyperdrive-only token from `.secrets/<env>/cloudflare-hyperdrive-token`), not
  `wrangler hyperdrive create --connection-string`; mainnet-readiness 4.18 is closed.


Superseded by: security review 2026-11-05: Cloudflare's REST API, the password in the HTTPS body (D412) (was: D224: Hyperdrive configs by `wrangler hyperdrive create --connection-string` (the password a process argument))
Superseded by: `scripts/lib/usage-setup.ts`, `scripts/lib/neon-api.ts`; docs/operations.md "Usage capture" step 2: SQL gives `LOGIN` only; Neon's API (`reset_password`) generates each password, written straight to the role file; every run resets both and replaces the files, so Hyperdrive configs from older files are re-created; the key in `.secrets/<env>/neon-api-key` (D403) (was: `usage-setup roles`: a locally generated password per role, set as a SCRAM-SHA-256 verifier by `ALTER ROLE … LOGIN PASSWORD`; a re-run reuses the role files (D224))
