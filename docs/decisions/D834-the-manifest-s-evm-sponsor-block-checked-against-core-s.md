### D834. The manifest's `evm.sponsor` block, checked against core's pinned delegate table, generated as `EVM_SPONSOR` and the vault's chain table
- Date 2026-11-17 · Status: the block, testnet only, Base Sepolia first and a pinned delegate decided by the user
  2026-11-17; the rest decided while building, confirmed by the user 2026-11-17 · Built: `packages/env/src/evm-sponsor.ts` (schema, rules,
  `evmSponsorDelegateProblems`, `evmSponsorPageChains`), `src/schema.ts` (`evm`), `src/evm-sponsor.test.ts`,
  `src/evm-sponsor.fixture.ts`, `apps/api/src/evm/sponsor-config.ts`, `apps/api/test/evm-sponsor-config.test.ts`,
  `apps/api/scripts/gen-wrangler.ts` (`evmSponsorVars`, `evmRelayKeysLine`), `scripts/test/gen-evm-sponsor.test.ts`,
  `apps/api/src/env.ts`, `packages/web/scripts/gen-envs.ts`, `src/hana-env.ts` (`evmSponsor`), `test/gen-envs.test.ts`,
  `.gitleaks.toml`, `scripts/secret-scan-selftest.mjs`, `envs/README.md`, `docs/operations.md`.
