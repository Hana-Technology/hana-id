# DRAFT, UNSIGNED: review note for `sodax-stellar-swap` ("Swap on Sodax")

**Not a review and not a source.** Drafted by an agent on 2026-12-16 (UTC; branch `docs/sodax-piece-c-review-drafts`) in the form
`docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below is a lead for
Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not evidence. When the
Tech Lead reviews, the note is written from their own reads at `docs/program-reviews/sodax/<their date>-sodax-stellar-swap.md`; this file can then be
deleted. It lives under `docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in
`PROGRAM_REVIEW_NOTES` fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-stellar-swap` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Stellar, passphrase `Public Global Stellar Network ; September 2015` |
| Program | `CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3` ("Sodax Asset Manager" in `verified-contracts.ts`) |
| Function | `transfer(from: address, token: address, amount: u128, to: bytes, data: bytes)` |
| Reading | `swap`, delivers on Base |
| Upgrade-watch records (`code`) | `['sodax-asset-manager-stellar', 'sodax-intents', 'sodax-hub-asset-manager', 'sodax-hub-wallet-factory']` |
| Reviewer (gathers the evidence, writes the note) | |
| Second person (reads every source again) | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |
| Reviewer sign-off | |
| Second person sign-off | |
| `fees` (piece D, D1089), if the review covers the partner fee | |
| Sodax's written answer S1, and the Tech Lead's check of it | |

**This entry waits on S1.** `waitsOn: ['S1']`: it cannot be signed, and stays absent for every caller, until Sodax has
answered S1 in writing (what happens to a swap that expires unfilled: is it cancelled for the user, where the money
lands, how long it takes) and the Tech Lead has checked the answer (`docs/program-review.md` step 2; D1078). What
the contract's source says about it is in question 5 below; it does not answer S1 by itself.

**How each claim is marked.** **[checked on chain]**: read by this draft from public chain state with read-only calls (nothing
signed, nothing sent) to two RPC operators that agreed, at the block or ledger named in section 2. **[from source]**: read
from a source file, named with its lines: Sodax's contract source as its explorer serves it for the implementation
address (section 8 says how far that source is proven to be the code that runs), Sodax's published package or docs page, or
Journear's own code at `origin/next` `26f3feda`. **[NOT CHECKED]**: a gap this draft could not close; not a claim.

## 0. Read first: what the Tech Lead should know before signing

1. **The hub wallet's own code is not on the upgrade watch.** The user's hub wallet is a `MinimalWalletProxy` that asks the wallet factory for `implementation()` on every call and delegates to it (`MinimalWalletProxy.sol` 13 to 31) **[from source]**. That value is a storage variable the owner Safe replaces in one transaction with `updateWalletImplementation` (`WalletFactory.sol` 36 to 38) **[from source]**, without changing the factory's EIP-1967 implementation or code hash, the only things `sodax-hub-wallet-factory` records. Today it is `0xB4C26D67F2D35C96E87cc6f074bDC8b1905fB59e`, runtime code hash `0xd536175051ea717f333eeb215cd711c02c10fb615654eda98cbbd22267a11084` (7,502 bytes) **[checked on chain]**. This is the code that holds the deposit on Sonic and runs the hub calls; a new one could do anything with them. Not in `scripts/lib/reviewed-programs-record.ts`.
2. **The hub asset tokens are not on the watch either.** Each hub asset is its own UUPS proxy owned by the hub asset manager (implementation `0xaecbee3f1e3dfdf819357a4537da8d00f4140f07`, code hash `0x4e1035f904911a8d2d7c7ac43de6903ca9577b85589a3c702faf1ed910dc62c0`) **[checked on chain]**. The Safe can replace a token's code through `AssetManager.upgradeToken` or re-point a spoke token to another hub asset with `overrideToken` (`AssetManager.sol` 137 to 154) **[from source]**, changing no recorded value.
3. **The delivering program on Base is not in this entry's `code`.** What comes out is released on Base by the Base asset manager `0x348BE44F…7Bc3` (`sodax-asset-manager-base`), after a message from the hub (`AssetManager.sol` 259 to 288; `SpokeAssetManager.sol` 103 to 132) **[from source]**. A change there fails the whole check, but its `affected:` line would not name this entry.
4. **A deposit that fails on the hub is not sent back.** The hub mints the hub asset to the deposit's `to` first (`AssetManager.sol` 232 to 234), then runs the hub calls inside `try`/`catch`: on any failure it only emits `HookFailed` (241 to 256) **[from source]**. The hub calls are all-or-nothing (`Wallet.sol` 120, 140 to 155, 170 to 174) **[from source]**, so nothing is half done and no allowance is left, but the whole deposit then sits in the user's hub wallet on Sonic as a hub asset. Getting it out takes another Sodax transaction that this entry does not read (a withdrawal through the hub wallet). For a swap this is beside S1: S1 is about an intent that was created and then not filled; this is about an intent that could not be created at all (a repeated intent, 137; the token pull failing, 145).
5. **Delivery on Base depends on parts this draft did not read.** The message layer (`connection`, `0x4555aC13D7338D9E671584C1D118c06B2a3C88eD` on Sonic and Base **[checked on chain]**, a 170-byte proxy on Sonic; `CDFQDDPU…OPEP` on Stellar **[checked on chain]**) verifies and carries every message, and whoever controls it can mint hub assets or drive any hub wallet. The Base asset manager checks a rate limit before releasing (`rateLimit.verifyWithdraw`, `SpokeAssetManager.sol` 123 **[from source]**; `0x674A76BE36eE36f201df3F918fe0d30AC969FFaB` **[checked on chain]**): a release that hits it reverts until someone retries. The hub can also switch a spoke to an off-chain "MPC relay" (`setRelayMode`, `AssetManager.sol` 88 to 90, 277 to 281) **[from source]**; both spokes are on the connection relay today (`relayMode(30)` and `relayMode(27)` are 0) **[checked on chain]**. None of these is recorded or watched.
6. **The Stellar asset manager's source was not read: this is the program the user's transaction calls.** No source for Wasm `4e75c12b…c025d9` was found (it carries no source-repository metadata; its meta says only "Spoke Asset Manager", Rust 1.98.0, Soroban SDK 21.7.7) **[checked on chain]**. This draft read its interface from the Wasm on chain (section 5), not what `transfer` does inside. Everything this note says about the Stellar side's behaviour (that it takes exactly `amount` of `token` from `from`, requires `from`'s authorization, and forwards `from`, `to`, `amount` and `data` unchanged) is an assumption from the EVM contract's source and from Journear's reader requiring the matching authorization entry. The Tech Lead needs the source and a build that reproduces the Wasm hash, or a decision to rely on the interface and the authorization entry alone.
7. **The intents source compiles to the code that runs, except for the 32-byte metadata hash.** Section 8: every executable byte is identical; the compiler's metadata hash differs, so this is a partial match, not the "exact match" D1089 took from the explorer's label: compiling exactly what the explorer serves does not reproduce the metadata hash.
8. **Only allow-listed solvers can fill today, a fill has no deadline check, and nothing cancels by itself.** `solverWhitelistEnabled()` is `true` **[checked on chain]** (the owner sets the list, `Intents.sol` 340 to 361 **[from source]**). `fillIntent` never compares the time with `deadline` (209 to 252) **[from source]**, so a fill after the deadline is possible (S3). After the deadline anyone may call `cancelIntent`, and before it only the creator (177 to 181) **[from source]**, but someone has to call it. A lead for S1, not a source: Sodax's deployments page names an "Intent Canceller" account, `0x7Ec046CEB0C01A2Ef16C77d2e6bB56E3AF3464cf`.
9. **The owner can take what the intents contract holds.** `ownerCancelIntent` sends an open intent's remaining input to any address, and `rescueToken` any balance (`Intents.sol` 310 to 325, 367 to 369) **[from source]**. Already open issue (u) in `docs/security.md`; it needs no upgrade, so the watch does not see it.
10. **Smaller things.** (a) The entry's `sources` are folder links (`https://unpkg.com/@sodax/types@2.2.0/dist`); the addresses are in `dist/chains/chains.js` (programs) and `dist/chains/tokens.js` (hub assets, vault), and the procedure asks for the lockfile integrity, which the entry does not carry (it is `sha512-+z3SN8NfE66VR4ESDlvcqc6deNTjvo+KVkxT9+q3p4/0S2awOfiiq5CmDNIKC90d6j4knJSd5v9NHdbE/2K0pg==` in `pnpm-lock.yaml`) **[from source]**. (b) The record's comment "Base: 2 s a block" no longer holds: Base made about 5 blocks a second between the record's read (block 70,631,196) and this one (71,235,876) **[checked on chain]**, so `maxHeightGap: 60` is about 12 seconds, not two minutes; stricter, not weaker. (c) Step 1 of the procedure (a person running the partner's app and recording what the window shows) is not done by this draft; the payloads it points to are the repository's offline captures.

