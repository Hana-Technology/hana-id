### D1192. Sodax deposits from Solana: the Tech Lead's answers to the M6 review questions
- Date 2026-12-19 · Status: **decided by the Tech Lead (2026-12-19, six answers to the M6 review questions)** · Branch: `feat/solsui-mainnet-m6f-demo-core`
- **Decision.**
  1. **Solana payout limits.** Sodax's single deployer key controls the Solana rate limits. Accepted as a known risk,
     because the daily watch already fails on any use of it. Solana payouts are not held: `REVIEWED_SODAX_SOLANA_PAYOUTS`
     stays true.
  2. **Wording.** "This is missing its details." is the refusal for both swaps and bridges. It replaces D1183's item 7
     wording.
  3. **Solana deposit approval.** A Solana Sodax deposit is signed only when both the Solana entry and the destination
     network's entry are signed (as built).
  4. **Payout list.** It stays as is: SOL and USDC are out; Base, Arbitrum, Stellar and Sui are in.
  5. **Add-on.** Sui-source swaps stay out of the add-on until the demo needs them.
  6. **Fixture test.** It keeps using the sample repo's `@sodax/sdk` copy and is skipped where that copy is missing. The
     SDK is not added to this repo.
- **Why.** The Tech Lead answered the open questions from the M6 review. Item 1 is a risk Sodax's design carries and the watch covers; holding payouts would not remove it. The shorter wording says the same for both kinds of deposit. Items 3 to 6 keep what is built.
- **Rejected.** Holding Solana payouts (switching `REVIEWED_SODAX_SOLANA_PAYOUTS` off): the watch already fails on any use of the key, and the flip would unsign every other entry. Adding the Sodax SDK to this repo for the fixture test: a large dependency for one test.
- Address impact: **none**.

Amends: D1183
