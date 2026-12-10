### D833. The generic signing paths never make a delegate signature: typed data in the delegate's domain and type-4 transactions are refused there
- Date 2026-11-17 · Status: the approach (Journear's own relayer, an EIP-7702 delegate, the user approves every action)
  decided by the user 2026-11-17; this rule decided while building, confirmed by the user 2026-11-17 · Built:
  `packages/core/src/evm-sponsor/guard.ts` (`isSponsorDomain`), `packages/core/test/evm-sponsor.test.ts`. **Enforced in
  the vault from branch `feat/evm-sponsored-approval`** (after PR 72's independent review, 2026-11-17; not merged,
  not deployed): `packages/web/src/vault/signing.ts` refuses typed data in a pinned delegate's domain before any popup
  or policy (4100, reason `sponsor_domain_reserved`, `SPONSOR_DOMAIN_RULE`), on the normalized object, and checks the
  very object it hashes again when signing; the popup's decoder refuses it too (`decode/request.ts`, `unsupported`, no
  Approve), so the auto-approve matcher, which decodes the same way, can never match it (`decode_failed`, tested with a
  policy-listed pair). Exact name only: a padded or look-alike name is another EIP-712 domain whose digest the delegate
  never accepts, so it is ordinary typed data (the generic red line). Tests `packages/web/test/vault/sponsor-domain.test.ts`
  (key order, hex and string chain IDs, another version or primary type, the name alone, look-alikes, unrelated typed
  data still signs, type 4 refused at the port and by the SDK's `normalizeTxInput`), `packages/core/test/evm-sponsored-approval.test.ts`.
- Decision: a signature the delegate accepts (an `Execute` or an EIP-7702 authorization) is made only through the
  sponsored-action approval and its signers (`signExecute`, `signAuthorization`, D846). The generic paths refuse
  what could make one: `eth_signTypedData_v4` refuses typed data whose domain `name` is a pinned delegate's
  (`isSponsorDomain`: exact name, any version, chain, `verifyingContract` or `salt`; the contract hashes its name as a
  constant, so another name can't make a signature it accepts), and `eth_signTransaction` keeps taking only type 0 and
  type 2 (`parseEvmTxRequest` refuses `type` `0x4` and an `authorizationList` field; the popup's decoder refuses
  EIP-7702 as `unsupported`), so an authorization can't ride in a generic transaction.
- Why: an Execute signed on the generic path would let any page that may ask for typed data run calls as the user's
  account outside the sponsored approval, its allowlist and its limits; an authorization to any other contract would
  hand the account to that contract.
- Not covered by this rule: raw signing (`hana_signRaw`) signs any 32-byte digest, so it could sign an Execute digest
  or an authorization hash. It stays as it is: off unless the app turns it on, refused outright for test apps, and a
  popup with the raw warning every time for live apps (never auto-approved). `personal_sign` can't collide: its
  EIP-191 prefix (0x19 0x45) differs from EIP-712's (0x19 0x01) and the authorization's magic (0x05).
- Address impact: none.