## 1. What the call does

The user sends one Stellar transaction with a single operation that invokes Sodax's asset manager contract:
`transfer(from, token, amount, to, data)`, with an authorization entry for that call and, under it, the token's own
`transfer(from, asset manager, amount)`. By its interface **[checked on chain]** and by the EVM contract of the same role **[from source]**, it
takes `amount` of `token` from `from` and sends one message to the hub asset manager on Sonic carrying the token, the
sender, `to`, `amount` and `data`. What the Wasm does inside was not read (finding above) **[NOT CHECKED]**.

On Sonic the hub asset manager mints the same `amount` of the token's hub asset to `to` (`AssetManager.sol` 230 to
234), then has the sender's hub wallet run `data` (240, 241) **[from source]**. Journear reads `data` as exactly one of two
shapes; this entry is the swap:

1. `approve(intents, g)` on the deposited hub asset, then
2. `createIntent(intent)` on Sodax's intents contract, which pulls `inputAmount + fee` of the hub asset from the hub
   wallet (`Intents.sol` 145) and records the intent (148 to 153) **[from source]**.

Later a solver calls `fillIntent`: it must bring at least `minOutputAmount` of the output hub asset (223, 224), all
of which is sent to the intent's `dstAddress` on `dstChain` (228, 229: the hub asset is burned and Base's asset
manager releases the same amount of the real token, `AssetManager.sol` 259 to 288); the solver then receives the
input, and the fee entry's receiver the fee (248 to 251) **[from source]**. If nobody fills it, see question 5.

## 2. Contract addresses and code identity

All **[checked on chain]** on 2026-12-16 (UTC), read-only (`eth_chainId`, `eth_getBlockByNumber`, `eth_getStorageAt`, `eth_getCode`,
`eth_call`; `getNetwork`, `getHealth`, `getLedgerEntries`), from the record's two providers of each network. Both
answered the same for every value, and named the same block hash at the height read.

| Network | Providers (operator) | Read at | Time (UTC) |
|---|---|---|---|
| Sonic (chain id 146) | `rpc.soniclabs.com` (Sonic Labs), `sonic-rpc.publicnode.com` (Allnodes) | block 84,193,271, hash `0x6c834154275004b3ddcaf0be7180bd8b12f7477b73e12c3727f89b10d7e44e4d` (code, slots, Safe); block 84,193,634, hash `0xe26156386a110d44ed4999848f6c971cf75d911c84ac54b09e451728576f0f79` (settings); block 84,193,792 (asset map) | 16:12 to 16:27 |
| Base (chain id 8453) | `mainnet.base.org` (Coinbase), `base-rpc.publicnode.com` (Allnodes) | block 71,235,876, hash `0xa8143c5add98384e92c0a747165de65a7336a84eb218cb7f53991f85d78e6e74` (code, slots, Safe); block 71,239,200 (settings) | 16:12 to 16:23 |
| Stellar (public network) | `soroban-rpc.mainnet.stellar.gateway.fm` (Gateway.fm), `rpc.lightsail.network` (Lightsail Network) | ledger 66,029,266 (both `healthy`) | 16:14 |

