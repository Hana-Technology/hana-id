### D230. `{…}/v1/email/*` reaches the issuer without the API: its own `workers.dev` URL on sandbox-dev, a zone route in production
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`packages/env/src/email-issuer.ts` `url`, `workersDevIssuerUrl`,
  `emailIssuerUrl`, `emailJwksUrl`; `scripts/lib/email-issuer.ts` init; the watchdog's default `jwksUrl`) · Source:
  D199 "Open for batch 6"; D123 Q5 ("the issuer under `{apiUrl}/v1/email`")
- Decision: the manifest's `emailIssuer.url` names the origin the issuer Worker is reached at; it serves
  `{url}/v1/email/*` and its `iss` is `{url}/v1/email`. Absent, it is the API's URL and a Cloudflare route on the API's
  zone sends `/v1/email/*` to the issuer Worker (production: the more specific route wins over the API's, and the API
  Worker never runs for those requests). On a `workers.dev` API (sandbox-dev) there is no zone to route on, so `url` is
  required and must be the issuer's own `https://<issuer Worker>.<the API's subdomain>.workers.dev` (the schema checks
  it; `email-issuer init` writes it). sandbox-dev's `iss` is therefore
  `https://hana-id-email-issuer-sandbox-dev.tingtc.workers.dev/v1/email`, set on chain by `set_issuer` in batch 6's deploy.
  The API serves nothing under `/v1/email/` (404, as today). Consequences: batch 8's `/login/email` CSP gets
  `connect-src` the issuer origin (the spec already says "connect-src {issuer origin}"), the vault's `google-match` call
  goes there, the watchdog's default `jwksUrl` follows `emailIssuer.url`, and the issuer's Access application and
  SendGrid webhook are configured on that URL.
- Why: an address and a code are personal data and a login credential; D199 asks that they never pass through the API
  Worker's memory. With a route or a separate origin they reach only the Worker that needs them. `iss` is in no path,
  so moving it later costs a `set_issuer` (it keeps up to 4 values), never an address.
- Rejected: a service binding from the API with a no-logging pass-through (the bodies still cross the API isolate, and
  any later change to the API's logging or error paths could capture them; the API would also hold the issuer's
  availability); a redirect from the API (the browser still sends the body to the API first); the issuer on a custom
  domain for sandbox-dev (none is set up; the workers.dev URL gives the same property for free).
- Amended 2026-11-04 by D269: the address still reaches only the issuer Worker, which now also keeps the verified
  address in its own D1 (`user_emails`), read by Hana staff only (`admin user:list` / `user:find`).


Superseded by: conversation 2026-11-04: The issuer keeps each identity's verified address in its own D1 (`user_emails`, `user_email_apps`), for Hana staff only (`admin user:list` / `user:find`); partners never see it; the screens say Hana keeps it with the account and doesn't share it with the app (D269) (was: Hana stores no end-user email address; the Google email is handled transiently, only its HMAC kept (D25 and D96 amended, D119, D230); the screens say "it isn't kept" (D264))
Superseded by: branch `feat/account-migration`: An `emailIssuer.url` on another host is the issuer's own Custom Domain (a dev env on custom domains); the zone route stays production's way (D404) (was: The email issuer is reached at its own `workers.dev` URL on a `workers.dev` env, else under the API's URL by a zone route (D230); `gen` gives an `emailIssuer.url` on another host neither a route nor a `workers.dev` URL)
