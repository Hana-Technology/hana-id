### D221. What one usage event covers, and when it is opened and closed
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/usage/event.ts`, `handlers.ts`, `login.ts`,
  `vault/endpoints.ts`) · Source: spec "Usage capture"
- Decision: the event opens once the request passed the gate (for `/v1/vault/unlock`: the vault gate, app, origins and
  the vault's IP and app limits; for owner actions: the owner check) and closes in `done` with the response, so every
  answer after the gate is exactly one event and the per-IP 429 of the gate is none. A handler that throws past its
  gate records `500 internal`, as the router answers. The export window's `/v1/login` is a `login` event (with a uid).
  `ckd_failed` is a rejected, relayed event (no longer "counts as a session"). An owner action's `org_id` is read from
  `scopes` after the response, `org_legacy` for a scope the hot DB doesn't hold or when D1 can't be read
  (`usage_org_unavailable`). A code that isn't the event shape's `^[a-z][a-z0-9_]{0,63}$` is recorded as `internal`.
- Why: the gate is where the spec draws the line ("requests that passed appGate"); one place to close the event
  (`done`) means no response path can forget it; a relayed owner action must reach the ledger for the nonce check
  even when its scope has no app.


Superseded by: `apps/api/src/home/login.ts`: True of the app-gated endpoints and owner actions; a Home derive is recorded only once it reaches the relay (D585) (was: D221: every answer past the gate is one usage event)
