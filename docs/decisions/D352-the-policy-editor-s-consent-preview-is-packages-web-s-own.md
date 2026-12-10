### D352. The policy editor's consent preview is packages/web's own renderer, fed by a console check route
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10`
  (`apps/console/web/src/pages/Consent.tsx`, `src/policy.ts` `policyCheckRoute`, `writes.ts`) · Source: spec "Policy and
  raw-signing input rules" ("the editor shows the consent screen as users will see it (`render-consent.ts`, …)")
- Decision: the SPA imports `packages/web/src/auth/render-consent.ts` and `dom.ts` by relative path (no new package
  export; the SDK's tarballs are unchanged) and mounts the DOM it builds (text nodes only) in a container. The policy it
  shows is the one the console validated: `POST /api/orgs/:org/apps/:app/policy/check {policy}` (owner, writes nothing,
  not in the spec's route table) runs `@hana-id/core/policy`'s validator at the app's session TTL and answers the
  canonical policy, its `policyId` and label, or `policy_invalid` with the problems. `policy.set` validates again
  before the sign-in and the API a third time.
- Why: a copy of the consent screen would drift from what users see; the validator stays out of the SPA's bundle.
- Rejected: a React copy of the consent screen; validating only in the browser (the vault's validator would ship in the
  console bundle and the server would still have to check).

