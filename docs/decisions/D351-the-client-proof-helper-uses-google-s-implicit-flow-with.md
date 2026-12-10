### D351. The client-proof helper uses Google's implicit flow with `scope=openid`, not Google Identity Services
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10` (`apps/console/src/scopes.ts`
  `helperHtml`, `helperRoute`) · Source: spec "On-chain owner actions" step 3 ("it loads GIS with that nonce")
- Decision: the downloaded helper (a self-contained page, `Content-Disposition: attachment`, the client id, scope and
  client-proof nonce at the scope's current `action_nonce` inside it) sends the browser to Google's authorization
  endpoint with `response_type=id_token`, `scope=openid`, the nonce and `prompt=select_account`, the page's own address
  as `redirect_uri`, and shows the returned token (after checking its `aud`, nonce and claim names) to copy. The partner
  registers the page's address as a redirect URI of their client while they use it.
- Why: GIS ID tokens always carry `email`, `email_verified` and a name, which D274 refuses on chain; the implicit flow
  with `scope=openid` is the only browser-only way to an openid-only token (the vault does the same). The proof is good
  only until the scope's next owner action (the nonce moves), which the page says.
- Rejected: GIS (every proof refused); the console serving the page (the spec: the proof must come from the client's
  own origin, and the console never serves it).

