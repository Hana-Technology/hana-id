### D296. What partners see: staff as `hana`, no `sub`, no network data; the audit merged by time with a two-part cursor; frozen orgs read-only
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9` (`apps/console/src/bff.ts`,
  console-core `partner.ts`)
- Decision:
  - The partner views (console-core `partner.ts`) carry no staff Access subject or staff address (an actor, inviter or
    `added_by` that isn't a `usr_…` id is `hana`), no Google `sub` (members' or actors'), no IP prefix and no hash. The
    audit's console rows keep `country`; `audit_log.ip_prefix` and the session network data stay staff-only (D93).
  - `GET /api/orgs/:org/audit` merges the org's `audit_log` rows with `ConsoleRpc.listChanges`, newest first by time,
    each source in its own `seq` order, 50 a page; the cursor is `<audit seq>.<change seq>`, each an exclusive bound,
    so no row is skipped or repeated. Rows of one request share the `requestId` and sit together.
  - `GET /api/me` lists every membership whose org's `required_hd` matches the session's `hd`, frozen orgs included
    (read-only, shown as frozen); signing in needs at least one such membership in an **active** org (so C7's "freezing
    their only org ends their sessions" also keeps them out).
  - Any org the member can't use answers `404 not_found`, the same as an unknown org.
- Rejected: listing `sub` for owners (C10's on-chain owner checks are the API's); a single merged sequence number (the
  sources are two databases).

