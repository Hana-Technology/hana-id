### D403. `usage-setup <env> roles` has Neon's API reset each role's password; SQL only gives LOGIN; every run replaces the role files
- Date 2026-11-05 · Status: **decided by the user** (2026-11-05, option A: "let Neon generate the passwords via its
  API"; implementation choices: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on `fix/usage-setup-neon-api-passwords`: `scripts/lib/neon-api.ts`
  (`NeonApi`, `readNeonApiKey`, `scrub`), `scripts/lib/usage-setup.ts` (`rolesCommand`, `rolePasswordProblem`,
  `roleUrl`), `.gitleaks.toml` (`neon-api-key` in `hana-secret-file`, rule `hana-neon-api-key`); tests
  `scripts/test/usage-setup.test.ts`, `scripts/secret-scan-selftest.mjs` · Amends D224 ("sets `LOGIN PASSWORD` to a
  SCRAM-SHA-256 verifier … so Neon never sees the password; a re-run reuses the files' passwords") · Number: the next
  free one when written was D401 (D400 the highest on `develop`), but `feat/sandbox-dev-dashboard-blocks` was in flight
  and may take D401–D402; renumber at merge if another branch took D403 first.
- Context: on sandbox-dev (2026-11-05) `usage-setup sandbox-dev roles --yes` wrote both role files and then failed:
  `ALTER ROLE … LOGIN PASSWORD '<SCRAM verifier>'` got `Received HTTP code 400 from control plane: {"error":"Neon only
  supports being given plaintext passwords"}`. Neon's compute hands every role password change to its control plane,
  which takes plain text only ("Hashed passwords are not supported", Neon's "Manage roles"). No password was set.
- Decision:
  1. **SQL gives LOGIN, Neon sets the password.** As the owner (`DATABASE_URL_DIRECT`): check `usage_writer` and
     `usage_admin` exist (else "run usage-migrate first") and `ALTER ROLE … WITH LOGIN` with a random throwaway password (never stored or printed; Neon's reset refuses a role without one,
      `ROLE_PASSWORD_NOT_AVAILABLE`, seen on sandbox-dev 2026-11-05), one
     transaction; the connection is closed before the resets (a reset drops the endpoint's connections). Then, per
     role in turn, `POST https://console.neon.tech/api/v2/projects/{project_id}/branches/{branch_id}/roles/{role}/reset_password`
     with `Authorization: Bearer <key>`: Neon generates the password and answers it once (`role.password`) with the
     operations it started. The script writes the role's URL (the owner's direct host and database, the role,
     `sslmode=require`; the password URL-encoded) to its file at once, atomically, 0600, then polls
     `GET /projects/{project_id}/operations/{id}` every 2 s (up to 3 minutes) until each is `finished` or `skipped`
     (`failed`, `error`, `cancelled` stop the run). Last, each role logs in with its file's URL (`SELECT current_user`)
     in process: the file Hyperdrive gets is proven to work. This replaces D224's step-8 question (does Neon accept a
     SCRAM verifier).
  2. **Inputs.** `project_id` and `branch_id` from `.secrets/<env>/neon.json`; the API key from a new file
     `.secrets/<env>/neon-api-key` (0600, one line), refused when missing, empty, not one printable token, or readable
     by group or others. Before any change, `GET …/branches/{branch_id}/endpoints` must list the owner URL's host: a
     `branch_id` of another branch would reset that branch's roles.
  3. **Every run resets both and replaces both files** (unlike D224, which reused them): a reset invalidates the old
     password at once, so a Hyperdrive config made from an older file must be re-created (delete it, `usage-setup <env>
     hyperdrive`, the new ids to `gen` and the admin config). Order: `roles`, then `hyperdrive`. The plan says which
     files it writes or REPLACES and warns about the configs; `hyperdrive`'s "already exists" failure says how to
     re-create one.
  4. **Retries.** 409, 423 (Neon's "operation in progress"), 429 and 503 mean the request wasn't applied: sent again up
     to 8 tries, 2 s × the try apart, each logged with Neon's code and message. A POST whose answer was lost (network,
     timeout) is never re-sent (it may have been applied): the error says so and a re-run resets again. A failure on
     the second role says the first is already reset and written.
  5. **No secret leaves.** The key is only in the request header of an in-process `fetch` (`redirect: 'error'`), never
     an argument or environment variable of a child process; the password is only in the HTTPS answer and the file. No
     response body is printed or put in an error: an error carries the HTTP status and, for a non-2xx answer, only
     Neon's `code` and `message` (an error answer has no new password), trimmed to one line, with the key, the owner's
     URL and password, and every password and role URL received so far removed. A success body without a usable
     password is refused without showing it.
  6. Role passwords are now Neon's format (`npg_` and random letters and digits), so the role files' check
     (`readRoleUrl`, also used by `admin` and `uid-erase`) takes 12–512 characters without whitespace or control
     characters instead of D224's 43 base64url characters.
- Amended 2026-11-05 (user, "yes"): the first real run answered `422 ROLE_PASSWORD_NOT_AVAILABLE` ("cannot update
  password for role without password"): migration 0001's roles had none. The owner now sets a random throwaway in
  the same `ALTER ROLE … WITH LOGIN PASSWORD`, never stored or printed, which the reset replaces within seconds; a
  SQL log can only ever hold a dead password. Rejected: re-creating the roles through Neon's API (dropping them and
  their grants).
- Why: the user's choice of the two ways Neon allows (plain text in SQL, or Neon generates it): no password in a SQL
  statement (statement text can end up in Postgres's and Neon's logs), none typed or pasted, and the password is
  created where it is set.
- Rejected: `ALTER ROLE … PASSWORD '<plain text>'` as the owner (option B: the password in a SQL statement);
  keeping the SCRAM path for PGlite tests only (code no env can use: replaced by a mocked Neon API); re-using the
  files' passwords on a re-run (Neon can't be given them); a personal or organization API key when a project-scoped
  one is possible (it reaches every project).
- Trade-offs: the key can change and delete anything in the project while it exists (Neon's project-scoped keys have
  that scope), so it is revoked after use (`docs/security.md`); a reset drops the endpoint's open connections (the
  API's Hyperdrive pool reconnects; nothing is on the login path); whether Neon's API knows a role created by SQL was
  not documented: if it answers 404 the run stops before any file is written, and the roles can be checked in Neon's
  console (Branches → the branch → Roles).
- Amended 2026-11-05 by D412: a reset that fails after the throwaway's COMMIT sets each role Neon didn't reset
  `NOLOGIN` again (best effort, over a new owner connection, errors scrubbed); the next successful run gives LOGIN back.


Amends: D224
