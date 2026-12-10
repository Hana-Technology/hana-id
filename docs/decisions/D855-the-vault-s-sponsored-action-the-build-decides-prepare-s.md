### D855. The vault's sponsored action: the build decides, prepare's answer is checked hints, one approval, the vault sends
- Date 2026-11-18 · Status: the vault submits (D832), one approval (D831), never auto-approved (D839), delegated
  elsewhere refused (D840) decided by the user earlier; everything below decided while building, **confirmed by the
  user 2026-11-18**; the amendments after the independent review of PR 76 and its re-check (the account's setup read by
  the vault, both endpoints for a setup and `rpcFallback` required outside `local*` envs, the setup's own failure text,
  the cross-tab slot, the 50,000-per-call floor, the copied bytes, the capped read) amended while building, to confirm · Built on
  `feat/evm-sponsor-vault`, not merged, not deployed: `packages/web/src/vault/evm-sponsor.ts` (`sponsorChains`,
  `sponsorPreflight`, `parsePrepareAnswer`, `sponsorSubject`, `sponsoredApproval`, `approvedSubject`, `signSponsored`,
  `sendBody`, `parseSendAnswer`, `withSessionProof`, `sponsorApiError`, `SponsorFlights`, `SPONSOR_TEXT`), `vault.ts`
  (`sponsorEarly`, `sendSponsored`, `sponsoredField`), `api.ts` (`evmSponsor`), `signing.ts` (`SPONSORED_ELSEWHERE`,
  replacing D850's `SPONSORED_NOT_YET`); tests `packages/web/test/vault/evm-sponsor.test.ts`; e2e
  `apps/e2e/tests/evm-sponsor.spec.ts` against the TEST-ONLY stand-in `apps/e2e/src/server/sponsor-standin.ts`.
- The chains: only the build's (`HanaEnv.evmSponsor`), each checked again at start (`sponsorChains`: a canonical chain
  ID of a test network, a local chain only in a `local*` build, the pinned non-placeholder delegate, a valid relayer
  that isn't the delegate). They are the signers' `enabledChains` and the status's `sponsoredChains`, sent only to an
  SDK of 0.5.0 or later.
- Before any window or API call: a test app on a mainnet (`mainnet_not_allowed`), a chain not in the list, a call to the
  account, the delegate or the relayer, another action of the account in flight.
- Prepare's answer is hints: read strictly; its relayer and implementation must equal the build's or nothing is shown
  (the subject always names the build's); `delegation: 'other'` refused even with `allowed: true`; `allowed: false`
  refused with its reason (unknown reasons read as `not_available`), all before any window.
- minGas (the spec's open question): the vault signs `maxMinGas`, the highest floor the transaction cap leaves, bounded
  `minGasFloor ≤ maxMinGas ≤ 2,000,000` and at least 50,000 per call (raised from 25,000 after the review of PR 76:
  about twice a first check-in, 23,899 measured, D845). Rejected: simulating in the vault through the
  partner's RPC (untrusted: a low answer would let a call that swallows an inner out-of-gas run degraded, the only
  harm being the user's; a high one would waste budget, and the vault would need a second RPC trust story); asking the
  API for a measured figure (the API has no gas measurement today, `eth_call` gives none without tracing, and the API
  simulates at the final limit anyway). Why the highest floor is sound: the floor only makes the relayer provide gas
  (D845); the API sets the gas limit from it and simulates at exactly that limit, so a batch that can't run is refused
  before sending; the sponsor pays only the gas used, so a high floor only holds more of the day's budget in reserve
  until the receipt settles; and a lying low `maxMinGas` is refused below the per-call floor. To revisit if budgets get
  tight: the API could return a measured `suggestedMinGas` the vault takes within the same bounds. **Before mainnet
  (open):** the floor should come from the vault's own estimate through the build's endpoints. Not built now: before
  the account is set up, a call can't be estimated as the account runs it through the delegate without a state
  override (`eth_estimateGas` with overrides isn't on every node, and `eth_call` measures no gas); after it, `eth_estimateGas`
  of each call from the account works but is a second gas model beside the API's. Decide with the relayer's gas model.
- Clocks: the deadline comes from the vault's server-corrected clock (`Clock`, anchored on the API's time at render
  and every `GET /v1/app`) + min(5 minutes, `deadlineMaxS` − 60 s); refused below 2 minutes. Prepare's `serverNow` is
  used only to detect a wrong clock: the device's own (the popup's) more than 240 s off is "Your device's clock is
  wrong…" (the popup allows 5 minutes past, 2 hours ahead); the vault's more than 60 s off is `bad_answer`. After the
  approval, under 45 s left signs nothing (`deadline_passed`). A lying `serverNow` can only cause a refusal.
- **The account's setup is read by the vault, not taken from the API** (after the independent review of PR 76, its
  Medium): the API is no longer trusted for delegation state. Before building a subject the vault reads the account's
  code and its latest and pending transaction counts itself (`readAccount`) from the chain's public endpoints in the
  build (manifest `rpc` and `rpcFallback`, generated into `HanaEnv.evmSponsor` by `evmSponsorPageChains`; the vault
  page's CSP `connect-src` names them, `apps/api/src/vault/page.ts` `sponsorRpcOrigins`; keyed RPC URLs are the
  API's secrets and never reach a page; a chain without `rpc` is not sponsored by the vault). Each endpoint's chain ID is
  checked; every endpoint that answers must agree on the code and both counts; none answering, another chain, a
  malformed value or a disagreement refuses with "Journear couldn't get this action ready" (`bad_answer`), never falling
  back to the API's word. **The one-time setup needs both endpoints** (the re-check of PR 76): an authorization is signed
  only when two configured endpoints both answered and agree, so it never rests on one provider's word (a lying endpoint
  with a lying API, the honest one unreachable, could otherwise get it signed for an account another wallet set up);
  `rpcFallback` is therefore required outside `local*` envs in the manifest schema and the Worker parser (both refuse a
  chain without it), and a `local*` build with only `rpc` may sign a setup on that one endpoint (local only). A later
  action, which signs no authorization, may go ahead with one endpoint down. Each read checks `res.ok` and reads at
  most 64 KiB of body as a stream before parsing (8 s each). Privacy: those providers see the account's address and the
  user's IP address (security.md, beside the demo balance read). `setupNonce`: no code → the authorization, only when the API said
  `none` and latest == pending == its `accountNonce` (a future nonce would stay usable on a gasless account; a pending
  transaction may consume it); exactly `0xef0100 ‖ the pinned delegate` → no authorization, only when the API said
  `journear` (else `bad_answer`); any other code (another delegate, contract code) → the D840 refusal, whatever the API
  said. Why: a lying or buggy API could otherwise get an authorization signed for an account another wallet set up
  (applying it would silently replace that setup) or for a future nonce.
- Signing: the approved bytes decoded again (`approvedSubject`: compared first with a copy taken when the window was
  built, then chain, pinned delegate, relayer, account, the calls exactly, the time left); one `withChainKey` for the EVM
  key: the authorization only when the subject has an authorization nonce (from `setupNonce`), then the Execute; both
  through core's guarded signers. The send body is built from the decoded subject only.
- A failed batch that carried the setup: "The action didn’t go through. Your account’s one-time setup may still have
  been done. Nothing else changed." (`failedAfterSetup`; an applied authorization stays applied when the batch
  reverts); without the setup: "The action didn’t go through, so nothing changed."
