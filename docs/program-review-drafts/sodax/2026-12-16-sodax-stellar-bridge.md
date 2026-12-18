# DRAFT, UNSIGNED: review note for `sodax-stellar-bridge` ("Move USDC to Base")

**Not a review and not a source.** Drafted by an agent on 2026-12-16 (UTC; branch `docs/sodax-piece-c-review-drafts`) in the form
`docs/program-review.md` asks for. An agent is not a signer (`docs/program-review.md` "Who"): every line below is a lead for
Ting Tze Chuen, the Tech Lead and only signer, to check again from the chain and the sources, not evidence. When the
Tech Lead reviews, the note is written from their own reads at `docs/program-reviews/sodax/<their date>-sodax-stellar-bridge.md`; this file can then be
deleted. It lives under `docs/program-review-drafts/` on purpose: a file under `docs/program-reviews/` that is not in
`PROGRAM_REVIEW_NOTES` fails `packages/core/test/reviewed-programs.test.ts`.

| Field | Value |
|---|---|
| Entry | `sodax-stellar-bridge` in `packages/core/src/reviewed-programs.ts` (`REVIEWED_PROGRAMS`) |
| Network | Stellar, passphrase `Public Global Stellar Network ; September 2015` |
| Program | `CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3` ("Sodax Asset Manager" in `verified-contracts.ts`) |
| Function | `transfer(from: address, token: address, amount: u128, to: bytes, data: bytes)` |
| Reading | `bridge`, delivers on Base |
| Upgrade-watch records (`code`) | `['sodax-asset-manager-stellar', 'sodax-hub-asset-manager', 'sodax-hub-wallet-factory']` |
| Reviewer (gathers the evidence, writes the note) | |
| Second person (reads every source again) | |
| Date of the Tech Lead's reads | |
| Decision file (`pnpm decision:new`) | |
| Title and wording approved by the Tech Lead | |
| Reviewer sign-off | |
| Second person sign-off | |

**How each claim is marked.** **[checked on chain]**: read by this draft from public chain state with read-only calls (nothing
signed, nothing sent) to two RPC operators that agreed, at the block or ledger named in section 2. **[from source]**: read
from a source file, named with its lines: Sodax's contract source as its explorer serves it for the implementation
address (section 8 says how far that source is proven to be the code that runs), Sodax's published package or docs page, or
Journear's own code at `origin/next` `26f3feda`. **[NOT CHECKED]**: a gap this draft could not close; not a claim.

## 0. Read first: what the Tech Lead should know before signing

