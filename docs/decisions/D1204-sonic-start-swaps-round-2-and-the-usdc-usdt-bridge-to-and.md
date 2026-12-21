### D1204. Sonic-start swaps, round 2, and the USDC/USDT bridge to and from Sonic
- Date 2026-12-21 · Status: **confirmed by the Tech Lead 2026-12-21 (decided, build not started); three answers are against the recommended option, marked "against the recommendation" below** · Branch: `docs/d1204-sonic-scope-round2`
- **Decision.** The Tech Lead's answers of 2026-12-21 to the second version of the S6 plan: ten questions of the second round
  and six about the bridge. The plan is outside the repository (`_design/sonic-chain/s6-plan.md`, sections 0, 3.9, 5, 9
  and 9a). This continues D1201 (its 13 answers) and D1197 decision 5 (a design study first), and widens D1201's scope
  with the bridge. D1201's answers all stand.
  - **Round 2.**
    1. **WETH on Sonic is priced as ETH**, with ETH's price and range.
    2. **USDT's range is $0.95 to $1.05**, as USDC.
    3. **The 1:1 bridge to and from Sonic: yes.** **Against the recommendation** (swaps only, no bridge). It needs its
       own reading of Sodax's vault first (piece D1 of the plan).
    4. **One rule for every network that pays out on Sonic**, tested for each of Base, Arbitrum, Stellar, Solana, Sui
       and Sonic itself. See "Priority" below for Solana and Sui.
    5. **Base mainnet's balance line stays on one provider.** Sonic's stays on two that must agree (D1201 decision 11).
    6. **Base mainnet's fee line stays as it is**: the preview's fee leaves out Base's small L1 data fee, the same gap
       as on Base Sepolia.
    7. **One switch.** The demo signs on Sonic only in a build that also has Sonic's preview.
    8. **The new wording of section 5 of the plan is approved**: "Sonic" where a window names a swap's destination;
       the token names "wS", "USDT" and "WETH" as their contracts say; the developer reasons "a swap created for
       another wallet", "a swap sent with the wrong amount of S" and "an approval to another spender"; the admin
       console's "Preview: Sonic and Base".
    9. **No issuer page for USDT or WETH on Sonic: that token is dropped and the rest go ahead.**
  - **The bridge.**
    1. **Everything switches on together.** Sonic swaps, the preview and the bridge in both directions go live in one
       switch-on. **Against the recommendation** (swaps and the preview first, the bridge joining when its pieces are
       in).
    2. **One more approval is allowed**: the exact USDC amount, to the user's own Sodax router wallet on Sonic, counted
       in full toward the $9.99 cap. Unlimited approvals are refused. `approve(router wallet, 0)` is allowed.
    3. **If Sodax's owner can change what a user's wallet does, the bridge from Sonic is still allowed in the demo**,
       written down and watched: the same trust as the hub wallet. Piece D2 (reading the router and its wallet code)
       still **stops and reports** if anyone other than the user and Sodax's owner can drive a user's wallet.
    4. **The bridge wording is approved**: "Move USDC to Sonic" (the existing "Move USDC to <network>" pattern);
       "your Sodax wallet on Sonic" where the window names who may spend; the developer reasons "a Sodax call other
       than a bridge" and "a bridge from another wallet".
    5. **The bridge also moves USDT**, through Sodax's USDT vault, with its own reading and review. **Against the
       recommendation** (USDC only, as on every demo network). S, wS and WETH are not bridged. If no issuer page is
       found for USDT, USDT drops out of both swaps and the bridge.
- **Priority (restated by the Tech Lead the same day).** Solana and Sui are not a near-term priority. **The first
  Sonic switch-on covers Base, Arbitrum, Stellar and Sonic itself; the Solana and Sui legs** (a swap from Solana or Sui
  that pays out on Sonic, and the bridge to and from them) **are a later piece** (answered the same day). So
  "everything switches on together" (bridge answer 1) means everything for those four networks. The one rule of round
  2 answer 4 stays one rule; Solana and Sui are simply not switched on through it at first.
- **The USDT approval from Sonic (answered the same day).** A bridge from Sonic that moves USDT needs an exact USDT
  approval to the same router wallet: **allowed on the same terms as USDC** (the exact amount, counted in full toward
  the $9.99 cap, unlimited refused). D1201 decision 4 (approvals only to Sodax's Intents contract) and this decision's
  router-wallet approvals (USDC and USDT) are the only approvals Sonic allows.
- **SDK publishing (answered the same day).** No 0.9.0 pre-release; 0.10.0 stays held until the Sonic pieces are in
  (D1202 stands), and the Sodax invite stays parked until the SDK is published.
- **Context (a fact, not a decision).** The Tech Lead claimed the `hana-id` organisation on npmjs.com on 2026-12-21.
  The registry shows the `@hana-id` scope with no packages. It is protection only (against a look-alike or dependency
  confusion); npm publishing stays deferred (D1195, D1202). The docs that called the scope free or still to claim now
  say it is held (`docs/operations.md`, `docs/roadmap.md`, `docs/mainnet-readiness.md`,
  `docs/sodax-sdk-integration.md`).
- **Why.** The bridge is the same vault and the same hub Sodax's swaps already use, so its pieces share most of the
  swap's checks and the watch; the Tech Lead wants the demo for the Sodax team to show swaps and bridge moves to and
  from Sonic together. Pricing WETH as ETH and USDT as USDC with a $0.95 to $1.05 band adds no new price source. One
  switch means the demo can never sign on Sonic without Sonic's preview. A router-wallet owner who can change a wallet
  is the same kind of trust the hub wallet already carries, so the demo can allow it if it is written down and
  watched; only a third party able to drive a user's wallet stops the work.
- **Rejected.**
  - The recommended narrower choices the Tech Lead overrode: no bridge (round 2 answer 3), the bridge joining after
    the first switch-on (bridge answer 1) and a USDC-only bridge (bridge answer 5).
  - WETH as its own asset with its own feed; other USDT ranges.
  - Solana and Sui in the first Sonic switch-on (they come in a later piece); a second rule for them.
  - Publishing 0.9.0 now, or 0.10.0 without Sonic.
  - Two providers for Base's balance; hiding or counting the data fee on Base mainnet; two separate switches for Sonic.
  - Waiting for a USDT or WETH issuer page; the bridge from Sonic without the router-wallet approval.
- **Costs of the wider choices, for the reviews.** The bridge adds four pieces to the plan (D1 to D4), each with an
  independent security review, and a Tech Lead's own read of the router and wallet code after D2. USDT adds a price
  asset, a second vault reading (fees, rate limits, members), more watch records and its own review, and it waits on
  its issuer page. One switch for everything means the last piece to finish gates the first switch-on. Nothing is
  built from this decision yet; no real Sonic swap or bridge has been seen by us.
- Address impact: **none**. An EVM address is the same on every EVM chain, and no path or key derivation changes.

Amends: D1201, D1197
