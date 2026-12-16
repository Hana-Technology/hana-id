### D1114. Sui phase 2b: how the two-provider test run of a plain SUI send is built
- Date 2026-12-16 · Status: **build choices (Claude, under D1112); the Tech Lead may revisit any point in review** ·
  Branch: `feat/sui-test-run` · Continues D1112 (points 6 to 8), on D1109's pattern
- **Decision.**
  1. **The switch.** The manifest's `sui.preview` (`{grpc, grpcFallback}`, beside the vault's `graphql`) turns the
     test run on; no checked-in manifest has it. Each is a bare `https` origin (gRPC-web methods are paths of their
     own), the two different origins, and outside `local*` envs (so in `sandbox*` envs too) two registrable domains (two companies).
     The build carries it as `HanaEnv.suiPreview` (not in `HanaEnv.sui`: the vault never calls these providers, D1112
     point 7) and the auth Worker's `EVM_PREVIEW_ORIGINS` carries its origins beside the EVM and Solana previews'.
  2. **gRPC-web, our own code.** Sui's GraphQL has no simulation the window can use the same way, so the run speaks
     `sui.rpc.v2` over binary gRPC-web with a small strict protobuf reader and writer in core (no Sui SDK in the
     pages; the requests are checked byte for byte, and the answers' field numbers against `@mysten/sui`'s generated
     types, in the tests). Only the headers `content-type` and `x-grpc-web` are sent (Triton's preflight allows a
     fixed list); answers are capped at 64 KiB.
  3. **Per provider, per run**: `GetServiceInfo` every run (cheap; no limit was seen, so nothing is saved by keeping
     it, unlike Solana's genesis hash) and one `SimulateTransaction` (checks on, `do_gas_selection` false, a read mask
     of only what is compared). **No per-call retry**: the agreement rule's one retry (1 s later, both simulate again)
     is the only one, so 2 calls per provider, at most 3; calls to one provider never overlap; no spacing.
  4. **A refusal before running is a failure only for a stale or missing object**: gRPC `INVALID_ARGUMENT` on the
     simulation whose `grpc-message` holds one of Sui's own texts for an object not found, unavailable for
     consumption, with the wrong digest, or deleted (`SUI_OBJECT_REFUSALS`, from sui-types `error.rs`, each naming
     an object id) counts as that provider saying the send fails (`rejected`). Any other refusal, `INVALID_ARGUMENT`
     included (an empty or misshapen request gets it too), is unavailable, so a node update can only make the run
     silent, never turn every send amber (review of PR 471). Both refusing gives the amber would-fail line; one alone
     gives a retry then disagree. The probe prints each endpoint's answer for a stale coin and whether the window
     knows its words, and its CORS check requires `grpc-status` and `grpc-message` to be exposed to the page.
  5. **The fee and the objects**: the fee is computation + storage − rebate and must be at most the gas budget;
     exactly two balance changes (sender −amount −fee, recipient +amount, both SUI); objects not owned by the
     sender before the run are not checked (the recipient's new coin, shared system objects), and the sender's may
     change only if they are gas coins kept or merged away. A digest the provider gives must be the bytes' own; a
     provider that gives none is accepted (the read mask asks for it).
  6. **The window**: as D1109 points 5 and 6 (silent unless wrong, every line an existing one, Approve never held,
     the re-check stops a press only when both now say it fails), with 8 s for the run.
  7. **Row 7.28** in mainnet-readiness: before mainnet, two providers must agree before anything is signed, and
     that check can't be silenceable.
- **Why.** The run backs nothing (D1112 point 7), so each choice errs toward silence over a false alarm, while one
  provider alone is never shown. gRPC-web is the only simulation that both chosen providers answer from a browser
  (plan section 2, probed). Keeping the per-call count at 2 respects keyless endpoints with no published limit.
- **Rejected.** `@mysten/sui`'s gRPC client in the pages (a large dependency for two calls; our reader is strict
  and small). A per-call retry (up to 5 calls per provider for no gain on a run that backs nothing). Treating
  every `INVALID_ARGUMENT` as unavailable (a stale coin, the commonest real failure, would then always be silent),
  or every one as "fails" (a node change in what it refuses would turn every send amber).
- Address impact: **none**.
