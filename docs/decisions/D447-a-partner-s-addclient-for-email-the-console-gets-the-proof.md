### D447. A partner's AddClient for email: the console gets the proof from the issuer over a service binding
- Date 2026-11-09 · Status: decided while building, **a product choice confirmed by the user 2026-11-09** (it softens the spec's "minted for staff only") ·
  Built on `feat/email-login-9`: `apps/email-issuer/src/console-rpc.ts`, `handlers.ts` (`mintPartnerClientProof`); console
  `actions.ts` (`AddEmailClient`, `remove_client` for the email aud); API `owner-actions.ts`, `validate.ts`; console gen `ISSUER`
- Decision: `ConsoleIssuerRpc` (entrypoint, no route, bound only by the console Worker) mints the same client proof as the staff
  route for the owner action the console is building: the scope registered, `action_nonce` current, an active app with email on,
  audited in `email_admin_audit` as `partner-console` (org, actor, request id), 20 per scope and UTC day. A proof binds one scope
  and action nonce and only an on-chain owner's token can use it. The API prechecks the email proof (JWS JSON, the published keys
  and on-chain signer policy, `aud`, `sub`, client-proof nonce) before relaying `propose_change`; a Google proof is refused.
  `remove_client` works for the email client, the last-client rule unchanged. The same entrypoint's `deliverability` gives an app's
  mail counts; the console calls it only after `getApp` confirmed the app is the org's.
- Why: partners enable email themselves (Q20); without this a Hana staff member must mint every partner's proof by hand, and
  "partner console: the email toggle" can't work.
- Rejected: keeping staff-only proofs (a manual step per partner); a public mint route.

