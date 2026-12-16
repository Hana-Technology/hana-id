# DRAFT: the Sodax partner fee, for the Tech Lead to re-read (piece D, D1089)

**Not a review.** Drafted by an agent on 2026-12-16 (`feat/sodax-fee-row`); an agent is not a signer
(`docs/program-review.md` "Who"). Its claims are leads to check from the sources, not evidence. When Ting Tze Chuen (the
Tech Lead, the only signer) reviews the two swap entries (`sodax-base-swap`, `sodax-stellar-swap`), the fee part of each entry's note
(`docs/program-reviews/sodax/<date>-<entry>.md`) is written from the Tech Lead's own reads; this file can then be deleted.
Signing an entry's review with `fees` (the implementation and code hash below) is what turns the "Fee" row on for that
entry; signing it without `fees` keeps every swap with a fee red.

## 1. The code identity: is the source read the code that runs?

| Item | Value (2026-12-16) | How to read it again |
|---|---|---|
| Intents proxy (Sonic, chain 146) | `0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef` | `SODAX.intents` in `packages/core/src/sodax-deposit.ts`; Sodax's deployments page and `@sodax/types@2.2.0` |
| Implementation (EIP-1967 slot `0x3608…2bbc`) | `0x6695855f185e917b593d29b49fffeca02df6b512` | `eth_getStorageAt(proxy, 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc, latest)` on `https://rpc.soniclabs.com` and `https://sonic-rpc.publicnode.com` |
| Runtime code hash | `0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd` (12,467 bytes) | keccak256 of `eth_getCode(implementation, latest)`, both providers; or `corepack pnpm --filter @hana-id/scripts run check-reviewed-programs sandbox-dev` |
| Source | Sonicscan, verified "Exact Match": <https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code> | Its "Deployed Bytecode" equals the chain's runtime code (compared byte for byte on 2026-12-16) |
| Compiler settings | solc v0.8.33+commit.64118f21, optimizer on, 200 runs, EVM prague, viaIR false, metadata ipfs | Sonicscan's page ("settings.json" in its source list); the code's CBOR tail names solc 0.8.33 |
| Files the fee rests on (sha-256) | `contracts/intents/Intents.sol` `438bed5e…d21539`, `contracts/intents/IntentDataLib.sol` `cb90a33a…dfc2fb3` | `SODAX_FEE_READING.sourceSha256` in `packages/core/src/reviewed-programs.ts` |

Recommended for the Tech Lead, not done by the agent (its compiler download was refused): compile Sonicscan’s
44 source files with the settings above and compare the runtime code (less its CBOR tail, or with it) to the chain's.

Done since by another agent's draft (2026-12-16, `docs/program-review-drafts/sodax/2026-12-16-sodax-base-swap.md`
section 8; still a lead, not evidence): with solc 0.8.33+commit.64118f21 and the settings above, all 12,435 bytes of
code are identical to the chain's and the 32-byte metadata hash in the CBOR tail differs. A match of the code, not the
"exact match" of the row above.

## 2. The fee lines (Intents.sol, IntentDataLib.sol as Sonicscan serves them)

1. **Where the fee comes from.** `createIntent` (Intents.sol 135 to 156): with no hook, `transferFrom(intent.inputToken,
   intent.inputAmount + data.feeData.fee)` (145) pulls the input *and* the fee from `msg.sender`, the user's hub wallet
   (which ran the deposit's hub calls: `approve(intents, gross)` then `createIntent`). So the fee is on top of the
   input, in the input token, and the approval must cover both: the window requires `inputAmount + fee == approved ==
   deposit`.
2. **Who gets it, how much, when.** `fillIntent` (209 to 252): the solver must give at least the pro-rata minimum (223,
   224); all the output goes to `dstAddress` on `dstChain` (228, 229); the solver is paid `_inputAmount` (248); only
   when the fill leaves nothing remaining (243) is `fee = data.feeData.fee` paid to `data.feeData.receiver` (244, 249
   to 251). With `allowPartialFill` false (the reader requires it), a fill is the whole input or reverts (220), so the
   one fill pays the whole fee. Nothing else is paid: no cap, no Sodax fee, no solver fee in this contract.
3. **Nothing checks the fee.** No line compares `fee` with `inputAmount`, a maximum or the approval, nor `receiver`
   with anything: whatever `intent.data` says is paid. Hence the amber line above 1% and the receiver shown whole.
4. **A cancel.** `cancelIntent` (170 to 201): the receiver gets `accruedFee` (184 to 188), its share of any part
   already filled (IntentDataLib.sol 42 to 47); the rest of the input and of the fee is refunded to `srcAddress` on
   `srcChain` (190, 196). With partial fills refused nothing is filled before a cancel, so a cancel pays no fee.
5. **How `data` is read** (IntentDataLib.sol 57 to 104): empty is no fee (59); the first byte is the type (117);
   type 1 is `abi.decode(rest, (FeeData))` (67, 68, 123); type 0 is an array in which a fee entry is taken while the
   fee taken so far is fee 0 to the zero address (93): the **first entry that isn't all zero** counts, so
   `[fee(0, 0), fee(x, r)]` pays `x` to `r`, and later entries are ignored; types 2 and 3 are a hook and a delivery payload; any other type is ignored (84: no fee, no hook). The
   reader takes exactly one 65-byte type-1 entry (non-zero fee, clean non-zero address) and refuses everything else,
   arrays included.

## 3. The questions of the review that the fee touches (docs/program-review.md step 2)

1. *What can leave the user's account, and is every amount in the bytes?* The deposit; of it, `inputAmount` goes to
   the solver and `fee` to the receiver, both in the intent's bytes, and the window shows both.
4. *What can the free-form parts do?* `intent.data`: read exactly (one fee entry) or the entry is refused (today's red).
5. *Failure or timeout?* Refund of input and fee to `srcAddress` on `srcChain` (above, 4). Noticed while reading, for
   S1 and S3 (not decided here): `fillIntent` has no deadline check, and once the deadline has passed anyone may
   cancel (177 to 181).
7. *An upgrade tomorrow?* The owner (the 3-of-4 Safe, no timelock) can replace the implementation; the upgrade watch
   then fails and names "the partner fee row", the pin and the record must change together (a core test), and a
   review's `fees` must name the new pin. Also noticed: the owner can move funds the contract holds
   (`ownerCancelIntent` 310 to 325, `rescueToken` 367 to 369), including inputs and fees of pending intents.

## 4. What the Tech Lead confirms (an independent agent re-check reads the same again, as a check, not a signer)

- The implementation slot and code hash above, from both providers, on the day of the review.
- That the source is what runs (Sonicscan's exact match, or their own compile).
- Each line in section 2, from the source, not from this draft.
- The tests: `packages/core/test/sodax-deposit.test.ts` ("readSodaxDeposit with `fees: 'read'`"),
  `packages/core/test/reviewed-programs.test.ts` ("the partner fee (piece D)", "the Fee row"),
  `packages/web/test/auth/reviewed-programs.test.ts` ("piece D"), and the e2e screenshots
  (`apps/e2e/tests/approval-reviewed-programs.spec.ts` with `HANA_SHOTS_DIR`).
- If Sodax has answered S2 by then: the answer agrees with this reading; any difference goes to the Tech Lead (D1089).