Every value in the next table equals `scripts/lib/reviewed-programs-record.ts` (`REVIEWED_PROGRAM_RECORD`, read
2026-12-15): **no difference found**. Proxy code hash `0x139b461b…f1d5b2` is `0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2`
(163 bytes, the same ERC-1967 proxy on both chains). For every proxy the EIP-1967 admin and beacon slots are zero and
the owner (OpenZeppelin v5 Ownable slot) is the Safe `0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f`; `pendingOwner()` is the
zero address on each.

| Record id | In this entry's `code` | Proxy | Proxy code hash | Implementation | Implementation runtime code hash (bytes) |
|---|---|---|---|---|---|
| `sodax-asset-manager-base` (Base) | no: it delivers this entry's output (finding in section 0) | `0x348be44f63a458be9c1b13d6fd8e99048f297bc3` | `0x139b461b…f1d5b2` | `0x79f9b344bb64af1e89b0c3d20ded4f299f4ff262` | `0x08ff69160088f9042b1e7b9b8719a9998d3692b2ebc6a3aed4d63b242d289986` (10,110) |
| `sodax-intents` (Sonic) | yes | `0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef` | `0x139b461b…f1d5b2` | `0x6695855f185e917b593d29b49fffeca02df6b512` | `0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd` (12,467) |
| `sodax-hub-asset-manager` (Sonic) | yes | `0x60c5681bd1db4e50735c4ca3386005a4ba4937c0` | `0x139b461b…f1d5b2` | `0xe2cac39dc98b690e96aa0926ed48dbc8933b427b` | `0x63232785591059f647154aa606ca0e551a6876c277282ef506d587b992ebd8ca` (16,871) |
| `sodax-hub-wallet-factory` (Sonic) | yes | `0xa0ed3047d358648f2c0583b415cffca571fdb544` | `0x139b461b…f1d5b2` | `0x0b45be992010f95d428c03cc67751827ed65cf9a` | `0xaaebc7a3da6ecbfda790ee44d350b042dc2d4ffbf74ef8af25a27a93a5537492` (5,060) |

