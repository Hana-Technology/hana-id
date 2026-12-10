### D977. sandbox-dev's `rpcFallback` is dRPC (`near-testnet.drpc.org`), and the API's fallbacks are dRPC then `rpc.testnet.near.org`: every two-provider read waited 3.2 to 3.7 s on the old one; a member's sign-in paid it every time
- Date 2026-12-08 · Status: **the Tech Lead chose this, 2026-12-08** ("yes if you recommend this", to "Swap
  sandbox-dev's second NEAR provider from NEAR's public endpoint to dRPC?"; recommended by the main session) · Built:
  branch `fix/sandbox-dev-drpc-fallback`, from `next` @ `56e9aed2`, not merged, not deployed: `envs/sandbox-dev.json`
  (`rpcFallback`, `apiRpcFallbacks`); the playbook `near-rpc-outage`'s change step; comments; tests
  (`packages/env/src/index.test.ts`, `packages/web/test/gen-envs.test.ts`, `packages/web/test/auth/pages.test.ts`,
  `apps/api/scripts/test/gen-wrangler.test.ts`, `apps/api/test/near-rpc.test.ts`, `scripts/test/ckd.test.ts`,
  `scripts/test/deploy-check.test.ts`) · Docs: `operations.md`,
  `architecture.md`, `security.md`, `mainnet-readiness.md` (4.19, 7.13), `go-live-after-freeze.md` (item 7, a dated
  note), `instant-signin-spec.md`, `context.md`, `envs/README.md`, `apps/smoke/README.md`, `packages/core/src/timings.ts`,
  `playbooks.md` (generated) · Amends D65's and D435's sandbox-dev values; dated lines under D65, D263, D435, D900,
  D903 and D941 · Relates to D967 (instant sign-in), D972 (the passkey pair) · Number note: D976 is taken on
  `feat/evm-preview-engine`; D977 appeared on no remote branch on 2026-12-08.
- **What was measured** (2026-12-08, from Malaysia, by the main session; 15 rounds each): a contract view read took a
  steady **3.2 to 3.7 s** on `rpc.testnet.near.org` (the wait is on the server side, on every call), against **226 ms**
  on `test.rpc.fastnear.com` and **248 ms** on `near-testnet.drpc.org`. dRPC answers a browser: the CORS preflight is
  `204` with the origin echoed, the POST carries `access-control-allow-origin: *`.
- **What the Tech Lead's sign-ins showed** (five real fresh Google sign-ins on the deployed demo that day, Chrome, a Mac
  under load): a median **14.3 s** from the token arriving to the addresses (October: about 7 s). Medians: `verify`
  2.2 s, `scopeCheck` 0.5 s (overlapped), `chain` 12.3 s of which `loginRtt` 7.5 s, so **about 4.7 s inside `chain`
  before `POST /v1/login`**; the API's checks 0.7 s (`loginServerChecks`), `loginServerWait` 5.9 s, decrypt under
  0.1 s. Per sign-in (ms): verify 2751 3007 1878 1630 2232; scopeCheck 449 484 477 515 475; chain 12807 11390 12284
  12651 11909; loginRtt 7644 6970 7564 8298 7560; loginServerChecks 1106 698 709 471 939; loginServerWait 5180 5556
  6033 6591 5935; appServerChain 520.