1. **The hub wallet's own code is not on the upgrade watch.** The user's hub wallet is a `MinimalWalletProxy` that asks the wallet factory for `implementation()` on every call and delegates to it (`MinimalWalletProxy.sol` 13 to 31) **[from source]**. That value is a storage variable the owner Safe replaces in one transaction with `updateWalletImplementation` (`WalletFactory.sol` 36 to 38) **[from source]**, without changing the factory's EIP-1967 implementation or code hash, the only things `sodax-hub-wallet-factory` records. Today it is `0xB4C26D67F2D35C96E87cc6f074bDC8b1905fB59e`, runtime code hash `0xd536175051ea717f333eeb215cd711c02c10fb615654eda98cbbd22267a11084` (7,502 bytes) **[checked on chain]**. This is the code that holds the deposit on Sonic and runs the hub calls; a new one could do anything with them. Not in `scripts/lib/reviewed-programs-record.ts`.
2. **The sodaUSDC vault and the two USDC hub assets are not in this entry's `code`, nor in the record.** The bridge's middle two calls run on the vault `0xAbbb91c0617090F0028BDC27597Cd0D038F3A833`: a UUPS proxy owned by the same Safe, implementation `0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8`, code hash `0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22` **[checked on chain]**. The hub assets are UUPS proxies owned by the hub asset manager (implementation `0xaecbee3f1e3dfdf819357a4537da8d00f4140f07`, code hash `0x4e1035f904911a8d2d7c7ac43de6903ca9577b85589a3c702faf1ed910dc62c0`) **[checked on chain]**, replaceable by the Safe through `AssetManager.upgradeToken` and `overrideToken` (`AssetManager.sol` 137 to 154) **[from source]**. An upgrade of any of them would not fail `check-reviewed-programs`.
3. **The vault can charge a fee, set by the owner in one transaction.** `updateToken` sets a deposit and a withdrawal fee of up to 100% per token (`VaultToken.sol` 133 to 147) **[from source]**. Both are 0 for both USDC hub assets today **[checked on chain]**. With the exact amounts the reader requires, a non-zero fee does not deliver less than the card says: the wallet would hold too few vault shares or too little of the destination hub asset, the next call would revert, and the whole deposit would stay in the hub wallet (finding 5) **[from source]**. One exception to keep in mind: a hub wallet that already holds sodaUSDC or the destination hub asset from earlier would pay the shortfall from that balance.
4. **The delivering program on Base is not in this entry's `code`.** What comes out is released on Base by the Base asset manager `0x348BE44F…7Bc3` (`sodax-asset-manager-base`), after a message from the hub (`AssetManager.sol` 259 to 288; `SpokeAssetManager.sol` 103 to 132) **[from source]**. A change there fails the whole check, but its `affected:` line would not name this entry.
5. **A deposit that fails on the hub is not sent back.** The hub mints the hub asset to the deposit's `to` first (`AssetManager.sol` 232 to 234), then runs the hub calls inside `try`/`catch`: on any failure it only emits `HookFailed` (241 to 256) **[from source]**. The hub calls are all-or-nothing (`Wallet.sol` 120, 140 to 155, 170 to 174) **[from source]**, so nothing is half done and no allowance is left, but the whole deposit then sits in the user's hub wallet on Sonic as a hub asset. Getting it out takes another Sodax transaction that this entry does not read (a withdrawal through the hub wallet). This entry waits on nothing, so question 5 is the Tech Lead's to accept as written. Causes that exist today: the vault's reserve of the destination hub asset is smaller than the bridge (about 6,202 USDC of the Base USDC hub asset today **[checked on chain]**), the vault's deposit cap, its rate limits, or a fee (finding above).
6. **Delivery on Base depends on parts this draft did not read.** The message layer (`connection`, `0x4555aC13D7338D9E671584C1D118c06B2a3C88eD` on Sonic and Base **[checked on chain]**, a 170-byte proxy on Sonic; `CDFQDDPU…OPEP` on Stellar **[checked on chain]**) verifies and carries every message, and whoever controls it can mint hub assets or drive any hub wallet. The Base asset manager checks a rate limit before releasing (`rateLimit.verifyWithdraw`, `SpokeAssetManager.sol` 123 **[from source]**; `0x674A76BE36eE36f201df3F918fe0d30AC969FFaB` **[checked on chain]**): a release that hits it reverts until someone retries. The hub can also switch a spoke to an off-chain "MPC relay" (`setRelayMode`, `AssetManager.sol` 88 to 90, 277 to 281) **[from source]**; both spokes are on the connection relay today (`relayMode(30)` and `relayMode(27)` are 0) **[checked on chain]**. None of these is recorded or watched.
7. **The Stellar asset manager's source was not read: this is the program the user's transaction calls.** No source for Wasm `4e75c12b…c025d9` was found (it carries no source-repository metadata; its meta says only "Spoke Asset Manager", Rust 1.98.0, Soroban SDK 21.7.7) **[checked on chain]**. This draft read its interface from the Wasm on chain (section 5), not what `transfer` does inside. Everything this note says about the Stellar side's behaviour (that it takes exactly `amount` of `token` from `from`, requires `from`'s authorization, and forwards `from`, `to`, `amount` and `data` unchanged) is an assumption from the EVM contract's source and from Journear's reader requiring the matching authorization entry. The Tech Lead needs the source and a build that reproduces the Wasm hash, or a decision to rely on the interface and the authorization entry alone.
8. **Smaller things.** (a) The entry's `sources` are folder links (`https://unpkg.com/@sodax/types@2.2.0/dist`); the addresses are in `dist/chains/chains.js` (programs) and `dist/chains/tokens.js` (hub assets, vault), and the procedure asks for the lockfile integrity, which the entry does not carry (it is `sha512-+z3SN8NfE66VR4ESDlvcqc6deNTjvo+KVkxT9+q3p4/0S2awOfiiq5CmDNIKC90d6j4knJSd5v9NHdbE/2K0pg==` in `pnpm-lock.yaml`) **[from source]**. (b) The record's comment "Base: 2 s a block" no longer holds: Base made about 5 blocks a second between the record's read (block 70,631,196) and this one (71,235,876) **[checked on chain]**, so `maxHeightGap: 60` is about 12 seconds, not two minutes; stricter, not weaker. (c) Step 1 of the procedure (a person running the partner's app and recording what the window shows) is not done by this draft; the payloads it points to are the repository's offline captures.

