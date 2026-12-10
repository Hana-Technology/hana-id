# Verified on 2026-12-10: `fix/sdk-signout-mark`

- `docs/architecture.md`: the "Logout (default)" row: the SDK's page-side sign-out mark, the replay at the next client's start and `hana_logout` posted at `connected` (D1020), checked against `packages/web/src/client/client.ts` (`logout`, the constructor, `#onReady`), `sign-out-mark.ts`, `vault-connection.ts` (`requestConnected`) and `packages/web/test/client/sign-out-mark.test.ts`.
- `docs/security.md`: "Logout is local first", residual (vi): what SDK 0.7.0 closes, what the mark is and who can write it, and what is left (older SDKs, refused storage), checked against the same code and `apps/e2e/tests/evm-disconnect-reload.spec.ts`.
- `docs/integration.md`: the 0.7.0 release notes: the line on sign-out holding across a reload and the localStorage entry, checked against `packages/web/src/client/sign-out-mark.ts`.
- `packages/web/README.md`: the `hana.logout()` paragraph: the localStorage note since 0.7.0, checked against the same code.