- **Part 1: is the 4.7 s a both-provider read? Yes for a member's sign-in, no for an own wallet's** (read from the code
  on `next` @ `56e9aed2`, `packages/web/src/vault/login.ts`). The vault's `chain` stage runs from the end of
  `scopeWait` to the CKD answer (`mark('scopeWait')` at `:1020`, `mark('chain')` at `:1074`), so it holds the reads
  that choose the path as well as `POST /v1/login` (`apps/smoke/README.md` and `timings.ts` said only the second; fixed
  here). In order:
  1. `ownPath` (`:1385-1399`): one `get_identity` (`identityOf`, `:1402-1414`) on `rpc` alone, the fallback only if
     `rpc` fails (8 s per endpoint, `NEAR_RPC_TIMEOUT_MS`). About 0.25 s. When the view says **active member** (the
     path is the account root's, `pathIdentity` `linked: true`, `packages/core/src/links.ts:204-216`), `confirmPath`
     follows (`:1397`, `:1417-1430`; `packages/web/src/path-check.ts:73-101`): `get_identity` of the member and of the
     root, **on both providers side by side, every answer awaited**, so it takes as long as the slower provider: about
     3.3 s with `rpc.testnet.near.org`.
  2. `memberNotice` (`:1558-1582`): nothing for an identity on its own path (`:1562`). For a member: a Google member of
     an email account first reads `get_account` on `rpc` (`memberLinkHow`, `:1595-1609`, about 0.25 s), then, unless
     the link is the silent case (same address, Google-hosted, made automatically), the notice goes to the sign-in
     window through the follow-up channel and the vault waits for its answer (a device that kept the link answers at
     once, still one or more API round trips).
  3. `checkPin` (`:1439-1467`): the IndexedDB pin, at most 1 s (`PIN_READ_TIMEOUT_MS`). A pin naming another root than
     now (other than own → member), or an unreadable pin when the path isn't the identity's own, re-reads
     `get_identity` and runs `confirmPath` again: the same slow round.
  4. The app key and signature (`chainPrep`), then `POST /v1/login`.
  - **An own-wallet Google sign-in** (the identity is its account's root, or in no account; any app, the demo's shared
    scope included; email sign-in on or off) has **no both-provider read** before `POST /v1/login`: one `get_identity`
    on fastnear, the pin read and `chainPrep`: normally well under a second (the pin read alone may take up to 1 s). On that path nothing in the code explains 4.7 s;
    it would have to be a slow `get_identity` (a fastnear failure costs up to 8 s before the fallback), the pin read
    hitting its 1 s limit on a loaded machine, or a slow `chainPrep` (its own number is in the same record and should
    be read).
  - **A member's sign-in** (the Google account was added to a wallet made with an email address, automatically or by
    hand, or to another Google account's wallet) pays `get_identity` + `confirmPath` (about 3.3 s) + `get_account` +
    the notice's round trips: **about 4 to 5 s, which matches the 4.7 s**. So does a changed pin. Other conditions
    asked about: a link made at this sign-in (`judgeLink`, `:1314-1363`) confirms the root on both providers too, in
    the `linking` step, also inside `chain`; a moved path (`movedPath`, `:1494-1511`) is after the `chain` mark (in
    `decrypt`); the shared scope and email sign-in being on change no `chain` read (google-match and its fallback
    reads are in `verify`; the scope check is `scopeCheck`).
  - **How the Tech Lead can tell, without code:** in Passport Home, open the demo app's wallet and press **Show ways to
    sign in**. If the row "Your Google account" (marked "You're signed in with this now") says "The wallet was made
    with this sign-in, so it can't be removed.", the Google account is the wallet's own sign-in and no both-provider
    read ran: the 4.7 s needs another explanation (above). If it says "Added automatically at a sign-in, because this
    Google account uses the same email address as this wallet." or "Added by hand in the app, after both sign-ins
    were checked.", it is a member, and every sign-in ran `confirmPath` against the slow provider. (That Home read is
    itself a both-provider read and waited the same 3.3 s.)
  - Measured inference, not reproduced: no sign-in was made for this and our API was not called.
- **Other places that waited for the slow provider** (each reads both providers side by side, so each waited about
  3.3 s): `checkNearDelegate` (`packages/web/src/vault/vault.ts:3973-3985`, a test app's NEAR delegate action);
  D941's wait for a just-created key, whose re-reads allow 3 s each (`NEAR_KEY_SETTLE_READ_MS`), so against
  `rpc.testnet.near.org` every re-read would time out (inferred, not reproduced); `checkNearBlock` for a test app's transaction (`vault.ts:3902`);
  the export window's `confirmPath`; Passport Home's "Show ways to sign in"; and D900's code-hash read for a NEAR
  label, whose 3 s limit (`PARTNER_LABELS_WAIT_MS`) the old provider never met, so a NEAR label could never match on
  sandbox-dev (inferred).
- **Decision.** In `envs/sandbox-dev.json`: `rpcFallback` → `https://near-testnet.drpc.org`; `apiRpcFallbacks` →
  `https://near-testnet.drpc.org`, then `https://rpc.testnet.near.org` last. So the pages' two providers (D263, D729,
  D900) and the API's passkey pair (its first two endpoints, `apps/api/src/passkey/chain.ts:102-108`, D972) become
  fastnear + dRPC, and NEAR's public endpoint stays only as the API's last resort. `ckdNetworkKeySource.rpcs` is
  unchanged (a record of where the key was read). `rpc` is unchanged. No other env manifest exists (`envs/` holds
  only `sandbox-dev.json`), so there is no other testnet env with the same slow fallback. A later re-pin
  (`fetch-ckd-key`) reads `rpc`, then `rpcFallback`, then tops up from the well-known list, so it would now record
  the hosts as fastnear, dRPC, `rpc.testnet.near.org` (the same three providers in another order;
  `scripts/test/ckd.test.ts`).
- **Operators.** The manifest names no operator (`rpcOperator`, `rpcFallbackOperator`, `apiRpcFallbackOperators` are
  optional on testnet, D903), and this change adds none, on purpose: the repo's notes assume dRPC is independent of
  FastNear, but that is **not verified**. dRPC is a network that routes each request to one of several node
  providers, so which company's node answers a given read is not known here, and it could in principle be one
  FastNear runs. Before, both providers were FastNear's (D903: `rpc.testnet.near.org` is run by FastNear), so the
  change can only add independence, not remove it. D903's rule for production networks is unchanged.
