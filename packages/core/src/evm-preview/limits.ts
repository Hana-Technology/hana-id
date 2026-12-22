// The preview's fixed limits and the chains it may run on.

/**
 * The most gas one transaction may ask for, per chain the engine may run on (the test networks, the probe's candidates
 * and the staff mainnet demo's Base and Sonic mainnet): at or under what the chain itself accepts in one
 * transaction, and well under every provider's RPC gas cap measured. Over it the engine doesn't run the transaction
 * (`unavailable`, the transaction's own doing: the amber "couldn't try this out first" line on a double-check window),
 * because some providers silently give a simulated call less gas than it asked for (PublicNode and dRPC cap at
 * 50,000,000 on Base Sepolia, with no error), and a contract reading `gasleft()` could then behave one way only in
 * the test run. At or under it, every call of a round asks for no more than this, and the whole round (the user's
 * call and both reads at their largest) for no more than 50,000,000, the lowest cap seen, so a capping provider and a
 * non-capping one run the same call with the same gas.
 */
export const MAX_TX_GAS: Readonly<Record<number, bigint>> = Object.freeze({
  // Ethereum Sepolia: EIP-7825's cap, 2^24; PublicNode caps a simulated call at exactly this, without an error (measured
  // 2026-12-16). Since the Glamsterdam upgrade (EIP-8037) the chain's cap is on a transaction's execution gas only: one
  // may ask for more, the rest going to new state (117 of 7,209 did, 2026-12-22). The engine still doesn't run those.
  11155111: 16_777_216n,
  // Base Sepolia (OP Stack): the same 2^24. The largest gas limit among 123 recent Base Sepolia transactions was
  // 16,700,000 (measured 2026-12-16), which suggests the rule applies there too; the simulation itself doesn't enforce
  // it (Base's own endpoint ran 100,000,000), so this is the engine's own limit, at or under what the chain accepts.
  84532: 16_777_216n,
  // OP Sepolia (OP Stack, a candidate): the same rule and value as Base Sepolia.
  11155420: 16_777_216n,
  // Arbitrum Sepolia: Nitro's per-transaction limit, 32,000,000 (`ArbGasInfo.getGasAccountingParams()` answers
  // 7,000,000 / 32,000,000 / 32,000,000; every Nitro endpoint tried applies it in a simulation as on the chain). A
  // candidate (probe only).
  421614: 32_000_000n,
  // Sonic testnet (a candidate): the chain has no 2^24 rule (its blocks' gas limit is 5,000,000,000, and a mainnet
  // transaction with a 500,000,000 limit was seen), but Sonic Labs' own testnet endpoint gives simulated calls a pool
  // of 31,000,000 a request, counted on the gas charged, and at most 31,000,000 a call, without an error (measured
  // 2026-12-21): the engine's own limit, Sepolia's 2^24, keeps a whole round's gas limits under that (PROVIDER_GAS_CAPS;
  // no call is charged more than its limit).
  14601: 16_777_216n,
  // Base mainnet (OP Stack; the staff mainnet demo's table, PREVIEW_MAINNET_DEMO_CHAINS): the same 2^24 as Base Sepolia.
  // Both keyless providers (Coinbase's and PublicNode's, the same reth build) gave a simulated call all of the gas it
  // asked for up to 30,000,000, and refused 45,000,000 with an error ("Block gas limit exceeded": the block's
  // 40,000,000) rather than capping it (measured 2026-12-21). A whole round asks for at most 30.2 million, under the
  // block's limit, which the source's room check holds it to.
  8453: 16_777_216n,
  // Sonic mainnet (the staff mainnet demo's table): as Sonic testnet, no 2^24 rule on the chain (blocks' gas limit
  // 5,000,000,000), so the engine's own limit, the same 2^24. Its keyless providers give a simulated call at most
  // 40,000,000 (Sonic Labs) or 50,000,000 (PublicNode), silently (measured 2026-12-21): a whole round asks for at most
  // 30.2 million, under the lower (PROVIDER_GAS_CAPS).
  146: 16_777_216n,
});

