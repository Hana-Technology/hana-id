### D1183. Sodax deposits from Solana (M6): the Tech Lead's answers to the plan's seven questions
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18, all seven A answers); not built (the M6 plan, pieces M6a to M6i)** · Branch: `docs/d1183-d1184-m6-m4-answers`
- **Decision.** 
  1. **What is signed when Sodax's Solana code can't be read.** Entries may be signed with a note that says "code not
     read" and names what stands in for the read: the held test run (gate 2) and the live upgrade check (gate 1).
  2. **How the app hands over the swap's details.** An optional `sodaxData` on `hana.solana.signTransaction`, plus a
     raw-mode helper in `@hana-id/sodax/solana`. Apps on Sodax's wallet kit can't swap from Solana until Sodax passes
     the details.
  3. **Providers.** D1173's PublicNode-only Solana mainnet reads also cover the live upgrade check (gate 1). The daily
     upgrade watch keeps reading from two providers.
  4. **Bridge signings.** M6b (Solana as a deposit source) merges before any bridge entry is signed, Sui's included,
     since adding the source changes every bridge entry's code list.
  5. **No balance cap** on the wallet for the Solana demo, as D1173 accepted. The Tech Lead asked about it and accepts
     it as a staff-demo, mainnet, real-funds bound.
  6. **Recorded real deposits.** The Tech Lead makes one deposit of about $1 per kind in Sodax's app (SOL swap, USDC
     swap, USDC bridge), as D1169 point 3; the build prompts them with exact steps when it's time.
  7. **Wording.** The refusal for a swap without its details: "This swap is missing its details."
- **Why.** Sodax's Solana programs are replaceable and their source isn't public, so the signing note says plainly what was and wasn't read. The app is the only party that holds the swap's details, so it must pass them. One recorded real deposit per kind ties the fixtures to what Sodax's own app sends. All three programs sit under one 2-of-3 multisig with no time lock, which the live upgrade check and the daily watch cover.
- **Rejected.** No signed entry (demo lines only): leaves Solana unusable for the demo. Waiting for Sodax's source or wallet kit: no date. A second live source through our Worker: more moving parts for a staff demo. Signing bridge entries now and again after M6b: double work. A $50 cap: about 40 more turns for a bound the staff demo already has. SDK-built fixtures only: they miss what real wallets add (priority fees, extra instructions). The parent plan's longer refusal line: the shorter one says the same.
- Address impact: **none**.

Superseded by: D1190: signing waits for M6d (not M6b), one round for all entries
