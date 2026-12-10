### D292. `/api/auth/complete` answers with redirects: `/` on success, `/signin#error=<code>` on any refusal
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9` (`sign-in.ts`,
  console-core `SIGN_IN_ERRORS`, the SPA's `/signin`)
- Decision: complete is the target of a top-level navigation (the callback's 303), so it never answers JSON: a refusal
  is `303 /signin#error=<code>` with the pre-flow cookie cleared, the code one of `not_invited`, `invite_invalid`,
  `already_member`, `user_disabled`, `expired` (unknown, used, expired or another browser's handoff), `rate_limited`,
  `internal`. The spec's statuses (403 `not_invited`, 409 `already_member`, …) stay the codes' meaning; the code goes in
  the fragment, so no server or log sees it in a URL. The SPA shows one message per code.
- Rejected: a JSON 403 to a navigation (the browser shows raw JSON); a query parameter (logged with the URL).

