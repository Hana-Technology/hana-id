### D1111. Sui phase 2a: personal-message signing, how it is built
- Date 2026-12-16 · Status: **build choices within D1112 (the Tech Lead's answers); for the security review** ·
  Branch: `feat/sui-sign-message` · Follows D1095, D1103, D1112; reuses D1105 and D1110 (Solana)
- **Decision.**
  1. **What is signed.** `signSuiPersonalMessage(seed, bytes)` (`packages/core/src/sui/sign.ts`) signs Ed25519 over
     BLAKE2b-256(`[3, 0, 0]` ‖ ULEB128(length) ‖ bytes), as `@mysten/sui` 3.1.2 does, and returns Sui's serialized
     signature. It and `signSuiTransfer` (`[0, 0, 0]`) are the only intents the Sui key signs under. Tested byte for
     byte against `Ed25519Keypair.signPersonalMessage` at the ULEB128 steps, both directions of the separation
     against the library's verifiers, and a tripwire on the library's intent scopes, versions and apps.
  2. **One rule, one function.** `classifySuiMessage(bytes)` (`packages/core/src/sui/message.ts`), in this order:
     empty (`sui_message_empty`), over 65,535 bytes (`sui_message_too_long`), the `hana-id` prefix
     (`sui_message_reserved`, Solana's words), then readable text (`sui_message_not_text`). The vault runs it before
     any popup, the window on its own decode, the signer again. No first-byte rule.
  3. **The text rule is reused, not copied.** `solana/message.ts` exports its `readableText` (the strict rule of
     D1105 and D1110, with `SOLANA_MAX_MARKS`) and `signInHeaderIn` (the letters-only loose detector, now taking the
     header's words as an argument); Sui calls both. A change to Solana's rule changes Sui's with it, and a test
     compares the two chains' answers on one corpus.
  4. **Sign-in: detect loosely, accept strictly, as Solana's.** A message whose letters hold "wants you to sign in
     with your Sui account" anywhere is signed only when its first line (a trailing `\r` dropped) ends exactly
     " wants you to sign in with your Sui account:" after a domain that isn't empty or blank (a bare `https://`
     included). Otherwise it is refused as `sui_message_not_text`, the approved words, since D1112 approved no new
     refusal; the window could not show its sign-in line. The headline and the amber line are the existing ones.
  5. **No address-line check on Sui.** Solana's D1110 refuses a sign-in for another address with new words; D1112
     asked for the headline and warning only, so a Sui sign-in naming another address is shown and signed as written.
  6. **The port.** `sui_signPersonalMessage {message: base64}`, approval kind `sui_message`, no context, in
     `NEVER_AUTO_APPROVED_KINDS`, no provider asked; the port takes any size up to the sign cap. The vault answers
     `{address, signature}`; the SDK's `hana.sui.signPersonalMessage({message})` (bytes, or a string as text) resolves
     the Wallet Standard's `{bytes, signature}`, `bytes` its own base64 of what it sent. Behind phase 1's gates: the
     manifest's `sui` block and `SUI_SDK_MIN` (0.9.0, not yet tagged, so no new version constant).
  7. **The window** shows it as `personal_sign` (the text in full, the blue note, no network row). The fold: the
     approved "Sui message", then the existing "Size" and "The message's bytes"; no "Kind" row.
- **Why.** D1112's answers, built on Solana's reviewed pieces so there is one text rule and one sign-in detector.
  Refusing an inexact or site-less sign-in keeps the window from showing a sign-in as a plain message.
- **Rejected.** Moving the text rule into a new shared module now (it would conflict with PR 464 while its review was
  still changing it; possible later as a pure move); a new refusal reason or words for an inexact sign-in (not
  approved); Solana's address-line rule on Sui (not asked for, needs new words); the older `sui:signMessage` feature
  and several messages in one request.
- Address impact: **none**.