/**
 * How a chain's simulated block looks from inside the EVM, which decides the reader program (reader.ts) and the checks
 * on what it reads (measure.ts):
 *   - `ethereum`: Ethereum and the OP Stack. `NUMBER` is the simulated block's, `BLOCKHASH(NUMBER - 1)` the base
 *     block's hash, `PREVRANDAO` the randomness sent, `BLOBBASEFEE` readable;
 *   - `arbitrum`: Arbitrum's Nitro. `NUMBER` is the L1 block number (the base block's `l1BlockNumber`), and the L2
 *     block's number and hashes come from the ArbSys precompile (`arbBlockNumber()`, `arbBlockHash(n)`); `PREVRANDAO`
 *     is the constant 1, on the chain and in a simulation (an override is ignored); `BLOBBASEFEE` fails the call; the
 *     L1 data fee is charged as extra gas, taken from each call's gas limit before it runs;
 *   - `sonic`: Sonic. Inside the EVM as `ethereum` (the same reader, byte for byte, and the same checks), with three
 *     differences, measured on Sonic testnet on 2026-12-21 from both keyless providers (Sonic Labs' and dRPC's), node
 *     `Sonic/v2.2.8`: a simulation ignores the `time` override and its block is always the base block's time plus
 *     SONIC_SIMULATED_BLOCK_SECONDS, so the engine sends no `time` and requires exactly that (a provider that honours
 *     the override, or any other time, fails closed); the gas a call is charged is its real use plus a tenth of the gas
 *     it left unused (`chargedGas`), the chain's own rule, so the fee from a run's gas used is what a real send pays;
 *     and the blocks' `miner` is the zero address. The same three held on Sonic mainnet on 2026-12-21 from both of its
 *     keyless providers (Sonic Labs' `Sonic/v2.2.9-rc.1`, PublicNode's `Sonic/v2.2.8`): +1, +12 and +77 asked, +12
 *     given; a plain call with a 30,000 limit charged 21,900; the zero-address miner. Real testnet blocks come 0 to
 *     13 s apart (600 testnet blocks on 2026-12-21: 87% under 12 s), so the clock a contract sees in a run can differ
 *     from the real send's by seconds, either way: a time-gated call can run clean in the run and revert in a sooner
 *     real block (or the reverse), and a price that falls with time can read lower in the run than the one paid. On
 *     Sonic mainnet the fixed + 12 s is more than that: a known tell. Its real blocks come far faster than 12 s, so a
 *     contract that records `block.timestamp` whenever it is touched sees a gap of 12 s or more only in a test run,
 *     and can then behave one way in the run and another in the real send; no override hides it (Sonic ignores
 *     `time`). Mainnet's preview there is meant only for requests to contracts the demo has pinned.
 */
export type ChainFamily = 'ethereum' | 'arbitrum' | 'sonic';

/**
 * On a `sonic` chain, the simulated block's time is always the base block's plus this many seconds, whatever `time`
 * override is sent (measured: +1 and +77 asked, +12 given, and +12 with none sent).
 */
export const SONIC_SIMULATED_BLOCK_SECONDS = 12;

/** On a `sonic` chain, a call is charged one gas in this many of the gas it left unused (rounded down). */
export const SONIC_UNUSED_GAS_DIVISOR = 10n;

/**
 * The gas a call is charged on a chain of `family` when it really used `used` of its `gasLimit`: `used`, and on Sonic
 * `used` plus a tenth of the rest, rounded down (measured 2026-12-21 on both testnet providers: 24,070 of 1,000,000
 * charged 121,663; 21,017 of 30,005 charged 21,915, of 30,009 charged 21,916). A call that used all its gas is charged
 * all of it on every chain.
 */
export function chargedGas(family: ChainFamily, used: bigint, gasLimit: bigint): bigint {
  if (used < 0n || used > gasLimit) throw new RangeError('evm-preview: gas used out of range');
  return family === 'sonic' ? used + (gasLimit - used) / SONIC_UNUSED_GAS_DIVISOR : used;
}