- Decision: an optional `evm: { sponsor }` block beside `near` (fields and bounds in `envs/README.md`). Absent = off
  everywhere. The schema's rules are one pure function, `evmSponsorProblems`, which also names a non-testnet network
  (the manifest's enum allows only testnet today). Chains must be in core's `TEST_EVM_CHAINS`: `packages/env` keeps the
  ID list itself (it doesn't depend on core) and a test in `packages/web` checks it equals core's; 31337 and 1337 only
  in `local*` envs; `opStack` true exactly on the OP Stack test chains (84532, 11155420).
- Addresses are EIP-55 checksummed (the form `checksumEvmAddress` in core writes and explorers show): an all-lowercase
  or mistyped one is refused, so a typo is caught at `gen` (`@noble/hashes` 1.8.0, already in the workspace, added to
  `packages/env` and `apps/api` for keccak). Selectors are lowercase.
- Pinned delegate: `evmSponsorDelegateProblems(sponsor, pinned, envName)` takes the table as a parameter (shape of
  core's `SPONSOR_DELEGATES`; `address` compared case-insensitively, and `placeholder`) so `packages/env` needs no
  dependency on core. The generators run it: the API's `gen` (`evmSponsorVars`) and the page build (`gen-envs`
  `sponsorProblems`) refuse a block when no table is passed, a chain has no pinned entry, a delegate differs, or the
  entry is a placeholder (`placeholder: true`, a test stand-in; core's 31337 entry was one until D846's amendment made it
  the delegate's deterministic deployment, so the rule is now tested with a fixture table) outside a `local*` env. Wired (after
  `next` @ d39d1d69 brought core's module): `gen-envs` `main` defaults `sponsorDelegates` to `SPONSOR_DELEGATES`; the
  API's `gen` loads it in its command line (`cli`, a dynamic import: `apps/api/vitest.config.ts` imports
  `gen-wrangler.ts` under Node's own type stripping, which core's sources don't support), while `main` and
  `wranglerConfig` still take it as a parameter. Core has no Base Sepolia entry yet, so a non-local env with the block
  is refused until the delegate is deployed and pinned.
- `EVM_SPONSOR` (API var): the block as JSON, its fields in a fixed order and nothing else (`evmSponsorVar`). `gen` also
  runs the API's parser on it and refuses a var the Worker would refuse. The Worker parses it again at run time
  (`parseEvmSponsorConfig(raw, { network, envName, pinnedDelegates })`, same bounds and rules but the provider check on
  `rpcFallback`, which needs the public suffix list) into wei and gas as bigints; the config is immutable all the way
  down (plain frozen objects with no prototype, frozen arrays; no Map; `sponsorChain` and `sponsoredTarget` look
  things up). Anything absent, malformed, out of bounds or off testnet is `{ status: 'unconfigured', reason: 'absent' |
  'invalid', problem }`, never a partial config. Self-contained (no Worker-only types, no core root import), so `gen`
  runs it in Node; tests keep its bounds and chain lists equal to the schema's.
- Run-time delegate check: `pinnedDelegates` is core's pinned table. With the block present, no table, a delegate that
  differs, a chain with no entry or a placeholder entry outside a `local*` env is `invalid`. The sponsorship handlers
  (WP5a) must pass `SPONSOR_DELEGATES` from `@hana-id/core/evm-sponsor` (which typechecks in the Worker); tested with a
  fixture table and with core's own.
- Shared rules (after the independent review, 2026-11-17): amounts are converted by exact decimal arithmetic on
  `String(v)` (exponent forms included) into a BigInt of the smallest unit, refusing more decimals than it allows
  (`sponsorDecimalUnits`; a float conversion refused valid values such as 33.999997859 gwei); loopback hosts
  (`isSponsorLoopbackHost`: `localhost`, `*.localhost`, 127/8, `[::1]`, IPv4-mapped 127/8, each with a trailing dot)
  and the RPC URL rule (`sponsorRpcUrlProblem`: https DNS names, no IP literal, no loopback or `.local` host outside
  `local*` envs, no credentials, path, query or fragment: no API keys in manifest URLs, a keyed RPC goes in a secret)
  are one block of code copied word for word into both packages (they can't share code), with a test comparing the
  text and differential tests comparing the answers. `__proto__`, `constructor` and `prototype` keys are refused
  anywhere in the block, explicitly, by both (zod's records drop a `__proto__` key silently); `null` for an optional
  field is refused by both.
- `EVM_RELAY_KEYS` (API secret): a JSON array of exactly one `0x` + 64 lowercase hex secp256k1 key, because every
  signed batch names one relayer (`relayerAddress`). `.secrets/<env>/evm-relay-keys.json` (0600);
  `gen --dev-vars` writes it only when the key's address is `relayerAddress`, refuses the file for an env without the
  block, and never shows the key. The secret-scan rules catch the file and a pasted `EVM_RELAY_KEYS=` line (self-test
  cases added).
- Vault build: `HanaEnv.evmSponsor = { "<chainId>": { delegate, relayer } }`, only after the same delegate check (D855 adds the chain's public `rpc` and `rpcFallback`).
- Not in this package: routes, the relayer, the vault's signing, `env-secrets` and deploy steps for the new secret
  (later packages).
- Rejected: importing core into `packages/env` (a new dependency edge for one list); a check at schema time with a
  table the schema can't see; all-lowercase addresses (no typo check); several relayer keys (one `relayer` is signed).
- Amended 2026-11-17 (branch `feat/evm-sponsor-api`, after its independent review; decided while building, to confirm):
  `requireKnownAccount: false` is accepted only in `local*` envs, by both the schema (`evmSponsorProblems`) and the
  Worker's parser (`parseChain`), with a differential test for both env kinds (`scripts/test/gen-evm-sponsor.test.ts`):
  off, anyone holding a publishable key could make the relayer pay from accounts they make up.
- Address impact: none (no derivation changes).

- Amended 2026-11-18 (branch `fix/evm-relayer-unaccepted-first`, to confirm): two more rules in both parsers' shared
  block (`sponsorTipCapProblem`, `sponsorBatchSizeProblem`, word for word in `packages/env/src/evm-sponsor.ts` and
  `apps/api/src/evm/sponsor-config.ts`, the differential test as before): a tip cap that leaves no starting tip after
  the relayer's two bumps (under 3 wei) is refused, and `maxCallsPerBatch` × the chain's largest target `maxDataBytes`
  above 30 KiB (the relayer's calldata limit) is refused.

