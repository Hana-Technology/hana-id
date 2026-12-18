# DRAFT, UNSIGNED: review note for `sodax-sui-bridge` ("Move USDC to {network}", from Sui)

**Not a review and not a source.** Drafted by an agent on 2026-12-18 (UTC; branch `feat/solsui-mainnet-m5d-entries`) in
the form `docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below
is a lead for Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not
evidence. When the Tech Lead reviews, the note is written from their own reads at
`docs/program-reviews/sodax/<their date>-sodax-sui-bridge.md`; this file can then be deleted. It lives under
`docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in `PROGRAM_REVIEW_NOTES`
fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-sui-bridge` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Sui mainnet, chain identifier `4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S` |
| Program | package `0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72`, version 11, immutable |
| Function | `asset_manager::transfer<T>(&mut Config, &mut connectionv3::State, Coin<T>, vector<u8>, vector<u8>)` |
| Reading | `bridge`: Circle's USDC on Sui (`0xdba34672…00e7::usdc::USDC`, 6 decimals) to another sodaUSDC vault member whose own bridge entry is live |
| Waits on | M5e (a deposit signed on Sui read as a Sodax deposit) |
| Upgrade-watch records (`code`) | every Sui record (`sodax-sui-*`), the hub's records, `sodax-usdc-vault`, every member's USDC hub asset, every member network's spoke records (the entry's `code`) |
| Signer | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |

The marks (**[M5 plan read]**, **[record]**, **[checked on chain]**, **[code]**, **[NOT CHECKED]**) are the swap
draft's (`2026-12-18-sodax-sui-swap.md`), and so are its sections 0 (read first), 1 (the call on Sui) and 2 (the
pins): the call and the pins are the same for both readings. What differs:

## 1. What the hub does with it

`data` is exactly four hub calls, read with the shared bridge rules **[code]**:

1. `approve(vault, amount)` on Sui's USDC hub asset `0x5635369c…A0Cb`;
2. `deposit(0x5635…A0Cb, amount)` on the sodaUSDC vault `0xAbbb91c0…A833`;
3. `withdraw(dstHub, amount × 10^12)` on the vault, `dstHub` another member's USDC hub asset;
4. `transfer(dstHub, recipient, delivered, 0x)` on the hub asset manager, `delivered` exactly the withdrawal in the
   destination's decimals (a Stellar amount that doesn't convert to whole units is refused), `recipient` the user's own
   address there.

The vault lists Sui's USDC hub asset as supported with no deposit or withdrawal fee (both Sonic providers, 2026-12-16
about 16:30 UTC, when it was a payout member; `sodax-networks.ts`) **[NOT CHECKED again by this draft]**.

## 2. The seven questions

1. **What can leave, at most.** The split's amount of USDC, plus the gas budget in SUI **[code]**.
2. **Where it goes first.** As the swap: `to` is the user's own hub wallet for relay id 21, computed offline, and the
   `Config` and `State` are pinned **[code]**.
3. **What comes back.** Exactly `delivered` of USDC on the destination, to the user's own address there, shown whole
   **[code]**. No solver and no deadline: the bridge is immediate on the hub.
4. **Free-form parts.** As the swap; the four calls' targets, spenders and amounts are all exact **[code]**.
5. **Failing halfway.** The deposit is credited to the hub wallet first; a failing hub call (a vault cap, a rate limit,
   a fee set since, too little of the destination hub asset in the vault) leaves the whole deposit there as Sui's USDC
   hub asset; getting it out is another Sodax transaction this entry does not read.
6. **Standing permission.** None on Sui; the hub approval is the exact amount.
7. **An upgrade tomorrow.** As the swap; the vault and every member's hub asset are on the watch too **[record]**.

## 3. Gaps

- As the swap's (no Move source; one small real deposit owed before signing; the open question whether the Config's
  version gate stops old package versions from being called, swap draft item 5).
- The vault's reserve of each destination's USDC hub asset was not read by this draft.