/** A chain the engine may run on: its block time, the most gas one transaction may ask for there, its family. */
export interface PreviewChain {
  /** The chain's block time: the simulated block's timestamp is the base block's plus this. */
  readonly blockSeconds: number;
  /** MAX_TX_GAS's value for the chain. */
  readonly maxTxGas: bigint;
  /** How its simulated block looks from inside the EVM. */
  readonly family: ChainFamily;
  /**
   * The chain's blocks have a slot number (EIP-7843) and `blockSeconds` is one slot: the simulated block's is then the
   * base block's + 1, missed slots or not, since a block's time is its slot's. Set by hand for each chain, never worked
   * out from the block time (a Sonic run is 12 s on too, and has no slots). It is checked in the block the provider
   * returns and as a contract reads it (SLOTNUM, one more query of each read), and a base block without one gives no
   * result: mark a chain only once its upgrade is live, or it has no previews until then. Absent: neither is asked or
   * checked.
   */
  readonly slotNumbers?: true;
}

/** A chain's frozen profile; throws when the chain has no MAX_TX_GAS, or is a Sonic chain with another block time. */
export const previewChain = (blockSeconds: number, id: number, family: ChainFamily = 'ethereum'): PreviewChain => {
  const maxTxGas = Object.hasOwn(MAX_TX_GAS, id) ? MAX_TX_GAS[id] : undefined;
  if (maxTxGas === undefined) throw new TypeError(`evm-preview: chain ${id} has no MAX_TX_GAS`);
  // A Sonic chain's block time is the simulation's fixed step, not the chain's real pace: anything else would never pass.
  if (family === 'sonic' && blockSeconds !== SONIC_SIMULATED_BLOCK_SECONDS) throw new TypeError(`evm-preview: chain ${id} is a Sonic chain: its block time is ${SONIC_SIMULATED_BLOCK_SECONDS}`);
  return Object.freeze({ blockSeconds, maxTxGas, family });
};

/**
 * The test networks the engine runs on for every caller, each with its block time and its MAX_TX_GAS. Test networks
 * only: the other chains it may run on are the probe's candidates (PREVIEW_CANDIDATE_CHAINS) and the staff mainnet
 * demo's (PREVIEW_MAINNET_DEMO_CHAINS), each only for a caller that asks for it by name.
 */
export const PREVIEW_CHAINS: Readonly<Record<number, PreviewChain>> = Object.freeze({
  11155111: Object.freeze({ ...previewChain(12, 11155111), slotNumbers: true as const }), // Ethereum Sepolia
  // Base Sepolia: blocks come about 0.2 s apart, not 2 s (4,000 blocks spanned 800 s on both of its providers on
  // 2026-12-21, and 3 to 5 blocks in a row share one whole-second timestamp: the next block's is the base block's or one
  // more). The simulated block's +2 s is kept as it is live; it deserves the same look as Base mainnet's 1 s below.
  84532: previewChain(2, 84532),
});

/** Whether the engine runs on this chain. */
export const isPreviewChain = (chainId: number): boolean => Object.hasOwn(PREVIEW_CHAINS, chainId);

/**
 * D976 phase 6 (D1096: OP Sepolia first): test networks the provider probe may try before the preview can run there,
 * with their block time and MAX_TX_GAS. The engine runs on one only for the probe (`previewSource`'s
 * `probeCandidate`); the window, the manifest's `evm.preview` (@hana-id/env `PREVIEW_TEST_EVM_CHAIN_IDS`) and the
 * build refuse it. A chain moves to
 * PREVIEW_CHAINS (and the env's list) in a reviewed change only after a person's probe run passed on it and its
 * Permit2 code hash is pinned and re-derived by the Tech Lead (docs/operations.md "Adding a chain to the preview"). A
 * chain without Permit2 is left out altogether.
 */
export const PREVIEW_CANDIDATE_CHAINS: Readonly<Record<number, PreviewChain>> = Object.freeze({
  11155420: previewChain(2, 11155420), // OP Sepolia
  // Arbitrum Sepolia: about 0.33 s a block, timestamps in whole seconds (the next block's is the base block's or one
  // more), so 1 s; Nitro's family.
  421614: previewChain(1, 421614, 'arbitrum'),
  // Sonic testnet: blocks come 0 to 13 s apart (87% under 12 s, 2026-12-21), but a simulated block is always 12 s
  // after its base block (SONIC_SIMULATED_BLOCK_SECONDS); Sonic's family. The standard Permit2 is deployed there
  // (2026-12-21) and pinned, re-derived by the Tech Lead; it stays a candidate until a person's probe run passes.
  14601: previewChain(12, 14601, 'sonic'),
});

