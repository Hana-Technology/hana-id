### D275. The admin console's Users screen reads the user directory through a read-only, self-auditing RPC on the issuer
- Date 2026-11-04 · Status: **confirmed by the user** (2026-11-05, with the amendments below) · Source: D269 ("the
  admin console's Users page later (batch C)") · Written: `docs/batch-c-spec.md` "Users and Support ID" (data path,
  Users screen, what partners never see, tests, Q26); build plan C8b · Built: branch `feat/batch-c-8b` (C8b; not
  merged, not deployed; the build's own readings D388–D392)
- **Amendments by the user (2026-11-05)**, otherwise as recommended below:
  - **The support-ticket reference is required to open a single user's detail** (`get`, and any call that returns
    one identity's full record), and **optional for list and search views** (`search`, list pages). Every call is
    still audited in `email_admin_audit`, with the ticket when given and never an address in the audit row.
  - **The per-staff budget as proposed, provisional**: at most 500 identities an hour and 2 000 a day per staff email;
    past that the call answers `rate_limited` and the security alias is emailed (the admin Worker's existing alert and
    email path, under its call-budget rules, D380). The numbers are named constants (console-core
    `DIRECTORY_ROWS_PER_HOUR`, `DIRECTORY_ROWS_PER_DAY`).
  - **The admin screen also shows the user's wallets, User ID (`u1_…`), Support ID and internal `hu_…`** from the wallet
    directory through the API's AdminRpc (admins see email and wallets, D310), joined by provider and sub.
  - Confirmed as recommended: `DirectoryRpc` with no route, bound only by the admin Worker as `ISSUER`; read-only
    methods (`search`, `get`, `auditSince`; `byUid` not built: D346 dropped the uid it would read); the source test;
    the issuer's own JWT check as the actor; the audit row in the same D1 batch as the read; issuer migration 0003; the
    search filters and the detail's fields; "chain unavailable", never a guess; the unverified-claim warning and
    never a default target; no CSV export; nothing for partners, with tests that enforce it.
- Recommendation:
  - **Data path.** The issuer exports `DirectoryRpc`, a `WorkerEntrypoint` with no route that only the admin Worker
    binds (`ISSUER`). It has read methods only (`search`, `get`, `auditSince`; `byUid` with D276). A source test
    holds the module to `SELECT`s on `user_emails` and `user_email_apps` and forbids imports of the signer, key,
    challenge and mail modules.
  - **The issuer checks the staff member.** Each call carries the staff request's Access JWT, which the issuer
    verifies itself (admin application `aud`, team domain, staff list) and uses as the actor. Each call also writes
    its `email_admin_audit` row in the same D1 batch as the read, with a required ticket and no address in it.
    Issuer migration 0003 adds the actions and a `detail` column.
  - **Budget.** Each staff email gets at most 500 identities an hour and 2 000 a day (provisional). Past that, the
    call answers `rate_limited` and the security alias is emailed.
  - **Features**:
    - Search by address (exact, or a substring of at least 3 characters), provider, app, sub and "unverified only".
    - The detail shows the address, provider, sub, verified and hosted flags, first and last seen, and the apps. It
      also shows the on-chain path per scope, and for a linked member the account root, read live with
      `get_identity` and `get_account`. A failed read shows "chain unavailable", never a guessed path.
    - Unverified Google claims carry the CLI's warning and are never a match's default target.
  - **No CSV export.** Bulk reads stay with `admin user:list --json`.
  - **Partners get nothing.** No binding in the console, no `ConsoleRpc` field, no SDK or `/v1` field, nothing in
    the partner feed.
- Why: the issuer is the directory's only writer (D269), so a narrow read entrypoint keeps it so. Checking the JWT at
  the issuer means a compromised admin Worker reads only what staff requests let it read, and those reads are
  audited where the data lives. This is D251's direction (a narrow RPC instead of a broad D1 binding).
- Main trade-off: more code in the Worker that holds the signing keys and `K_sub` (mitigated: no route, the source
  test, additive methods), and the issuer must deploy before the screen.
- Alternatives:
  - (a) **An issuer D1 binding in the admin Worker.** Simplest, but D1 bindings are read-write and cover the whole
    database. A bug or compromise there could write `email_hints` (which automatic linking reads, D266),
    `email_suppressions` or the audit, and read with no audit row. Not recommended.
  - (b) **Move the directory into a D1 of its own, bound to both Workers.** This keeps the hints out of the admin
    Worker's reach. The admin Worker could still rewrite rows and mislead support, reads go unaudited, and there are
    two writers. Cheap now (0002 isn't applied on sandbox-dev), but not recommended.
  - (c) **The admin Worker calls the issuer's Access-protected HTTP routes.** This puts an address-serving route on
    the public internet. Not recommended.
  - (d) **A CSV export**, capped (e.g. 1 000 rows), audited and emailed to the alias. Useful for partner-wide
    analysis, but one click takes out a slice of the directory. Not recommended for batch C; the CLI covers one-off
    needs.
- Also: the batch C spec's Support ID line ("no email or Google account") and "Hana stores contact details only for
  partner members, security contacts and billing contacts" were rewritten. They now read as statements about
  partners and about whom Hana contacts, consistent with D269.


Superseded by: `apps/email-issuer/src/directory-rpc.ts`, migration 0003: Required to open one identity (`get`); optional for a search or list page; every read audited either way (D275 as confirmed 2026-11-05) (was: Every DirectoryRpc call carries a required ticket (spec "Data path", D275 as proposed))
Superseded by: `packages/console-core/src/directory.ts`, `apps/email-issuer/src/rate-limiter.ts`, `src/directory-alert.ts`, `src/directory-rpc.ts`, `apps/admin/src/users.ts`, `public/app.js`: At most 300 records in any 5 minutes (a sliding window, refused with when to try again, nobody emailed); the UTC day's count only alerts: past 2 000 the issuer emails the alias once that day from the staff member's limiter object (retried for about a day, a visible failure if it never goes) and reads go on, so a staff session reads up to 86 400 a day instead of 2 000; each staff member sees their own counts on Your account (D951, the Tech Lead 2026-12-02, for the testnet stage) (was: D275 and D390 (and D947's arithmetic): each staff member capped at 500 user records an hour and 2 000 a UTC day, a read past either refused and the security alias emailed `directory_budget`)
