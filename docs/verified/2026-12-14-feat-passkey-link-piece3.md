# Verified on 2026-12-14: `feat/passkey-link-piece3`

- `docs/architecture.md`: "Automatic linking" (case B's sentence for `root: 'passkey'`, `use_email` for a passkey root) and "A backup opens the passkey wallet" (no automatic link, D1061: the issuer, the API precheck and `judgeLink`) checked against `decide.ts`, `handlers.ts` `handleVerify`, `link-precheck.ts`, `email-page.ts` `showGoogleWallet` and their tests (not merged, not deployed)
- `docs/security.md`: the issuer's row for a passkey root and the D1061 row and known limit of "A backup opens the passkey wallet" checked against `decide.ts`, `link-precheck.ts`, `judgeLink`, `passkey-root.test.ts`, the contract test `auto_link.rs` (not merged, not deployed)
- `docs/api.md`: `verify`'s optional `root`, google-match's `linkable` for a passkey root and `/v1/login`'s `409 link_refused` `passkey_root` checked against `handlers.ts` and `link-precheck.ts` (not merged, not deployed)
- `docs/operations.md`: "No automatic link into a passkey wallet (D1061)": inert while no manifest has the `passkey` block, any deploy order, no migration or contract change (not merged, not deployed)
- `apps/email-issuer/README.md`: `src/decide.ts`'s line (the passkey-root rule) checked against the code (not merged, not deployed)
