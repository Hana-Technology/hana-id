# Verified on 2026-12-22: `feat/one-wallet-1e-server`

- `docs/api.md`: `/v1/link`'s body, order, answers and switch states against `apps/api/src/links.ts` and `test/one-wallet-link.test.ts`; `verify`'s `link_pending` against `apps/email-issuer/src/handlers.ts`; sign-ins waiting for one account and `unread` against `apps/email-issuer/src/one-wallet.ts`; the counts against `apps/api/src/one-wallet.ts` and `one-wallet-job.ts` (not merged, not deployed)
- `docs/security.md`: the check on an added sign-in, the account without a wallet and the waiting link against the same files and their tests (not merged, not deployed)
- `docs/architecture.md`: "Explicit links" and "One wallet per person: the API's side" against `links.ts` (not merged, not deployed)
- `docs/operations.md`: what must be live before the switch goes on; what the counts mean; the `unmarked_wallet` alert that can come twice, against `apps/api/src/one-wallet-job.ts` (not merged, not deployed)
