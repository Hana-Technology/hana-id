### D941. A new NEAR account's first gasless request takes one click: the vault waits (up to 10 s, reads only) for a test app's just-created key to be final on both providers before `near_key_unknown`; the stamps site and the hosted demo say "Setting up your account…" meanwhile
- Date 2026-12-01 · Status: **built** (branch `fix/near-first-send`, from `next`, not merged, not deployed;
  **deployed to sandbox-dev 2026-12-02, D950**, where the Tech Lead saw the first click work on testnet); the points
  under "To confirm" are **to confirm (the Tech Lead)** · Relates to D726 and D729 (the test-app delegate check: final
  finality, both providers), D750 (`hana.near.activate()`), D751 (its answer serves as the read), D800, D801 (the stamps
  collector and messages), D853 (plain words), D889 (the demo's NEAR words) · Built: `packages/web/src/vault/vault.ts`
  (`checkNearDelegate`, `nearKeySettling`, `NEAR_KEY_SETTLE_PAUSES_MS`, `NEAR_KEY_SETTLE_MS`, `NEAR_KEY_SETTLE_READ_MS`,
  `NEAR_KEY_SETTLE_LAST_READ_MS`), `vault/near.ts` (`accessKey`'s `finality` and `timeoutMs`);
  `apps/demo/src/near.ts` (`SETTLING_HINT_MS`), `src/near-card.ts` (`STAGES.activating`, `STAGES.settling`),
  `src/errors.ts`; `apps/stamps/src/collector.ts` (`STAGES`, the stale-read reasons), `src/messages.ts`;
  `apps/e2e/src/server/chain.ts` (`finalLag`), `src/server/api.ts` (`/__e2e/near-final-lag`); tests
  `packages/web/test/vault/near.test.ts`, `apps/stamps/test/collector.test.ts`, `test/app.test.ts`,
  `test/messages.test.ts`, `apps/demo/test/page.test.ts`, `test/errors.test.ts`, `apps/e2e/tests/stamps.spec.ts`,
  `tests/demo-near-shots.spec.ts`; docs `docs/architecture.md` ("NEAR signing"), `docs/integration.md` (section 8),
  `docs/api.md` ("NEAR relay"), `packages/web/README.md`, `apps/stamps/README.md`, `apps/demo/README.md`
- **The report.** The Tech Lead, on sandbox-dev 2026-12-01, before and after that day's deploy: a brand-new user signs
  in by email on the stamps site and clicks Arrival; the first click fails with "Your NEAR account doesn't exist on
  testnet yet. Try again: the site creates it first." (the deployed build's words for `near_key_unknown` and
  `account_not_activated`), the second click works.
- **Root cause: two finalities.** The click (or the pointer over the stamp, D751) calls `hana.near.activate()`.
  `POST /v1/near/activate` (`apps/api/src/near/relay.ts`) answers once the relay's creating transfer has executed
  (`RELAY_WAIT_UNTIL`, `EXECUTED_OPTIMISTIC`) and reads the new key back with `view_access_key` at **optimistic**
  finality on the API's first provider (`relay-chain.ts`, `rpc.ts`'s `viewAccessKey`); the site takes that nonce and
  height as its read (D751: "the RPC can lag the new key") and signs at once. For a test app the vault's
  `checkNearDelegate` (D726, D729) reads the key at **final** finality from **both** providers (sandbox-dev: fastnear
  and rpc.testnet.near.org) and refuses `near_key_unknown` if either misses it. Final finality is two blocks behind optimistic,
  and the providers differ by a few blocks (read-only `block` queries 2026-12-01, four samples in parallel: final 1 to 2
  blocks behind optimistic on each; fastnear 4 to 5 blocks behind rpc.testnet.near.org at both finalities), so the
  first request lands in that gap, a second or two; seconds later, the second click finds the key final everywhere. Ruled out: (2) the site does call
  `activate` before the first request (`ensureReady`, `activateOnce`); the failure doesn't trigger it. (3) the relay's
  own pre-check (`account_not_activated`) reads optimistic, consistent with the activation; the request never got that
  far (the vault refused before the popup content). (4) no nonce or key read is cached from before the activation: the
  activation's answer replaces the read. **Reproduced** in the e2e stack: the mocked chain now models the lag
  (`finalLag`: the new key invisible at final for 1.5 s on the primary and 3 s on the fallback); with the wait taken out
  (`NEAR_KEY_SETTLE_PAUSES_MS = []`), the new stamps e2e test's first click ends in the failed slot ("Your account is
  still being set up…"); with it, one click collects Arrival.
