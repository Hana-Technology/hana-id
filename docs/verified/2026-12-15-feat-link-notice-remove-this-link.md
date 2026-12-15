# Verified on 2026-12-15: `feat/link-notice-remove-this-link`

- `docs/security.md`: the link notice's second answer is "Remove this link" (D1071), the same removal whoever made the link, with no event, alert or mail depending on the reason, checked against `packages/web/src/auth/email-page.ts` `showMemberLink`, `showMemberConfirm` and `packages/web/src/vault/login.ts` `memberNotice` (`{choice: 'remove'}` unchanged) (not merged, not deployed)
- `docs/integration.md`: the member's answers ("Remove this link" then "Sign in to move money out", or then "Yes, remove it": `login_cancelled`, `data.reason: 'link_remove'`, unchanged) checked against `packages/web/src/vault/login.ts` and `packages/web/test/auth/email-follow.test.ts` (not merged, not deployed)
- `docs/architecture.md`: "Clearing" a member's pin starts at "Remove this link", checked against `packages/web/src/vault/login.ts` `MemberRemove` (not merged, not deployed)
- `docs/operations.md`: the hand test's flow C step 5 and the support line name "Remove this link", checked against `packages/web/src/auth/email-page.ts` and `apps/e2e/tests/linking.spec.ts` (not merged, not deployed)
- `docs/roadmap.md`: open decision 9 struck (D1071) and the link notice row's answer and status, checked against D1071 and this branch (not merged, not deployed)
- `apps/e2e/README.md`: `tests/link-notice-shots.spec.ts` saves the "Remove this link" notice and confirmation and Passport Home's member row, checked against the spec run in Chromium on 2026-12-15 (not merged, not deployed)
