### D393. The vault gives `supportId` only to an SDK of 0.2.0 or later; the lockstep SDK version moves to 0.2.0
- Date 2026-11-05 · Status: decided while building C15 (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); a release step under D72) · Built:
  `packages/core/src/support-id.ts` (`SUPPORT_ID_SDK_MIN`, `sdkAtLeast`), `packages/web/src/vault/vault.ts`
  (`sdkTakesSupportId`), the four packages at `0.2.0` (`scripts/sdk-version.ts`); tests
  `packages/core/test/support-id.test.ts`, `packages/web/test/vault/support-id.test.ts`,
  `packages/web/test/client/support-id.test.ts` · Source: D72, D395
- Decision: the SDK's protocol validators refuse a key they don't know, so a vault (always Hana's latest) that added
  `supportId` to `hana_status`, `hana_login` or `ready` would break every older SDK a partner vendors (a reply it can't
  parse fails the call; a `ready` it can't parse never comes, so every reload would end in `vault_unavailable`). The
  vault reads the `sdk` version of `hana:hello` and adds the field only for `SUPPORT_ID_SDK_MIN` (`0.2.0`) or later;
  older SDKs get exactly the shapes they know. The in-repo SDK moves to `0.2.0` so it receives the field. The approval
  popup (Hana's own page) shows the code for every SDK. On the SDK: `hana.supportId`, the `supportIdChanged` event,
  `useHana().supportId`; the vault keeps the code in the session's IndexedDB record (plaintext, outside the AAD: it
  is not secret), drops a malformed one and never derives one.
- Trade-offs: partners on a 0.1.0 tarball don't get the code until they update (their users still see it in the
  approval popup); a branch that releases 0.2.0 before C15 merges must raise the constant.
- Rejected: adding the field unconditionally (breaks deployed SDKs); a new port method (`hana_supportId`), which an old
  SDK can't call anyway and which splits the session state across two calls.
- Extended 2026-11-05 by D405: the same gate (`API_REQUEST_ID_SDK_MIN`, also 0.2.0) adds the API answer's
  `requestId` to a port error's `data`.