- **Decision: the fix sits in the vault, the layer every integrator's request passes.** In `checkNearDelegate`, when a
  final read misses the key but the key is on its way (another provider already shows it at final, or one read at
  optimistic finality through the env's providers in order shows it), the final reads of both providers are repeated
  after each of `NEAR_KEY_SETTLE_PAUSES_MS` = 0.3, 0.5, 0.7, 1, 1.5, 2, 2, 2 s (at most 8 re-reads; short at first,
  since the usual gap is a second or two and the window opened in the click closes itself after 8 s with no request),
  until both show the key. **The bound is one wall-clock deadline** (after PR 169's review: the pauses alone were
  10 s, but each read could take the default 8 s, so a slow or hostile provider could hold a request for 80 s or
  more): the wait ends `NEAR_KEY_SETTLE_MS` (10 s) after it starts, on the vault's monotonic clock (`perfNow`); no
  pause or read starts past it, the last pause is shortened to leave `NEAR_KEY_SETTLE_LAST_READ_MS` (0.5 s) for its
  read, the optimistic read and every re-read get min(time left, `NEAR_KEY_SETTLE_READ_MS` = 3 s) (the optimistic
  one half of that per provider, as it may ask both in turn), no read is made with under 0.1 s left, a read that fails
  with its full 3 s is `api_unavailable` as any while one the deadline cut short ends the wait with the last answers
  (`near_key_unknown`, "still being set up", not "couldn't reach NEAR": it only picks which refusal, never a pass), and
  the wait stops when the session ends (`checkNearDelegate` itself refuses as signed out, never returning without its
  checks). The first final read, before the wait, keeps
  its usual timeout, as before D941. Then the unchanged checks (nonce used, stale, too large; expiry) run on those final reads. A key
  that shows nowhere (the account was never activated), or an optimistic read that fails, is refused at once, as
  before: no delay for an integrator that forgot `activate()`. The wait comes after the approval window opened in the
  click (the SDK opens it synchronously, or `prepareApproval` did) and shows "Loading the request…"; nothing is awaited
  before the popup opens, and nothing is signed or sent during it. Every partner benefits with no code change: a page
  that signs straight after `activate()` now works in one click.
- **What the person sees.** The stamps site: "Setting up your account… this takes a few seconds the first time." while
  activating (was "Preparing your NEAR account…"); for the first request within `SETTLING_HINT_MS` (30 s) of this
  page's activation, "Setting up your account… this takes a few seconds the first time. Then approve the stamp in the
  Journear Passport window."; then the approval, then "Sending it for free…". Only if the vault's 10 s pass:
  "Your account is still being set up. Nothing was lost. Wait a few seconds, then try again." (no "NEAR account", no
  "testnet"; also for the relay's `account_not_activated` and the page's own `near_account_pending`), and both codes
  now drop the page's read, so the next click reads afresh. A retry after `delegate_nonce_used` keeps its own line
  ("That request’s number was already used…", on the demo "Another request took this one’s place…") through the
  second approval, never the settling line. The hosted demo's NEAR card: the same two progress lines ("Then approve
  your message in the Journear Passport window."), and "Your NEAR account is still being set up, so nothing was signed. Wait a few seconds, then click “Write to the
  guestbook (no NEAR needed)” again." / "… Nothing was sent. Wait a few seconds, then try again." (its card names NEAR
  throughout, D889). Screens: `hana-id-review-files/stamps-first-click/` (progress, error and done, desktop and phone,
  light; and the approval window while it waits).
