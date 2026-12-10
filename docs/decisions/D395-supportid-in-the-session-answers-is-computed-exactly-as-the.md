### D395. `supportId` in the session answers is computed exactly as the directory stores it, from the session's own account root
- Date 2026-11-05 · Status: decided while building C15 (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: `apps/api/src/directory/store.ts`
  `sessionSupportId`, `login.ts`, `handlers.ts`, `link-precheck.ts` `autoLinkRoot`; the vault, the approval popup and
  the SDK (D393, `docs/integration.md`) · Source: D276 (as amended 2026-11-05), D346 ("it must come from the API")
- Decision: the `/v1/login` and `/v1/sessions` 200 answers carry `supportId` (`HANA-XXXX-XXXX`), additive and optional,
  computed with `directoryUser` (the function every directory write uses), so it is the `end_users.support_code` of
  that user by construction (tested against the stored row). The account root: for `/v1/sessions` the chain's new
  session path; for `/v1/login` the standing read (a member's root, else the identity) and, with an automatic link,
  the root the link precheck judged (case A: the link identity's account root, which the session identity joins;
  cases B and C: the session identity's). Left out when either key is missing or malformed (a code nothing could
  resolve) or when the login's standing is only the fail-open guess (a member's root unknown). The vault keeps it
  with the session and shows it; it never computes one.
- Why: a code shown to a user that staff then can't find is worse than none.
- Rejected: computing it in the vault (needs `IDENTITY_SUB_KEY`, D346); returning the User ID too (the partner's
  backend already has it from the identity token; the popup needs only the short form).

