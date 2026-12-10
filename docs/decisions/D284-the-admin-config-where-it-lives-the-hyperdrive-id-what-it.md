### D284. The admin config: where it lives, the Hyperdrive id, what it binds in C8
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/scripts/gen-wrangler.ts` · Source:
  spec §Topology (admin routes), §Bindings, build plan C8
- Decision:
  - `admin.origin` on `https://<admin.workerName>.<subdomain>.workers.dev` gives `workers_dev: true` in a dev env
    (`local*`/`sandbox*`, not mainnet) only, with Worker-level Access to be turned on in the dashboard (D75); any other
    https host gives a Custom Domain route and `workers_dev: false`; a production manifest on workers.dev is refused.
    `preview_urls: false` always.
  - `--admin-hyperdrive-id <id>|off` binds `USAGE_DB` to the admin config (`hana-id-usage-admin-<env>`); kept from an
    existing config of the same Worker; required on a production manifest; `off` allowed in dev envs.
  - C8 binds `API` → `AdminRpc`, `CONSOLE` → `StaffRpc`, `USAGE_DB`, `ASSETS`; **no R2 yet** (`STATEMENTS` and
    `EXPORTS` are C12's) and no `RELAYER_ACCOUNT` (the nonce check, C12). Vars add `APP_CHANGE_DELAY_MS` and
    `OWNER_GRANT_DELAY_MS` (only the notices' wording) and `STAFF_EMAILS` as JSON.
- Why: nothing half-wired; the spec allows workers.dev only for a dev env without a Hana zone.


Superseded by: `scripts/lib/access-setup.ts`; docs/operations.md "Admin Worker" step 1: `sandbox*`: Google, exact emails only; every env's application and policies made and checked by `access-setup <env>` from the manifest, a hostname application on workers.dev (D409) (was: sandbox-dev's admin Access: the GitHub team `hana-admins` plus exact-email Google rules (D88), the workers.dev Worker-level toggle turned on in the dashboard (D284), the policy and AUD by hand)
