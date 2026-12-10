### D840. An account delegated anywhere but the pinned delegate is refused
- Date 2026-11-17 · Status: decided while building, **confirmed by the user 2026-11-18** (number reserved by the shared
  spec) · Built: `apps/api/src/evm/sponsor-checks.ts` (`classifyDelegation`), `sponsor.ts` (send step 8, prepare's `delegation`);
  tests `apps/api/test/evm-sponsor.test.ts`, `test/evm-sponsor-units.test.ts`. The vault's own refusal is WP3.
- Decision: the account's code is read before every send and prepare. No code: sponsorship needs an attached
  authorization (`409 delegation_required` without one). Exactly `0xef0100 ‖ the chain's pinned delegate`: delegated
  to Journear (`journear`; an attached authorization is dropped, never sent). Anything else (a designator to another
  address, the zero-address designator's leftovers, contract code, a malformed designator): `409 delegated_elsewhere`,
  and prepare answers `delegation: "other"`, `executeNonce: null`, `allowed: false`. The API never sends an
  authorization for such an account (it would re-delegate an account the user pointed elsewhere) and never runs a
  batch through code it didn't pin.
- Why: under another delegate the account's behaviour, storage and nonce are that contract's; Journear can't know what
  a batch would do there, and re-delegating it without the user choosing to would take the account from whatever the
  user set up.
- Rejected: offering to re-delegate (the "turn it off" and change flows are Passport Home's, phase 2).
- Amended 2026-11-17 (branch `feat/evm-sponsor-api`, after its independent review; decided while building, to
  confirm): `requireKnownAccount: false` only in `local*` envs (D834's amendment). The reservation is `gasLimit × the
  fee cap` (not the starting fee: the relayer may replace the transaction with fees up to the cap) `+ the L1 bound + the
  OP Stack operator fee's bound` (Isthmus: `getOperatorFee(gasLimit)` on the GasPriceOracle, `0x275aedd2`; a chain whose
  oracle reverts it has no operator fee, 0; any other failure fails closed). Sends start at most at the relayer's
  `maxStartingFees` (the highest fees two × 9/8 replacements keep within the caps; the relayer refuses a start above,
  `fees_too_high`), so a base fee above that is `503 gas_price_too_high`. Settlement adds the receipt's operator fee
  (`gasUsed × operatorFeeScalar ÷ 10^6 + operatorFeeConstant`), or its bound when the receipt doesn't report one.
- Address impact: none.

- Amended 2026-11-18 (branch `fix/evm-relayer-unaccepted-first`, to confirm): `deadlineMaxS` at most 300 (was 3600):
  a user's action that can't go out is cancelled at its deadline at the latest, so a short window bounds how long one
  can hold the relayer's later transactions up. The vault keeps its wider sanity bound on the API's answer (60 to 3600).

