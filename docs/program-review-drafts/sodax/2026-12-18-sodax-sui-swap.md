# DRAFT, UNSIGNED: review note for `sodax-sui-swap` ("Swap on Sodax", from Sui)

**Not a review and not a source.** Drafted by an agent on 2026-12-18 (UTC; branch `feat/solsui-mainnet-m5d-entries`) in
the form `docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below
is a lead for Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not
evidence. When the Tech Lead reviews, the note is written from their own reads at
`docs/program-reviews/sodax/<their date>-sodax-sui-swap.md`; this file can then be deleted. It lives under
`docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in `PROGRAM_REVIEW_NOTES`
fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-sui-swap` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Sui mainnet, chain identifier `4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S` (`SUI_MAINNET_CHAIN_IDENTIFIER`) |
| Program | package `0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72`, version 11, immutable ("Sodax Asset Manager" on Sui in `verified-contracts.ts`) |
| Function | `asset_manager::transfer<T>(&mut Config, &mut connectionv3::State, Coin<T>, vector<u8>, vector<u8>)` |
| Shared objects | `Config` `0xcb734633…8b61` (initial shared version 515,353,333), connection `State` `0x3ee76d13…69bf` (515,353,329), both `&mut` |
| Reading | `swap`, delivers on any other network whose own swap entry is live (`destinationCovered`) |
| Waits on | S1 (what happens to a swap that expires unfilled), M5f (the vault and window part of a Sui deposit) |
| Upgrade-watch records (`code`) | every Sui record (`sodax-sui-*`), `sodax-intents`, the hub's records, every network's hub assets and spoke records (the entry's `code`) |
| Signer | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |

**How each claim is marked.** **[M5 plan read]**: read by an agent on 2026-12-17 from Suiet's JSON-RPC and Mysten's
GraphQL, agreeing (the M5 plan, "Read-only reads done while planning"). **[record]**: in the upgrade watch's record
(`scripts/lib/reviewed-programs-record.ts`, piece M5c, read 2026-12-18 from Mysten's and Suiscan's gRPC-web).
**[checked on chain]**: read by this draft, read-only, from both Sonic providers at block 84,264,068. **[code]**:
Journear's own reader (`packages/core/src/sodax-deposit.ts` `readSodaxSuiDeposit`). **[NOT CHECKED]**: a gap.

## 0. Read first: what the Tech Lead should know before signing

1. **No public Move source.** The package's code was read from its own bytecode, disassembled (the M5 plan, "The
   entry function"): 57 instructions in `transfer` **[M5 plan read]**. Question 4 of the M5 plan: sign on a bytecode read
   of the deposit path, or wait for Sodax's source.
2. **The amount is the whole coin handed in.** `transfer` has no amount argument; the reader reads the amount from the
   one `SplitCoins` before the call, and a whole-coin deposit (no split) is `whole_coin`, refused until piece M5g
   reads the coin's balance from two providers **[code]**.
3. **Where the message goes is stored, not in the bytes.** `Config.hub_nid` (146) and `Config.hub_asset_manager`
   (`0x60c5681b…37c0`, the hub asset manager on Sonic) decide where the deposit is credited; the multisig can change
   them with no upgrade. The upgrade watch compares both **[record]**.
4. **The admin is a 2-of-4 multisig, in effect 2 of 3.** The asset manager's `UpgradeCap` (policy 0) and `AdminCap`,
   the connection's and the rate limits' caps all sit with `0x06b9841e…6c79`; its fourth key ("maven" and zero bytes)
   is not a valid Ed25519 point **[record]**. `Config.owner` (`0xfa6a…f962`, a single key) is read by no function of
   version 11 **[M5 plan read]**: to confirm.
5. **Open question (the security review of PR 575): does the Config's version gate stop old package versions from
   being called?** `transfer` aborts unless `Config.version` is 7, and `Config.version` is 7 while the package is
   version 11 **[M5 plan read]**, so any earlier package whose `transfer` also checks 7 may still be callable against
   the same Config. The reader pins one package id, so an old version's deposit is `not_sodax` and never signed; what
   it matters for is M5e (the signing rule and the M5 plan's question 2) and whether an attacker-built transaction to
   an old version could move a user's deposit differently. To read: each earlier version's `enforce_version` constant
   and `transfer`, from their bytecode. **[NOT CHECKED]**
6. **Core signing rule, off.** The demo and signer require this entry to be signed with S1 and M5f resolved before a
   Sui swap can pass. A bridge review cannot authorize one. The vault and window still omit the opt-in setting.
   A reviewed card requires both ends' entries and the user's addresses.

## 1. What the call does

The user's transaction on Sui is exactly one of: `SplitCoins(GasCoin, [amount])` then the call (SUI), or an optional
`MergeCoins`, `SplitCoins(coin, [amount])`, then the call (a token) **[code]**. The call:

1. `enforce_version(config, 7)`;
2. `amount = coin::value(&coin)`;
3. `token = "0x" ‖ type_name::into_string<T>()` (the full 64-hex form);
4. `from = bcs(sender)`, the sender's 32 bytes;
5. joins the coin into `Config.token_deposits`;
6. `connectionv3::send_message(connection, …, config.hub_nid, config.hub_asset_manager, TransferMsg { token, from, to,
   amount, data })` **[M5 plan read]**.

On Sonic the hub asset manager credits the coin's hub asset to `to` and runs `data` as the sender's hub wallet, exactly
as for an EVM or Stellar deposit. Journear reads `data` with the same hub-call rules: `approve(intents, amount)` on the
hub asset, then `createIntent` with the user's own hub wallet as creator, source chain 21, the user's 32 bytes as
source address, no solver, not partly fillable, at most one read fee entry, a deadline within the hour, a listed
output to the user's own receiver on the destination **[code]**.

## 2. The pins

| Pin | Value | Read |
|---|---|---|
| Package (version 11) | `0xc43afa92…1a72`, object digest `HE7htGWD…tqSr`; module sha256 `asset_manager` `1169a3d4…0f0e`, `transfer_msg` `ef8cc7fa…b77e` | **[M5 plan read]**, **[record]** |
| Linkage | connection code at version 2 `0x7fee1369…d64a`; rate limits version 2 `0x7892534f…22f5`; dependency `0xae195d2f…caa4` | **[M5 plan read]**, **[record]** |
| `Config` | `latest_package_id` the package above; `version` 7; `hub_nid` 146; `hub_asset_manager` the hub asset manager | **[record]** |
| Hub, relay id 21 | `relayMode[21]` 0; `spokeAssetManager[21]` the UTF-8 text `0xa17a…f922::asset_manager::0xcb73…8b61`; `assets[21][SUI]` `0x4676b2a5…4673`; `assets[21][USDC]` `0x5635369c…A0Cb`; `perChain[21]` the three hub validators, three of three | **[checked on chain]** |
| Hub assets | both UUPS proxies of the hub assets' usual build, implementation `0xaecbee3f…0f07` | **[checked on chain]** |
| USDC on Sui | `0xdba34672…00e7::usdc::USDC`, 6 decimals: on Circle's own page **[NOT CHECKED by this draft]** (a Tech Lead item) | |

## 3. The seven questions

1. **What can leave, at most.** The split's amount of the asset, plus the gas budget in SUI; a merge only moves the
   user's coins into the user's own coin **[code]**. Every amount is in the bytes, except a whole coin's (refused).
2. **Where it goes first.** To `Config.token_deposits`, credited on Sonic to `to`, which the reader requires to be
   `sodaxHubWallet(21, sender)`, computed offline **[code]**. The `Config` and `State` are pinned by id, initial shared
   version and `&mut` access, so a look-alike `Config` naming another hub is refused **[code]**.
3. **What comes back.** The intent's output to the user's own receiver on the destination network, shown whole; an
   unfilled swap's refund: S1 (open).
4. **Free-form parts.** `to` is one canonical 20-byte `vector<u8>`; `data` one canonical `vector<u8>` read exactly by
   the shared hub-call rules; nothing else is free-form **[code]**.
5. **Failing halfway.** As on every network: the hub credits the hub asset to the hub wallet first, then runs the hub
   calls; a failing call leaves the deposit in the user's hub wallet on Sonic (the EVM drafts' finding 5). S1 for an
   expired swap.
6. **Standing permission.** None on Sui (the coin is consumed whole). On Sonic the approval is the exact amount.
7. **An upgrade tomorrow.** A new package version is a new id: the reader says `not_sodax`, deposits stop with no one
   acting; the `UpgradeCap`'s version moves first and fails the check **[record]**. A `Config` change (hub, executor,
   rate limits, package) fails the check; a cap's object version moving is a notice. docs/operations.md "When Sodax
   upgrades its Sui package" gives the short and the full re-review.

## 4. Gaps

- No Move source (item 1 above).
- Step 1 ("record what the app really sends"): the four recorded deposits (`sodax-sui-deposits.json`) go to chains or
  carry fees the demo refuses; one small real deposit per reading is owed before signing (the M5 plan, question 3).
- The hub validators' own keys and the connection's validators on Sui were not read by this draft.
