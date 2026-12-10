### D420. The admin console never offers an action that can't work; errors in plain words; confirmations in the page
- Date 2026-11-06 · Status: **asked for by the user** ("the admin console UI/UX don't look very good … straightforward /
  no nonsense / least confusing and most user friendly", after an invite into `org_legacy` answered `forbidden:
  org_legacy has no members`); the design choices decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) with the screenshots · Built on
  `feat/admin-ux-redesign` (`apps/admin/public/`, tests `apps/admin/test-spa/ux.test.ts`) · Number note: first
  written as D419; renumbered D420 at the merge of `origin/develop`, which took D419 (`feat/env-alert-label`)
- Decision: the staff SPA follows the rules in `apps/admin/README.md` "UI principles": (1) an action the API would
  refuse isn't offered: Legacy apps (`org_legacy`) shows no members, invites, owner grants, freeze or app form, says
  why in one line and offers "Invite a new partner" and, per scope, "Move to an organisation" (the same `POST
  /api/scopes/:scope/assign {orgId}`; it works when each Google-account (`Owner::Oidc`) owner of the scope on chain is
  an owner of the target organisation, a scope owned only by a NEAR account moving freely; else `scope_conflict`,
  said in those words); an organisation without a security contact gets no "Create an app"; a statement with
  blockers can't be issued; (2) every API error is mapped from its code to a title and what to do next,
  the server's own message under it and the code small for support; (3) a destructive or guarded action is confirmed
  in the page (a strip with what will happen, the action's own label and Cancel, Escape cancels), never a browser
  dialog; (4) the nav is grouped by task (Partners, Support, Security, Money, System), each page has one header with
  at most one primary action, and internal ids are shown small under names, never as the headline.
- Unchanged: every route, request body, CSRF header and the Access flow; what is audited; the Users detail at
  `/users/open` from memory and the Support ID lookup out of the URL and storage; nothing new in `localStorage`; the
  CSP and the text-only DOM (source checks in `scripts/test/gen-wrangler.test.ts`).
- Why: two staff run onboarding and support from this console; a raw `forbidden: …` or a browser dialog without
  context costs them a guess, and the old org page offered an invite form on an org that has no members.
- Alternatives: (a) keep the forms and improve the error text only: staff still try what can't work. Not done. (b) A
  client-side copy of the API's rules for every action: duplicated rules drift. Only the refusals the screen can know
  from data it already has (org_legacy, no security contact, statement blockers) are mirrored; everything else is
  left to the server and its error mapped.

