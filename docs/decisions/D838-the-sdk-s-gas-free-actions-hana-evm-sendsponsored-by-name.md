### D838. The SDK's gas-free actions: `hana.evm.sendSponsored` by name, EIP-5792 over the same, never transparent sponsoring
- Date 2026-11-18 · Status: no transparent sponsoring of `eth_sendTransaction` **decided by the user 2026-11-17** (the
  Tech Lead agreed to this design point); the rest decided while building, **confirmed by the user 2026-11-18** · Built on `feat/evm-sponsor-vault`
  (from `next` @ c6b434f4), not merged, not deployed: `packages/web/src/client/evm-sponsor.ts` (`HanaEvm`,
  `HanaSponsorError`, `isHanaSponsorError`, `EvmSponsorErrorData`, `sponsoredCalls`, `NOT_OFFERED`), `client.ts`
  (`hana.evm`, `sponsoredChains` from `ready`), `ethereum.ts` (`wallet_getCapabilities`, `wallet_sendCalls`,
  `wallet_getCallsStatus`, `EIP5792`, `CALLS_VERSION`), `index.ts`; SDK 0.5.0 (`sdk-version`, the four packages, their
  READMEs and the guide's release notes; **not published**); tests `packages/web/test/client/evm-sponsor.test.ts`,
  `test/client/ethereum.test.ts`; `apps/e2e/tests/evm-sponsor.spec.ts`; docs `docs/integration.md` "Gas-free actions
  (not live)", `docs/architecture.md`.
- Decision: a page asks for a gas-free action by name. `hana.evm.sendSponsored({chainId, calls})` → `{transactionHash,
  status: 'executed'}`: 1 to 8 calls, each copied into a fresh `{to, value: '0x0', data}` (the caller's objects are never
  sent: they could change after the check, and the port refuses shared objects), `value` left out or 0 (`0`, `0n`,
  `'0'`, `'0x0'`), `data` a function call of 4 to 8192 bytes; checked synchronously and sent in the same tick, so the
  approval window opens in the click (D99). Refused before anything is sent: a malformed call (-32602), logged out
  (4100), a chain the vault didn't report (4100 `chain_not_sponsored`, the plain sentence). `hana.evm.sponsorship(chainId)`
  → `{available, reason?, remainingToday?}` from `GET /v1/evm/sponsor/status` (a chain the vault didn't report answers
  `chain_not_enabled` with no request). `hana.evm.sponsoredChains`: the vault's `ready` list (a build property). Errors
  are `HanaSponsorError` (a `HanaError`) whose `data` keeps only exact-shape fields (`status`, `reason`, `requestId`,
  `retryAfterS`, `transactionHash`, `callIndex`, `retryable`, `chainId`), D788's style.
- EIP-5792 (checked against the EIP's current text, 2026-11-18: version "2.0.0", `wallet_sendCalls` params `{version,
  id?, from?, chainId, atomicRequired, calls, capabilities?}` → `{id, capabilities?}`, `wallet_getCallsStatus` → `{version,
  id, chainId, status, atomic, receipts?}` with 100 pending, 200 confirmed, 400 offchain failure, 500 reverted, 600
  partial; `wallet_getCapabilities([address, chainIds?])` keyed by hex chain id, `atomic.status` `supported` | `ready` |
  `unsupported`; errors 5700 unsupported non-optional capability, 5710 unsupported chain, 5720 duplicate id, 5730 unknown
  bundle, 5740 bundle too large; a capability is optional only with `optional: true`): `wallet_sendCalls` runs the batch
  as one `sendSponsored` (atomic: the delegate reverts the whole batch on any failed call), only on a configured chain
  the vault sponsors (5710 otherwise), honours an app's own `id` (5720 for a repeat) or makes a random one, refuses any
  capability not marked optional (5700), more than 8 calls (5740), value, a contract creation; resolves once the batch
  ran. `wallet_getCallsStatus` reads the receipt from the page's own RPC for that chain: 100 until it has it, then 200 (or
  500 for status 0) with `{logs, status, blockHash, blockNumber, gasUsed, transactionHash}`; 5730 for an id this page
  didn't send (256 remembered). `wallet_getCapabilities`: `{atomic: {status: 'supported'}}` on those chains, nothing
  elsewhere (unsupported chains omitted, as the EIP says). No `paymasterService` (ERC-7677) is offered: Journear's relayer
  is not an app-chosen paymaster. viem 2.57.7's own `sendCalls`, `getCapabilities` and `getCallsStatus` run against it in
  the e2e suite.
- Never transparent: `eth_sendTransaction` stays the ordinary path (the user's own fee). Why (the Tech Lead's point): a
  sponsored action is a different thing for the user (one approval that may set up the account, Journear pays) and
  for the page (allowlisted calls only, no value); silently turning a transaction into one would change what the user
  approves and what the page gets back (a relayer's hash, not the user's own transaction).
- Not mirrored in `@hana-id/react` (its hooks don't mirror `hana.near` either): `useHana().client?.evm`.
- Version: 0.5.0 (a minor: new API), the version `EVM_SPONSOR_SDK_MIN` names. The guide's install lines and the READMEs
  name the 0.5.0 tarballs (the doc test asks for the package version); the release notes say it isn't published yet.
- Address impact: none.

