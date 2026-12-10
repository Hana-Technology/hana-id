### D127. Partner identity token: the spec's recommendations, all 16 questions
- Date 2026-10-30 · Status: confirmed by the user; build steps 1–4 (no email claim) built on `feat/identity-token-1`
  (D170–D175) · Source: `docs/identity-token-spec.md` open questions
- Decision: `sub` per scope (`"u1_"` + HMAC with a separate, never-rotated `IDENTITY_SUB_KEY`); ES256; minted by the
  API Worker; mainnet key in AWS KMS (non-exportable, own IAM user, D121's account; a Worker secret on testnet and
  `local*` only); lifetime 1 h capped at the session's end, `maxAgeMs` for fresher proof; email asked once per app at
  the first login in the Hana popup, always optional (no mandatory setting in v1), `requestEmailSharing()` to ask
  again; wallet addresses proven by a signature from each address's key once per session (no server registry);
  tokens on for every app (the email claim opt-in); no introspection endpoint; no cookie on the partner's domain;
  `login_methods` only (no `amr`/`auth_time` yet); trust by JWKS URL with optional pinned thumbprints and a watchdog
  pin check; `iss` = `{apiUrl}/v1/identity` on sandbox-dev and a stable Hana hostname in production, fixed before
  any partner goes live; a new `sid` at every interactive login.
- Why: each question's trade-offs are in the spec. Optional email sharing never affects which wallet a person gets
  (linking is D119/D122, from Google's verified address read transiently inside Hana).


Superseded by: merged at 41e8f9c; `docs/email-sharing-spec.md`: A three-value app setting (`off` default / `on_request` / `at_login`), per app × account, a stored copy for the dashboard, re-ask for a second linked address, search only over shared addresses (D411); built as D438–D443 (was: D127 Q6/Q7: email sharing asked once per app at first login, for apps with the email claim on)
