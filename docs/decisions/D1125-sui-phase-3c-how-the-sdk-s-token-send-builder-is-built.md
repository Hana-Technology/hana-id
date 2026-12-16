### D1125. Sui phase 3c: how the SDK's token-send builder is built
- Date 2026-12-16 · Status: **decided by the builder within D1122 point 11; built on `feat/sui-token-send-sdk`, not merged** · Branch: `feat/sui-token-send-sdk`
- **Decision.** `hana.sui.tokenSend({ coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch })` (the
  plan's arguments and the approved SDK errors, D1122 point 13) is built as Solana's (D1113 point 9, PR 475):
  1. A core builder, `packages/core/src/sui/token-build.ts` (`encodeSuiTokenSend`, `buildSuiTokenSend`), a hand-written
     BCS writer, the mirror of `codec.ts`'s reader; the SDK method is a thin shape check over it. No Sui library in
     the SDK (`@mysten/sui` stays a dev dependency of core's tests).
  2. The bytes are exactly what `@mysten/sui` 3.1.2's `Transaction` writes for the same inputs: inputs the coins in the
     order given, then the amount, then the recipient; `MergeCoins` only for 2 or more coins; with gas coins the
     expiration `None`; with `gasPayment` empty `ValidDuring { epoch, epoch + 1, no timestamps, testnet's chain
     identifier, nonce }`, the nonce a random u32 as the library draws it (the core builder takes a fixed one for
     tests; the SDK takes none). `epoch` is not used when gas coins are given.
  3. The builder runs `suiTransaction` on its own output from the session's Sui address: the rule's refusals throw
     4100 with its reason and words and `chain: 'sui'`, as the vault answers; wrong forms throw -32602 in the four
     approved strings. No coin or more than 32 is the coins error (not `sui_token_too_many_coins`); more than 32 gas
     coins is the shape error.
  4. The recipient and every object id must be `0x` and exactly 64 hex characters (either case): a short one is a
     typo and is never padded. The token type's package may be short (`0x2::sui::SUI`), as Sui prints it; a type with
     type parameters, or a name that isn't a Move identifier, is the shape error.
  5. Numbers (`amount`, `gasPrice`, `gasBudget`, `epoch`, each `version`) are a bigint, a safe integer or a string of
     digits, as Sui RPCs print them.
  6. The partner guide carries the recipe for apps on `@mysten/sui`; a core test builds it with that library's own
     resolver from an offline fake client and checks it passes the rule and equals the builder's bytes.
  7. Every argument, and every entry of `coins` and `gasPayment`, is read once into a local and the checks and the
     writer use only those (a getter can't change a value between them); a hole in a list is no entry (the coins or
     shape error); a gas coin listed twice is the shape error before any bytes, never the decoder's error.
  8. Move names (module, function, type) are at most 128 characters, Sui's protocol limit (`max_move_identifier_len`,
     128 since protocol version 9): the decoder refuses a longer one as `malformed` (the existing name refusal), the
     writer as the shape error. This amends D1122 point 17.
  9. No SDK version bump of its own: the method is new public API in the untagged 0.9.0 that first ships Sui
     (`SUI_SDK_MIN`).
- **Why.** One writer whose bytes equal the library's means the helper and the recipe build the same transaction, and
  the byte-equal test catches drift in either. Running the vault's rule on the output gives the app the vault's own
  answer before the click. Padding a short recipient could send tokens to an address the user never meant; a short
  type package can only name another type, which the chain refuses for the coin.
- **Rejected.** `@mysten/sui` in the SDK (a large dependency for one shape, and the vault would not use it). Always
  writing `ValidDuring`, also with gas coins (not what the library writes, so no byte-equal recipe). Passing 33 coins
  to the rule for `sui_token_too_many_coins` (the approved coins error says it first). A fixed or counter nonce (two
  identical sends in one epoch would have one digest).
- Address impact: **none** (no key or path rule changes).

Amends: D1122
