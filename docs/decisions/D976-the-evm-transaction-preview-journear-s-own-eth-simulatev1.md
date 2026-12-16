### D976. The EVM transaction preview: Journear's own `eth_simulateV1` engine, two public test-network providers that must agree; phase 1 builds the engine only, nothing calls it
- Date 2026-12-08 · Status: **decided by the Tech Lead 2026-12-08**: "go" on building our own EVM preview, and "yes to
  all" on the design's six open decisions, as recommended · Picks up the parked "Transaction simulation" row (D808's
  dated line of 2026-12-07; D974's "estimates from simulation (parked …)") · The design (2026-12-08, written against
  `next` @ `93ec6fc8`; a working document, not in the repository) is the plan for all six phases; phase 1 is built on
  `feat/evm-preview-engine`.
- Research conclusion (two read-only passes over public sources, 2026-12-07 and 2026-12-08; no vendor contacted, no
  account created): no self-serve, publicly priced hosted preview beat an own build. Portals' Foresight runs on the
  same `eth_simulateV1` call and has no test networks; GoPlus's previews cover three mainnets; Blockaid and Tenderly
  sell through sales only. Scam-address intelligence (lists of known bad addresses and contracts) is a separate layer,
  later.
- The decisions:
  1. The approval window may send the user's address and the unsigned transaction to two public test-network
     providers chosen by Journear, named in the manifest, for test networks only (the user's internet address and the
     auth page's origin go with it, as with any browser request). Decided again before any mainnet.
  2. The check runs in the window for the testnet phase; it moves to the server (or a vendor) before mainnet.
  3. Two providers from different companies must agree before an estimate is shown. If they disagree: an amber line
     and no estimate. If only one answers: nothing beyond "Couldn't try this out first".
  4. When the test run finds nothing changing, the window says so as a quiet line in the Estimate card, always below
     any red line. (What holds after the security review of PR 230 and its re-review: only when the run is complete.
     The engine reads coin and ERC-20 balances only, so "not every change was measured", never "nothing found", when
     the user's call logs anything that names the user's address in any topic other than an ERC-20 `Transfer`, or a
     standard event it can't attribute, and whenever the call's selector is one whose effect may not be only a
     balance (approvals, permits, Permit2, `transferFrom`, the collectible transfers: these are previewed, never
     skipped). A change made with no log at all (ownership, a role, an ERC-777 or ERC-6909 operator, assets held in a
     contract the user owns, such as a Safe) can't be seen, so phase 2's quiet line must read as "no coin or token
     balance change found", never "nothing changes".)
  5. Pressing Approve re-checks first, waiting at most 3 seconds, and stops to ask again if the result got worse; if
     the re-check can't run, the approval goes through as pressed.
  6. A free-tier account at a node provider only if a probe shows a gap on Sepolia or Base Sepolia; free tier only;
     the Tech Lead creates the account; nothing paid without asking again.
- Phase 1 (the engine only; built): `packages/core/src/evm-preview/`, the workspace subpath `@hana-id/core/evm-preview`
  (not in the root entry, not in `publishConfig.exports`, excluded from the published build like `src/passkey`). No
  window change, no CSP change, no manifest change, no user-visible string; nothing imports it but its tests and the
  probe script (a test checks it). The anvil lane `packages/core/test-anvil/evm-preview/` (verify's `anvil-preview`
  step, `EVM_PREVIEW_INPUTS`) and the probe `scripts/evm-preview-probe.ts` (`operations.md`), which a person runs.
  Where the build departs from the design, the safer reading was taken:
  1. **One simulated block, not three**: each round is one `eth_simulateV1` request with one block on top of the base
     block N holding the reader (balances before), the user's call, the reader again (after). The user's call is
     then at N + 1 in every round (the design's measure put it at N + 2). The reads are STATICCALLs from a reader
     placed by a state override at a fresh random address, so a token can't write, log or remember that it was read.
     The reader is funded by an override to pay the real base fee (validation is on for the whole request).
  2. **The reader checks the block from inside the EVM**: chain id, the base block's hash, number, timestamp, base fee,
     fee recipient, `prevRandao` and gas limit, before and after the user's call. A provider that ignores an override
     (a zero `prevRandao`, say) is refused; one on another chain is "chain". Not in the design; added.
  3. **The common base block costs one more call**: the provider that is ahead reads block N, and both must report the
     same block N (else "disagree"; "stale" since the review, below); more than 8 blocks apart is "stale". So at most 4 JSON-RPC calls per provider per
     run (8 when the window opens, where the design said 6; up to 16 with the re-check of decision 5). Usually 2 or 3.
  4. **Base fee**: N's own base fee, capped at what the transaction may pay (the design: the next block's base fee).
     The next base fee's formula differs by chain (the OP Stack's parameters); N's is within 12.5% of it on L1.
  5. **"Too many" is a run of its own kind** (`too_many`), not a flag on a successful run, so it can't be read as an
     empty result; more than 20 tokens (Journear's listed tokens included) gives it, with no rows.
  6. **Journear's listed tokens are read by the engine itself** (from `known-tokens.ts`), not passed in by the caller
     (the design's `watch`): a caller can't forget them.
  7. **A token whose balance can't be read** (`balanceOf` fails or answers other than 32 bytes) makes the run
     unavailable: never a partial list.
  8. **No wording** (phase 2's note from the re-review of PR 230: the `nothing_found` line must read as "no coin or
     token balance change found", not "nothing changes"; the view's `complete` flag must decide any wording that
     sounds whole): `previewView` returns estimated rows (`EstimatedMovement`, `basis: 'estimate'`, smallest units, a
     type that can't be put among `SummaryMovement`'s) and line codes; the sentences come with phase 2 and go to the
     Tech Lead first. It applies only where the exact card is absent or is exactly one coin row with "and maybe more";
     anything else gets no preview in phase 1.
  9. **The probe** sends a zero-value, zero-fee call from the burn address `0x…dEaD` to itself (the design: a 1-wei
     self-transfer from anvil's public address), so it needs no funds and moves nothing; it reports any balance change
     (a charge the engine doesn't count, such as an OP Stack L1 data fee). The coin's synthetic transfer logs
     (`traceTransfers`) aren't exercised by it. Its answers can be recorded (`--record`) for the parser's fixtures; the
     fixtures committed now are synthetic, shaped per the execution-apis spec and anvil 1.5.1's observed answers,
     until a person runs the probe.
  10. Two further reasons a run is unavailable: `refused` (any other JSON-RPC error, rate limits included) and `stale`.
- Not changed: the window, the vault, the approval digest, the Approve guard, auto-approve, the auth pages' CSP, the
  manifest, the API. `@hana-id/core`'s published types don't change (the module isn't in the build): no release note.
  No new runtime dependency (viem stays a test-only devDependency; no code copied from viem or The Interceptor).
- Address impact: none. No path, key or derivation changes.
- 2026-12-08, **after the security review of PR 230** (an independent review: no blockers, two items to fix before
  merge, smaller ones; each finding reproduced as a failing test first, `packages/core/test/evm-preview/review-230.test.ts`
  and the anvil lane's "after the security review of PR 230"; fixed on the same branch):
  1. **"Nothing found" beside approvals and collectibles** (before merge). The gate opened whenever the exact card was
     absent, which includes `approve` of an unlisted token, a collectible's `transferFrom` and Permit2: the engine
     reads only coin and ERC-20 balances, so the view said "nothing found" while an unlimited allowance was granted
     or a collectible left. Fixed both ways: (a) (replaced after the re-review, below: these calls are previewed,
     always partial) no preview beside calls whose effect isn't a balance (`approve`,
     `increaseAllowance`, `decreaseAllowance`, `setApprovalForAll`, both `permit`s, Permit2's `approve` and
     `permit`s, `transferFrom` (ERC-20 or ERC-721: the calldata can't tell), the ERC-721 and ERC-1155 transfers), by
     selector; (b) a new run kind `partial` and line `not_measured` (amber) when the user's call logs an `Approval` or
     `ApprovalForAll` by the user, a 4-topic `Transfer`, a `TransferSingle` or `TransferBatch` from or to the user,
     Permit2's `Approval` or `Permit` by the user, or any of those events in a shape it can't attribute: the rows it
     measured stay (with the red "more leaving" line if it applies), "nothing found" never shows. Both providers must
     still agree (complete against partial is "disagree"; round 2 must log the same, else malformed). A hostile
     contract can still hide an allowance under an unknown name with no standard log: the window's own red line for
     an unknown call stays.
  2. **One provider alone could force "too many"** (before merge): the union of both providers' nominations was
     capped. Now "too many" only when each provider's own nominations are over the cap; when only the union is, the
     run is unavailable (`malformed`): neither amber line.
  3. **"Short of funds" blamed on the user without knowing which call failed**: now only when the provider's message
     names the user's address (geth's does; the spec's and anvil's texts don't, so those are `refused`, the quiet
     line). Each read's sender is funded with headroom (0.1 of the coin, an override only) so an L1 data fee charged
     in a simulation can't fail it: unverified against real op-geth until the probe is run.
  4. **A token could tell the before read from the after read** through `BALANCE(ORIGIN)` (the first read's fee
     lowered the one sender's balance). Now two fresh senders, each funded for exactly its own call plus the same
     headroom, so both reads see the same origin balance (an `OriginToken` fixture on anvil shows no row on a coin
     send).
  5. **`BLOBBASEFEE`**: anvil's `eth_simulateV1` takes no override for it (it refuses a `blobBaseFee` key), so it is
     not overridden: the reader now reads it (word 8) and the engine checks it is not zero and the same in both reads.
     Not checked: that it equals what the real next block would have (the node computes it for the simulated block).
  6. **The user as the base block's fee recipient** would see their own tip come back as a false coin "in" row:
     unavailable.
  7. **A transport that ignores the abort signal** could hold the run: each call is now raced against the signal.
  8. **Base blocks that differ** between the providers (another hash at the same height: a reorganisation, a lagging
     provider) are now unavailable (`stale`, quiet), not the amber "disagree": one provider can always cause it.
     This doesn't let a provider turn a real disagreement into a quiet line in any way it couldn't before: it could
     already make any run unavailable (time out, answer malformed), and in every case no estimate rows are shown and
     the window's own warnings stay; "disagree" stays for the same block with different results.
  9. **The probe** now also tries a second burn-address transaction paying exactly the latest block's base fee (no
     tip): the coin must fall by exactly the fee the engine counts, with a non-zero `baseFeePerGas` override, and the
     reads must not fail. Tried only when the burn address holds enough coin for the fee (the engine never overrides
     the sender's balance; it says so otherwise). Still nothing of a user's; still not run against a public endpoint
     here.
  10. **Test gaps** the review's mutations found: a token only provider B nominates; the out-of-gas rule's "no return
      data" clause; the block-N number check; a one-row "maybe more" card of a token or of coin arriving; the import
      scan now also sees double-quoted, dynamic and side-effect imports and `require`. The review's mutation "the fee
      at N's base fee, not capped" is equivalent (the cap is applied before both prices).
  11. Docs: `security.md` now says http is allowed to the loopback only, besides https.
  - Residual risks the review named, unchanged: two colluding providers can still show a false estimate; real-node
    behaviour is unverified until a person runs the probe: `gasUsed` after refunds, an L1 data fee in a simulation,
    `BLOCKHASH` and `BLOBBASEFEE` inside a simulated block on op-geth and geth.
  - Address impact: none.
- 2026-12-08, **after the re-review of PR 230** (the same reviewer at `9f941774`: every finding above closed, one
  regression the fix brought in, smaller items; each reproduced as a failing test first, the re-review's blocks in
  `review-230.test.ts` and the anvil lane; fixed on the same branch):
  1. **Skipping by selector let a drainer opt out of the preview** (before merge; a regression of item 1(a) above).
     A contract the user once approved for 1000 USDC, called as `transferFrom(user, attacker, 1)`, got no preview at
     all, while the same drainer under an unknown name showed "1000 USDC out". Item 1(a) is replaced: nothing is
     skipped by selector any more. Those selectors (the same list) are previewed like any call and their view is
     always partial: the measured rows stay, the red "more leaving" line stays where it applies, "not every change
     was measured" is added, "nothing found" never shows. The phase-1 gate's other rule holds: no estimate beside an
     exact card, so a listed token's own `approve` or `transferFrom`, `setApprovalForAll` and the ERC-721 and
     ERC-1155 transfers (the decoder's cards) still get none (a test per form).
  2. **"Nothing found" beside other changes that aren't balances**: an ERC-777 `AuthorizedOperator`, Ownable's
     `OwnershipTransferred`, ERC-6909's `OperatorSet` and five-field `Transfer`, AccessControl's `RoleGranted`, and a
     wrapped coin's `Withdrawal` (only the coin arriving was shown: the wrapped token leaving has no `Transfer` log).
     The event list is replaced by one rule: any log of the user's call that names the user's address in any topic
     (topic 0 too: anonymous events), other than a 3-topic ERC-20 `Transfer` (its token is read) and the coin's
     synthetic logs, makes the run partial; so does a standard event in a shape it can't attribute, as before. And
     the contract that emitted such a log is read too (`nominateEmitters`; a "soft" nomination), so WETH's `Deposit`
     and `Withdrawal` show the wrapped token arriving or leaving. **Decided: an emitter whose `balanceOf` can't be
     read (before or after) is left out of the reading and the run stays partial**; only a listed or
     `Transfer`-nominated token that can't be read still makes the run unavailable. Why: most such emitters aren't
     tokens (Permit2, an Ownable contract, a role registry), so the strict rule would turn every one of these runs
     into "couldn't try this out" and hide the rows that were measured; the log that nominated the emitter already
     makes the run partial, so leaving it out loses nothing the user is told about. A contract one provider
     nominates by `Transfer` and the other only as an emitter is read strictly. Emitters count against the 20-token
     cap per provider like any nomination; round 2 must name no emitter not read and nominate by `Transfer` nothing
     round 1 saw only as an emitter (else malformed). **The known gaps (written down, not fixable from logs)**: a
     change made with no log at all: ownership, a role, an ERC-777 or ERC-6909 operator set by a plain storage
     write, and assets held in a contract the user owns or controls (a Safe, a vault position): those show
     "nothing found" (an anvil fixture, `Registry.quietly`, pins it). The window's own red line for an unknown call
     stays in every case.
  3. **A view says whether it is complete**: `PreviewView` is now `CompletePreviewView | PartialPreviewView` with
     `complete: boolean`, and every row carries the same flag (`CompleteEstimatedMovement`), so a renderer that shows
     the rows and drops the lines can't pass a partial run's rows where complete ones are required (a type test with
     `@ts-expect-error`, checked by the typecheck). Complete only for a complete successful run whose selector
     doesn't force partial.
  4. **The import scan** also sees a relative import of the directory without a slash (`'../evm-preview'`).
  5. **The anvil lane failed once in set-up** (a `mint` "failed"). Two causes found in the code, both fixed: (a) the
     lane read the set-up transaction's receipt at once, and under load anvil answers the send before the block with
     it is mined, so a null receipt read as a failure: it now waits for the receipt (at most 15 s) and says
     "reverted" or "not mined" apart, as the sponsorship lane's `sendMined` has done since D924; (b) the shared
     helper `scripts/test/anvil.ts` chose a free port and then started anvil on it, so another anvil taking the port
     in between (two lanes or two tests at once, the same chain id) answered the readiness check and was handed back
     as ours (shown by a script on a local anvil: the second anvil exits unbound after the check has passed). It now
     starts anvil with `--port 0` and takes the port from anvil's own "Listening on" line. Not reproduced as a
     failure here; tests pin the waiting (`lane.test.ts`) and that anvils started at once are each their own
     (`scripts/test/anvil.test.ts`).
  - **Known follow-ups for phase 3 (permissions), not fixed now**: (a) read `allowance(user, spender)` before and
    after, so OpenZeppelin v4's allowance-decrease `Approval` inside `transferFrom` and Permit2's logs don't make
    ordinary swaps amber (alarm fatigue: with item 2, most router swaps through such tokens are partial today;
    acceptable while nothing shows the view); (b) "would fail, short of funds" is reachable only with geth-style
    messages that name the address (anvil's and the spec's don't).
  - Noted, not this branch's: the approval window's decoder gives no warning for `transferFrom` on an unknown
    contract; another change looks at it (`packages/core/src/decode/` untouched here).
  - Mutations on the changed lines (28: the any-topic rule, emitters, soft reading, round 2's checks, the cap, the
    forced partial, the `complete` flag, the lane's receipt wait): all caught, six of them only after tests were
    added for them (an emitter only provider B reports; one nominated by `Transfer` on the other; a log not naming
    the user; round 2's emitters; an after-only unreadable reading).
  - Address impact: none.
- 2026-12-09, **phase 2 built: the window, switched off** (branch `feat/evm-preview-window`, from `next` @ `28fe6584`;
  not merged, not deployed). The manifest's `evm.preview` block (Sepolia and Base Sepolia, two providers each from
  different registrable domains, testnet only; `packages/env/src/evm-preview.ts`), `gen-envs`' `HanaEnv.evmPreview`
  (checked again against the engine), `/approve`'s CSP in both policies (`pages.ts` `previewOrigins`, the auth Worker's
  `EVM_PREVIEW_ORIGINS` from `pages-wrangler.ts`), the window's slot (`packages/web/src/auth/preview/`), the 8 s limit,
  the guard restarted when the slot gains something to read, Approve's re-check, unit tests, and a Playwright spec on
  an e2e env of its own (`local-e2e-preview`, port base + 22) with recorded answers. **No manifest has the block: the
  preview is off in every env**; switching it on is a later step (`operations.md`). With it off the window, its CSP
  and the build are as before (tests). Where the build departs from the design, and why:
  1. **Wording** (all of it awaits the Tech Lead's ok; plain words, curly apostrophes). Card: "Test run", tag
     "Estimate", first line "Journear tried this just now without sending it. The real result can differ." Loading:
     "Checking what this would do…". Unavailable: "Journear couldn’t try this out first." (the design's "Decide from
     what's above" dropped: the slot sits above the address rows and details, so "above" would point at the wrong
     things). Nothing found: "In the test run none of your coins or tokens moved, apart from the network fee. It can’t
     see every kind of change." (the design's "…coins, tokens or permissions…" would claim permissions were checked:
     the engine reads balances only, phase 1's note; scoped to the test run after the review of PR 265, below). Would fail, short of funds and "more leaving": as the design. Disagree: **"Journear’s two test runs didn’t
     agree."** "No estimate is shown. Approve only if you expected this from {App}." ("test runs", the card's own
     words, for "checks"). Too many: **"The test run involved more tokens than Journear can list."** "No estimate is
     shown." ("involved" for "touched"; says why no rows). Changed at Approve: **"This changed since you opened it."**
     "Check the test run again before you approve." ("Check it again" didn't say what). New, not in the design: the
     partial line (`not_measured`) **"This test run may not show everything."** "It may miss other changes, such as a
     permission or a collectible, that Journear can’t list." (it also shows when nothing was seen, below); a listed
     token's line in the estimate card "Real USDC (on Journear’s list)", no check mark; "And N more arriving, listed
     under “More details”." and the folded card's heading "Test run: more arriving"; the re-check's status line "Checking it again
     before you approve…"; the fold's label "Why it would fail, in the program’s own words:" ("the program", the
     window's word for a contract); an unlisted token's contract row "Token". {App} is "this app" when the window
     shows no name.
  2. **The guard restarts on every result with something to read**, "nothing found" and "would fail" included; only
     the quiet unavailable line doesn't (the design: "rows or a warning"). It also restarts when Approve's re-check
     starts, and presses during the re-check are ignored (Reject still works).
  3. **The re-check runs only after a result it can compare** (rows, nothing found, would fail); after unavailable,
     disagree or too many the press goes through at once. "Worse": now failing; now too many or disagreeing (unless the
     result on show already was); a new red or amber line; a token leaving that didn't, or more of one; a token
     arriving that no longer does, or less of one. Not worse: the press goes through with the fresh result on show.
     No result (unavailable, past 3 s): the press goes through.
  4. **At most 8 calls per run** (4 per provider; phase 1's note 3), not the design's 6.
  5. **"Recorded answers" in the e2e spec are core's scripted node** (`fake-node.ts`), answering in the browser's
     routes: the engine asks with fresh random values each run (the readers' addresses, `prevRandao`), so a fixed file
     can't answer it; the probe's `--record` output stays the parser's fixtures. No real provider was contacted.
  6. **The e2e stack gains an env and a port** (`PREVIEW_ENV`, `PORTS.previewAuth`; verify's `STACK_PORT_OFFSETS`
     too), so every other spec keeps the switch off.
  7. **`HanaEnv` (a published type of `@hana-id/web`) gains the optional `evmPreview`**, like `evmSponsor` and
     `nearReviewed`; the published packages carry no env with it (`pack:check` passes). No new dependency.
  - Not changed: the approval digest (the same with the switch on or off, a test), `approve-guard.ts`, the vault,
    the decoders, auto-approve, the API's routes; the engine only in comments.
  - Address impact: none. No path, key or derivation changes.
- 2026-12-09, **after the security review of PR 265** (at `e9aea01e`: "ready after changes"; the switch-off path
  confirmed byte-identical; fixed on the same branch, each with tests):
  1. **M1: the re-check ignored inflows**, so a stale "You get" card could be approved: shown "You send 0.1 ETH · You
     get 1,000 USDC", re-run at Approve with only the send (a drained pool, a moved price, a claim switched by time),
     the verdict was "same", the old card went back and the press went through. Now a token arriving that no longer
     does, or less of one, is worse; and once a fresh result exists it is what is on show, never the older one.
  2. **L1**: "too many" and "didn't agree" at the re-check are worse, with their own line on show (not the old card),
     unless the result on show already said so: one bad provider can then force an extra press, never an unsafe
     answer (`security.md`). Unavailable and the 3 s limit still let the press through, with no fresh result to show.
  3. **L2: the slot's height grew with the run** and it sits above Journear's own notes (the out-of-policy line, the
     test-app note, the fee rows): about 20 unlisted tokens arriving pushed them far down a 420 × 680 popup. Every
     outflow stays in view; at most 3 inflows (the coin and listed tokens first), then "And N more arriving, listed
     under “More details”.", the rest in a card of their own (tagged "Estimate") in the folded details. The R1 test
     runs over a notes fixture and the most rows a run gives. Three unlisted tokens arriving still put the facts below
     the first screen of the popup (each carries its contract row): an open question for the Tech Lead.
  4. **L3, wording** (with the rest, awaiting the Tech Lead's ok): the partial line no longer says it "saw" changes;
     the estimate card says "Real USDC (on Journear’s list)" without the exact card's check mark and "checked by"
     (two bad providers, or a contract behaving differently under test, could show a fake "+1,000 USDC"); "nothing
     found" is scoped to the test run so it can't read as an answer to the red box.
  5. **L4, the probe** now checks CORS for the env's auth origin (`--origin`, required: the browser's preflight and a
     POST must both allow it; Node never enforced it), and `--record` also writes `recordings.json`, a bundle marked
     as recorded by the probe; a parser test runs over `packages/core/test/evm-preview/recordings-real.json` once a
     person commits one (none exists: the committed `recordings.json` stays synthetic and says so; no network call was
     made for this). `operations.md`'s switch-on check now needs the "Test run" card on a known-good transaction in
     Chromium, Firefox and WebKit; the quiet "couldn't try" line is not a pass.
  6. **L5**: `security.md` names the providers' limits: a quota shared by every user and usable up by anyone sending
     the auth origin (fails safe: the quiet line), dRPC's Sepolia endpoint is an aggregator and Allnodes is in both of
     the design's pairs (weaker independence than "two companies" reads), and Base calls its public endpoint
     rate-limited and not for production.
  - Address impact: none.
- 2026-12-09, **after the re-check of PR 265** (at `10b82869`: "ready to merge, all findings closed"; the security
  reviewer agreed with the open question in item 3 above): at most 2 inflows in view (was 3), and an arriving unlisted
  token's contract row moves to the folded details. Outgoing unlisted tokens keep theirs in view (which token leaves
  is what matters). An arriving unlisted row in view carries a screen-reader pointer ("Its address is under “More
  details”.", or "is written out below" when the program's row already has it); the folded details list every
  inflow again ("Test run: everything arriving", tagged "Estimate"), each unlisted one with its contract written out
  whole, so each contract is still written out once on the window (D859). "And N more arriving" counts as before.
  The card is set a little tighter (rows 4 px apart, 8 px above and below) so that, with the cap reached, "Your
  account", "Network" and the fee are on the first screen of a 420 × 680 popup: the e2e spec checks it (Chromium; 9 px
  to spare with one outflow, the red box and the program's row; more outflows can still push them down, by design).
  New words, with the rest awaiting the Tech Lead's ok: "Test run: everything arriving" (was "Test run: more
  arriving") and the pointer. Also `security.md`'s "Residual risks" paragraph is set apart from the provider list
  again. Address impact: none.
- 2026-12-09, **the Tech Lead approved the wording and the screens** of the "Test run · Estimate" card as built at
  `d7bd0e84` ("1. approved"), so PR 265 merged into `next` (`c3d8ebae`), switched off in every env manifest. Still
  owed before any switch-on: a person runs the probe against the real providers (operations.md). Address impact:
  none.
- 2026-12-09, **phase 3 built: permissions, still switched off** (branch `feat/evm-preview-p3`, from `next` @
  `c3d8ebae`; not merged, not deployed). The design's phase 3 ("ERC-20 allowances, Permit2 allowances,
  `setApprovalForAll`, as “You allow” estimate rows with the spender read from state") and the two follow-ups
  assigned to it above. **No manifest has `evm.preview`: the preview stays off in every env.** No real provider was
  contacted (the probe still waits for a person). What it does:
  1. **Permissions read, never taken from logs.** An `Approval` (3 topics) or `ApprovalForAll` naming the user
     nominates the emitting contract's `allowance(user, spender)` or `isApprovedForAll(user, operator)`; Permit2's
     `Approval` or `Permit` naming the user, only when Permit2 itself (`0x000000000022D473030F116dDEE9F6B43aC78BA3`)
     emitted it, nominates its `allowance(user, token, spender)` (amount, expiry, nonce). Round 2 reads each before
     and after the user's call, in the same simulated block as the balances; the reader is now one general query loop
     (new pinned code). A permission read makes its log measured, so follow-up (a) is closed: a swap through a token
     that logs its allowance going down (OpenZeppelin v4) or through a Permit2 permit is complete again, not amber. A
     permission that can't be read, or answers out of shape, is left out and keeps the run partial. Both providers
     must read the same values (else "didn't agree"); more than 20 permissions is "too many" on the tokens' rule.
  2. **"You allow" rows**: an ERC-20 allowance that grew, a Permit2 allowance that is non-zero and grew or lasts
     longer, an operator newly given; "No limit" on the exact card's rule for "practically unlimited". In the window,
     under "You send" / "You get", every permission in view (like outflows), each with the unlisted token's or the
     collection's contract and who may take it, each address written out whole once (D859). Beside an exact card
     that says "and maybe more", any permission adds a red line first (`more_allowed`). At Approve's re-check a
     permission given that wasn't, or a larger one (no limit the largest), is worse. A run with a permission row is
     never "nothing found".
  3. **Follow-up (b), "short of funds" without a named account**: when a provider's round 1 says "insufficient
     funds" but names nobody (anvil's and the spec's texts), and neither provider is unavailable, the engine reads the
     account's coin at the base block from that provider (`eth_getBalance`, still within 4 calls) and says "would
     fail, short of funds" only when it is below the value plus gas limit × fee cap (the node's own check before it
     runs anything); otherwise the quiet unavailable line, as before.
  Where it departs from the design, and why:
  1. **The forced partial for permission calls stays**: a call whose selector is `approve`, `setApprovalForAll`,
     Permit2's `approve` or a `permit` still shows "may not show everything" even when the run read the permission
     (an exact card covers listed tokens; the conservative choice; an open question for the Tech Lead).
  2. **Only logs nominate permissions**, never the calldata: a contract can give a permission with no standard log,
     which isn't read (as for balances; the window's red line for an unknown call stays). A contract whose own
     `allowance` lies (or keeps the grant elsewhere) shows no row: an anvil fixture documents it.
  3. **Permit2's expiry isn't shown** (a row's amount says enough; "lasts longer" still makes a row and a worse
     re-check is by amount only). A collectible's single-token `Approval` (4 topics) stays unmeasured: phase 4.
  4. **Permissions aren't bounded on screen** like inflows: they are what can take things later, so every one is in
     view; many can push the window's facts below the first screen (as many outflows can).
  Wording, new or changed (awaiting the Tech Lead's ok with phase 2's; screenshots `p3-*` from the e2e spec): the
  group "You allow", "No limit" · "all of it, now or later" / "all of them, now or later", "All your collectibles",
  "Who can spend it", "Who can take them" (all the exact card's own words); new: **"Through Permit2"**, the
  collection's row **"Collection"**, "up to" / "less than" before an amount, the red line **"The test run shows this
  also lets someone take your tokens or collectibles, which this request doesn’t say. If you’re not sure, reject
  it."**, and screen readers' "Estimate: You allow no limit on USDC through Permit2" (and "(written out above)" for an
  address repeated in the card). Not changed: the approval digest, the vault, auto-approve, the decoders, the API, any
  manifest. Address impact: none: no path, key or derivation changes.
- 2026-12-09, **after the security review of PR 270** (at `b37a160f`: "ready after changes"; fixed on the same branch
  after merging `next`, each with tests; the preview still off in every env):
  1. **M1: a permission log stopped counting once its query answered, whatever the answer**: a contract logging
     `Approval(user, X, MAX)` whose `allowance` says 0 gave a complete run, no row and "none of your coins or tokens
     moved" (phase 2 gave amber). Now the log is used only to distrust the read: it counts as measured only when the
     read after the call equals what the last log for that permission says was set (an ERC-20 `Approval`: its value,
     exactly one word; `ApprovalForAll`: its flag; Permit2's `Approval`/`Permit`: its expiry, 0 standing for the
     block's time as Permit2 stores it). Anything else keeps the run partial; OpenZeppelin v4's decreases stay
     complete. **One departure from the review's rule**: for Permit2 the amount read may be lower than logged (not
     only equal), because Permit2's own `transferFrom` spends from the allowance without a log (a router's permit,
     then the pull); the logs and reads are Permit2's own code's (the probe now checks it), so a lower read is the
     truth, and the row shows the read. The anvil lane's `HidingApprover` is now "partial, amber".
  2. **L2**: the re-check ignored a longer Permit2 expiry. Views now carry it (not shown); a later expiry at the
     same or a larger amount is worse.
  3. **L1**: "would fail, short of funds" read as harmless and is now more common; an app holding the signed
     transaction can send it once the account has funds. Now: **"This would fail if sent now. Your account doesn’t
     have enough ETH for it and its fee. It could still go through later, so approve only if you expected this from
     {App}."** (as the other "would fail" line ends).
  4. **L3**: twenty permissions on worthless tokens pushed the window's facts off the first screen. Every permission
     on a listed token, through Permit2, for a collection or on a token the user holds (or whose balance wasn't read)
     stays in view; allowances on unlisted tokens whose balance was read as 0 before and after are folded past 2:
     **"And N more for tokens you don’t have, under “More details”."**, the 2 in view then without address rows (a
     screen-reader pointer: **"Its token and who can spend it are under “More details”."**), and all of them, with
     their addresses, in a folded card **"Test run: allowed on tokens you don’t have"**. With 18 such allowances the
     facts stay on the first screen of a 420 × 680 popup (the e2e spec measures it). Departure: the review asked for
     the 2 in view to keep their rows; with them the fee row ended about 175 px below the first screen, so they lose
     their address rows, as arriving tokens do. "You allow" now comes before "You get".
  5. **Nit**: an arriving unlisted token also in "You allow" pointed to the folded details while its address was
     above; the pointer now says "above", and no folded card repeats it.
  6. **The probe** checks Permit2's code (`eth_getCode` at its address): the same from both endpoints and the chain's
     pinned keccak-256 in `PERMIT2_CODE_HASHES`; no code passes (no Permit2 row can show). **None is pinned**: no one
     has read it from a real network, so the probe fails on each chain until a person compares the code with the
     verified Permit2 on a block explorer and pins it (operations.md). Permission calls stay amber; Permit2's expiry
     stays off the screen.
  7. **Wording** (awaiting the Tech Lead's ok; phase 2's was approved): "Through Permit2" was jargon; now **"Through
     a shared permission service (Permit2)"** (screen readers: "…through a shared permission service (Permit2)").
     Alternatives: "Through Permit2, a service many apps use to move tokens"; "Using Permit2 (a shared service apps
     use for token permissions)"; "Through a shared approval service". The exact card still says "through Permit2"
     in its warning (`packages/core/src/decode/summary.ts`): worth changing with this one if the Tech Lead picks a
     plainer line. Address impact: none.
- 2026-12-09, **the exact card's Permit2 words, to match** (a separate commit on `feat/evm-preview-p3`, pending the
  Tech Lead's ok; dropped if they say no): `packages/core/src/decode/summary.ts` now says "…spend your tokens through
  a shared permission service (Permit2)" in its headlines and "…through a shared permission service (Permit2)" /
  "…, once" in its warnings, where it said "through Permit2". Words only: the checks, codes and levels are unchanged.
  Address impact: none.
- 2026-12-15, **Permit2's code hash pinned for both test chains** (branch `chore/permit2-code-hash-pins`, PR 415; re-derived
  by the Tech Lead the same day on their own machine, operations.md): `PERMIT2_CODE_HASHES` now has Sepolia
  `0x96d9f5c3…c3751` and Base Sepolia `0xdcde6555…b9ebe` (full values in `scripts/lib/evm-preview-probe.ts` and
  operations.md "Permit2 code hash pins"). Each is the keccak-256 of `eth_getCode` at
  `0x000000000022D473030F116dDEE9F6B43aC78BA3` (the address from Uniswap's deployments page and its `permit2` repo),
  read from three public providers per chain (publicnode, drpc, and Tenderly or Base's own endpoint), all agreeing,
  and equal to the deployed code Blockscout shows for the contract it lists as verified `Permit2` on each chain. The
  two chains' codes differ only in Permit2's built-in chain id and EIP-712 domain separator (as computed for each
  chain), and Ethereum mainnet's only there too: one Permit2. The read code is committed as a test fixture. This
  settles item 2 of the switch-on list, not item 1: the provider probe is still a person's to run. The preview stays
  off in every env. Address impact: none.
- 2026-12-15, **the provider probe passed on both chains** (item 1 of the switch-on list; run by the Tech Lead on
  `next` at 2d2cf706, against sandbox-dev's auth origin, operations.md "EVM transaction preview"): Base Sepolia
  through `sepolia.base.org` and `base-sepolia-rpc.publicnode.com`, Ethereum Sepolia through
  `ethereum-sepolia-rpc.publicnode.com` and `sepolia.drpc.org`; for each, CORS ok for the auth origin on both
  endpoints, Permit2 the pinned code, the no-fee and base-fee runs ok for each endpoint alone and both together, and
  `result: both endpoints support the preview on this chain`. No check was left "not tried". Its recordings are
  committed as `packages/core/test/evm-preview/recordings-real.json` (both chains, item 3), so the parser's tests now
  run over real answers. The switch itself is D1076's (PR 423). Address impact: none.
- 2026-12-16, **phase 5 built, with phase 6's first step** (D1096, the Tech Lead's "all recommended"; branch
  `feat/evm-preview-phase-5`, not merged, for an independent security review; the switch, providers and CSP
  unchanged, so it reaches sandbox-dev from its first page deploy after the merge):
  1. **The double-check.** On a window whose exact card says what moves (a coin send; a listed token's `transfer`,
     `transferFrom` from the user, `approve`, `increaseAllowance`; a collectible's send or operator on a known
     contract) the engine runs silently. The card's promise is read in raw units from the transaction's own bytes and
     paired one to one with the card's rows (`expect.ts`; any row that doesn't pair: no double-check). Only a mismatch
     (more of anything leaving, the coin net of the fee; any permission beyond the card's) shows: the existing red
     "more leaving" / "more allowed" line first, the run's rows under it. "Would fail", "short of funds", "too many"
     (the existing line: "The test run involved more items than Journear can list. No estimate is shown.") and
     "didn't agree" show as on every window. An honest run, a wait and a provider's fault show nothing.
  2. **The one new line** (both sentences confirmed in the code first: `PREVIEW_TEXT.unavailable` and the amber lines'
     ending, core's `RISK_END.warning`): **"Journear couldn’t try this out first. Approve only if you expected this
     from {App}."**, amber, alone, when the transaction itself stopped the run (`cause: 'transaction'`): a gas limit
     too near the block's; an ERC-1155 log from or to the user out of its standard shape; a token the call's own
     `Transfer` nominated that can't be read (or a listed one it left unreadable); each kept only when both providers
     say so (in round 2 only for tokens each nominated itself); and an answer over 512 KiB to a simulation request,
     from either provider (after the security review, below).
  3. **Approve's re-check stays** (decision 5): a silent result counts as one to compare; worse holds the press with
     "This changed since you opened it. Check the test run again before you approve." (A re-check the transaction
     itself stops: worse since the security review, below.)
  4. **Test networks only**: every ordinary EVM transaction on Sepolia and Base Sepolia goes to the two providers,
     plain sends included, behind the same switch; no mainnet (tests over every mainnet Journear knows).
  5. **Phase 6a, OP Sepolia** (11155420): a candidate in core's `PREVIEW_CANDIDATE_CHAINS` that only the provider probe
     runs on (`probeCandidate`); not in `PREVIEW_CHAINS`, the manifest's list or the pins, so nothing can switch it on.
     The probe fails it with no Permit2 code (D1096 point 8) and with code no two people have pinned. The steps (a
     person's probe, a four-eyes pin, then a reviewed switch-on): operations.md "Adding a chain to the preview".
  6. **Records** (the phase 5 plan's follow-ups): F4, the wording of phases 2 and 3 ("You allow", "Through a shared
     permission service (Permit2)", "more allowed") was approved by the Tech Lead in the session of 2026-12-09 ("you
     allow preview: OK", "ok to merge"); the "awaiting the Tech Lead's ok" notes above are history. F5, phase 3's open
     question on permission calls staying amber: D4 of D1076 kept it for the shared selectors; Permit2's own `approve`
     and `permit`s stay amber too, as built (`view.ts`), unchanged here.
  Not changed: the approval digest, the vault, the API, the manifests, the CSP. Address impact: none.
- 2026-12-16, **after the security review of PR 455** (at `0c746e72`: "fix first"; fixed on the same branch, each with
  tests; finding 3, other forced routes to silence, held for the Tech Lead):
  1. **The 512 KiB edge**: an oversized answer counted as the transaction's only when both were, so a call padding its
     logs to the byte (one answer over, one under) got a silent window. Now one oversized simulation answer is enough
     for the amber line; the worst one provider can do this way is a false amber line.
  2. **The re-check could be switched off**: honest and silent at the first run, then blocking the re-check
     (`cause: 'transaction'`) let the press through on the old result. Now that is worse, on every window, unless the
     result on show already said so: no answer, "This changed…" and the amber line, the guard restarted; a later press
     goes through. A provider's own fault at the re-check still lets the press through (decision 5).
  3. **Nits**: a partial run beside an exact card (an unread item owner) is the amber line, not silence; an ERC-721
     collection's count falling by the items the card sends is no false red; a candidate chain's probe fails with the
     base-fee check not tried, and the docs now say that check shows only a provider charging the L1 data fee in its
     simulation (one leaving it out passes). The anvil lane gained a coin send whose receiver pulls approved USDC (red)
     and its honest twin (silent). Address impact: none.