The Stellar asset manager (`sodax-asset-manager-stellar`, in this entry's `code`: the program the user calls) **[checked on chain]**:
contract `CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3`, Wasm hash
`4e75c12b83723e8109e0e0b3dc117d9571d241dbbab39f1161565dd8bdc025d9` (the 9,707-byte code entry's sha-256 is that hash; the
instance was last changed at ledger 64,329,098), equal to the record.

Not in the record, read by this draft **[checked on chain]** (Sonic, both providers):

| What | Address | Code identity | Who can change it |
|---|---|---|---|
| The hub wallet's code (`WalletFactory.implementation()`) | `0xB4C26D67F2D35C96E87cc6f074bDC8b1905fB59e` | runtime code hash `0xd536175051ea717f333eeb215cd711c02c10fb615654eda98cbbd22267a11084` (7,502 bytes); not a proxy | the Safe, `updateWalletImplementation`, one transaction |
| sodaUSDC vault (the bridge's calls 1 to 3) | `0xAbbb91c0617090F0028BDC27597Cd0D038F3A833` | proxy `0x139b461b…f1d5b2`; implementation `0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8`, code hash `0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22` (11,849 bytes) | the Safe (owner slot), UUPS |
| Every hub asset in the table of section 6 | six proxies | proxy code hash `0xe02035ad941394e94fb4c4997c7d582c39e9248a55320e87003b248cb2b8f442` (163 bytes; read for the two USDC ones); implementation `0xaecbee3f1e3dfdf819357a4537da8d00f4140f07` for all six, code hash `0x4e1035f904911a8d2d7c7ac43de6903ca9577b85589a3c702faf1ed910dc62c0` (5,120 bytes); equal to `AssetManager.assetImplementation()` | owner is the hub asset manager (all six); the Safe acts through `upgradeToken`, `overrideToken`, `setAssetImpl` |
| Message layer on Sonic and Base (`connection()`) | `0x4555aC13D7338D9E671584C1D118c06B2a3C88eD` | a 170-byte proxy; its code and owner were not read **[NOT CHECKED]** | not read |

## 3. The proxy, the owner Safe and who can change the code

- Every EVM program above is a UUPS proxy: `upgradeToAndCall` is allowed to the owner alone (`_authorizeUpgrade … onlyOwner`: `SpokeAssetManager.sol` 37, `AssetManager.sol` 75 to 77, `WalletFactory.sol` 28, `Intents.sol` 107, `VaultToken.sol` 61 to 63) **[from source]**. The owner is the Safe directly: **no timelock** **[checked on chain]** (the owner slot holds the Safe, not a timelock contract). An upgrade takes effect in the transaction that makes it.
- The Safe `0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f`, the same on Sonic and Base, each read on its own chain **[checked on chain]**:

| | Sonic | Base |
|---|---|---|
| Safe proxy runtime code hash | `0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c` | the same |
| Singleton (slot 0) | `0x29fcb43b46531bca003ddc8fcb67ffe91900c762` (`VERSION()` answers `1.4.1`) | the same |
| Threshold (slot 4, and `getThreshold()`) | 3 | 3 |
| Signers (slot 3 says 4; `getOwners()`) | `0x0A3BFaceE82650fD7E538829842aAE97c40c8bb2`, `0x749B50a054fe23b497F10850239e50335247F030`, `0x7E9b330385F142B85b7b0858ae8BF917cdf3e5D8`, `0x9920c45570dC76ACb48b215308B7D3791E3518ce` | the same four (listed in another order) |
| Modules (`getModulesPaginated(0x1, 32)`, and the sentinel's slot pointing to itself) | none | none |
| Guard (slot `0x4a204f62…c93c34c8`) | none (zero) | none (zero) |
| Fallback handler | `0xfd0732dc9e303f09fcef3a7388ad10a83459ec99` | the same |
| `nonce()` (transactions made so far; not recorded) | 449 | 22 |

  So 3 of 4 signers, no module that could act without signatures, no guard. Who the four signers are is not known
  (S4 asks Sodax) **[NOT CHECKED]**.
- The Stellar asset manager **[checked on chain]**: `Admin` is the account `GDNTVBAY3SDT4G5WKUFXASZJROUVPPDJQOH4A6C6DSLGTSZ7LJ6AHGBJ`, whose master key has weight 0 and whose low, medium and high thresholds are 2, with three signers of weight 1 (`GBQEI4D3E2XTO74TR25QYLR4I7QDZGSXWSANT5KIUYN5KFJFF27KORQL`, `GBRGT64WXMTTSSLAHKEIOX2JNZ5W2C5V5NZHEL7VEOEGQVRYAI7MZYZP`, `GCF3DZX3OWDWATBIAGHTFRAJPQUJCLETOMKYY25UFO2KDJMGQO7IWI2A`): 2 of 3. Equal to the record. The instance stores no `PendingAdmin`. The contract has `upgrade(new_wasm_hash)`, `set_connection`, `set_rate_limit`, `set_executor`, `set_hub_info` and a two-step admin transfer (its interface, from the Wasm on chain); that each is admin-only is assumed, not read **[NOT CHECKED]**. Its other stored values today: `HubChainId` 146, `HubAssetManager` `0x60c5681b…4937c0`, `Connection` `CDFQDDPUPAM3XPGORHDOEFRNLMKOH3N3X6XTXNLSXJQXIU3RVCM3OPEP`, `RateLimit` `CD7Q7M4Z4QWVTSJV6ELRFIBKTOLIW5KNCAL7R7T3W5PQ36MDPPN7DV3R`, `Executor` `GCHCDD5UHZHYWQIQR7RVXWUYFGUNXEUPCM4Q6RVGKOWWQG3FSYGJ7OHA` (not recorded).

## 4. The two official sources for the address and role

| Source | What it says | Mark |
|---|---|---|
| `@sodax/types@2.2.0`, `dist/chains/chains.js` (the installed package; lockfile integrity in section 0) | Stellar's `assetManager: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3'` | **[from source]** |
| <https://docs.sodax.com/developers/deployments/mainnet> (fetched 2026-12-16) | under "Stellar": "AssetManager `CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3`", "RateLimit `CD7Q7M4Z4…`" | **[from source]** |
| The same package, `chains.js` and `tokens.js` | hub: `intentsContract` `0x6382D6cc…F96ef`, `assetManager` `0x60c5681b…4937C0`, `hubWallet` `0xA0ed3047…B544`, `connection` `0x4555aC13…88eD`; the six hub assets and the sodaUSDC vault `0xAbbb91c0…A833` | **[from source]** |
| The same docs page, "Infrastructure HUB" | "WalletFactory `0xA0ed3047…`", "AssetManager `0x60c5681b…`", "Intents `0x6382D6cc…`", "VaultTokenImpl `0xBA5208C1…`", "sodaUSDC `0xAbbb91c0…`" | **[from source]** |
| The chain itself | the hub asset manager names this program as its spoke: `spokeAssetManager(27)` is the contract address of `CCGF33A4…WHCJ3` (`0x0000001200000001 8c5dec1c…f6f563`), and the Stellar contract stores the hub back (`HubAssetManager`, `HubChainId` 146). The intents contract's `walletFactory()` and `assetManager()` are the two hub programs above | **[checked on chain]** |

The package and the docs page are both Sodax's own and count as two sources under the procedure ("the protocol's
published package at an exact version", "its own docs page"). They agree with each other and with the chain.

## 5. The source reading behind each rule the entry relies on

Journear's rules are in `packages/core/src/sodax-deposit.ts` (the shared reader) and `reviewed-programs.ts`; line
numbers are at `origin/next` `26f3feda`. Sodax's lines are in the source of the implementations of section 2.

| # | Journear's rule (what the window checks on the bytes) | Why it holds on the chain | Mark |
|---|---|---|---|
| 1 | Only the public network's passphrase and exactly this contract, one operation, no fee bump (`readSodaxDeposit` 628 to 634, `readSodaxStellarDeposit` 577); function `transfer` with 5 arguments (581) | The address and role: section 4. The function and its argument types are the Wasm's own interface on chain: `transfer(from: Address, token: Address, amount: u128, to: Bytes, data: Bytes)` | **[checked on chain]** |
| 2 | `from` is the signing account (582, 583); every authorization entry is for exactly this call, with at most the token's own `transfer(from, asset manager, amount: i128)` under it (590 to 594, 600 to 614) | Soroban lets a contract move `from`'s tokens only under an authorization of exactly that sub-call, so the entry bounds what can leave to `amount` of `token`, whatever the Wasm does. That the Wasm asks for `from`'s authorization and forwards `from` as the sender was not read | the bound: from Stellar's authorization rules; the Wasm: **[NOT CHECKED]** |
| 3 | The token must be one of the table's asset contracts (XLM `CAS3J7GY…OWMA`, USDC `CCW67TSZ…MI75`, EURC `CDTKPWPL…BQLV`) (584, 585, 555 to 559) | The hub mints `assets[27][token]` (`AssetManager.sol` 232 to 234). The hub's map gives exactly the table's hub asset for each of the three contract ids, in both directions (section 6) | **[checked on chain]** |
| 4 | What leaves: `amount` (u128) of that token, nothing else (586, 596: no extra value on Stellar) | Assumed from the interface and bounded by the authorization entry above; the Wasm's body was not read | **[NOT CHECKED]** |
| 5 | `to` must be exactly the signer's own hub wallet, 20 bytes, derived offline (`checkSpokeHubWallet` 477 to 481, `sodaxHubWallet` 453 to 460): salt = keccak256(factory ‖ relay chain id as a word ‖ user), then the CREATE3 addresses | The hub mints to `to` (`AssetManager.sol` 233, 234; `toAddress` requires 20 bytes, `AddressLib.sol` 6). The factory derives a wallet as `CREATE3.getDeployed(keccak256(abi.encodePacked(address(this), chainId, user)))` (`WalletFactory.sol` 44 to 47, 74 to 77) | **[from source]** |
| 6 | The same derivation, checked against the live factory | For relay id 30 and user `0x000000000000000000000000000000000000dEaD`, the formula worked by hand gives `0x03357b5a9c9e60bd3a5612019d36f0b923cb9437`, and `getDeployedAddress(30, 0x…dEaD)` on the factory answers the same. One sample; the repository's tests pin more | **[checked on chain]** |
| 7 | The relay chain ids: Stellar is 27, Base is 30 (`SODAX.bridge.usdc`, 65 to 68) | `spokeAssetManager(30)` is Base's asset manager and `spokeAssetManager(27)` is the Stellar contract; `assetInfo` of each hub asset names 30 or 27 | **[checked on chain]** |
| 8 | `data` is empty, or decodes as a list of `(address, uint256, bytes)` calls (`hubCalls` 280 to 295) | The wallet decodes `data` as `ContractCall[]` and runs each call in order; any failure reverts them all (`Wallet.sol` 150 to 155, 170 to 174). A 32-byte `data` is a different, stored-call path (117 to 119, 142 to 147): the reader never accepts it, since a list is never 32 bytes | **[from source]** |
| 9 | Exactly two calls, no value: `approve(intents, g)` on the deposited hub asset with `g ≤ amount`, then `createIntent` on the intents contract (296 to 303); the card needs `g == amount` (`reviewed-programs.ts` 426) | `createIntent` pulls from its caller, the hub wallet (`Intents.sol` 145, 271 to 277), so the approval is what bounds it | **[from source]** |
| 10 | The intent's input token is the deposited hub asset and `inputAmount ≤ g` (306, 307); the card needs `inputAmount + fee == g` and `inputAmount > 0` (426) | Pulled: `inputAmount + fee` of `inputToken` (145). With equality nothing of the deposit stays in the hub wallet and no allowance is left | **[from source]** |
| 11 | `creator` is the signer's hub wallet (333) | Without a hook the contract does not check `creator` against the caller (140 to 146); the creator alone may cancel before the deadline (177 to 181). The reader's rule keeps that right with the user | **[from source]** |
| 12 | `srcChain` is 27 and `srcAddress` is the signer, in Sodax's encoding (334, 335) | A cancel refunds to `srcAddress` on `srcChain` (190 to 196), and `sendToken` reverts unless the input token's chain is `srcChain` (300, 301): the reader's rules 3 and this one make the refund path valid and the user's | **[from source]** |
| 13 | `dstChain` is 30 or 27 and, for this entry, 30 (Base) (336 to 338; `deliversOn`, `reviewed-programs.ts` 420); the output token is a table hub asset of that chain (340, 341, 316 to 319) | All of the output goes to `dstAddress` on `dstChain` (228, 229); `sendToken` reverts unless the output token's chain is `dstChain` (300, 301), so a mismatched pair can never be filled | **[from source]** |
| 14 | `dstAddress` is the user's own address there, in canonical form (339, `ownRecipient` 484 to 495), from the vault's `ownAddresses` | Base: the asset manager releases to `_transfer.to.toAddress()`, which requires 20 bytes (`SpokeAssetManager.sol` 118 to 131; `AddressLib.sol` 6) | **[from source]** |
| 15 | The minimum is in the destination token's smallest unit (the table's decimals; `checkSwapIntent` 354 to 358) | A fill must bring at least `minOutputAmount` (223, 224), and that number of hub-asset units is released as the same number of token units (`AssetManager.sol` 266 to 286: `amount` is passed on unchanged). Every hub asset's own `decimals()` answers 0 (`AssetToken.sol` 40 to 42; read on chain for all six) | **[from source]** and **[checked on chain]** |
| 16 | No named solver (342) | `fillIntent` lets only that solver fill when one is named (221). Separately, the allow-list is on today (section 0) | **[from source]** |
| 17 | `allowPartialFill` is false (347, 348) | A fill is then the whole input or it reverts (219, 220), so the minimum is a total and one fill pays the whole fee | **[from source]** |
| 18 | A deadline exists and, at the vault, is at most an hour away (349 to 353, 441) | Before the deadline only the creator can cancel; after it anyone can (177 to 181). A deadline of 0 would mean only the creator ever could | **[from source]** |
| 19 | `data` of the intent: empty, or exactly one 65-byte fee entry (type 1, a non-zero fee, a clean non-zero receiver); every array, hook, delivery payload and unknown type is refused (343 to 346, `swapFeeEntry` 381 to 389) | The first byte is the type (`IntentDataLib.sol` 114 to 120); type 1 is `abi.decode(rest, (FeeData))` (67 to 69, 122 to 124); type 2 is a hook that takes over the token movement (`Intents.sol` 140 to 143, 231 to 235); type 3 is a payload delivered with the output (75 to 79; 229); type 0 is an array in which the first fee entry that isn't all zero counts (87 to 104); an unknown type is ignored (84) | **[from source]** |
| 20 | The entry counts only when signed by two different people, waiting on nothing, with its note's hash in the table (`isSignedReview`, `isLiveReviewedCall`, `reviewed-programs.ts` 223 to 250) | Journear's own gate; today `review: null` and `waitsOn: ['S1']` | **[from source]** |

The Stellar contract's interface, from the Wasm on chain (`stellar contract info interface` on the 9,707 bytes whose
sha-256 is the instance's Wasm hash) **[checked on chain]**: `upgrade`, `transfer`, `get_admin`, `initialize`, `get_executor`,
`recv_message(src_chain_id, src_address, conn_sn, payload, signatures)`, `set_executor`, `set_hub_info`,
`get_connection`, `get_rate_limit`, `set_connection`, `set_rate_limit`, `get_hub_chain_id`, `get_hub_asset_manager`,
`confirm_admin_transfer`, `initiate_admin_transfer`; errors include `InsufficientBalance`, `TransferFailed`, `NotExecutor`.

## 6. The hub-asset table (`packages/core/src/sodax-hub-assets.ts`)

Each row **[checked on chain]** on Sonic, both providers: `AssetManager.assetInfo(hubAsset)` gives the chain and token, and
`AssetManager.assets(chain, token)` gives the hub asset back (the map a deposit mints by). `decimals()` of each hub
asset answers 0, as the table's comment says. A Stellar token is the 32-byte contract id behind its `C…` address.

| Hub asset (Sonic) | Relay chain | Token on its chain, as the hub stores it | The table's entry | Agrees |
|---|---|---|---|---|
| `0x70178089842Be7f8E4726b33F0D1569dB8021fAa` | 30 | the zero address (the chain's coin) | Base, native, ETH | yes |
| `0x72E852545B024ddCbc5b70C1bCBDAA025164259C` | 30 | `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913` | Base, USDC | yes |
| `0x228615A4e0cB4cB1A8931605301661dB2782adb8` | 30 | `0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42` | Base, EURC | yes |
| `0x8ac68AF223907fB1B893086601A3D99E00F2FA9D` | 27 | `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` | Stellar, native, XLM, that asset contract | yes |
| `0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2` | 27 | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | Stellar, USDC, that asset contract | yes |
| `0x93D5d2382f302fA78350c18b4df3ee0bd09B3945` | 27 | `CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV` | Stellar, EURC, that asset contract | yes |

Not checked by this draft **[NOT CHECKED]**: that each Stellar asset contract is the one of the `CODE:ISSUER` the table names, and
each token's symbol and decimals (the token list's review, from the issuer's own page: `known-tokens.ts`, D860).

## 7. The seven questions (`docs/program-review.md` step 2)

1. **What can leave the user's account, at most, and is every amount in the bytes?** `amount` of the deposited token (XLM, USDC or EURC), plus the network fee. It is the call's third argument, and the authorization entry allows the token contract to move exactly that amount and nothing else (rule 2); the Wasm's body was not read **[NOT CHECKED]**. Of it, `inputAmount` is the swap's input and `fee` the partner's; the card needs them to add up to the deposit exactly.
2. **Where does it go first, and can the request point that elsewhere?** To Sodax's asset manager on Stellar, then as a hub asset to the deposit's `to` on Sonic. The request could name any `to`; the check that ties it to the user is the offline derivation of the signer's own hub wallet from the factory address, the relay chain id and the signing address (rules 5 and 6; no network read) **[from source]**, and the derivation matches the live factory **[checked on chain]**. The hub calls run in the wallet of the sender, which is the same wallet.
3. **What comes back, to whom, by when? Who decides the receiver?** At least `minOutputAmount` of the output token, on Base, to the intent's `dstAddress`, which the request decides and the reader binds to the user's own address from the vault (shown whole, "To: Your account"). When: whenever an allow-listed solver fills it; the contract sets no time limit on a fill (S3). An unfilled swap refunds the input and the fee to `srcAddress` on `srcChain`, bound to the signer on Stellar, when someone cancels it (question 5) **[from source]**.
4. **What can the free-form parts do?** The deposit's `data`: read exactly as the two hub calls or refused. The intent's `data`: empty or exactly one fee entry, or refused (a hook could take the input, a delivery payload could call a contract on Base, an array could hide a second fee). `srcAddress` and `dstAddress`: compared whole, in canonical form. The fee, when the review covers it: its amount and receiver are shown; the contract checks neither against anything (section 8).
5. **What happens when it fails halfway or times out?** **Open: S1.** From the source **[from source]**: (a) if the hub calls fail (the intent already exists, the pull fails), the whole deposit stays in the user's hub wallet on Sonic as a hub asset and nothing is sent back by itself (section 0); (b) if the intent is created and not filled, the input and fee stay in the intents contract until `cancelIntent` is called: by the user's hub wallet at any time, or by anyone after the deadline (`Intents.sol` 170 to 201). The cancel burns the hub asset and has Stellar's asset manager release the same amount to the signer (190 to 196; `AssetManager.sol` 259 to 288), subject to that side's rate limit. Nothing in the contract cancels by itself, a fill after the deadline is still possible until the cancel, and the owner can cancel or move the funds elsewhere. Whether Sodax cancels for the user, and how long it takes, is S1. **W6 ("If it can't finish, Sodax sends your money back.") is not shown and the code alone does not support it as worded.**
6. **What standing permission does it leave?** None when it succeeds: the hub approval is exactly `inputAmount + fee`, which `createIntent` pulls in the same batch (rule on the amounts) **[from source]**. None when the hub calls fail: the approval reverts with them (`Wallet.sol` 120, 172, 173) **[from source]**. On Stellar the authorization entry is for this one call.
7. **If the operator upgraded the program tomorrow, what could change, and how would Journear notice?** Anything: 3 of the Safe's 4 signers (2 of 3 on the Stellar admin) can replace any of these programs in one transaction with no notice (section 3). `scripts/check-reviewed-programs.ts`, run by a person before a deploy, fails on a changed implementation, code hash, owner, Safe signer set, threshold, module, guard, fallback handler, Wasm hash or admin of the recorded programs. It would **not** notice: the hub wallet's code, the vault, the hub asset tokens, the message layer, the rate-limit contracts, the relay mode, the solver allow-list, a vault fee, or the owner using a power it already has (section 0). Between runs a deployed window keeps reading as before.

## 8. The partner fee source (D1089), compiled

The procedure asks that the source read is the code that runs: "the code hash from two providers, the explorer's
exact match or their own compile". This draft compiled it. The compilers are the official builds from
`binaries.soliditylang.org/macosx-amd64`, each checked against the sha-256 that site's `list.json` publishes:
`solc-macosx-amd64-v0.8.33+commit.64118f21` (`8324280591ce398d7e2722846bc10ecf1779b13a328ef97b687c92cd9c70801a`) and
`solc-macosx-amd64-v0.8.28+commit.7893614a` (`81515b0e53deaa266d549545ccaac0a5a96e6d4e8201c77f673b2c710976d9ea`). The input
is the standard-JSON the explorer serves for each implementation (Sonicscan and Basescan, through Etherscan's read-only
source service), compiled unchanged with `solc --standard-json`; the runtime code is compared with `eth_getCode` from
both providers, after filling the immutable slots (each contract's own address, for UUPS; for the wallet code its factory, connection and asset manager) from the chain.

**The intents implementation `0x6695855f185e917b593d29b49fffeca02df6b512` (the fee source):**

| Setting | Value |
|---|---|
| Contract | `contracts/intents/Intents.sol:Intents`, 44 source files |
| Compiler | solc `0.8.33+commit.64118f21` |
| Optimizer | enabled, 200 runs |
| EVM version | `prague` |
| `viaIR` | false |
| Metadata | `bytecodeHash: ipfs`, `appendCBOR: true`, `useLiteralContent: false` |
| Libraries | none |
| Remappings | the 31 in the explorer's `settings.json`, in its order (first `@openzeppelin-upgradeable/proxy/=lib/openzeppelin-contracts-upgradeable/contracts/proxy/`, last `solmate/=lib/solmate/src/`) |
| Constructor arguments | none (the constructor only disables initializers) |

**Result: not an exact match. A match of all the code, with a different metadata hash.**

- The chain's runtime code is 12,467 bytes, keccak256 `0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd`, the same from both providers **[checked on chain]**: the hash `SODAX_FEE_READING` and the record pin.
- The compiled runtime code is 12,467 bytes. With the three immutable slots (offsets 5991, 6032, 6351) filled with the implementation's own address, **12,435 bytes are identical and 32 differ, all in one run: bytes 12,424 to 12,455, the IPFS hash inside the compiler's metadata trailer**. The chain has `1220 a849684e56dab9a0627be111f4bc65da1b40d3bfd4009bcfc9c16684bc5cb45c`; the compile gives `1220 266e57b1a7076edee0d6cac91eb4f38ce77a15ab67ab4af54e41a0205d2f74fa`. The trailer's compiler version (`0.8.33`) is the same.
- **Why it does not match, as far as this draft got.** That hash is of the compiler's metadata file, which names every source file's hash, path and the remappings; it changes with a comment, a space or a remapping and with nothing that changes the code. So the explorer's copy differs from what Sodax compiled in something that does not affect the code. Which thing was not found: the original metadata file (`QmZfa8BfvZugqXaPXZAAx6zjh8K5hN6ArSVmixoke17omV`) could not be fetched from the public IPFS gateways tried (rate-limited, errors or timeouts), and seven guesses did not reproduce the hash (CRLF line endings, a final newline added or removed, trailing whitespace stripped, the remappings sorted, the older deployments' 18 remappings, those plus the newer ones). The hub asset manager and the wallet, also verified with 31 remappings, show the same kind of difference; the four contracts verified with the older 18 match exactly (table below). In the hub asset manager the hash of the OpenZeppelin proxy it embeds differs too, and those library files are unlikely to have been edited, so the likeliest cause is the settings (the remappings list) of Sodax's newer verifications, not this contract's source; not proven.
- **What it means for D1089.** The fee lines were read from source that compiles to exactly the executable code that runs: the reading holds. The explorer's "Exact Match" label, which D1089 point 2 relied on, is not borne out for the metadata hash by a compile of what the explorer serves. The Tech Lead can accept the partial match (the usual meaning of "the source is the code") or ask Sodax for the original build input.
- The two files the fee rests on, as the explorer serves them, have the sha-256 `SODAX_FEE_READING.sourceSha256` pins: `Intents.sol` `438bed5e4060c5ccab6f10adf66e3181eed83de4e323474a4609254b26d21539`, `IntentDataLib.sol` `cb90a33a4a4c8ba67ca344a98f8a60678baeb3dfdb5d5013812635ee9dfc2fb3` **[from source]**. The explorer's page and its API serve the same 44 files.

**The fee lines, read again from that source** **[from source]** (they agree with `docs/program-review-drafts/sodax-intents-fee.md` and D1089 point 1):

- Create: `transferFrom(intent.inputToken, intent.inputAmount + data.feeData.fee)` from the caller (`Intents.sol` 145): the fee is on top of the input, in the input token.
- Fill: the output goes to `dstAddress` (228, 229); the solver gets `_inputAmount` (248); `fee = data.feeData.fee` only when nothing remains (242 to 246), paid to `data.feeData.receiver` (249 to 251). No cap, no other fee, no comparison of the fee or the receiver with anything.
- Cancel: the receiver gets `accruedFee` (184 to 188; `IntentDataLib.sol` 42 to 47: the fee's share of what was already filled, 0 with partial fills refused); the rest of the input and the fee go to `srcAddress` on `srcChain` (190 to 196).
- The `data` envelope: `IntentDataLib.sol` 57 to 104 and 114 to 132, as in the intent `data` rule of section 5.
- `fees` for this entry, if the Tech Lead signs it: implementation `0x6695855f185e917b593d29b49fffeca02df6b512`, code hash `0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd` (exactly `SODAX_FEE_READING`). Left empty above.

**The other sources this note reads, compiled the same way:**

| Implementation | Contract | Compiler, EVM, optimizer | Remappings | Result against the chain (both providers) |
|---|---|---|---|---|
| Base asset manager `0x79f9b344…f262` | `SpokeAssetManager` | 0.8.28+commit.7893614a, cancun, 200 runs, no via-IR | 18 | **exact**, all 10,110 bytes, metadata hash included |
| Hub asset manager `0xe2cac39d…427b` | `AssetManager` | 0.8.28, prague, 200 runs, no via-IR | 31 | all code identical; 64 of 16,871 bytes differ: two metadata hashes (its own, and that of the proxy creation code it embeds for `deployAsset`) |
| Wallet factory `0x0b45be99…cf9a` | `WalletFactory` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 5,060 bytes |
| Hub wallet code `0xB4C26D67…B59e` | `Wallet` | 0.8.28, prague, 200 runs, no via-IR; constructor: factory, connection, asset manager | 31 | all code identical; 32 of 7,502 bytes differ: the metadata hash |
| Intents `0x6695855f…b512` | `Intents` | 0.8.33, prague, 200 runs, no via-IR | 31 | all code identical; 32 of 12,467 bytes differ: the metadata hash (above) |
| sodaUSDC vault `0xba5208c1…bee8` | `VaultToken` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 11,849 bytes |
| Hub asset token `0xaecbee3f…0f07` | `AssetToken` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 5,120 bytes |
| Stellar asset manager, Wasm `4e75c12b…25d9` | | | | no source found; not compiled **[NOT CHECKED]** |

All use `bytecodeHash: ipfs`, `appendCBOR: true` and no libraries. The Base asset manager is also an "exact_match" on
Sourcify (verified 2025-08-06). The message layer and the rate-limit contracts were not read or compiled **[NOT CHECKED]**.

## 9. What the card shows

Only with the switch `approvalWindow.reviewedPrograms` on, the entry signed, S1 closed, the vault's `ownAddresses` beside the
request, and every rule of section 5 holding **[from source]** (`reviewed-programs.ts` `sodaxReviewedReading`; the words in
`packages/web/src/auth/render-approval.ts` and `packages/core/src/decode/summary.ts`; `docs/simpler-approvals-spec.md`
"Piece 6 as built"; D1078 W1 to W9, D1080, D1089). This draft read the strings in the code; it did not run the window.

- Title: "Swap on Sodax" (W1).
- "You send": −{amount} {XLM, USDC or EURC}, the whole deposit; "Program: Sodax Asset Manager" and the program's whole address (W3).
- "You get": "+ at least {minimum} {token}", "On Base", "To: Your account" and the user's whole address on Base (W4).
- Folded details: "Your Sodax hub wallet" (whole), "Intent ID", "Deadline" (D1080 point 6).
- With a fee entry, and only if the review's `fees` equals `SODAX_FEE_READING`: "Fee", the amount in the input token, "Part of the {what you send}" (or "Part of what you send"), "To" and the receiver whole (an account on Sonic, never "Your account"); above 1% of the deposit, amber: "The fee is {n}% of what you send." (W5, W9, D1089). Without `fees`, a swap with a fee stays red.
- Not shown: W6, "If it can't finish, Sodax sends your money back." (S1).
- Red instead of a card: "This pays someone else, not you." when the hub wallet, the intent's creator or source is not the signer's (from the bytes), with the address when the receiver decodes; "Journear can't check who gets paid." for a payout to a chain with no reading; today's red box for a receiver that is not the user's (the vault sends no `ownAddresses`; D1081) and for anything else the reader refuses.
- A request delivering on Stellar itself matches no entry (D1080 point 2): today's window.

## 10. What is left for the Tech Lead (step 3), all empty

| Item | Recorded and confirmed by the Tech Lead | The agent re-check (a check, not a signer) |
|---|---|---|
| Step 1: the app run end to end, every request the window shows recorded (this draft has only the offline captures `packages/core/test/fixtures/sodax-sample-requests.json` and `sodax-sdk-requests.json`) | | |
| The two agreeing official sources, each link opened (section 4) | | |
| The pin: the argument shape against the source or ABI at `@sodax/sdk` and `@sodax/types` 2.2.0 and the captured payload (this draft read the contract source, not the SDK's ABI file) | | |
| The date of their own reads | | |
| The code identity, read again from a second provider (section 2), and a decision on the unrecorded parts (section 0) | | |
| This note rewritten from their reads at `docs/program-reviews/sodax/<date>-sodax-stellar-swap.md`, its sha-256 in the entry and in `PROGRAM_REVIEW_NOTES` | | |
| The fixture tests run (`packages/core/test/reviewed-programs.test.ts`, `sodax-deposit.test.ts`, `packages/web/test/auth/reviewed-programs.test.ts`) | | |
| The decision file naming the entry, its signer (the Tech Lead), the agent re-check and the date | | |
| The partner fee: `fees`, the fee lines read from the source, and the partial match of section 8 accepted or not | | |
| S1: Sodax's written answer, checked against question 5 | | |
| S2, if answered by then: agrees with section 8 (D1089 point 8) | | |
| Step 4: the per-entry security review on the pull request | | |

## 11. Reading it all again

- The recorded values: `corepack pnpm --filter @hana-id/scripts run check-reviewed-programs sandbox-dev` (read-only; not run by this draft, which read the same values directly).
- A slot or code by hand, on each provider: `cast storage <proxy> 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc --rpc-url <url>` (implementation), slot `0x9016d09d72d40fdae2fd8ceac6b6234c7706214fd39c1cd1e609a0528c199300` (owner), `cast keccak $(cast code <address> --rpc-url <url>)` (code hash); on the Safe `getOwners()`, `getThreshold()`, `getModulesPaginated(address,uint256)`, slot `0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8` (guard).
- The settings: `implementation()` on the wallet factory; `assetInfo(address)`, `assets(uint256,bytes)`, `relayMode(uint256)`, `spokeAssetManager(uint256)` on the hub asset manager; `tokenInfo(address)` on the vault; `solverWhitelistEnabled()` on the intents contract.
- Stellar: `getLedgerEntries` for the contract's instance (its Wasm hash and storage) and for the admin account, on both Soroban RPC providers.
- The source: the explorer's "Contract" tab for each implementation address (<https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code> and the others of section 8); compile its standard-JSON input with the compiler version named there and compare with `eth_getCode`.
