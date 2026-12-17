### D1145. Blind hash messages follow the raw-signing rule (the Tech Lead's answers to D1139)
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (answer A to the six questions of D1139's design, relayed by the coordinating session); **in force** in the code on this branch · Branch: `feat/blind-message-rule`
- **Decision.** The Tech Lead's answers, each A, to the questions of D1139's design (an internal design document):
  1. **The rule** (Q1 A, option (a)): a message that is a blind hash follows the rule raw signing already has. Every
     test app (`pk_test_`) is refused before any window (4100); a live app is refused unless its `raw_sign` is
     `approval` (the staff-set, delayed setting), and with it on the request opens raw signing's red window,
     "Reject" first under the reject-first switch. Never auto-approved; the signature itself is unchanged.
  2. **What counts** (Q2 A): exactly 32 bytes, whatever they read as, or readable text that, trimmed, is only a
     32-byte hash in hex (H1 and H2: `isHashMessage`). Every other message keeps today's window, other unreadable
     bytes the amber one, word for word.
  3. **Stellar too** (Q3 A): `stellar_signMessage` follows the same rule and the same function now, beside
     `personal_sign`. NEAR (NEP-413), Solana and Sui messages are not touched.
  4. **The wording** (Q4 A): raw signing's window words, reused unchanged (W3 A), and two new developer-facing
     sentences, approved as written: `Test apps (pk_test_ keys) can’t sign a hash: it can be a mainnet action`
     (reason `hash_message_not_allowed_for_test_apps`, W1 A) and `Signing a hash is off for this app` (reason
     `hash_message_off`, W2 A).
  5. **The reviewed Sodax withdraw entry** (Q5 A, option (c) step 2): parked until a partner asks for Monad or another
     relay chain; recorded here as the planned next step, checked before this rule's refusal when it comes, so
     nothing of this rule has to be undone.
  6. **A test app with the real-money demo on** (Q6 A): refused, as every test app.

  Built on this branch: `isHashMessage` and `isHashDecodedMessage` (`packages/core/src/decode/message.ts`),
  `isBlindHashRequest`, `TEST_APP_HASH_RULE` and `HASH_MESSAGE_OFF_RULE` (`packages/core/src/networks.ts`); the vault's
  refusal beside the raw rule in `approvalSubject` (`packages/web/src/vault/signing.ts`) and the raw-signing re-read
  before such a request (`vault.ts` `sign`); the window's summary (`summary.ts`) and view (`render-approval.ts`),
  each from the window's own bytes; the partner client's early refusal for a test key (`client/ethereum.ts`,
  `client/stellar.ts`); the partner's user sentence is raw signing's for each reason (`client/user-messages.ts`).
  `mainnetOfRequest` still answers null for a message (a hash names no network; the refusal is the raw rule's kind).
  The H2 pattern also takes an upper-case `0X` prefix (the design wrote `(0x)?`): strictly more caught, never less.
- **Why.** A blind hash can authorise anything its verifier ties to it (a smart account's operation, a Safe owner's
  signature, Sodax's MPC relay withdrawing or borrowing on Monad) and the window can't say what; it is raw signing
  with a prefix. Option (a) closes the gap for every test app and every live app not let through, and reuses a gate,
  a delay, a window and wording that are all already reviewed. Length decides, not readability: an app that picks the
  nonce can grind a hash until it reads as text.
- **Rejected.** Option (b), a red window and nothing refused (the user would be the only defence, and a test app
  would still get a signature good on mainnet); option (c) step 1, refused for every app (no partner needs it, and it
  is stricter than raw signing for no reason); "every message Journear can't read" as the test (it refuses friendly
  text such as "Sign here ✍️"); new window wording (W3 B or C); starting the reviewed Sodax entry now (it needs Sodax
  to pass the five fields to the wallet, and Monad named).
- Address impact: **none** (no key or path derivation changes; only what the vault refuses and the window shows).

Amends: D1134, D1139
