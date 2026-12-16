### D1115. Solana phase 3a: how the token-send rule is built
- Date 2026-12-16 · Status: **decided by the builder within D1113 (implementation choices, no new product question)** · Branch: `feat/solana-token-send-core`
- **Decision.**
  1. One entry for every Solana transaction: `solanaTransaction(message, me, network)` (`packages/core/src/solana/token.ts`)
     in the vault, the window and the signer. A message any of whose instructions calls Token, Token-2022 or the ATA
     program is read by the token rule (`solanaTokenSend`); every other message by phase 1's `solanaPlainTransfer`,
     unchanged. Lookup tables are refused first, for both.
  2. The decoded request tells the two apart: `solana_tx` gains `send: 'sol'` (with `transfer`, as before) or
     `send: 'token'` (with `tokenSend`, and no `transfer`), so a reader of a plain send (phase 2's test run) fails to
     typecheck on a token send instead of reading it as a SOL send.
  3. The rule matches roles, not positions: exactly 8 keys, each the one of a role, the two token accounts the only
     writable non-signers. Both token accounts are computed by us (the ATA address on `@noble/hashes` and
     `@noble/curves`, deciding "on the curve" as `@solana/web3.js` does); the request must name exactly those.
  4. Which reason when several apply, in order: phase 1's (lookup tables, fee payer, signers), Token-2022 anywhere in
     the keys, a System Program step beside a token send (`solana_not_a_token_send`: a durable nonce, a SOL transfer),
     any other program (`solana_other_program`: compute budget, memo), no recipient (Transfer, or a lone
     TransferChecked), the shape (`solana_not_a_token_send`), wrapped SOL, the source, a send to oneself, the
     recipient, the destination, the keys' roles, 0 units, a listed mint's decimals.
  5. The seam for phase 3b: `SubjectRules.solanaTokenSends` (`packages/web/src/vault/signing.ts`). No build sets it,
     so every token send is refused before any popup (`solana_token_check_off`) until 3b sets it in `vault.ts` beside
     the two-provider check that holds Approve. The rule's own refusals come before it, so an app sees the real fault.
  6. The token list's Solana table is keyed by cluster (`devnet`, `mainnet`, the latter empty), because EURC's mint
     has one address on both.
- **Why.** One entry keeps the three places from drifting. A discriminant makes a missed case a compile error. Roles
  match what libraries really emit (their key orders differ). Gating in the vault, not the window, means 3a alone can
  never get a token send signed.
- **Rejected.** Fixed key positions (one library's order only); a `transfer` field on a token send (phase 2's test run
  would read it as a SOL send); a build switch read from the manifest now (`solana.preview` is on PR 466's branch, and
  3a has no check to switch on); `solana_other_program` for a System Program step (it is the same program as a plain
  send, so "another program" would mislead).
- Address impact: **none** (no key or path rule changes; a token account's address is computed from the wallet address).