- **Provider behaviour, checked** (2026-12-08, read-only calls, fastnear against dRPC, the methods the pages and the API
  send to a fallback): `status` (`chain_id` `testnet`); `query` `call_function` at optimistic (`get_config` of the
  signer); `view_account` final, and an unknown account (`HANDLER_ERROR` / `UNKNOWN_ACCOUNT`, the same shape);
  `view_access_key_list` final (the same 6 keys of the relayer); `view_access_key` final and optimistic (the same
  nonce), and a missing key (both answer inside `result.error`, "does not exist while viewing": the older shape the
  code already accepts); `block` by `finality: final`, by a recent hash, by an unknown hash and by the CKD pin's block
  (all four the same; both say `UNKNOWN_BLOCK` for the pin's block 275289946, so neither is archival that deep);
  `EXPERIMENTAL_tx_status` and `tx` (`wait_until: NONE`) for a real transaction (the same `FINAL` outcome); `tx` for an
  unknown hash at `NONE` (`UNKNOWN_TRANSACTION`, the same). The final block's height matched within 0 to 1 block in
  three side-by-side reads (`rpc.testnet.near.org`, answering 3 s later, was 5 ahead).
  **One difference:** dRPC's free plan ends any request still open after about 2 s: `EXPERIMENTAL_tx_status` for an
  unknown transaction at `EXECUTED_OPTIMISTIC` came back after 2.07 s as **HTTP 408** with
  `{"error":{"message":"Request timeout on the free plan, please upgrade to paid plan","code":30}}`, not NEAR's
  `TIMEOUT_ERROR` shape (fastnear held the same request for more than 15 s). dRPC's own page gives the free tier 25
  requests a second and a 2-second maximum. What the code does with it:
  - the pages (`near-call.ts` `callOne`): a non-2xx is a failed endpoint, so a read moves on or fails, and the vault's
    tx poll keeps polling (`LoginChain.poll`). Every read the pages send dRPC is a view that answers in about 0.25 s;
    only a tx poll waits, and the vault polls `rpc` first.
  - the API (`apps/api/src/near/rpc.ts` `callOne`): a 408 with a JSON-RPC body is an answer, final, not a failover
    (only 429 and 5xx are); it reads as transient and a timeout (`isTransient` by its status, `isTimeout` by its
    text), never a definite rejection, so a `send_tx` or `tx` that dRPC cuts off is polled by hash. Pinned by a new
    test (`near-rpc.test.ts`, "dRPC's free-plan timeout"). The API reaches dRPC only after fastnear failed within the
    last 30 s (`RPC_DOWN_MS`); a broadcast that waits for execution (`EXECUTED_OPTIMISTIC`, a CKD sign-in about 6 s)
    would then be cut at 2 s and polled, slower but not wrong. Not changed here.
  - the demo and stamps sites' `send_tx` (`EXECUTED_OPTIMISTIC`) on their fallback: a 408 is no answer, so the
    write reads "may have been sent". Only when fastnear fails.
  Not tested (it needs load): how dRPC answers past its rate limit (HTTP 429, which every client treats as a failed
  endpoint, or a 200 with an error, which the API would take as an answer and the pages as an unusable body).
- **Unknowns, to check after the deploy:** dRPC's free-tier rate limits as Cloudflare's Workers and real browsers reach
  it, and its final-block lag over a day; **re-measure** with 15 rounds per provider and **one gasless guestbook write**
  on the demo, and five fresh sign-ins with the stage breakdown (a member's `chain − loginRtt` should drop by about
  3 s).
- **Instant sign-in (D967), corrected estimate.** Option B's early result is **not "about 1 second"** after the token on
  today's flow: with a fast second provider it would arrive roughly 6.6 s after the token (the main session's estimate
  from today's stages), and an estimated 3 to 4 s once the slow read is gone, against about 14 s for today's whole
  sign-in. B or nothing stays **undecided**, as D967's dated line of 2026-12-08 left it.
- **To make it live:** a full `deploy:env sandbox-dev` (dry run first), since `rpcFallback` is in the vault and auth
  bundles and the CSP of the vault, auth and host pages (API and pages Workers), the API's `NEAR_RPC_FALLBACK` and
  `NEAR_RPC_FALLBACKS`, the email issuer's and the admin's config, the watchdog's, and the demo and stamps sites'
  CSP and reads.
- Address impact: **none.** No path, key, derivation input or contract changes; only which public endpoints are
  asked, and every path-deciding read is still checked as before.


Amends: D65, D435
