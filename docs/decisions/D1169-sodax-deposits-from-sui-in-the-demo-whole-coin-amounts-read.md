### D1169. Sodax deposits from Sui in the demo: whole-coin amounts read from two providers, refused after an upgrade, real deposits as the record, signed entries first
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; all five of the M5 plan's questions, option A, and the wording) · Branch: `docs/d1169-m5-sui-deposits`
- **Decision.** For Sodax swaps and bridges from Sui in the staff mainnet demo (stage A2, part M5):
  1. A deposit that hands Sodax's `asset_manager::transfer` a whole coin, with no amount in its bytes, is valued by
     reading that coin's balance at the exact version the transaction names from the two mainnet providers, which must
     agree; that amount is capped and shown (piece M5g).
  2. When Sodax upgrades its Sui package, Sui deposits are refused until the new version is reviewed, pinned and
     released. Our add-on never re-targets the call to an older package.
  3. The review's "record what the app really sends" step on Sui is met by the Tech Lead making one real deposit of
     about $1 per transaction kind, from any Sui wallet in Sodax's own app; those digests are the record. Journear
     sends the Tech Lead exact numbered steps when it is time.
  4. If Sodax has not published the Move source by the time the rest is ready, the Tech Lead signs off on our reading
     of the compiled deposit path (asset manager version 11 and connection version 2; the package cannot change).
  5. The demo signs a Sodax deposit on Sui only under an entry the Tech Lead has signed. Base and Arbitrum stay as they
     are.
  6. Wording approved: "On Sui", "Move USDC to {network}", "Swap on Sodax", "Sodax changed this program since Journear
     checked it.", "Reload this page and try again."
- **Why.** Sodax is the first customer (D1126); the natural demo round trip (bridge 1 USDC to Sui, then all of it
  back) sends a whole coin, and each answer keeps a Sui deposit bound to what was reviewed and signed.
- **Rejected.** Refusing the whole-coin shape ("Send a little less than your whole balance"); signing against the
  reviewed package after Sodax upgrades; SDK-built, never-sent transactions as the first record; waiting for Sodax's
  source; demo lines without a signed entry.
- Address impact: **none**.

Amends: D1137