/** Whether the probe may try this chain before the preview runs there. */
export const isPreviewCandidateChain = (chainId: number): boolean => Object.hasOwn(PREVIEW_CANDIDATE_CHAINS, chainId);

/**
 * The staff mainnet demo's chains: mainnets the engine may run on only for the demo's window and the provider probe,
 * each asking for it by name (`previewSource`'s `mainnetDemo`). Apart from PREVIEW_CHAINS on purpose: PREVIEW_CHAINS and
 * `isPreviewChain` stay test networks only, so every "test networks only" check (the window's `previewWanted`, the
 * manifest's `evm.preview`, the build's checks) keeps meaning it, and none of them takes a chain from here. Nothing
 * switches the preview on for a chain here by itself: only a manifest's `evm.mainnet.preview` naming one does, and it is
 * refused while that chain's Permit2 pin awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD; both chains'
 * were re-derived on 2026-12-22). A chain is added in a reviewed change after a person's probe
 * run on its two providers (docs/operations.md "Adding a chain to the preview").
 */
export const PREVIEW_MAINNET_DEMO_CHAINS: Readonly<Record<number, PreviewChain>> = Object.freeze({
  // Base mainnet: as Base Sepolia to the engine (measured 2026-12-21 on Coinbase's and PublicNode's endpoints): the
  // `time` override honoured (+0, +1, +2 and +7 asked, given), a plain call charged 21,000 gas; Ethereum's family. Its
  // blocks come about 0.2 s apart (4,000 blocks spanned 800 s on both; of 59 consecutive steps, 47 were +0 s and 12
  // were +1 s: timestamps are whole seconds, 3 to 5 blocks to a second), so 1 s, as Arbitrum's: the next block's time
  // is the base block's or one more, and +1 is the nearest that is always later than the base block's (+0 was accepted
  // by both providers, but a simulated block at its parent's time is refused by other node builds).
  8453: previewChain(1, 8453),
  // Sonic mainnet: Sonic's family (the `time` override ignored, the simulated block always the base block's + 12 s; a
  // tenth of the unused gas charged; the zero-address miner), measured 2026-12-21 on Sonic Labs' and PublicNode's
  // endpoints. Its block time can only be SONIC_SIMULATED_BLOCK_SECONDS (previewChain). Its own block gap (MAX_BLOCK_GAPS).
  146: previewChain(12, 146, 'sonic'),
});

/** Whether this is one of the staff mainnet demo's chains (never a test network: see PREVIEW_MAINNET_DEMO_CHAINS). */
export const isPreviewMainnetDemoChain = (chainId: number): boolean => Object.hasOwn(PREVIEW_MAINNET_DEMO_CHAINS, chainId);

/** JSON-RPC calls to one endpoint in one run: its latest block, the common base block, and two simulation rounds. */
export const MAX_CALLS_PER_ENDPOINT = 4;
/** ERC-20 tokens read in one run: Journear's listed tokens for the chain plus those the run's logs nominate. */
export const MAX_TOKENS = 20;
/**
 * Permissions read in one run (D976 phase 3): ERC-20 allowances, Permit2 allowances and collection operators the run's
 * logs nominate. More than this: "too many", as for tokens.
 */
export const MAX_PERMISSIONS = 20;
/**
 * Collectible items read in one run (D976 phase 4; decision D5 of D1076): ERC-721 owners and ERC-1155 counts the run's
 * logs name. A single-item approval counts under MAX_PERMISSIONS. More than this: "too many", as for tokens.
 */
export const MAX_ITEMS = 20;
/**
 * Uniswap's Permit2, at the same address on every chain it is on (deployed with a fixed-address deployer). Only its
 * own `Approval` and `Permit` logs nominate a Permit2 allowance to read; a log of the same shape from any other contract
 * can't be attributed (the run stays partial). Lowercase.
 */
export const PERMIT2_ADDRESS = '0x000000000022d473030f116ddee9f6b43ac78ba3';
/** The largest answer read from a provider, in bytes. */
export const MAX_ANSWER_BYTES = 512 * 1024;
/** The furthest apart the two providers' latest blocks may be (the lower one is used). */
export const MAX_BLOCK_GAP = 8n;

