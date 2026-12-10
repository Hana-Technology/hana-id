### D405. The vault puts the API answer's request ID in a port error's `data.requestId`, for an SDK of 0.2.0 or later
- Date 2026-11-05 · Status: decided while building C15's follow-up (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on
  `feat/sdk-error-request-id`: `packages/core/src/api-request-id.ts` (`API_REQUEST_ID_RE`, `isApiRequestId`,
  `apiRequestIdOf`, `API_REQUEST_ID_SDK_MIN`), `packages/web/src/vault/errors.ts` (`VaultError.requestId`,
  `fromRequest`, `toProtocol(withRequestId)`, `apiErrorToVault`), `vault/login.ts` (`LoginChain.noteAnswer`, `traced`;
  the relay read's refusal, `linkedApiError`), `vault/vault.ts` (`sdkTakesRequestId`, `replyError`,
  `revokeOtherDevices`, `identityError`), `packages/web/src/client/errors.ts` (`HanaError.requestId`, `HanaError.from`,
  `toProviderRpcError`, `toSwkError`), `apps/demo/src/{errors,diagnostics,page}.ts`; tests
  `packages/core/test/api-request-id.test.ts`, `packages/web/test/vault/request-id.test.ts`,
  `packages/web/test/vault/linking.test.ts` (the `/v1/link` refusal), `packages/web/test/client/request-id.test.ts`,
  `packages/react/test/{hooks,identity}.test.tsx`, `apps/demo/test/{errors,diagnostics,page}.test.ts`,
  `apps/e2e/tests/persistence.spec.ts` (the real API's 410 and its `x-request-id`), `apps/e2e/tests/login.spec.ts`
  (`token_has_pii` has none) · Source: build plan C15's open follow-up, D393, D394 · Number: D405 because branches in
  flight when written may take D401–D404 (D403 the highest on `develop`); renumber at merge if another branch took it.
- Context: the usage ledger keeps a user's uid on ok events only, so a failed request is found by its request ID
  (C15, D394), and the SDK's errors carried none: a partner had nothing to escalate with.
- Decision:
  1. **Which errors.** A port error that came from an API answer: the answer's own refusal (`apiErrorToVault`, and the
     vault's own mappings of one: `revokeOtherDevices`' `share_not_fresh` and gone share, `hana_identityToken`'s
     refusals, `/v1/link`'s `link_refused`, the login relay's 403/410), and any error the login's chain step ends with
     after one (a resend refused again, a recovery that gave up: `session_consumed`, `derive_failed`,
     `api_unavailable` after a timeout's poll or a re-sync). The chain keeps the latest API call's request ID when it
     failed with an answer and clears it on a success or a network error, so what it names is the answer the failure
     followed. Never: a check in the vault, a cancel or the login's own end (an aborted chain is not marked; the abort
     error is a shared object), a network failure, a NEAR read, Google's or the email issuer's answers (not in the
     ledger), the background calls (shares, touch, the wallet record), a dormant session the API won't unlock (it ends
     as `sessionExpired`; the request that woke it fails `4100` as before). Signing calls no API; key export's errors
     stay in the export window.
  2. **Only a request ID.** `API_REQUEST_ID_RE`, 8–64 of `[A-Za-z0-9-]`: what apps/api sends (a cf-ray or a UUID) and
     within what the lookup takes (`[A-Za-z0-9_-]{8,128}`). Anything else is dropped, never a reason to change the
     error; nothing else of the API's body is added (its message and details stay out, as before). The SDK checks again
     (`HanaError.from` drops a malformed `requestId` from `data`).
  3. **The gate.** The vault adds `data.requestId` only when the hello's `sdk` is `API_REQUEST_ID_SDK_MIN` (`0.2.0`) or
     later (`sdkAtLeast`, D393's mechanism; its own constant, equal to `SUPPORT_ID_SDK_MIN` because both ship in the
     unreleased 0.2.0). An older SDK's error parser doesn't check `data`, so the field wouldn't break it; the gate keeps
     D393's rule (an SDK gets exactly the shapes it was built against: a partner comparing `data` keeps working).
  4. **On the SDK.** `HanaError.requestId` (null without one); the EIP-1193 provider's `data.requestId` beside
     `data.code` for a string code (a numeric code passes `data` through, so the same key); the SWK module's `ext[1]`.
     React needs nothing of its own (`useHana().error` and `useIdentityToken().error` are HanaErrors).
  5. **Not in `hana_status`.** Status is session state; request IDs are per call, and a success is already found by
     the Support ID (its ok events carry the uid). Partners keep the IDs of the errors they get; the demo's *Copy
     diagnostics* has each error's `requestId` and `requestIds`, the latest five distinct ones.
- Why: the partner escalation the Support ID lookup expects (Support ID plus request IDs) needs the IDs in the place a
  partner already handles: the error.
- Rejected: a recent-request-IDs list in `hana_status` or the SDK (more protocol and vault state for no lookup gain);
  attaching the operation's latest API request ID to every error it ends with (a cancel or a vault check after an
  earlier answer would name a request that didn't cause it); forwarding the API's message or its whole body (free
  text: only codes and checked fields reach the partner page); no gate (D393's rule).
- Trade-offs: an SDK before 0.2.0 gets none (no partner uses one yet); a failure after a network error names no request
  even when an earlier attempt was answered.

