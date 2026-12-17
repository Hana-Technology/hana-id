### D1166. Solana mainnet vault check: two providers agree, a 32-slot gap limit, one re-ask after 1.2 s
- Date 2026-12-17 · Status: **engineering choices of piece M2d (no wording, contract or product change), for the Tech Lead's review** · Branch: `feat/solsui-mainnet-m2d-vault-solana`
- **Decision.** The vault's Solana network check takes a network (M2 plan section 1.6; D1137 point 2, D1163, D1164):
  1. **`SolanaView` takes a network** (`options.network`, devnet when absent; anything else, `null` included, throws
     at construction, as D1163's sources). `devnetBlockhash` becomes `currentBlockhash`. **Devnet is unchanged**:
     every provider the build names must prove devnet and vouch; `context.slot` is not read; words, reasons and data
     are phase 1's byte for byte.
  2. **Mainnet: exactly two https providers on two hosts**, checked again in the constructor though the schema
     (D1164) already requires more: the same host on another port or path, a trailing-dot host, a non-https URL (the
     loopback's `http:` included) or credentials in the URL throw. Two registrable domains and no shared hosting
     suffix stay the schema's rule only: they need the Public Suffix List (`tldts`, in `@hana-id/env`), which the
     vault page doesn't carry. A pair the constructor refuses leaves `solanaMainnet` null with a console warning, so
     the vault still starts and a mainnet request gets 4200 (fail closed); a `local*` loopback pair therefore builds no
     mainnet view. Each provider is asked its genesis hash **every time** (the re-ask included) before anything else;
     both must say `true`; any failure, timeout, oversize, out-of-shape answer or wrong genesis on either is
     unavailable (`solana_rpc_unavailable`): no answer stands in for a missing one.
  3. **Slot-gap limit `SOLANA_MAX_SLOT_GAP` = 32** (about 13 s at 400 ms a slot) between the two `isBlockhashValid`
     answers' `context.slot` (a safe non-negative integer on mainnet, else out of shape): further apart is
     unavailable, checked before the answers are read, so a lagging node can neither vouch nor cause a re-ask. A
     blockhash is valid for 150 slots, so 32 leaves a fresh one well inside on both; the 2026-12-17 read-only probe
     saw PublicNode and Tatum 0 to 3 slots apart. **The slot is self-reported**: the gap stops an honest node that
     lags, not a lying one (a liar can report any slot); the defence against a liar is two independent providers that
     must both prove mainnet and vouch.
  4. **One re-ask** when exactly one says `false` and the gap is fine: both are asked again (genesis hash and
     blockhash) after `SOLANA_MAINNET_REASK_MS` = 1,200 ms (the keyless spacing, `SOLANA_PROVIDER_SPACING_MS`); only
     two `true` then pass, anything else is `not_valid` (4100 `solana_blockhash_unknown`). Two `false` are refused at
     once, never re-asked: the re-ask can only cover a hash one node saw a moment before the other.
  5. **`vault/chain-network.ts`** `checkSolanaNetwork(views, messageBytes, network)` holds the check; `vault.ts`
     passes the request's network (devnet only, by the port's type). A network without a view is 4200 ("Solana
     mainnet is off in this Journear Passport environment"), nothing fetched. Mainnet's refusals say "Solana mainnet"
     and add `network: 'mainnet'` to the data; **devnet's data gains no field** (the partner sees exactly what it did).
     The mainnet words go to the Tech Lead with M3's wording; no one can see them before then.
  6. **The mainnet view is built only in a demo build** (`demoBuild`: a test app in a dev testnet env) whose env has
     both `solana` and `solanaMainnet`; else null. No request reaches it in M2: the port takes only devnet (pinned by
     a test: `mainnet`, `mainnet-beta`, `Mainnet`, `testnet` are dropped as bad requests, with no fetch).
  7. **The probe's `--vault-origin`** runs the vault's own `SolanaView` (imported from `packages/web`) with that
     `Origin` and the generic User-Agent `chain-provider-probe` (M2c's probe-fetch names the same one), after a pause of
     the spacing so the probe's own calls don't count against the vault's; devnet until M2c's `--network`.
- **Why.** A Solana message names no network and the signer's `'devnet'` only picks the token list (D1163 point 5),
  so this provider check is the binding. Two independent providers that must both answer and agree mean one lying or
  stale node can't make a transaction look like mainnet's (or not); the gap limit stops a node far behind from
  vouching on a view of the chain the other no longer has; asking the genesis hash every time catches a provider
  re-pointed mid-page or mid-check. The re-ask removes the one benign split (propagation) without ever weakening a
  refusal.
- **Found while building (for the Tech Lead, not decided here).** Tatum's keyless Solana gateway allows **5 requests a
  minute** (its 429 says so; `retry-after: 60`). The vault's mainnet check is 2 calls per provider (4 with the
  re-ask), so about two checks a minute per IP; the probe's 10 in a row fail from the third. D1137 point 2's pair
  needs that weighed before it goes into a manifest. Separately, OnFinality's devnet endpoint (one request a second)
  refused 9 of 10 of the vault's devnet checks from this machine, the two calls going back to back.
- **Rejected.** Proving the genesis hash once per page and caching it (a re-pointed provider would pass); a re-ask
  on any disagreement including a lagging one (a lagging node could then delay or tip a check); more than one re-ask
  (a slow way to the same answer; the user retries); a wider gap such as 150 slots (a node that far behind can't
  vouch for a hash's freshness); adding `network` to devnet's refusal data (a change partners would see, for no use
  in M2); reading devnet's `context.slot` (devnet behaviour stays as it was).
- **Sui note (M2e, 2026-12-17, `feat/solsui-mainnet-m2e-vault-sui`; engineering choices, for the Tech Lead's review).**
  The Sui twin follows points 2 to 7, with these differences:
  1. **`vault/sui-grpc.ts` `SuiGrpcView`, on gRPC-web** (M2 plan section 1.6's second scoping call): testnet's
     GraphQL `SuiView` is unchanged, word for word. The view takes `options.network` (`testnet` or `mainnet`, nothing
     else; no default: testnet is the probe's only use) and exactly two https **origins** on two hosts: a port, a path,
     a query, a fragment, a trailing-dot host or credentials throw, letter case and number spellings of one host count
     as one (the URL parser normalises them). A pair it refuses leaves `suiMainnet` null with a console warning (4200).
  2. **Per provider, every time, one call after the other** (the two side by side): `GetServiceInfo` first (the chain
     identifier must be the network's, else nothing more is asked of it), then one `BatchGetObjects` of every gas and
     token coin (each id once, at the version first named; one named again at another version or digest can't stand).
     A coin stands only with the transaction's digest, owner kind address (1) exactly and the sender as owner; a
     per-object `NOT_FOUND` (5) or `OUT_OF_RANGE` (11) is "not there", any other per-object status, or any call
     failure, is unavailable (`sui_rpc_unavailable`). No coin at all: both must still answer the chain identifier.
  3. **Checkpoint-gap limit: core's `SUI_MAX_CHECKPOINT_GAP` (60)**, the window's test-run rule, reused rather than a
     new number: the two `GetServiceInfo` heights, checked before the answers are read. **Self-reported**, as point
     3's slot: it stops honest lag only.
  4. **Three answers, so the re-ask rule is stated on them.** The same answer from both is the answer. Exactly one
     `valid`: both asked again (chain identifier too) after `SUI_MAINNET_REASK_MS` = **1,000 ms** (the test run's
     retry wait; no keyless spacing is known for Sui); only two `valid` then pass, otherwise the answer is **the
     strictest of both rounds** (`not_valid` over `coins_not_valid`): a re-ask can never soften a first-round
     refusal. Two refusals (even two different ones) are the stricter at once, never re-asked.
  5. **A whole-check budget, `SUI_GRPC_CHECK_BUDGET_MS` = 20 s**: each call's limit is the smaller of 8 s and what is
     left of it, and a race on the vault's own timer ends a call whose fetch ignores the abort (the body's read
     included). Without it the worst case is two rounds of two 8 s calls plus the wait, 33 s before the popup. The
     Solana view has no such budget (its worst case is 33.2 s): for the Tech Lead, whether Solana gets the same.
  6. **Mainnet words**: "Sui mainnet is off in this Journear Passport environment" (4200), "Journear couldn’t check
     this transaction on Sui mainnet, try again", "This transaction’s gas coins aren’t on Sui mainnet: build it again
     from a mainnet RPC", "This transaction’s coins aren’t on Sui mainnet: build it again from a mainnet RPC", each
     refusal's data with `network: 'mainnet'`; testnet's data gains no field. They go to the Tech Lead with M3's
     wording. The token coins come from `suiTransaction`, whose rule is testnet's in M2 (a mainnet reservation or
     expiry is refused before this check): M3 gives the mainnet rule.
  7. **The probe's `--vault-origin`** (`scripts/lib/sui-vault-probe.ts`) runs `SuiGrpcView` with that `Origin` and the
     generic User-Agent on the send's coin, the coin with its digest changed, at version - 1 and as another
     address's, and 10 in a row; testnet until M2c's `--network`. Claude's read-only mainnet run (2026-12-17,
     Mysten and Suiscan): CORS ok, every expected answer, gap 0 to 2 checkpoints, about 0.5 s a check, no 429 in 7
     checks (operations.md).
  8. **After the security review of PR 553** (approved; its fix round): both mainnet views (`SolanaView` too) refuse
     an IP-literal host (any IPv4 spelling, which the URL parser turns into dotted decimal, or anything in `[...]`)
     and `localhost` or a name under it, with pinned reasons; each Sui round shares one `AbortController`, so the
     first provider to fail stops the other's calls (in flight and not yet sent); the budget runs on
     `performance.now()` (monotonic); a coin core's batch can't ask about is unavailable, not a thrown `TypeError`;
     and `checkSuiNetwork` refuses a transaction the signing rule refuses (`suiTransaction` `ok: false`), in the
     rule's words and reason (as `signing.ts` refuses it first on testnet), before any provider is asked, instead of
     checking it as one without token coins.
  9. **Lag within the gap after the re-ask reads as "not on mainnet".** A coin one node has and the other hasn't
     seen yet, still split after 1,000 ms though the heights are within 60, is refused as `sui_gas_unknown` ("aren’t
     on Sui mainnet"), not as unavailable. M3 should measure how often that happens with the probe before settling
     the wording or the wait.
  Rejected: GraphQL plus gRPC (two readers whose answers don't compare field for field); counting a per-object status
  other than 5 and 11 as "not there" (a node's internal error would read as a refusal, or a refusal as a pass on
  re-ask); a per-provider re-ask (one provider could tip the answer alone); re-asking on two different refusals.
- **D1173 note (2026-12-17, `feat/solana-mainnet-one-provider-demo`).** Point 2's "exactly two" stays the rule for
  every build but one: in a demo build the vault passes `demoBuild: true` and the mainnet `SolanaView` also takes
  one provider, with the same refusals (https, no IP literal or `localhost`, no credentials, the genesis hash every
  time); that provider alone must say `true`, and point 4's re-ask doesn't apply (`false` is `not_valid` at once).
  The manifest takes one only in the staff mainnet demo's env (a testnet `local*`/`sandbox*` env), and the window's
  one-provider source only for a test app's request in a demo build. The code takes any one https host meeting the
  rules; PublicNode is the chosen one. The "Found while building" note on Tatum is settled by D1173: Tatum is
  dropped, the demo runs on PublicNode alone, and live apps need a second independent provider (row 7.31).
- **Test-send check note (M2g, 2026-12-17, `feat/solsui-mainnet-m2g-test-sends`; engineering choices, for the Tech
  Lead's review).** The Tech Lead's answer to the M2 plan's question 1 (option A, 2026-12-17): in a demo build, each
  Sui testnet request is also asked of the mainnet pair. Built for Sui; Solana's half is built on the one-provider
  demo change (point 5).
  1. **The question is the reverse of `coinsOn`, so is its agreement**: `SuiGrpcView.anyCoinOn` is `held` as soon as
     either provider holds any one coin (gas or token) at its id, version and digest, whoever owns it (stricter than
     `coinsOn`'s owner rule, after the security review), and `not_held` only
     when both answered (chain identifier every time, within the 60-checkpoint gap) and neither holds any. One round,
     no re-ask (a disagreement is already a refusal), the same 20 s budget. A coin named twice, none at all, or more
     than one batch is unavailable (the rules refuse those first).
  2. **`chain-network.ts` `withMainnetCheck(testnet, mainnet)`** runs both checks at once and settles both (a testnet
     refusal aborts the mainnet calls, one shared `AbortController`, so it isn't held up): testnet's refusal wins,
     unchanged; then `<chain>_mainnet_check_unavailable` (`api_unavailable`), then `<chain>_is_mainnet`
     (4100). Only a definite "not on mainnet" passes. With no mainnet view it is exactly the testnet check. The coins
     come from the one `suiTransaction` evaluation `checkSuiNetwork` already does (no second one).
  3. **Wording: none new.** Both refusals say signing.ts's generic "The request could not be signed" (one constant,
     `errors.ts` `REQUEST_NOT_SIGNED`); the reason is in the data, with `chain`. For the Tech Lead to confirm, with
     M3's wording.
  4. **No coin object, no ask**: the only such shape is a plain SUI send paid by the address balance's reservation
     alone (a token send always names its coins; a plain send's empty payment is refused), bound to testnet offline
     by the reservation's mask.
  5. **Solana's half (built, `feat/solsui-mainnet-m2g-solana`)**: the same helper around `checkSolanaNetwork`'s devnet
     path, when the vault has a `solanaMainnet` view, asking `SolanaView.blockhashOnAny` (beside `currentBlockhash`,
     whose "every provider says true" can't express "any says true"): `current` as soon as any mainnet provider proved
     mainnet's genesis hash and called the blockhash current (whatever the other answered, or if it failed);
     `not_current` only when every provider answered `false` (two: within 32 slots) and each "no" is proved fresh
     (its finalized slot, no later than the answer's, with a block time within 30 s of the vault's server-corrected
     clock: a stuck node is unavailable); anything else unavailable. The genesis hash first every time, one round, no
     re-ask, one provider (the staff demo) or two. Asked again just before signing (`recheckSolanaMainnet`, after
     Approve), the same refusals, nothing signed on one. A 20 s budget for the whole check, the bound on up to four
     calls a provider (8 s each). Refusals `solana_is_mainnet` / `solana_mainnet_check_unavailable`, the same generic
     line. A durable nonce (its blockhash a stored nonce, current on no network) never reaches it: the signing rule
     refuses AdvanceNonceAccount in both shapes. Residual (security review, M1): a timing race, with one provider or
     two: a mainnet blockhash valid for 60-90 s, made up to roughly 15-20 s ahead of a lagging but fresh provider (its finalized block under 30 s old), can read as
     "no" at both asks if timed, and a refusal can be retried freely; the ask before signing shrinks it to the moment
     the key is used. Rejected: a freshness rule on the vault's device clock (a wrong clock would refuse everything;
     the server-corrected clock is used). Re-review round: the age is 30 s (finalized runs about 13 s behind the tip,
     so a node may lag roughly 15-20 s); a JSON-RPC error for the latest finalized slot's block time is asked once
     about the slot 4 before (a load-balanced node may not have it yet); a manifest's mainnet providers refused at
     start-up fail closed (devnet requests refused as `solana_mainnet_check_unavailable`; Sui's the same); and
     `tryAutoSign` refuses any Solana request outright.
  6. **A point in time** (security review, L1): "not held now". A coin reaching mainnet at that version seconds later,
     or seen by neither provider yet, passes. **Follow-up, not built:** require an expiry naming testnet's chain
     (`ValidDuring`) on every Sui transaction, which binds it offline and removes the timing gap.
  7. **Switch-on step** (L2): before a manifest gets `sui.mainnet`, the M2e probe (`coinsOn` on mainnet,
     `--vault-origin`) must show that exact pair answering a held coin `valid` (operations.md): a pair that says "not
     there" for everything would pass every test send.
  Rejected: the first refusal to arrive wins (the answer would depend on timing); re-asking a split (it can only
  turn a refusal into a pass); "not on mainnet" as soon as one coin is absent (enough in principle, as a transaction
  needs every object it names; the stricter "none of them there" costs a genuine test send nothing).
- Address impact: **none**. No derivation path, key, domain string or address call changes.