/**
 * Mainnets with their own gap (in blocks), each sized to about 5 s of the chain's real blocks: room for a provider a
 * few seconds behind while the state a run starts from stays at most about 5 s old. Over it, as everywhere, the run
 * is stale (no estimate).
 *   - Base mainnet: about 0.2 s a block (4,000 blocks spanned 800 s on both providers on 2026-12-21), so 8 blocks
 *     would be 1.6 s; 25 is about 5 s (the two keyless providers'
 *     latest blocks were 0 or 1 apart in 8 reads on 2026-12-21).
 *   - Sonic mainnet: its real blocks, not SONIC_SIMULATED_BLOCK_SECONDS (the simulation's fixed step). About 1.7 s a
 *     block on 2026-12-15 (the upgrade watch's note), and about 2 s from 2026-12-16 to 2026-12-21 (block 84,194,412 to
 *     84,405,578, read on those days), so the shared 8 would be about 14 s; 3 is about 5 s. Proposed from those
 *     figures, not yet from the probe's "block cadence" line on the real pair: if that shows blocks under about 0.6 s,
 *     this goes up to about 5 s of them (docs/operations.md "Sonic switch-on on sandbox-dev").
 */
export const MAX_BLOCK_GAPS: Readonly<Record<number, bigint>> = Object.freeze({
  8453: 25n,
  146: 3n,
});

/**
 * The furthest apart the two providers' latest blocks may be on `chainId`: MAX_BLOCK_GAPS's, or MAX_BLOCK_GAP. Only a
 * positive bigint entry counts; anything else (a cast `undefined`, a number) falls back to MAX_BLOCK_GAP, so a bad
 * entry can never switch the stale check off.
 */
export const maxBlockGap = (chainId: number): bigint => blockGapFrom(MAX_BLOCK_GAPS, chainId);
/** maxBlockGap's rule over any table (exported for its tests). */
export function blockGapFrom(table: Readonly<Record<number, unknown>>, chainId: number): bigint {
  const v: unknown = Object.hasOwn(table, chainId) ? table[chainId] : undefined;
  return typeof v === 'bigint' && v > 0n ? v : MAX_BLOCK_GAP;
}
/**
 * Gas one read may use (a token's `balanceOf`, an `allowance`, `isApprovedForAll`, Permit2's `allowance`, an item's
 * `ownerOf`, `balanceOf(user, id)` or `getApproved`). A read that needs more fails (an item left out: the run partial).
 */
export const READ_GAS = 100_000;
/** The reader call's gas: its own work plus one read per query (a balance, a permission or an item). */
export const readerGas = (queries: number): bigint => BigInt(100_000 + queries * (READ_GAS + 10_000));
/**
 * The reader call's gas at every cap full, on a chain with nothing more to read: 6.7 million (13.4 million for a round's
 * two reads). The most a read may ask for on a given chain is `maxReaderGas`'s: more on Arbitrum and where the slot number
 * is read.
 */
export const MAX_READER_GAS = readerGas(MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS);
/**
 * On an Arbitrum chain, the reader's two ArbSys calls (`arbBlockNumber()`, `arbBlockHash(n)`): the most gas each may
 * use. A precompile's own price, far under this.
 */
export const ARBSYS_CALL_GAS = 50_000;
/**
 * On an Arbitrum chain, gas each reader call gets on top of `readerGas`: its two ArbSys calls, and 2,000,000 for the L1
 * data fee, which Nitro takes out of a call's gas limit (as gas, at the call's price) before the call runs, the reads
 * included. Arbitrum Sepolia's L1 price was 0 when this was set (2026-12-16); the most L1 gas seen in a receipt there
 * was 31,567 for a small transaction (2024-10-12), and the largest reader calldata (60 queries) is about 13,500 bytes,
 * some 70 times a small transaction's. If a read still runs short, it fails: the run is unavailable, never a false
 * result. Both reads of a round get the same.
 */
export const ARBITRUM_READER_EXTRA_GAS = BigInt(2 * ARBSYS_CALL_GAS) + 2_000_000n;
/** The reader call's gas on a chain of `family`: `readerGas`, plus ARBITRUM_READER_EXTRA_GAS on Arbitrum. */
export const readerGasOn = (family: ChainFamily, queries: number): bigint => readerGas(queries) + (family === 'arbitrum' ? ARBITRUM_READER_EXTRA_GAS : 0n);
/**
 * MAX_READER_GAS on a chain of `family`: 6.7 million, 8.8 million on Arbitrum; one query more (110,000) on a chain marked
 * `slotNumbers`, where the reader asks for the slot number too (6.81 million on Sepolia).
 */
