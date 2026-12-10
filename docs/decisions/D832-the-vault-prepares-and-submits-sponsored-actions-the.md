### D832. The vault prepares and submits sponsored actions; the signatures never go to the partner page
- Date 2026-11-17 · Status: the vault submits decided by the user 2026-11-17 (the shared spec); the API's enforcement
  decided while building, **confirmed by the user 2026-11-18** · Built (API side; the vault's is WP3): `apps/api/src/origins.ts` (`HANA_CALLERS`,
  `PARTNER_ENDPOINTS`), `apps/api/src/evm/sponsor.ts`, `sponsor-status.ts`; tests `apps/api/test/evm-sponsor.test.ts`
  ("the gate"), `test/origins.test.ts`.
- Decision: `POST /v1/evm/sponsor/prepare` and `POST /v1/evm/sponsor/send` are callable only from the vault
  (`VAULT_ORIGIN` with an `x-hana-parent-origin` in force for the app), never from a partner page: the Execute signature
  and the EIP-7702 authorization exist only in the vault and the API. `GET /v1/evm/sponsor/status` (no signature, no
  chain read) is the partner page's and the vault's. All three are behind the app gate kind `evm-sponsor`.
- Why: a partner page holding a user's authorization could submit it elsewhere or race the vault; keeping both
  signatures inside Journear's origin means the page only ever sees the result (the hash). The Origin header is still
  forgeable by a script, so this is not what bounds a spender: the account's signature, the allowlist and the limits
  are (D847).
- Rejected: prepare from the partner page (the SDK has nothing to do with its answer; it would open chain reads to any
  page holding the key).
- Address impact: none.

