### D307. The files Worker's placement follows `files.origin`, like the page Workers; on workers.dev it must be its own name
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/files/scripts/gen-wrangler.ts`
- Decision:
  - A `<files.workerName>.<subdomain>.workers.dev` origin is allowed in `local*`/`sandbox*` envs only (D93), with
    `workers_dev: true`. Any other https host gets a Custom Domain route. A loopback origin is `wrangler dev`'s.
  - Preview URLs are always off.
  - The config is `LOGOS` and `FILES_ORIGIN` only: no secret, D1, Hyperdrive, service, assets or cron (snapshot
    tests, and the console's cross-Worker test: only the console and the files Worker bind the logo bucket, only
    the console binds Images).
  - `gen` refuses a workers.dev hostname whose first label isn't `files.workerName`, since that label is the
    Worker's name there.
- Rejected: a route on the API Worker (D66: one thin Worker per extra Hana origin).