export const maxReaderGas = (family: ChainFamily, slotNumbers = false): bigint => readerGasOn(family, MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS + (slotNumbers ? 1 : 0));
/**
 * Arbitrum's batch poster (the sequencer), `0xA4B000000000000000000073657175656e636572` ("sequencer" in ASCII), lowercase:
 * every block the sequencer makes has it as its `miner`. Nitro charges the L1 data fee only when it is the poster
 * (`OffchainLabs/nitro` `arbos/l1pricing/l1pricing.go`: `BatchPosterAddress`, and `getPosterUnitsWithoutCache` /
 * `GetPosterInfo` return 0 for any other; `arbos/tx_processor.go` `GasChargingHook` takes it from the block's coinbase,
 * and on its `master` of 2026-12-16 uses it outright for a call not executed on the chain). A block made from a delayed
 * message has its L1 sender as `miner`, so the engine sends this as the simulated block's fee recipient on an Arbitrum
 * chain whatever the base block's, and requires `COINBASE` to read it back: a run then charges the L1 data fee as a
 * sequencer-made block does, which is how a user's transaction is sent.
 */
export const ARBITRUM_SEQUENCER = '0xa4b000000000000000000073657175656e636572';
/**
 * The lowest RPC gas cap measured on a public provider (50,000,000: geth's and reth's default, PublicNode's and dRPC's
 * on Base Sepolia). A provider takes the calls of one `eth_simulateV1` request from one pool of this size, so a whole
 * round (the user's call and both reads) must fit in it.
 */
export const LOWEST_PROVIDER_GAS_CAP = 50_000_000n;

/**
 * Chains where a provider was measured to give a simulated call less than LOWEST_PROVIDER_GAS_CAP, with that cap: on a
 * test network, a candidate or a staff mainnet demo chain alike (no lower cap was measured on Base mainnet).
 * Sonic testnet: Sonic Labs' own endpoint, a pool of 31,000,000 a request, counted on the gas charged, and at most 31,000,000 a call, without an error (2026-12-21).
 * Sonic mainnet: Sonic Labs' endpoint, at most 40,000,000 a simulated call, without an error (2026-12-21; PublicNode's
 * 50,000,000).
 */
export const PROVIDER_GAS_CAPS: Readonly<Record<number, bigint>> = Object.freeze({
  14601: 31_000_000n,
  146: 40_000_000n,
});

/** The lowest provider gas cap known on `chainId`: PROVIDER_GAS_CAPS's, or LOWEST_PROVIDER_GAS_CAP. */
export const providerGasCap = (chainId: number): bigint => {
  const own = Object.hasOwn(PROVIDER_GAS_CAPS, chainId) ? PROVIDER_GAS_CAPS[chainId] : undefined;
  return own !== undefined && own < LOWEST_PROVIDER_GAS_CAP ? own : LOWEST_PROVIDER_GAS_CAP;
};

/**
 * Whether a round fits on `chainId` with the chain's profile `p`: each read at its largest no more than the chain's
 * limit, and the whole round (the user's call at that limit, both reads at their largest) within the chain's lowest
 * provider gas cap, so a capping provider and a non-capping one give every call the same gas. The source refuses a
 * chain where it doesn't (checked when it is made, so a new chain can't break it).
 */
export function roundFitsProviders(chainId: number, p: PreviewChain): boolean {
  const maxRead = maxReaderGas(p.family, p.slotNumbers);
  return maxRead <= p.maxTxGas && p.maxTxGas + 2n * maxRead <= providerGasCap(chainId);
}
/**
 * Each reader call's sender is funded (a state override) with its own call's gas at the base fee plus this much, in
 * wei: room for a charge the engine doesn't model (an OP Stack chain's L1 data fee, if a provider charges it in a
 * simulation: not verified against op-geth until the probe is run). Both senders get the same, so a token that reads
 * BALANCE(ORIGIN) sees the same number in both reads.
 */
export const READER_FUNDING_HEADROOM = 10n ** 17n;
/** A contract's revert reason is cut to this many characters. */
export const MAX_REASON_CHARS = 120;