- The answer to the page: exactly `{transactionHash (lowercase), status: 'executed'}`; any other 200 or no answer is
  `api_unavailable` `unknown_outcome`. Errors: 429 `rate_limited`, 410 `session_ended`, other 4xx 4100, 5xx and network
  `api_unavailable`; `data` = `status`, `reason`, and only exact-shape `retryAfterS` (body or header), `transactionHash`,
  `callIndex`, `retryable`; the request ID through D405.
- Concurrency: one action per account and chain, refused (`busy`, `sponsor_in_flight`), not queued: the batch nonce is
  sequential, a queued batch would be built on a nonce the first is about to use, and queueing would let a page line up
  approvals. Held across the vault origin's tabs and frames by the shared Web Lock `hana-evm-sponsor:<chain>:<account>`
  taken with `ifAvailable` (`Locks.requestIfAvailable`; after the review of PR 76), and by a set in the vault first.
  Without the Web Locks API (old browsers: `localLocks`) the slot is per frame, and the API's `nonce_stale` refuses a
  racing tab ("Your account changed…").
- The words (the Tech Lead's plain-wording rule, 2026-11-18): every refusal a page may show is one plain sentence from
  `SPONSOR_TEXT` (no gas, nonce, relayer, contract or delegate; tested), e.g. "Your account was set up by another wallet
  app, so Journear can’t pay network fees for it. Nothing was sent." (D840), "Your last action is still going through.
  Wait for it to finish, then try again.", "Your device’s clock is wrong. Set it to the right time, then try again."
- The e2e stand-in (test only, `apps/e2e`): the three routes with the vault-origin rule, the session proof (core's
  check, each nonce once), the Execute and authorization signatures, nonces; a made-up hash for `executed`; per app and
  account state, a hold switch for the concurrency test. Never in a deployed Worker.
- Address impact: none.
- Note 2026-11-19 (D885): not affected. D885's reviewed NEAR calls add no vault check, API call or network read; the
  sponsor allowlist still decides only what Journear pays for, never what the window says.

