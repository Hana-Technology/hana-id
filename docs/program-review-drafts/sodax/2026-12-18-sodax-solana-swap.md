# DRAFT, UNSIGNED: review note for `sodax-solana-swap` ("Swap on Sodax", from Solana)

**Not a review and not a source.** Drafted by an agent on 2026-12-18 (UTC; branch `feat/solsui-mainnet-m6d-entries`) in
the form `docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below
is a lead for Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not
evidence. When the Tech Lead reviews, the note is written from their own reads at
`docs/program-reviews/sodax/<their date>-sodax-solana-swap.md`; this file can then be deleted. It lives under
`docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in `PROGRAM_REVIEW_NOTES`
fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-solana-swap` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Solana mainnet, genesis hash `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` (`SOLANA_MAINNET_GENESIS_HASH`) |
| Program | asset manager `AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH`, upgradeable ("Sodax Asset Manager" on Solana in `verified-contracts.ts`) |
| Function | `transfer(amount: u64, to: bytes, data: bytes)`, eleven accounts: signer, System program, config, SOL vault, token vault, token account, authority, mint, connection, Token program, connection config |
| Reading | `swap`, delivers on any other network whose own swap entry is live (`destinationCovered`) |
| Waits on | S1 (what happens to a swap that expires unfilled). It also waited on M6h (a deposit signed on Solana read as a Sodax deposit, with both gates around it) until piece M6h built the window's half on 2026-12-19 |
| Upgrade-watch records (`code`) | every Solana record (`sodax-solana-*`), `sodax-intents`, the hub's records, every network's hub assets and spoke records (the entry's `code`) |
| Signer | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |

**How each claim is marked.** **[M6 plan read]**: read by an agent on 2026-12-18 about 09:00 to 10:00 UTC from
PublicNode and the Solana Foundation, agreeing (the M6 plan, "Read-only reads done while planning"). **[record]**: in
the upgrade watch's record (`scripts/lib/reviewed-programs-record.ts`, piece M6c, read 2026-12-18 about 19:15 UTC from
both providers at the finalized commitment). **[gate 1]**: `SODAX_SOLANA_UPGRADE_PINS` in
`packages/core/src/sodax-networks.ts` (piece M6e). **[code]**: Journear's own reader
(`packages/core/src/sodax-deposit.ts` `readSodaxSolanaDeposit`) and gates (`solana/sodax-gate.ts`,
`solana-preview/deposit-check.ts`). **[NOT CHECKED]**: a gap. This draft made no chain read of its own.

## 0. Read first: what the Tech Lead should know before signing

1. **The code was not read.** No Solana source is published and the program is 531,720 bytes of compiled code that 2
   of 3 keys can replace with no delay **[M6 plan read]**. Under the M6 plan's question 1, answer A (D1183): this note
   says so plainly, and what stands in for the code is the live upgrade check (gate 1: the program, its program data
   and the config unchanged since this review) and the test run (gate 2: exactly the amount leaves, exactly one
   `send_message` with the hub chain, hub asset manager and message Journear built offline).
2. **An upgrade keeps the same id.** Unlike Sui, the pin never stops matching by itself: only gate 1 (on every request)
   and the daily watch (the record) see an upgrade **[code]**, **[record]**.
3. **Where the message goes is stored, not in the bytes.** The asset manager's config `5FnNTHFr…yBkL` holds the hub
   chain (146) and hub asset manager (`0x60c5681b…37c0`); the multisig can change them with no upgrade. Gate 1 pins the
   config's whole 219 bytes, and gate 2 sees both in the run's own `send_message` **[gate 1]**, **[code]**.
4. **The admin.** The three programs' upgrade authority, the asset manager config's `owner` and the connection
   config's `admin` are all vault 0 (`5eJYXYhq…h715`) of Squads v4 multisig `c76Nx76g…STmE`: 2 of 3, no time lock,
   no config authority, three plain keys with every permission **[record]**.
5. **One Sodax key outside the multisig (PR 604's review, H1).** The rate-limit state's `authority`
   (`4u62r6nH…zpGU`) is a plain account. Per the published interface it can pause, re-point the asset manager or the
   connection, and register tokens: it can stop or limit payouts to Solana; it cannot touch a deposit or move vault
   funds alone. Any change to the state fails the daily watch **[record]**. This matters for routes paying out on
   Solana, which are behind one switch (`REVIEWED_SODAX_SOLANA_PAYOUTS`) pending the Tech Lead's answer; for a swap
   from Solana it is a stuck-refund risk only if the swap is refunded to Solana **[NOT CHECKED]** (S1).
6. **A signing rule since piece M6h.** A deposit signed on Solana is read in the staff demo (pieces M6f to M6h: the
   vault's upgrade check before the popup and before the key, the window's held test run). Signing this entry, with
   the payout network's own entry live, lets the demo sign such a swap; it also changes what other networks' swaps to
   Solana show (a card, with the user's own Solana address, when this entry is live and Solana takes payouts).

## 1. What the call does

The user's transaction is exactly three instructions, v0 or legacy with no lookup table, one signer who pays
**[code]**: `SetComputeUnitLimit` (at most 1,400,000), `SetComputeUnitPrice`, then `transfer` with 76 bytes of data
(discriminator `a334c8e78c0345ba`, the amount as u64, `to` the 20-byte hub wallet, the 32-byte hash of the hub calls)
and exactly eleven accounts, each the address pinned for its seat (SOL or a listed token, never mixed). The writable
set is exactly the SDK's (4 of 10 keys for SOL, 5 of 12 for a token).

What the program then does, from real deposits **[M6 plan read]**: one transfer of exactly the amount from the signer
to the vault (System `transfer` for SOL, Token `transferChecked` for a token), then the connection's `send_message`
with the user's signature handed on, hub chain 146, the hub asset manager, and the RLP `[token, from, to, amount,
hash]`. Gate 2 holds every request to exactly that **[code]**.

On Sonic the hub asset manager credits the hub asset to `to` and runs the details as the sender's hub wallet. Journear
reads the details with the same hub-call rules as every network: their keccak256 must equal the signed hash, then
`approve(intents, amount)` on the hub asset and `createIntent` with the user's own hub wallet as creator, source chain
1, the user's 32 bytes as source address, no solver, not partly fillable, at most one read fee entry, a deadline
within the hour, a listed output to the user's own receiver on the destination **[code]**.

## 2. The pins

| Pin | Value | Read |
|---|---|---|
| Asset manager | program data `xQdZRWaG…6sWz`, last deploy slot 423,546,071, code sha256 `b0fda7ae…500a` | **[record]**, **[gate 1]** |
| Connection | `GxS8i6D9…MUXB`, program data `FoiTEQ29…GNUL`, slot 462,390,283, sha256 `a5186263…fa6d` | **[record]**, **[gate 1]** |
| Rate limit (the config's, not the SDK's closed `2Vyy…Dtsk`) | `Dv2eWUQm…mCPk`, program data `Fbh971sD…LNnk`, slot 435,698,076 | **[record]** |
| Asset manager config | `5FnNTHFr…yBkL`, 219 bytes, sha256 is gate 1's pin | **[record]**, **[gate 1]** |
| Connection config | `4sjRmizK…VYms`: admin the vault, two validators, threshold 2 | **[record]** |
| Vaults | SOL `FRNR8Spq…V8aY`; USDC `28MrCrLH…Bvhg` (classic Token account of the config, no delegate, no close authority) | **[record]** |
| Hub, relay id 1 | `relayMode[1]`, `spokeAssetManager[1]` (the program's 32 bytes), `assets[1][…]` for SOL `0x0c09…f636` and USDC `0xC3f0…8a5e`, `perChain[1]` | **[record]** |
| USDC on Solana | mint `EPjFWdd5…Dt1v`, 6 decimals: Circle's own page checked by the Tech Lead (D1175 point 3) | |

## 3. The seven questions

1. **What can leave, at most.** The amount of SOL or the one token, plus `maxFee` in SOL, as the bytes claim. With
   the user's signature the programs *could* move more; gate 2 (the test run) holds Approve unless exactly the amount
   and the fee leave **[code]**. The M6 plan's question 5: no extra wallet limit (D1183, A).
2. **Where it goes first.** To the vault, credited on Sonic to `to`, which the reader requires to be
   `sodaxHubWallet(1, signer)` computed offline, checked before the details **[code]**.
3. **What comes back.** The intent's output to the user's own receiver on the destination, shown whole; an unfilled
   swap's refund: S1 (open).
4. **Free-form parts.** `to` is exactly 20 bytes; the details are bound by their keccak256 and read exactly by the hub
   rules; nothing else is free-form **[code]**.
5. **Failing halfway.** As on every network: a failing hub call leaves the deposit in the user's hub wallet on Sonic.
6. **Standing permission.** None on Solana (no approve or delegate; gate 2 refuses a token account whose delegate
   changes). On Sonic the approval is the exact amount.
7. **An upgrade tomorrow.** The id stays; gate 1 refuses every deposit until a re-review, and the daily watch fails.
   docs/operations.md "When Sodax upgrades a Solana program" gives the steps.

## 4. Gaps

- No source code (item 1 above).
- Step 1 ("record what the app really sends"): one ~$1 deposit per kind (SOL swap, USDC swap) by the Tech Lead in
  Sodax's app, captured with `capture-sodax-solana-deposits.mjs`, is owed before signing (D1183, point 6).
- The rate-limit authority (item 5) and the Squads v4 program's own code are not watched beyond the state's bytes.
- On the day of signing: re-read every pin from a second provider and run the keep tool (the M6 plan, section 7).
