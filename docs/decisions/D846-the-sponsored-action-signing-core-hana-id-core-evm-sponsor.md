### D846. The sponsored-action signing core: `@hana-id/core/evm-sponsor`, its pinned delegate table, subject layout and shared vector
- Date 2026-11-17 · Status: EVM first, Base Sepolia only, a self-hosted relayer with an EIP-7702 delegate, the address
  unchanged: decided by the user 2026-11-17; the module's details below decided while building, confirmed by the user
  2026-11-17 · Built:
  `packages/core/src/evm-sponsor/{delegates,authorization,execute,guard,subject,tx,errors,values,index}.ts` (subpath
  `@hana-id/core/evm-sponsor`, not in the root entry), `packages/core/scripts/gen-evm-sponsor-vectors.mjs`,
  `packages/core/test/vectors/evm-sponsor-v1.json`, `packages/core/test/evm-sponsor.test.ts`,
  `packages/core/test/evm-sponsor-vectors.test.ts`. Not yet called by the vault, the popup, the API or the SDK.
- Decision (pinned delegates): `SPONSOR_DELEGATES` is pinned data in code, as the verified contract list is; the
  manifest must agree with it, never the other way round. Until the delegate is deployed it holds one entry, a
  placeholder for the local chain 31337 (`placeholder: true`, address `0x7702…7702`, zero code hash) used by tests;
  no Base Sepolia entry until the contract is deployed there and its runtime code hash checked against the artifact.
  Both signers refuse a placeholder entry (`delegate_not_pinned`) unless the caller passes the test-only option
  `allowPlaceholderDelegateInTests: true`; a test checks that no source outside tests passes it.
- Amended 2026-11-17 (branch `feat/evm-delegate-contract`, after `next` took this branch, D841): the 31337 entry is no
  longer a placeholder but the delegate's deterministic deployment, `0xfC5e59d87a21045E5A480cFD75fcf1b010e8e4AA` with
  runtime code hash `0xfcc832fe6c7167e0d45589881b103fed92b3a44fe3dd5d489f43e9d44b1e5fd2`, `placeholder: false`
  (anyone can deploy it on a local node through the deterministic deployment proxy; the local lane does). Still no Base
  Sepolia entry: it is added by the deploy's own change once the Tech Lead has deployed and the on-chain code hash is
  checked. `test/evm-sponsor.test.ts` fails when a non-placeholder entry and
  `contracts/evm-delegate/artifacts/HanaDelegateExecutor.json` disagree on the address or the code hash. The
  placeholder mechanism and its refusals are unchanged, tested against a fixture table
  (`test/evm-sponsor-fixture.ts`, mocked over `delegates.ts` by `test/evm-sponsor-placeholder.test.ts`); the shared
  vector still names its own implementation per case (`0x7702…7702` on 31337) and is not regenerated: its test runs
  the signers against the same fixture table.
- Decision (authorizations): `signAuthorization` refuses chainId 0, any chain not in the caller's `enabledChains` or
  without a pinned delegate, any address but that chain's pinned delegate, and the zero address unless
  `revoke: true` (which allows only the zero address). Nonce below 2^64 − 1 (EIP-7702). `recoverAuthorization`
  refuses a yParity other than 0 or 1, r or s out of range and a high s.
- Decision (Execute): built as typed data and normalized by `normalizeTypedData`, hashed by `hashTypedData` (the
  single EIP-712 hasher), with the contract's exact domain (`HanaDelegateExecutor`, `1`, chainId, `verifyingContract`
  = the account, `salt` = the implementation as bytes32) and type. One to 8 calls, at most 8 KiB of calldata each;
  nonce, deadline and minGas below 2^64; the account, implementation and relayer never zero. `signExecute` also
  refuses an implementation other than the pinned delegate, a chain not enabled, an account other than the key's, a
  deadline or minGas of 0, any call with value (sponsored calls are value 0, D835) and any call to the zero address,
  the account itself or the delegate (defence in depth: the app allowlist is the main control). The builders
  (`executeTypedData`, `executeDigest`, `encodeExecuteCalldata`) stay as permissive as the contract. Only 65-byte r ‖ s ‖ v with v 27 or 28 and a low s is
  accepted anywhere a signature is read, as OpenZeppelin's ECDSA does.
