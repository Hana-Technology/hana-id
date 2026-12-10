### D669. A malformed `EMAIL_ISSUER_URL` serves `/home` without the issuer's origin
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `apps/api/src/pages/host.ts` · From H10's security review (Low 6) · Amends D622
- Decision: the auth Worker serves `/home` with the policy minus the issuer's origin (never a looser one) instead of a 503; Google sign-in works, and the email sign-in, whose request the policy blocks, says the service can't be reached. The page can't learn the Worker's settings, so it doesn't hide the email button: the build's own `emailIssuerUrl` and the API's `emailSignIn` decide that. `/login/email` still answers 503.
- Amended 2026-11-10 (the user): `GET /v1/home/config` answers `emailSignIn: false` when the API's own `EMAIL_ISSUER_URL` (from the same manifest value) isn't an http(s) URL, so the page doesn't offer email then.

