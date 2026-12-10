### D277. Batch C6 meets the claim allow-list: one rule for every Google token the API verifies
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while merging `develop` into batch C6, which had been built before
  D271 and D274) · Built on `feat/batch-c-6-merge` (`apps/api/src/owner-actions.ts` `precheckOwnerAction`,
  `changes/step-up.ts` `verifyStepUpToken`, `rpc/console.ts` `ownerAction`; `apps/api/scripts/test/relayed-tokens.test.ts`)
  · Amends D237 and D239
- Decision:
  - **Owner actions, both paths.** C6's `ConsoleRpc.ownerAction` refused an owner token with `email`,
    `email_verified` or `hd` (403, console only) and let a client proof carry them; D274 refuses any claim outside
    `TOKEN_CLAIM_ALLOW_LIST` on both tokens of `/v1/owner-actions`. Both now hold on the one shared precheck
    (`precheckOwnerAction`, which `runOwnerAction` runs for the endpoint and the RPC): D274's check right after each
    token's signature check (the owner token's before the console audience and any chain read, the proof's before its
    client and nonce checks), so always before the reservation, the caps and the relay, with no option that skips it. The console path keeps its strict optional claims (D201). Its
    refusal is the RpcCode `forbidden` with `token_has_pii: …` and the claim's name in the message (never a value).
  - **The step-up token** (`changeOrigins`, `proposeChange`) is refused for any claim outside the same allow-list
    (`forbidden`, the claim named), not only `email`, `email_verified` and `hd`. It is never relayed, but it is a
    console token asked with `scope=openid`, so a well-formed one has none, and one list is easier to keep right than
    two. The source scan that lists every `verifyIdToken` caller now names `changes/step-up.ts` and checks its
    allow-list call.
- Why: a client proof is relayed as a call argument like the owner token, so C6's "a proof may carry the email" would
  have published a partner user's address on chain through the console; and two different PII rules on one shared
  path would drift.
- Rejected: keeping C6's console-only check next to D274's (two rules, and the narrower one decides nothing D274
  doesn't); exempting the step-up token because it isn't relayed (a name or picture claim there means the console
  asked Google for more than `openid`, a console bug worth refusing).


Amends: D237, D239