## 1. What the call does

The user sends one Stellar transaction with a single operation that invokes Sodax's asset manager contract:
`transfer(from, token, amount, to, data)`, with an authorization entry for that call and, under it, the token's own
`transfer(from, asset manager, amount)`. By its interface **[checked on chain]** and by the EVM contract of the same role **[from source]**, it
takes `amount` of `token` from `from` and sends one message to the hub asset manager on Sonic carrying the token, the
sender, `to`, `amount` and `data`. What the Wasm does inside was not read (finding above) **[NOT CHECKED]**.

On Sonic the hub asset manager mints the same `amount` of the token's hub asset to `to` (`AssetManager.sol` 230 to
234), then has the sender's hub wallet run `data` (240, 241) **[from source]**. Journear reads `data` as exactly one of two
shapes; this entry is the bridge:

1. `approve(vault, amount)` on the source USDC hub asset,
2. `deposit(srcHub, amount)` on the sodaUSDC vault: takes the hub asset, mints `amount × 10^(18 − decimals)` vault
   shares, less a deposit fee if one is set (`VaultToken.sol` 173 to 189, 251 to 260) **[from source]**,
3. `withdraw(dstHub, w)` on the vault: burns `w` shares and pays `w ÷ 10^(18 − decimals)` of the destination hub asset,
   less a withdrawal fee if one is set (219 to 243, 268 to 277) **[from source]**,
4. `transfer(dstHub, recipient, delivered, 0x)` on the hub asset manager: burns `delivered` of the destination hub asset
   from the wallet and tells Base's asset manager to release `delivered` of real USDC to `recipient`
   (`AssetManager.sol` 259 to 288) **[from source]**.

