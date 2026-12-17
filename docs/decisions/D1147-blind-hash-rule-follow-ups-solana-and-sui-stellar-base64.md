### D1147. Blind-hash rule follow-ups: Solana and Sui, Stellar base64, refuse before wake
- Date 2026-12-17 · Status: **accepted by the Tech Lead 2026-12-17** (option A on each of the three follow-ups, through the hana-id-decisions session); **in force** in the code on this branch · Branch: `feat/blind-hash-followups`
- **Decision.** Three follow-ups to D1145's rule, and a fourth from the review (a message that is a blind hash follows raw signing's rule), each A:
  1. **Solana and Sui too.** `solana_signMessage` and `sui_signPersonalMessage` follow the same rule, with the same
     detection (`isHashMessage`: 32 bytes, or text that, trimmed, is only a 32-byte hash in hex) and the same gate
     (every test app refused before any window, 4100 `hash_message_not_allowed_for_test_apps`; a live app refused,
     4100 `hash_message_off`, unless its `raw_sign` is `approval`; with it on, raw signing's red window). Both chains
     sign only readable text, so the rule reads the text the window shows: a Solana off-chain message's body, else the
     whole message (`isSolanaHashMessage`, `isSuiHashMessage`). The chain's own message rule refuses first (32 bytes
     that aren't text stay `solana_message_not_text` / `sui_message_not_text`). The window, the vault and the partner
     client (a test key's early refusal) each apply it, as D1145 did for EVM and Stellar. NEAR (NEP-413) is untouched.
  2. **Stellar: canonical base64 too.** A Stellar message whose text is exactly a 32-byte hash in canonical standard
     base64 is a blind hash as well (`isBase64HashText`, `isStellarHashMessage`): 44 characters, the standard
     alphabet, the last data character's two unused bits zero, one "=". Strict: not trimmed, so whitespace anywhere,
     43 or 45 characters, the URL-safe alphabet, other padding, and base64 of 31 or 33 bytes are not caught.
     personal_sign, Solana and Sui don't read base64.
  3. **Refuse before wake.** With raw signing off, a raw request or a blind hash message from a live app is refused
     before a dormant session wakes (vault.ts `refuseEarly`): no unlock, no key read, no window. When the tab last knew
     raw signing as on but its check is older than 10 s, GET /v1/app (which needs no key) is re-read first, also before
     the wake; a failed re-read refuses (fails closed) before the wake too. sign() reuses that read while it is fresh,
     and reads again when the wake took it past 10 s.
     The error codes, reasons and words are unchanged; no new user-facing wording.
  4. **Follow-up:** base58 of 32 bytes on Solana and Sui (the Tech Lead, 2026-12-17, option A), on the security
     review's L2, through the hana-id-decisions session. A Solana or Sui message whose text is canonical base58 (the
     Bitcoin alphabet) of exactly 32 bytes is a blind hash too (`isBase58HashText`): it must decode to exactly 32
     bytes (leading "1"s are leading zero bytes) and spell them back exactly; not trimmed, so whitespace anywhere, a
     character outside the alphabet (0, O, I, l) and 31 or 33 bytes are not caught. A bare Solana address is such text
     and is treated as a hash. Only `solana_signMessage` and `sui_signPersonalMessage`; personal_sign and Stellar
     don't read base58. The vault, the window and the partner client apply it (one function, so they agree).

  Built on this branch: `isHashMessageText`, `isBase64HashText`, `isBase58HashText`, `isSolanaSuiHashText`, `isStellarHashDecodedMessage`, `isStellarHashMessage`
  (`packages/core/src/decode/message.ts`); `solanaMessageText` (`solana/message.ts`, the off-chain layout read apart
  from its signer check, refusals in the same order); `isSolanaHashMessage`, `isSuiHashMessage` and the wider
  `isBlindHashRequest` (`networks.ts`); `refuseBlindHash` after each chain's message rule (`vault/signing.ts`
  `approvalSubject`); `refuseEarly` with the app's raw-signing setting (`vault/vault.ts`); the window's summary
  (`summary.ts`) and view (`render-approval.ts`); the partner client's early refusal (`client/solana.ts`,
  `client/sui.ts`, `client/stellar.ts`).
- **Why.** A Solana or Sui message signature over a hash can authorise whatever its verifier ties to it, as on EVM and
  Stellar, and the window can't say what. Stellar tools print hashes in base64, so the hex forms alone left the
  commonest Stellar form out. Refusing before the wake keeps a request the app can never get from unlocking the key or
  counting as activity, as D112's other key-free refusals already do.
- **Rejected.** Leaving base58 text uncaught on Solana and Sui (D1147's first form; the review's L2: base58 is how
  both chains print 32-byte values); reading Solana's off-chain envelope by its own length (it is never 32 bytes, so a body that is a hash
  would pass); trimming base64 as hex is trimmed (the Tech Lead asked for canonical base64 only); waking first and
  refusing after (today's order).
- Address impact: **none** (no key or path derivation changes; only what the vault refuses, when, and what the window
  shows).

Amends: D1145
