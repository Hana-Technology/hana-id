### D766. The signed demo and smoke test texts name Journear Passport
- Date 2026-11-12 · Status: **decided by the user 2026-11-12** ("Rename") · Built: `apps/demo/src/requests.ts` (`TEST_MESSAGE`), `src/near-card.ts` (`NEAR_TEST_MESSAGE`, `DEFAULT_TX_TEXT`), `apps/smoke/src/vault-page.ts` (`TEST_MESSAGE_HEX`, `RAW_TEST_BYTES`), `apps/e2e/tests/demo-near-shots.spec.ts`; tests `apps/demo/test/brand.test.ts`, `page.test.ts`
- Decision: "Journear Passport testnet demo: …", "Hello from Journear Passport (a signed NEAR transaction)", "Journear Passport smoke test: …". Users see these texts in the approval popup and on chain. They are arbitrary test payloads, not domain tags, so no address or protocol changes. The smoke auto-approve policy's label (`apps/smoke/policies/demo-auto-approve.json`) is unchanged, because it is the label of a policy already set on chain.
- Address impact: none.