The vault holds USDC hub assets of several chains and swaps one for another at 1:1 in 18-decimal shares; its decimals
for the two hub assets are 6 (Base) and 7 (Stellar), its fees 0 and 0 **[checked on chain]**.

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
| `sodax-intents` (Sonic) | no | `0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef` | `0x139b461b…f1d5b2` | `0x6695855f185e917b593d29b49fffeca02df6b512` | `0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd` (12,467) |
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
| 9 | Exactly four calls, each on exactly its target with no value (`checkBridgeCalls` 408 to 435, `bridgeCall` 392 to 397): `approve(vault, amount)` on the source hub asset; `deposit(srcHub, amount)` on the vault; `withdraw(dstHub, amount × 10^(18 − srcDecimals))` on the vault; `transfer(dstHub, recipient, delivered, 0x)` on the hub asset manager with `delivered × 10^(18 − dstDecimals)` equal to the withdrawal | Section 1's lines. The vault's own decimals for the two hub assets are 6 and 7 (`tokenInfo`), the numbers `SODAX.bridge.usdc` uses | **[from source]**; the decimals **[checked on chain]** |
| 10 | The source hub asset is the deposited token's and the destination is the other USDC of the pinned pair (410 to 412, 428) | The pair on chain: `0x72E852545B024ddCbc5b70C1bCBDAA025164259C` is Base USDC `0x833589fc…2913` (chain 30); `0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2` is Stellar USDC's asset contract `CCW67TSZ…MI75` (chain 27). Both are supported by the vault | **[checked on chain]** |
| 11 | "Exactly the deposit arrives": the card shows `delivered` (`bridgeCard`, `reviewed-programs.ts` 444 to 461) | `delivered` is the literal amount of call 4, which burns exactly that from the wallet and has the same amount released on Base (`AssetManager.sol` 266 to 286). If the vault paid out less (a fee), call 4 would revert and nothing would be delivered. Fees are 0 today | **[from source]**; the fees **[checked on chain]** |
| 12 | The recipient is the user's own address on Base, in canonical form (434, `ownRecipient` 484 to 495), from the vault's `ownAddresses` | Base: the asset manager releases to `_transfer.to.toAddress()`, which requires 20 bytes (`SpokeAssetManager.sol` 118 to 131; `AddressLib.sol` 6) | **[from source]** |
| 13 | The last call carries no data (432) | Data on the hub's `transfer` rides to the destination spoke (`AssetManager.sol` 268 to 274); empty means a plain release | **[from source]** |
| 14 | The entry counts only when signed by two different people, waiting on nothing, with its note's hash in the table (`isSignedReview`, `isLiveReviewedCall`, `reviewed-programs.ts` 223 to 250) | Journear's own gate; today `review: null` | **[from source]** |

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
The vault's settings for the two USDC hub assets **[checked on chain]**: Base USDC decimals 6, deposit fee 0, withdrawal fee 0, cap
100,000 USDC, reserve 6,202.385389; Stellar USDC decimals 7, fees 0 and 0, cap 150,000 USDC, reserve 7,450.161581.
`feeRecipient` `0x93D5CE288b3BF6b33F913b98FD1fA844Acc462d4`, `rateLimits` `0xA1986e8B7FE5657822e593297cfA1A85354911CC`.

## 7. The seven questions (`docs/program-review.md` step 2)

1. **What can leave the user's account, at most, and is every amount in the bytes?** `amount` of the deposited token (USDC), plus the network fee. It is the call's third argument, and the authorization entry allows the token contract to move exactly that amount and nothing else (rule 2); the Wasm's body was not read **[NOT CHECKED]**. The four hub calls spend exactly that amount.
2. **Where does it go first, and can the request point that elsewhere?** To Sodax's asset manager on Stellar, then as a hub asset to the deposit's `to` on Sonic. The request could name any `to`; the check that ties it to the user is the offline derivation of the signer's own hub wallet from the factory address, the relay chain id and the signing address (rules 5 and 6; no network read) **[from source]**, and the derivation matches the live factory **[checked on chain]**. The hub calls run in the wallet of the sender, which is the same wallet.
3. **What comes back, to whom, by when? Who decides the receiver?** Exactly the same number of USDC (converted between 6 and 7 decimals with no remainder, or the request is not read) on Base, to the `recipient` of the fourth hub call, which the request decides and the reader binds to the user's own address from the vault (shown whole, "To: Your account"). When: after the message from Stellar is relayed to Sonic and the message from Sonic to Base; no time is promised by any contract **[from source]**.
4. **What can the free-form parts do?** The deposit's `data`: read exactly as the four calls, every target, spender and amount exact, or refused. The last call's own `data` must be empty. `recipient`: compared whole, in canonical form.
5. **What happens when it fails halfway or times out?** From the source **[from source]**: if any of the four hub calls fails (a vault fee, its cap, its rate limits, a reserve of the destination hub asset smaller than the bridge), all four revert together and the whole deposit stays in the user's hub wallet on Sonic as the source USDC hub asset; nothing is sent back by itself, and the user needs another Sodax transaction, one this entry does not read, to move it (section 0). If the hub calls succeed but the release on Base fails or waits (its rate limit, `SpokeAssetManager.sol` 123), the hub asset is already burned and the release depends on the message being delivered again (the message layer was not read). There is no deadline and no refund path in the contracts for either case. **The entry waits on nothing, so the Tech Lead decides whether this is acceptable as it stands and whether the card needs a line for it** (none is shown today).
6. **What standing permission does it leave?** None when it succeeds: the hub approval to the vault is exactly `amount`, which `deposit` pulls in the same batch **[from source]**. None when the hub calls fail: the approval reverts with them (`Wallet.sol` 120, 172, 173) **[from source]**. On Stellar the authorization entry is for this one call.
7. **If the operator upgraded the program tomorrow, what could change, and how would Journear notice?** Anything: 3 of the Safe's 4 signers (2 of 3 on the Stellar admin) can replace any of these programs in one transaction with no notice (section 3). `scripts/check-reviewed-programs.ts`, run by a person before a deploy, fails on a changed implementation, code hash, owner, Safe signer set, threshold, module, guard, fallback handler, Wasm hash or admin of the recorded programs. It would **not** notice: the hub wallet's code, the vault, the hub asset tokens, the message layer, the rate-limit contracts, the relay mode, the solver allow-list, a vault fee, or the owner using a power it already has (section 0). Between runs a deployed window keeps reading as before.

