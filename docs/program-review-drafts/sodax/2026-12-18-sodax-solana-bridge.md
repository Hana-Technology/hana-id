# DRAFT, UNSIGNED: review note for `sodax-solana-bridge` ("Move USDC to {network}", from Solana)

**Not a review and not a source.** Drafted by an agent on 2026-12-18 (UTC; branch `feat/solsui-mainnet-m6d-entries`) in
the form `docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below
is a lead for Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not
evidence. When the Tech Lead reviews, the note is written from their own reads at
`docs/program-reviews/sodax/<their date>-sodax-solana-bridge.md`; this file can then be deleted. It lives under
`docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in `PROGRAM_REVIEW_NOTES`
fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-solana-bridge` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Solana mainnet, genesis hash `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` |
| Program | asset manager `AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH`, upgradeable |
| Function | `transfer(amount: u64, to: bytes, data: bytes)`, its eleven accounts in the token shape |
| Reading | `bridge`: Circle's USDC on Solana (mint `EPjFWdd5…Dt1v`, 6 decimals) to another sodaUSDC vault member whose own bridge entry is live |
| Waits on | Nothing (it waited on M6h, a deposit signed on Solana read as a Sodax deposit with both gates around it, until piece M6h built the window's half on 2026-12-19) |
| Upgrade-watch records (`code`) | every Solana record (`sodax-solana-*`), the hub's records, `sodax-usdc-vault`, every member's USDC hub asset, every member network's spoke records (the entry's `code`) |
| Signer | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |

The marks (**[M6 plan read]**, **[record]**, **[gate 1]**, **[code]**, **[NOT CHECKED]**) are the swap draft's
(`2026-12-18-sodax-solana-swap.md`), and so are its sections 0 (read first: the code was not read, an upgrade keeps
the id, the stored hub, the admin, the rate-limit key outside the multisig), 1 (the call on Solana) and 2 (the pins):
the call and the pins are the same for both readings, in the token shape with the USDC mint. What differs:

## 1. What the hub does with it

The details are exactly four hub calls, read with the shared bridge rules **[code]**:

1. `approve(vault, amount)` on Solana's USDC hub asset `0xC3f02005…8a5e`;
2. `deposit(0xC3f0…8a5e, amount)` on the sodaUSDC vault;
3. `withdraw(dstHub, amount × 10^12)` on the vault, `dstHub` another member's USDC hub asset;
4. `transfer(dstHub, recipient, delivered, 0x)` on the hub asset manager, `delivered` exactly the withdrawal in the
   destination's decimals, `recipient` the user's own address there.

Solana's USDC hub asset is a vault member since piece M6b (`sodax-networks.ts`); its fees and the vault's reserve of
each destination's hub asset were not read again by this draft **[NOT CHECKED]**.

## 2. The seven questions

1. **What can leave, at most.** The amount of USDC, plus `maxFee` in SOL; gate 2 holds Approve unless exactly that
   leaves **[code]**.
2. **Where it goes first.** As the swap: the USDC vault, credited on Sonic to the user's own hub wallet for relay id 1,
   computed offline **[code]**.
3. **What comes back.** Exactly `delivered` of USDC on the destination, to the user's own address there, shown whole
   **[code]**. No solver and no deadline: the bridge is immediate on the hub.
4. **Free-form parts.** As the swap; the four calls' targets, spenders and amounts are all exact **[code]**.
5. **Failing halfway.** The deposit is credited to the hub wallet first; a failing hub call (a vault cap, a rate limit,
   a fee set since, too little of the destination hub asset in the vault) leaves the whole deposit there as Solana's
   USDC hub asset; getting it out is another Sodax transaction this entry does not read.
6. **Standing permission.** None on Solana; the hub approval is the exact amount.
7. **An upgrade tomorrow.** As the swap; the vault and every member's hub asset are on the watch too **[record]**.

## 3. Gaps

- As the swap's (no source code; the rate-limit key outside the multisig; one ~$1 USDC bridge by the Tech Lead owed
  before signing, D1183 point 6; pins re-read from a second provider on the day of signing).
- A bridge **to** Solana is other networks' entries' reading and depends on `REVIEWED_SODAX_SOLANA_PAYOUTS` (open with
  the Tech Lead); a bridge **from** Solana, this entry, does not.
