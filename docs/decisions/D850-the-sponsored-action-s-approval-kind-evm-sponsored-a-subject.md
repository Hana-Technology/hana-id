### D850. The sponsored action's approval: kind `evm_sponsored`, a subject the popup decodes and checks itself, the calls' own summary
- Date 2026-11-17 · Status: decided while building, **confirmed by the user 2026-11-18** · Built on `feat/evm-sponsored-approval` (from `next` @
  e4ee9762), not merged, not deployed: `packages/core/src/approval.ts` (`evm_sponsored`), `protocol.ts`
  (`evm_sendSponsored`, `SponsoredCallRequest`, `SPONSORED_MAX_CALLS`, `SPONSORED_MAX_CALL_DATA_BYTES`,
  `StatusResult.sponsoredChains`, `SPONSORED_CHAINS_MAX`, `EVM_SPONSOR_SDK_MIN`), `networks.ts` (`mainnetOfRequest`),
  `evm-sponsor/subject.ts` (`sponsoredApprovalContent`), `decode/evm-sponsored.ts` (`decodeSponsoredAction`,
  `SponsorChains`, `DecodedSponsoredAction`), `decode/evm.ts` (`decodeCall`, `DecodedEvmCallSite` exported),
  `decode/request.ts` (`DecodeOptions.sponsorChains`), `decode/summary.ts` (`sponsoredAction`, `sponsoredStep`,
  `account_setup`), `packages/web/src/auth/render-approval.ts` (`sponsoredDetails`, `evmCallData`, `validUntil`),
  `auth/approve-page.ts` (passes `env.evmSponsor`), `vault/signing.ts` (`SPONSORED_NOT_YET`), `apps/e2e/src/stack.ts`
  (`E2E_EVM_SPONSOR`); tests as D831's plus `approval.test.ts`, `approval-flow.test.ts`, `protocol.test.ts`.
- The kind: `evm_sponsored`, chain `evm`, context `{chainId}`, `bytes` = core's subject (`encodeSponsorSubject`, D846),
  never empty. The approval digest binds the bytes and the chain, so every field, the authorization nonce included
  (`[]` and `[0]` differ; tested field by field). The approve-request window message is unchanged: the subject bytes
  are its `bytes`, so no new field (D429, D476).