## 8. The source, compiled

The procedure asks that the source read is the code that runs: "the code hash from two providers, the explorer's
exact match or their own compile". This draft compiled it. The compilers are the official builds from
`binaries.soliditylang.org/macosx-amd64`, each checked against the sha-256 that site's `list.json` publishes:
`solc-macosx-amd64-v0.8.33+commit.64118f21` (`8324280591ce398d7e2722846bc10ecf1779b13a328ef97b687c92cd9c70801a`) and
`solc-macosx-amd64-v0.8.28+commit.7893614a` (`81515b0e53deaa266d549545ccaac0a5a96e6d4e8201c77f673b2c710976d9ea`). The input
is the standard-JSON the explorer serves for each implementation (Sonicscan and Basescan, through Etherscan's read-only
source service), compiled unchanged with `solc --standard-json`; the runtime code is compared with `eth_getCode` from
both providers, after filling the immutable slots (each contract's own address, for UUPS; for the wallet code its factory, connection and asset manager) from the chain.

**Every source this note reads:**

| Implementation | Contract | Compiler, EVM, optimizer | Remappings | Result against the chain (both providers) |
|---|---|---|---|---|
| Base asset manager `0x79f9b344…f262` | `SpokeAssetManager` | 0.8.28+commit.7893614a, cancun, 200 runs, no via-IR | 18 | **exact**, all 10,110 bytes, metadata hash included |
| Hub asset manager `0xe2cac39d…427b` | `AssetManager` | 0.8.28, prague, 200 runs, no via-IR | 31 | all code identical; 64 of 16,871 bytes differ: two metadata hashes (its own, and that of the proxy creation code it embeds for `deployAsset`) |
| Wallet factory `0x0b45be99…cf9a` | `WalletFactory` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 5,060 bytes |
| Hub wallet code `0xB4C26D67…B59e` | `Wallet` | 0.8.28, prague, 200 runs, no via-IR; constructor: factory, connection, asset manager | 31 | all code identical; 32 of 7,502 bytes differ: the metadata hash |
| sodaUSDC vault `0xba5208c1…bee8` | `VaultToken` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 11,849 bytes |
| Hub asset token `0xaecbee3f…0f07` | `AssetToken` | 0.8.28, cancun, 200 runs, no via-IR | 18 | **exact**, all 5,120 bytes |
| Stellar asset manager, Wasm `4e75c12b…25d9` | | | | no source found; not compiled **[NOT CHECKED]** |

All use `bytecodeHash: ipfs`, `appendCBOR: true` and no libraries. The Base asset manager is also an "exact_match" on
Sourcify (verified 2025-08-06). The message layer and the rate-limit contracts were not read or compiled **[NOT CHECKED]**.

## 9. What the card shows

Only with the switch `approvalWindow.reviewedPrograms` on, the entry signed, the vault's `ownAddresses` beside the
request, and every rule of section 5 holding **[from source]** (`reviewed-programs.ts` `sodaxReviewedReading`; the words in
`packages/web/src/auth/render-approval.ts` and `packages/core/src/decode/summary.ts`; `docs/simpler-approvals-spec.md`
"Piece 6 as built"; D1078 W1 to W9, D1080, D1089). This draft read the strings in the code; it did not run the window.

- Title: "Move USDC to Base" (D1080 point 1, by symmetry with W2; to confirm with the Tech Lead).
- "You send": −{amount} {USDC}, the whole deposit; "Program: Sodax Asset Manager" and the program's whole address (W3).
- "You get": "+ {the same amount} USDC" (exact, not "at least"), "On Base", "To: Your account" and the user's whole address on Base.
- Folded details: "Your Sodax hub wallet" (whole).
- Nothing about what happens if it cannot finish (question 5).
- Red instead of a card: "This pays someone else, not you." when the hub wallet is not the signer's (from the bytes), with the address when the receiver decodes; "Journear can't check who gets paid." for a payout to a chain with no reading; today's red box for a receiver that is not the user's (the vault sends no `ownAddresses`; D1081) and for anything else the reader refuses.
- A request delivering on Stellar itself matches no entry (D1080 point 2): today's window.

## 10. What is left for the Tech Lead (step 3), all empty

| Item | Recorded and confirmed by the Tech Lead | The agent re-check (a check, not a signer) |
|---|---|---|
| Step 1: the app run end to end, every request the window shows recorded (this draft has only the offline captures `packages/core/test/fixtures/sodax-sample-requests.json` and `sodax-sdk-requests.json`) | | |
| The two agreeing official sources, each link opened (section 4) | | |
| The pin: the argument shape against the source or ABI at `@sodax/sdk` and `@sodax/types` 2.2.0 and the captured payload (this draft read the contract source, not the SDK's ABI file) | | |
| The date of their own reads | | |
| The code identity, read again from a second provider (section 2), and a decision on the unrecorded parts (section 0) | | |
| This note rewritten from their reads at `docs/program-reviews/sodax/<date>-sodax-stellar-bridge.md`, its sha-256 in the entry and in `PROGRAM_REVIEW_NOTES` | | |
| The fixture tests run (`packages/core/test/reviewed-programs.test.ts`, `sodax-deposit.test.ts`, `packages/web/test/auth/reviewed-programs.test.ts`) | | |
| The decision file naming the entry, its signer (the Tech Lead), the agent re-check and the date | | |
| Question 5 accepted as written, or a line added to the card, or the entry held | | |
| Step 4: the per-entry security review on the pull request | | |

## 11. Reading it all again

- The recorded values: `corepack pnpm --filter @hana-id/scripts run check-reviewed-programs sandbox-dev` (read-only; not run by this draft, which read the same values directly).
- A slot or code by hand, on each provider: `cast storage <proxy> 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc --rpc-url <url>` (implementation), slot `0x9016d09d72d40fdae2fd8ceac6b6234c7706214fd39c1cd1e609a0528c199300` (owner), `cast keccak $(cast code <address> --rpc-url <url>)` (code hash); on the Safe `getOwners()`, `getThreshold()`, `getModulesPaginated(address,uint256)`, slot `0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8` (guard).
- The settings: `implementation()` on the wallet factory; `assetInfo(address)`, `assets(uint256,bytes)`, `relayMode(uint256)`, `spokeAssetManager(uint256)` on the hub asset manager; `tokenInfo(address)` on the vault; `solverWhitelistEnabled()` on the intents contract.
- Stellar: `getLedgerEntries` for the contract's instance (its Wasm hash and storage) and for the admin account, on both Soroban RPC providers.
- The source: the explorer's "Contract" tab for each implementation address (<https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code> and the others of section 8); compile its standard-JSON input with the compiler version named there and compare with `eth_getCode`.