- Decision (subject): `utf8("hana-id/evm-sponsored/v1") ‖ rlp([chainId, account, delegate, authNonce, calls,
  executeNonce, deadline, relayer, minGas])`. `authNonce` is a list, `[]` when no authorization is signed and
  `[nonce]` when one is: an RLP scalar 0 and "empty" are the same bytes, and a fresh account's authorization nonce is
  0, so a bare scalar could not tell them apart. Calls are `[to, value, data]` with value always 0, and `to` never
  the zero address, the account or the delegate. The decoder takes exactly one encoding of each subject (canonical
  RLP, no trailing bytes, exactly 9 fields, 1 to 8 calls, a zero account, delegate or relayer, a zero deadline or
  minGas and chainId 0 refused); the encoder refuses the same, and a test
  checks every single-byte change either fails or is the unique encoding of what it decodes to.
- Decision (relayer transactions): `tx.ts` signs the relayer's type 2 and type 4 transactions with the relayer's own
  key: a destination always, the priority fee at most the max fee, and for type 4 one to 8 authorizations, each for
  the transaction's own chain with a low s.
- Decision (inputs and errors): every caller-supplied object (the tuple, the Execute and each call, the subject, the
  transaction with its access list and authorizations, the options) is read once, an array's `length` included, into
  plain copies that are checked and then used alone; byte arrays are copied before they are checked (an object with
  getters can't pass one value to a check and another to the hash or the encoding; tested with counting proxies).
  Refusals are `EvmSponsorError` with a stable code and a fixed message that never carries a key, a digest or an input
  value, an invalid signing key included (`invalid_input`); the subject decoder throws `DecodeError` as the other
  decoders do.
- Decision (vectors): `packages/core/test/vectors/evm-sponsor-v1.json` is generated by viem alone (independent of
  the module): three cases (a check-in with its authorization; three calls on a delegated account; a call with value
  under an unpinned implementation, which the contract accepts and the wallet never signs) with the domain
  separator, struct hash, digest, signature, calldata, authorization, subject bytes and the relayer's signed
  transaction. Test keys are keccak256 of a phrase in the file. The delegate's forge test reads the same inputs and
  must reach the same digest and accept the same calldata. viem stays a devDependency of `@hana-id/core`; the module
  uses `@noble/*` only (a test walks its imports).
- Left to the next layers (not this module; listed so it isn't lost): the vault takes `enabledChains` only from its
  build manifest (never 31337 outside local builds) and never passes the test-only option; it runs `isSponsorDomain`
  on the same normalized object it hashes; it decodes and re-checks the subject the popup showed (the pinned
  delegate, the manifest's relayer, its own account, the deadline window, minGas at least the manifest's,
  allowlisted targets and selectors); it signs an authorization only when the account isn't already delegated and
  refuses an account delegated elsewhere (`delegationTarget`, D840); it never auto-approves (D839). The relayer
  re-verifies both signatures, pins the authorization's address to the table, sends with `to` = the account and value
  0, enforces its caps, simulates before sending, keeps the budgets (the OP-stack L1 data fee included) and is
  idempotent per request (D837, superseded by D851).
- Rejected: viem or another EVM library at runtime (the vault's bundle and the repo's single EIP-712 hasher); a
  second EIP-712 hasher for the Execute; an authorization signer that takes any address (the pinned table is the
  safety property); a bare scalar for the subject's authorization nonce (ambiguous at 0).
- Address impact: none. EIP-7702 sets code on the user's existing account; its address and derivation are unchanged.