- The port method: `evm_sendSponsored {chainId, calls: [{to, value: '0x0', data}]}`, strict (unknown keys refused), 1
  to 8 calls, `value` exactly `'0x0'`, `data` 4 to 8192 bytes (a function, never a bare call, D835), `chainId` a
  positive safe integer; its answer `{transactionHash, status: 'executed'}`. A sign method (the 192 KiB cap,
  `popupOpened`), `APPROVAL_KIND` `evm_sponsored`; `mainnetOfRequest` names a chain outside `TEST_EVM_CHAINS` (a test
  app is refused before any popup). `approvalContent` throws for it: the subject holds what the vault chooses (the
  delegate, the relayer, the nonces, the deadline, the gas floor), so the vault builds it with
  `sponsoredApprovalContent`. `StatusResult` (and `ready`) may carry `sponsoredChains`: 1 to 4 ascending distinct chain
  IDs, sent only to an SDK of `EVM_SPONSOR_SDK_MIN` (0.5.0) or later. The limits are copied in `protocol.ts` (the root
  entry must not reach `@hana-id/core/evm-sponsor`) and a test keeps them equal. Until the vault's handler exists, the
  vault answers it 4200 (`SPONSORED_NOT_YET`) before anything else. (Replaced by the vault's flow, D855.)
- The popup trusts neither the page nor the vault's framing: it decodes the subject bytes itself
  (`decodeApprovalRequest(subject, { sponsorChains: env.evmSponsor })`, the build's own manifest) and offers no Approve
  ("Journear can’t read this request, so it can’t be approved.") unless the subject decodes strictly (D846: value 0,
  no call to the zero address, the account or the delegate, 1 to 8 calls, one encoding per subject), names the
  context's chain, that chain is sponsored by this build, its delegate is the pinned, non-placeholder
  `SPONSOR_DELEGATES` entry and the build's, its relayer is the build's, its account is the request's address, and
  every call has at least 4 bytes of calldata. The deadline (amended after PR 72's review): refused when it is more
  than 2 hours ahead of the popup's clock or more than 5 minutes past it (`SPONSOR_DEADLINE_AHEAD_MAX_S`,
  `SPONSOR_DEADLINE_PAST_MAX_S`; the manifest allows at most an hour, the margins absorb a drifting clock), and refused
  without a clock; the vault and the API check the exact window against server time and the contract enforces it. Not
  checked by the popup, shown in the details instead: `minGas` (the vault's simulation, D845's duties), the app's
  allowlist (the popup can't see it; the API enforces it).
- The summary: each call goes through the same `evmCall` as an ordinary transaction's call, so every spend warning,
  "can't tell" line and verified-name rule applies unchanged. One call: exactly the summary an EIP-1559 transaction
  with that call gets (headline, lines, warnings, explainable; tested for every known signature, an unknown selector
  and undecodable arguments), with the fee row "none. Journear pays it for you." instead of a maximum fee. Several:
  "{App} wants to do N things in one transaction", grouped by D814 (at most four lines; a group is identical calls,
  same line, target and calldata; a grant's line is its warning's bullet, which names the spender and the amount; a
  call's own extra lines, such as an amount in smallest units, follow its line); order value to others, grants, calls
  (and every call Journear can't read), other value, moves to the user's own account, take-backs. One red "can't tell"
  line for the batch: the call's own when one kind is unreadable, else "part of it is something Journear can’t
  summarise". Every call counts as moving value (a call can move tokens the account holds), so a left-out call makes
  the "not all listed" line red, and a left-out one to someone else or a grant has its own bullet. Nothing is said
  about ETH leaving: a sponsored call carries no value. The setup note is amber, code `account_setup`, ranked after
  the can't-tell, not-listed and spend-permission lines in the amber box, and present exactly when the subject
  carries an authorization nonce.
- What a hostile page gains from free transactions (the question put to this package): (1) the fee as a brake is gone:
  an account with no ETH could run no on-chain call before, and now can run sponsored ones; a page can ask again and
  again at no cost to itself; (2) "Journear pays it for you" may read as Journear vouching for the request.
  Concluded: no extra visible line. The window is exactly as alarming as for the same unsponsored call (tested), every
  request needs its own guarded Approve and is never auto-approved (D36, D839), and the API sponsors only calls staff
  allowlisted for that app (target, selector, exact calldata, value 0; D835) within per-user and per-app limits (D836),
  so a hostile page gets free calls only to contracts reviewed for its own app. The fee was a weak brake for this
  audience (they don't know what gas is) and protected only users without ETH. A standing "free doesn't mean safe" line
  on every sponsored approval would sit on harmless check-ins and dilute the warnings that matter (D809, D814's one
  box per colour). To revisit if an app's allowlist ever takes a selector that grants or moves tokens (`approve`,
  `transfer`, `permit`, `setApprovalForAll`): proposed rule, such a selector needs the Tech Lead's sign-off in the
  manifest change. Raw signing after the setup: it could sign an Execute digest (D833), but it could already sign any
  transaction's hash, so the setup adds no exposure.
- Also on this branch (D810 amended): a NEAR standard value-moving call with arguments that aren't exactly the
  standard's is red and not explained, and a NEAR call Journear doesn't recognise whose name says it may move value gets
  an amber line. The sponsored EVM path needs no counterpart: an EVM call whose calldata doesn't decode exactly against
  a known signature is already "can't tell" (red).
- Known effect: the demo's `checkIn()` is not a selector Journear knows, so its approval carries the red "can't tell"
  line, as the same call unsponsored would. Making it calm is a separate decision (the CheckIn contract and its
  function on Journear's verified list, the demo card's package): made by the user 2026-11-18, D854.
- Address impact: none.
- Amended 2026-11-19 by D877: the fee row reads "Free. Journear pays it for you." ("Free." in bold after a check
  mark), and the local chain is "Local test network".


Superseded by: `packages/core/src/decode/summary.ts` `SPONSORED_FEE`, `networks.ts` `evmChainInfo`: "✓ **Free.** Journear pays it for you."; words in the text face, exact values mono; "Local test network" (D877) (was: D850: the sponsored fee row "none. Journear pays it for you."; every row value in mono; "Local test network (Hardhat, Anvil)")
