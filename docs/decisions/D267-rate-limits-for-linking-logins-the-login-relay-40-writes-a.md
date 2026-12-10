### D267. Rate limits for linking logins: the login relay 40 writes a minute per IP, google-match 120 per 10 minutes
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/login-relay.ts` `RELAY_WRITES_PER_IP_MINUTE`,
  `RELAY_MAX_BODY`; `apps/email-issuer/src/limits.ts` `IP_MATCH_LIMITS`; core `RELAY_MAX_PLAINTEXT_BYTES`) · Source:
  the batch 8b review (G-M3, G-L7)
- Decision: a Google login of an app with email writes about 5 relay slots (the token, the access token, a notice, an
  answer, the last word; a consent, code or proof round adds two), so 10 writes a minute per IP refused the second
  such login behind one NAT. The relay takes 40 writes a minute per IP (about eight linking logins); reads stay 120.
  google-match takes 120 per IP per 10 minutes (was 30): each call needs a genuine Google ID token committed to a
  session and that account's live access token. The relay body cap is 12 KiB (was 8) and every relay value's
  plaintext at most 9000 bytes, so one-request mode's largest valid payload (a 4096-character ID token, a
  2048-character access token, case B's proof, the timings) always fits; a larger value is refused before it is
  encrypted.
- Rejected: per-login relay budgets (the relay doesn't know which slots belong to one login, by design).