- **What doesn't change.** The API (activation, relay, their limits, budgets, replay marks, `marked`/`reserveFresh`,
  billing records): untouched. The wait repeats only the vault's reads before signing, so it can't create a second
  account (one `activate`, cached per page session as before), relay twice, charge the relay's budget or leave a mark;
  the e2e test checks one activation and one relayed stamp. The security checks are the same final reads from both
  providers: a lying provider can now delay a refusal by up to 10 s, nothing more (the optimistic read decides only
  whether to read again). No contract change.
- Rejected: (a) the API's activation waiting until the key is final on every provider before answering: the API's
  providers are `rpc` and `apiRpcFallbacks` (sandbox-dev adds drpc), not necessarily the vault's `rpc` and
  `rpcFallback`, its `nearRpc` reads one endpoint at a time, it would hold the Worker request open seconds longer, and
  it would not cover a page that reads its own key after activating; (b) a retry in the sites (the request's report:
  not a root-cause fix, and every partner would need it); (c) relaxing the vault's check to optimistic finality or one
  provider (D726/D729's binding to testnet rests on final reads from both); (d) waiting on every missing key (a page
  that never activated would wait 10 s for its error).
- **To confirm (the Tech Lead):**
  1. The bound: one 10 s deadline from the start of the wait (at most 8 re-reads, after 0.3, 0.5, 0.7, 1, 1.5, 2, 2, 2 s,
     each read at most 3 s), after which `near_key_unknown` as before.
     The gap measured above is a few blocks (a second or two); 10 s leaves room for a provider that falls further behind.
  2. The wording: "Setting up your account… this takes a few seconds the first time." (and "Then approve the stamp in the
     Journear Passport window." on the first request), and "Your account is still being set up. Nothing was lost. Wait a
     few seconds, then try again." on the stamps site; the demo keeps "NEAR account".
  3. The approval window shows its existing "Loading the request…" during the wait (no new text in the window).
  4. `docs/integration.md` tells partners they can sign straight after `activate()` and suggests the same progress line.
  5. Whether to build the follow-up in residual (e): a keep-alive from the vault to the window opened in the click
     while it checks a request, so that window doesn't close itself after 8 s.
- Not done (PR 169's review, N1): one shared wait per account and key for concurrent `near_signDelegateAction`
  requests. Each request waits on its own (one final read pair before the wait, then at most 8 more and one optimistic
  read within its 10 s); a page that sends several at once already costs reads per request, and sharing would add state for little.
- **Residual risks.** (a) A provider more than 10 s behind still gives the old refusal (now plainly worded; the next
  click works). (b) A live app's delegate action isn't checked by the vault (D726), so it never waited and never
  failed this way; its relay reads optimistic like the activation. (c) Load-balanced providers (rpc.testnet.near.org)
  can answer from a node behind the one that showed the key; the re-reads cover that within the bound. (d) Not
  reproduced on testnet itself (no testnet transactions from this branch); the cause is read from the code and
  modelled in the e2e stack. (e) The window the click opened closes itself if no request reaches it within 8 s of
  opening (`ADOPT_TIMEOUT_MS`, paired with the vault's `LATE_CLOSE_MS`). When the click had no fresh read, it opens the
  window first and then reads and activates (the relay waits for the creating transfer, a few seconds), and this wait
  comes on top: on a slow day the total can pass 8 s. The request then waits behind the vault's "Review in Journear
  Passport" launcher and the stamps site's slot offers Continue (D807): one more click, not an error (e2e: a lag of
  9 s, Continue, one stamp, one activation). Usually the pointer over the stamp has already activated the account
  (D751), and the wait's short first pauses keep it near the real gap. Not changed here (it is the approval window's
  protocol).
- Address impact: **none.** No key, path or derivation changes; no wallet address changes. No contract change.
- 2026-12-08 (D977): each re-read's 3 s (`NEAR_KEY_SETTLE_READ_MS`) was shorter than sandbox-dev's second provider,
  `rpc.testnet.near.org`, took for any read (3.2 to 3.7 s), so the wait could only end at its deadline with a timeout
  there (inferred, not reproduced). The second provider is now dRPC (about 0.25 s), once deployed.

