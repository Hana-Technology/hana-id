### D589. Hana's own org in the ledger is the manifest's `hanaOrgId`, else `org_legacy`
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`packages/env/src/schema.ts` `hanaOrgId`, `apps/api/scripts/gen-wrangler.ts` → var `HANA_ORG_ID`, `apps/api/src/home/billing.ts` `hanaOrgId`)
- Decision: D461's "Hana's internal org" is an org of kind `internal` that staff create in the admin console, named in the env's manifest as `hanaOrgId`. `gen` writes it as the API var `HANA_ORG_ID`. Without it (sandbox-dev today) the events Hana pays for go to `org_legacy`, which no partner can read and no statement bills.
- Why not a fixed id: org ids are generated, and an internal org lets staff read Hana's own Home usage in the admin like any org's.
- For the user: create the internal org and add its id to `envs/<env>.json` before turning capture on, so Hana's Home usage isn't mixed with legacy scopes' rows.

