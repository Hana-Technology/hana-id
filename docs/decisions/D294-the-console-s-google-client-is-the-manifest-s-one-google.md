### D294. The console's Google client is the manifest's one `google` console audience; the console route is on by config
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9`
  (`apps/console/scripts/gen-wrangler.ts` `consoleGoogleClientId`, `placement`; `apps/console-auth/scripts/gen-wrangler.ts`)
- Decision:
  - `CONSOLE_GOOGLE_CLIENT_ID` is the single `["google", …]` entry of `consoleAudiences`; `gen` refuses none or several
    (no field is added to the manifest). The callback requires `aud` (and `azp`) to equal that client, not just any
    console audience: the token comes from the console's own exchange for that client.
  - The route: `workers_dev: true` only in a dev env (`local*`/`sandbox*`) and only when the origin is the Worker's own
    `<workerName>.<subdomain>.workers.dev`; otherwise a Custom Domain route on the origin's host; `preview_urls: false`
    always. The same for console-auth (`console.authOrigin`, `authWorkerName`). Neither Worker records invocation logs
    (the URLs carry the handoff code and Google's `code` and `state`).
  - The Google endpoints are code constants, never vars, so no config can send the code and the secret elsewhere.
- Rejected: a new `console.googleClientId` manifest field (one more thing to keep equal to `consoleAudiences`).

