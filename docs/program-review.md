# Program review: how a partner's program call is reviewed, pinned and removed

The written procedure the Tech Lead follows before Journear reads one of a partner's program calls plainly, without the
red "Journear can't check what this does" box. Written for the Sodax approvals plan (piece C, decided in D1078); it
applies to every partner the same way.

**Status (2026-12-16).** The procedure is decided. The reviewed-call list (`packages/core/src/reviewed-programs.ts`,
piece C: four Sodax entries), the window's reading, the upgrade check (`scripts/check-reviewed-programs.ts`, piece E)
and the partner fee row (piece D, D1089) are built, behind the switch `approvalWindow.reviewedPrograms`, off in every
env. **No entry is signed and there are no review notes yet** (`docs/program-reviews/` doesn't exist). The questions to
Sodax, S1 to S4 (D1078), are open, and **no swap entry is signed until S1 is answered in writing**. The partner fee was
read from the intents contract's own verified source instead of waiting for S2 (D1089); an agent's draft of that
reading, for the Tech Lead to re-read, is `docs/program-review-drafts/sodax-intents-fee.md` (a draft, not a note).
An agent's drafts of the four entries' notes, unsigned, with every claim marked "checked on chain" or "from source" and
the findings the Tech Lead should read first (2026-12-16: the hub wallet's code, the sodaUSDC vault and the hub asset
tokens are not on the upgrade watch; a deposit that fails on the hub is not sent back; the Stellar asset manager's
source was not read; the intents source compiles to the running code except for its metadata hash), are in
`docs/program-review-drafts/sodax/` (drafts, not notes).

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

## What can be listed

Three kinds of entry, each exact to one network (an EVM chain id or a Stellar network passphrase):

| Kind | List | What it does |
|---|---|---|
| A program | `packages/core/src/verified-contracts.ts` (D44, as today) | Gives the address Journear's name for it; lets a *standard* function on it (`approve`, `transfer`) read without the red line (D978) |
| A token | `packages/core/src/known-tokens.ts` (D860, as today) | Symbol and decimals from the issuer's own page |
| A reviewed call | `packages/core/src/reviewed-programs.ts` (piece C, not built) | One function of a listed program on one network, with the exact argument shape Journear reads, Journear's own plain sentence, and the checks that bound it. **Only this kind removes the red box** from a program's own function; a program entry never does (D1007) |

A token a partner's call uses is listed together with its Sodax hub asset (the hub-asset table, piece C), never alone.

## Adding a Sodax network

The reader, the card, the hub-asset table and the upgrade check read whichever networks the data lists; a network is
added with data and tests, no code. Each line below is reviewed like the rest of this page, signed by the Tech Lead
alone ("Who"; an agent re-check is a check, not a signer), and its values are read from the chain (two providers),
not only from Sodax's SDK config. Arbitrum (chain 42161, relay id 23, read 2026-12-16 UTC) was added this way, after
Base and Stellar, then Optimism (10, 24), Polygon (137, 5), BNB Chain (56, 4, its coin only: no bridge entry, no vault
member), Avalanche (43114, 6) and Ethereum (1, 2) in piece F4 (read 2026-12-16 about 20:40 UTC); their entries are
unsigned:

A Sui network (piece M5b, stage A2 of D1137) is a row of its own kind: Sui's chain identifier, relay id, the one reviewed asset
manager package with its module and function, and the `Config` and connection `State` by id and initial shared
version (read from two providers; Sodax's SDK config names the objects with version 1's package id, which no deposit
calls, so the package is read from the Config's `latest_package_id`). Sui's row, its USDC vault member and its hub
assets went in with the reader in piece M5b, its upgrade records in piece M5c, and its two entries (`sodax-sui-swap`,
`sodax-sui-bridge`, unsigned) in piece M5d. A Sui entry's chain is `{ kind: 'sui', chainIdentifier }`, its program the
package id (on the verified list as "Sodax Asset Manager" on Sui mainnet, compared exactly), its function
`asset_manager::transfer<T>(&mut Config, &mut connectionv3::State, Coin<T>, vector<u8>, vector<u8>)`, and its own
records every Sui record of the upgrade watch (the package, the caps, the Config and its executor, the State, the rate
limits and the multisig). Since then Sui is a destination of every entry, so every entry's `code` names Sui's records
and its two hub assets, and the reviewed listing has Sui as a source and a destination, and Solana too (its entries
since piece M6d, below: unsigned, so nothing signed on Solana matches one yet). Since M5e the reviewed reading rechecks an explicitly decoded Sui
swap or bridge from its transaction. A card needs the signing address, a checked receiver and live entries at
both ends. The staff demo and signer independently require the live source entry for the exact route (D1169).
Both Sui entries wait on M5f (the vault and window part) in the build. M5f is built: the Tech Lead removes that wait in the same release that signs an entry; the swap
waits on S1 too. Both reviews are null. The drafts of the two notes are in `docs/program-review-drafts/sodax/`.

A Solana network (piece M6b, stage A3 of D1137) is a row of its own kind (`SodaxSolanaNetwork`): Solana mainnet's
genesis hash, relay id 1, the asset manager and the connection programs with their program-data accounts, and every
account a deposit's `transfer` names in its eleven seats: the asset manager's config (seed `config-seed`), the SOL vault
(`vault_native`), the authority (`dapp_authority`), each listed mint's token vault (`vault_seed` and the mint), the
connection's config (`config`), and the hub chain and hub asset manager the asset manager hands deposits to. Each was
read from two providers and is derived again offline by `packages/core/test/sodax-solana-deposit.test.ts`; a token is
listed on Solana only with its pinned vault (a test holds the reviewed listing and the demo's to that). Solana's row,
its USDC vault member and its hub assets (SOL and Circle's USDC) went in with the reader in piece M6b; its upgrade
records came in piece M6c (the network keyed `solana`: its genesis hash, two providers of different operators,
PublicNode and the Solana Foundation, which must both answer and agree, and a 300-slot gap limit; the three programs,
the configs, the rate-limit state and each token's limit, the two vaults, the USDC account-creation fee, the Squads multisig, and on Sonic the hub's words for relay id 1 and
Solana's two hub assets; the record check holds the row and gate 1's pins, `SODAX_SOLANA_UPGRADE_PINS`, to the record
and fails when they differ) and its two entries (`sodax-solana-swap`, `sodax-solana-bridge`, unsigned) in piece M6d.
A Solana entry's chain is `{ kind: 'solana', genesisHash }`, its program the asset manager's program id (on the
verified list as "Sodax Asset Manager" on Solana mainnet, compared exactly), its function `transfer(amount: u64, to:
bytes, data: bytes)` with its eleven seats named, and its own records every Solana record of the upgrade watch. The swap
waits on S1; until piece M6h both also waited on `M6h`. Since M6h a deposit signed on Solana is read only in the staff
demo, with its details, the vault's upgrade check before the popup and before the key, and the window's held test run
(Approve on only when the run is exactly the deposit); the demo and the signer each require both ends' entries live, so
signing a Solana entry is what would let the demo sign one. Since then Solana is a destination of every entry, so every entry's `code` names Solana's records (a
swap's, Solana's two hub assets; every bridge's, Solana's USDC vault member's): an entry signed before M6d merged drops
back to unsigned (none was signed). Whether Solana takes payouts at all is one switch, `REVIEWED_SODAX_SOLANA_PAYOUTS`
in `packages/core/src/sodax-hub-assets.ts` (on; off, no entry but Solana's own delivers there or names its records,
though every bridge still names `sodax-hub-asset-solana-usdc`, the vault member, and no card pays out on Solana): flipping it changes every other entry's `code` the same way. The drafts of the two
notes are in `docs/program-review-drafts/sodax/`. Recording real deposits: `node
packages/core/test/fixtures/capture-sodax-solana-deposits.mjs <signature>=<label> … >
packages/core/test/fixtures/sodax-solana-deposits.json` (read-only; the built-in set plus the signatures given).

- **The network row** (`packages/core/src/sodax-networks.ts` `SODAX_NETWORKS`): id, name (what the card says: "On
  {name}", "Move USDC to {name}"), chain id, relay id and asset manager. The relay id is what the user's hub wallet
  derives from: the hub asset manager on Sonic must answer `spokeAssetManager(relayChainId)` with the row's asset
  manager, and the hub wallet factory's `getDeployedAddress(relayChainId, user)` must equal `sodaxHubWallet` for a few
  test users. `packages/sodax/test/sodax-hub-assets.test.ts` maps the id to its `@sodax/types` key and checks the
  chain id, asset manager and relay id.
- **Its USDC in the sodaUSDC vault** (`SODAX_USDC_VAULT_MEMBERS`), only if the bridge covers it: the hub asset and the
  spoke decimals, the vault's `tokenInfo` showing it supported with no deposit or withdrawal fee. A USDC that isn't
  Circle's (BNB Chain's Binance-Peg) gets no member and its network no bridge entry.
- **Its tokens** (`packages/core/src/sodax-hub-assets.ts` `SODAX_HUB_ASSETS`): the coin and each token, on the token
  list too (a token not yet there joins it only from its issuer's own page: Avalanche's USDC from Circle's). Once a
  network has tokens here, the reviewed reading treats it as a destination: a payout to it is read
  (no longer "Journear can't check who gets paid."), and still shows today's window until its entries are live.
- **The upgrade record** (`scripts/lib/reviewed-programs-record.ts`): the network (keyed by its id, two providers of
  different operators), with the block read in `read.at`, and:
  - on the network: its asset manager's proxy record, its owner Safe recorded on that same network (`safe(id, {
    nonce })`, its transaction counter as read, D1140, with `singleton` too when its Safe runs another singleton: Ethereum's;
    the same Safe address recorded on another network doesn't count), and, for an EVM network, the message layer and its validator words (`chainId` the relay id, the list and
    the threshold; where a network's message layer isn't at the hub's address, the network record names it,
    `messageLayer`: BNB Chain's `0xa143…8484`);
  - on Sonic: the hub asset manager's `relayMode[relay id]` and `spokeAssetManager[relay id]` words, an
    `assets[relay id][spoke token]` word and a hub-asset token record for each of its tokens, and the message layer's
    `perChainValidatorConfig[relay id]` list and threshold.
  The check fails until the key, name, chain id and asset manager agree with the network row, and while any of these
  is missing. An EVM network's asset manager and message layer each run an implementation at their own address:
  compare its code with Base's reviewed one (Arbitrum's, Optimism's, Polygon's and Avalanche's, and every message
  layer's, are Base's byte for byte but for the places the code holds its own address; BNB Chain's asset manager is
  Base's implementation itself; Sourcify has no entry for most of these addresses), or review it whole: Ethereum's
  asset manager is another build (its deposit function the same source as Base's, its delivery calling the
  recipient's `hook(token, amount, data)` only when the delivery carries data and the recipient has code). A carded
  request never carries delivery data (the reader refuses any swap intent data but one fee entry, and bridge transfer
  data), and Journear never delegates a user's account under EIP-7702 on Ethereum (`docs/security.md` open issue
  (u)), so the hook can't run on a carded payout; an account delegated elsewhere is the open case. Ethereum's entries
  wait on S5 (`waitsOn`) until Sodax answers it; the build is reviewed whole before they are signed.
- **The asset manager's own settings** (since PR 509's security review): a storage record on its asset manager with
  `connection` (slot 0, the network's message layer: `messageLayer` where the network record names one), `rateLimit`
  (slot 1, a rate-limit contract recorded on the network as its own proxy record, owner the Safe), `hubAssetManager`
  and `hubChainId` (slots 2 and 3). The Safe changes the first two with no upgrade (`setConnection`,
  `setRateLimit`); the check fails while either record is missing or points elsewhere.
- **Its entries** (`packages/core/src/reviewed-programs.ts`): `sodax-{id}-swap` and, with a vault member,
  `sodax-{id}-bridge`, unsigned (`review: null`). Their `code` lists are built from the tables, per destination: the
  source network's own records, the hub's, and each destination's (for a swap, every network with tokens; for a
  bridge, every vault member), so adding a network adds its records to every entry, and every signed entry's records
  change: it needs signing again. An entry covers what its network sends; a card shows only when the
  destination network's own entry of the same reading is live too (`destinationCovered`), so both ends are reviewed.
  The Tech Lead signing a new network's entries turns on every route between it and the networks already live.
- **The mainnet demo** reads with its own listing (`MAINNET_DEMO`): a network is in the demo only when that listing
  names it, a separate decision. Arbitrum is in it (piece F3): the staff demo signs there as on Base, without waiting
  on this page's review, which gates only a partner app's card (D1143). The vault's `ownAddresses` read uses the whole
  reviewed listing (`REVIEWED_SODAX_LISTING`).

## Who

One signer (D1136, amending D1078 decision 4):

- **Ting Tze Chuen** (the Tech Lead) is the only signer. No one else signs a review, and no one else is needed.
- The Tech Lead reads every source from its link (not from a draft or the note), confirms each item below, writes or
  approves the note, and signs the entry (its `review.signer`).
- **The agent re-check, a check and not a person.** Before the Tech Lead signs, an independent agent (not the one
  that drafted the evidence) reads every source again from its link and reports what differs. It is an extra check,
  never a signer: it signs nothing, approves nothing, and an entry with only an agent's re-check stays unsigned. Its
  report is summed up in the note and may be named in the record's optional `agentRecheck`.
- An agent may draft evidence or a note. It is not a signer, and its draft is not a source.
- The Tech Lead approves the user-facing name and sentence of every reviewed call.
- What a partner says (Sodax included, in writing or not) is a lead to check, never a source.

## When

- At a pilot partner's onboarding, before their users see the red-first buttons (simpler approvals piece 3).
- **Again at each Sodax SDK version bump**: when the `@sodax/sdk` or `@sodax/types` version the repository or the
  sample partner pins changes (2.4.0 today). Every Sodax entry is re-reviewed before the bump merges; the bump's
  branch carries the new notes. The move from 2.2.0 to 2.4.0 (D1134) came with no entry signed, so no note to redo:
  the entries' sources, the upgrade watch's record and the drafts still cite 2.2.0 (2.4.0 keeps every address), and
  the first reviews read 2.4.0.
- Again when the partner ships a new flow, and on any trigger under "Removal".
- A review has no dated expiry (D1078, decision 6): it lasts until the next version bump or until the upgrade check
  finds a difference.

## Step 1: record what the app really sends

Run the partner's app (or their sample) end to end on the networks they use and record every request the window
shows: network, program, function, a captured payload. The entries come from this record, not from the partner's
deployment table. A function the app does not send is not listed.

## Step 2: the evidence, per entry

| Entry | Evidence, all required | Sources that count | Never a source |
|---|---|---|---|
| Program | The address and its role on that exact network from **two independent official sources that agree**; who can upgrade it or change its code (an admin, a multisig and its threshold, a timelock or none), read from the chain; its code identity (EVM: the implementation behind the proxy and its runtime code hash; Stellar: the Wasm hash), with the block or ledger it was read at | The protocol's published package at an exact version (with the lockfile integrity), its own docs page, its own verified source repository; the chain itself for code identity and admin. One docs site is one source, however many pages | An explorer's label, an aggregator, a blog, a chat message, the partner's own app registration, a test run that looked harmless |
| Token | The id on that exact network on **the issuer's own page**; the issuer's decimals (or the standard's, saying which) | The issuer's docs | The token's own `symbol()` or `decimals()`, any third party's list |
| Reviewed call | The function's source or published ABI at the pinned version; a payload from step 1 decoded by Journear's own decoder; a written answer to each question below | As for the program | The function's name |

The questions a reviewed call's note answers, in plain words:

1. What can leave the user's account in this call, at most, and is every amount of it in the bytes Journear reads?
2. Where does it go first, and can the request point that somewhere that is not the user's? (If yes: which exact
   check ties it to the user, computed without a network read.)
3. What comes back, to whom, and by when? Who decides the receiver (including where an unfilled swap refunds to), and
   is it shown whole?
4. What can the call's free-form parts (bytes, nested calls, hooks, fee data) do? Each is either read exactly or the
   entry is refused.
5. What happens when it fails halfway or times out: where is the money, and what does the user do to get it back?
6. What standing permission does it leave behind (allowances, operators, keys)? None, or it is shown.
7. If the operator upgraded the program tomorrow, what could change, and how would Journear notice?

A call is listed only when 1 to 4 have exact answers the window checks on the request's own bytes, and 6 is "none" or
shown. Otherwise it stays red. 5 and 7 are written down; they decide the entry's one plain line and its re-review
trigger. For Sodax swaps, 5 is S1: until Sodax answers it in writing and the Tech Lead has checked the answer, swap
entries do not merge.

## Step 3: what the Tech Lead records and confirms

Each item is recorded and confirmed by the Tech Lead, in the same code release (the agent re-check reads the same
items again, as a check):

| Item | Where it is pinned | The Tech Lead confirms |
|---|---|---|
| **The two agreeing official sources** for the program's address and role on that network | The entry's `sources` (https links; a package at its exact version with the lockfile integrity) | Opened each link, found the same address and role, on the same network, in both |
| **The pin, with its sources**: the reviewed call's exact argument shape and checks, tied to the program entry | The entry in `reviewed-programs.ts`, and a test against the partner's installed package at the pinned version (as `packages/sodax/test/verified-contracts.test.ts` does), so a bump that moves an address fails the build | The shape matches the ABI or source at that version and the captured payload |
| **The date** the sources and the chain were read | The entry's date, and the note's file name | The date is the day of the reads, not of the merge |
| **The code identity**: implementation and runtime code hash (EVM) or Wasm hash (Stellar), the admin or owner and its threshold, the block or ledger | The program's `code` record, the one `scripts/check-reviewed-programs.ts` compares | Read the same values again from a second provider |
| **The review note, hashed** | `docs/program-reviews/<partner>/<date>-<entry>.md`, its sha256 in the entry, so the note cannot change without a test failing (the way `reviewed-near-calls.ts` pins its source files) | Read the note; every answer to the seven questions holds against the sources |
| **The fixture tests** | The captured payload reads plainly; the same payload on every other network is not trusted (another mainnet listing the same address, a test network, a network listing the address under another role); each argument that matters, changed, reads red again | Ran them |
| **The decision** | A decision file (`pnpm decision:new`) naming the entries, the signer (the Tech Lead), the agent re-check if one was run, and the date | Agrees with the file |
| **The partner fee, for a swap entry** (piece D, D1089) | The review's `fees`: the intents implementation and runtime code hash the fee lines were read from, exactly `SODAX_FEE_READING` (`reviewed-programs.ts`, held equal to the upgrade watch's record by a test). Without it, a swap with a fee stays red | Read the fee lines (create, fill, cancel, the `data` envelopes) in the source of exactly that code, and that the source is what runs (the code hash from two providers, the explorer's exact match or their own compile) |

## Step 4: the security review, per entry

On the pull request, before merge: one security review per reviewed call (a program or token entry gets a shorter
one: sources and network only). It tries to break the entry: a payload that passes the reader and moves value
somewhere the window does not show; a look-alike on another network; an encoding Journear's decoder accepts and the
chain reads differently. Findings are fixed, or the entry is dropped. The wording and screenshots go to the Tech Lead
before merge.

## The upgrade check

An upgrade in place behind the same address is the one change a pinned list cannot see. `scripts/check-reviewed-programs.ts <env>`
(piece E), with a group of the same name in deploy-check, reads each recorded program's implementation,
code hash and owner from two providers that must agree, or the Stellar contract's Wasm hash, and compares them with
the `code` record. A difference fails the check and names what the program carries (`affected:` the entries whose
`code` names it, and the partner fee row for the intents contract): re-review it or remove it. A trusted partner's
program is the exception (D1215: every Sodax record): a difference there is a "Note (trusted partner)" naming the
same entries, never a failure, and needs no re-review of Sodax's code (`docs/operations.md` "Sodax upgrade watch").

An entry's `code` names **every contract the entry relies on**, not only the program the user's transaction goes to:
the asset manager that delivers on the other chain, the hub programs, the hub wallet's own code, each hub asset token
it can spend or pay out, the sodaUSDC vault for a bridge, and the owner Safes (a core test holds each entry's list).
The record watches each of them:

- an upgradeable proxy: its EIP-1967 implementation and both code hashes, its admin and beacon slots, its owner (the
  Safe, or for a hub asset token the hub asset manager, which the Safe upgrades it through; for the hub manager on
  Sonic, which the Solana and Sui rate limits take their admin messages from, one plain key, `hubAdmin`, a known risk
  and the record check's one exception), and where recorded its pending owner (the hub manager's: none; its slot 0, the message layer it sends
  through, is pinned as a raw storage word, its code being unverified);
- a program's settings that change what it does with no upgrade: each recorded storage word (`evm-storage`), its
  slot derived from the storage layout and confirmed against the getter;
- the hub wallet's code, which has no upgrade path of its own: the address the wallet factory's slot 0 names (every
  user's hub wallet delegates to it on each call; the Safe can re-point it in one transaction), its code hash, and that
  the code holds no DELEGATECALL, CALLCODE or SELFDESTRUCT. That last read is how "no upgrade path" was proven
  (2026-12-16, both providers) and the check repeats it each run; the record says so in the entry's `immutable`.
- the owner Safe's transaction counter (`nonce`) and the Stellar asset manager instance's last-change ledger: watched,
  not compared (D1140). Either moves when Sodax acts, even when the change is undone within one transaction; a move
  prints a notice, never a failure, and a person reads the new transactions before accepting the value with a
  one-line edit (docs/operations.md "Sodax upgrade watch", "A notice"). Not a re-review: the Tech Lead's re-review is needed
  only if what the person reads changed a reviewed program. The Stellar asset manager's other instance values
  (`Connection`, `Executor`, `HubAssetManager`, `HubChainId`, `RateLimit`) are compared like any setting: a change fails.

- Sui (piece M5c): Sodax's asset manager package is immutable, so its code can't change under the same id; an
  upgrade publishes a new id, which the deposit reader refuses (D1169). The record holds the package itself (version,
  object digest, each module's sha256, its linkage table: `sui-package`), its `UpgradeCap` (owner, `package`,
  `version`, `policy`: `sui-upgrade-cap`, whose new `version` fails the check before Sodax switches the Config), the
  shared Config, the connection's State and the rate limits' state (type, owner, the recorded fields of the Move
  value: `sui-object`; fields that move with every message are named and left out, any other field fails), the three
  admin caps' owners, the Config's executor and every token's rate limit (all of the table; dynamic fields, their ids derived
  offline from parent and key), the linked packages' UpgradeCaps, and the 2-of-4 multisig (`sui-multisig`, its address
  recomputed offline from its keys; in effect 2 of 3: the fourth key, "maven" and zero bytes, is not a valid Ed25519
  point). Since Sui's entries (piece M5d) the record also holds the hub's words for relay id 21 on Sonic
  (`relayMode[21]`, `spokeAssetManager[21]`, `assets[21][…]` for SUI and USDC, `perChain[21]`) and Sui's two hub
  assets, which a guard requires once any entry is on Sui or names a Sui record. Any use of the asset manager's AdminCap fails (it can add an executor a read by id can't see). Each
  cap's object version is watched like the Safe's counter: higher is a notice, lower fails (a stale or replayed
  answer). When the check fails on a new Sui version, `scripts/sui-package-diff.ts` compares the two packages and
  prints the disassembly commands; docs/operations.md "When Sodax upgrades its Sui package" says which size of
  re-review follows.
- Solana (piece M6c): each upgradeable program (`solana-program`): the program account must name its program-data
  account, whose last-deploy slot, upgrade authority, size and code sha256 (every byte after the 45-byte head) are
  compared; the asset manager's and the connection's heads and sizes are gate 1's pins too. The accounts the deposit
  runs through (`solana-account`): the asset manager's config (whose hash is gate 1's pin, and which names the
  rate-limit program and state, so those are taken from the config, never from Sodax's SDK), the connection's config,
  the rate-limit state and each token's limit under it, the SOL and USDC vaults, the USDC account-creation fee; each at the address its seeds give, its owner, size and every field
  decoded; fields that move with every deposit (a counter, a balance) are named and left out. The Squads v4 multisig
  (`solana-squads`): threshold, members and permissions, time lock, config authority, rent collector; its vault 0, every
  program's upgrade authority, is derived again offline from the multisig, and every recorded authority of Sodax's
  programs must be a recorded vault. The Squads v4 program the multisig runs on is a `solana-program` of the record
  too (it must be recorded frozen, with no authority: its slot, size and code hash compared), and the connection's
  validator keys must each be a hub validator for relay id 1 in the message layer's own record (below its recorded
  length, at its real slot). Its transaction index is a notice, never a failure, as are the published interfaces (Anchor IDL
  accounts), the only accounts the record check lets be notice-only. After an upgrade the old code is gone from the chain, so keep the reviewed code at each review:
  `scripts/solana-program-keep.ts <program> --out <file>` writes it and prints its sha256; docs/operations.md "When
  Sodax upgrades a Solana program".

A new contract a reading relies on goes into the record and the entry's `code` in the same PR, read from the chain
from two providers; for one that claims no upgrade path, say how that was proven. The fee row's pin
(`SODAX_FEE_READING`) holds the same implementation and code hash as the record (a test), so recording new code
changes both, and a signed `fees` naming the old pin no longer counts.

- Run by a person, read-only, before each deploy of an env that has entries; never in the window.
- A watchdog probe of the same values comes later, once the watchdog's alert channel exists (D1078, decision 5).
- What is known today (from the Sodax approvals plan and the chain, to be read again by the Tech Lead): Sodax's
  programs the pilot uses on Sonic and Base, and the vault, are upgradeable proxies owned by a 3-of-4 Safe with no
  timelock; the hub asset tokens are proxies owned by the hub asset manager; so an upgrade can take effect in one
  transaction with no notice (S4 asks Sodax who the signers are and whether upgrades are announced).
- Settings the owner changes with no upgrade are watched as storage words where they decide where money goes: the
  hub asset manager's MPC relay switch (`relayMode`, which with `setMpcCaller` lets one address mint deposits and drive
  every hub wallet), its token-to-hub-asset map, spoke asset managers, message layer and wallet factory, and the
  message layer's validator sets (each slot derived from the program's storage layout and checked against its getter).
  Not watched (docs/operations.md "Sodax upgrade watch" lists it): the MPC caller itself, the vault's fees and caps,
  the message layer's executors and Stellar's message layer. The Tech Lead weighs these in question 7.

## Removal

One-line deletion in a code release, then a page deploy; the request then reads as an unknown program's call (red).
There is no remote switch on purpose: a list a server could change is a list an attacker could change (D44). The
per-env switch `approvalWindow.reviewedPrograms` in `envs/<env>.json` turns every reviewed reading off at once (D1078,
decision 5); like piece 3's switch it is built into the auth pages, so turning it off is a page deploy too.

Remove an entry when:

- `scripts/check-reviewed-programs.ts` finds a code identity or owner that differs from the record (a program that
  isn't a trusted partner's: a Sodax one is a note, D1215);
- either of its two sources drops or changes the address;
- a Sodax SDK version bump changes the call's shape, or its re-review is not done before the bump merges;
- the partner reports an incident or leaves.

Two changes already fail closed with no one acting: a redeploy to a new address (the old entry matches nothing) and a
changed call shape (the exact reader refuses it).

## What "checked by Journear" claims

That this is the program the name says, on this network, and that this call was read completely. Not that the
protocol is safe, solvent or honest, and not that its operator will never change it (`security.md` says so for the
verified list).
