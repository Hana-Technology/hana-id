### D1105. Solana phase 2a, message signing: how it is built
- Date 2026-12-16 · Status: **build choices within D1104 (the Tech Lead's answers); for the security review** ·
  Branch: `feat/solana-sign-message` · Follows D1095, D1104
- **Decision.**
  1. **One rule, one function.** `packages/core/src/solana/message.ts` `classifySolanaMessage(bytes, address)` sorts
     the bytes into readable text or an off-chain message, or returns one of D1104's seven reasons with its approved
     words. The vault runs it before any popup (`vault/signing.ts`), the window on its own decode
     (`decodeApprovalRequest`), and the signer `signSolanaMessage` again from its own key's address.
  2. **The order of the checks**, so each refusal names the most specific reason: empty, then over 65,535 bytes, then
     the off-chain domain (parsed as form B), then the `hana-id` prefix, then the raw public key at any offset or the
     strict transaction decoder accepting the bytes (`solana_message_could_be_transaction`), then a first byte below
     0x20, then UTF-8 and display-safety (`solana_message_not_text`). In form B: a layout fault is
     `solana_offchain_unsupported`, an empty body `solana_message_empty`, a v0 format 0 or 1 message over 1,232 bytes
     `solana_message_too_long`, a body that isn't display-safe text `solana_message_not_text`, a format 0 body outside
     0x20 to 0x7e `solana_offchain_unsupported`, and only then the signer list (`solana_offchain_other_signers`).
  3. **One size limit, the whole message: 1 to 65,535 bytes** in both forms (the approved developer error), so a v0
     format 2 body is at most 65,535 minus its preamble. The port takes any size up to the sign cap, an empty message
     included, so the vault answers with the reason rather than a bare "invalid params".
  4. **The port.** `solana_signMessage {message: base64}`, approval kind `solana_message` with no context, in
     `NEVER_AUTO_APPROVED_KINDS`; no provider is asked (a message names no network). The vault answers `{address,
     signature}` (base58); the SDK resolves `{signature, signedMessage, publicKey}` as bytes, `signedMessage` its own
     copy of the bytes it sent. Behind the same gates as phase 1: the manifest's `solana` block and an SDK of
     `SOLANA_SDK_MIN` (0.9.0, not yet tagged, so no new version constant).
  5. **The SDK helper** is `hana.solana.offchainMessage(text)`: the version 1 off-chain message for the user's address
     alone (core `encodeSolanaOffchainMessageV1`, tested equal to `@solana/offchain-messages`' encoder), refused with
     the approved developer errors. No new public wording.
  6. **The window** shows a Solana message as `personal_sign` (the text, or an off-chain body, in full; the blue note
     that a signature counts everywhere; the sign-in headline and amber line for a Sign In With Solana first line,
     with EIP-4361's shape of domain). The fold: the approved "Solana message", "Kind" ("Text" / "Off-chain message"),
     "App ID" (v0, base58) and the existing "Size" and "The message's bytes". The user's address is already the
     window's "Your account" row, so the fold doesn't repeat it.
  7. **Our own Solana-key domains.** Any new signing domain for the Solana key must start with `hana-id`, or be
     refused by the message rule with a prefix of its own (`solana/message.ts`, beside
     `SOLANA_MESSAGE_RESERVED_PREFIX`); otherwise an app could have it signed as a message.
  8. **Stricter text on Solana only** (after the security review of PR 464): besides the display-safe rule, a Solana
     message (text or off-chain body) may hold no default-ignorable code point, no blank-looking character (U+2800,
     U+3000, U+00A0, U+1D159) and no combining mark (`solana_message_not_text`). Other chains keep today's rule.
     (D1110: combining marks are allowed again, at most two in a row.)
  9. **Sign In With Solana is read by its first line's ending** (a trailing `\r` dropped): any domain before
     " wants you to sign in with your Solana account:" gives the sign-in headline, and the amber line unless the
     domain is exactly the page's host. (D1110: and its second line must be the user's address, or it is refused.)
  10. **Tests against the official packages.** `@solana/offchain-messages` 8.6.0 is a devDependency of `@hana-id/core`
     only (as `@solana/web3.js` is), never in the vault. A tripwire test fails when `@solana/web3.js` reads a message
     version past 1, or the off-chain package one past 1.
- **Why.** D1104's rules made exact: one pure function in three places is the pattern phase 1 used
  (`solanaPlainTransfer`), and the raw-key rule needs no decoder, so it also covers message versions our decoder
  doesn't read (`@solana/web3.js` 1.99.0 already names a version 1 transaction message, which our decoder refuses).
- **Rejected.** A separate limit per off-chain format above 65,535 (two limits for developers to learn, for bodies
  no sign-in needs). Returning `signedMessage` from the vault (it is the input by definition; the SDK's own copy can't
  differ). Showing the address again in the fold (already in view). A new SDK method name per form
  (`signOffchainMessage`): one `signMessage` takes both, as Wallet Standard's `solana:signMessage` does.
- Address impact: **none**.
