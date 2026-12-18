// The preview's fixed limits and the chains it may run on.

/**
 * The most gas one transaction may ask for, per test network: at or under what the chain itself accepts in one
 * transaction, and well under every provider's RPC gas cap measured. Over it the engine doesn't run the transaction
 * (`unavailable`, the transaction's own doing: the amber "couldn't try this out first" line on a double-check window),
 * because some providers silently give a simulated call less gas than it asked for (PublicNode and dRPC cap at
 * 50,000,000 on Base Sepolia, with no error), and a contract reading `gasleft()` could then behave one way only in
 * the test run. At or under it, every call of a round asks for no more than this, and the whole round (the user's
 * call and both reads at their largest) for no more than 50,000,000, the lowest cap seen, so a capping provider and a
 * non-capping one run the same call with the same gas.
 */
export const MAX_TX_GAS: Readonly<Record<number, bigint>> = Object.freeze({
  // Ethereum Sepolia: EIP-7825's per-transaction cap, 2^24 (in force since the Fusaka upgrade); PublicNode caps a
  // simulated call at exactly this, without an error (measured 2026-12-16).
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
});

/**
 * How a chain's simulated block looks from inside the EVM, which decides the reader program (reader.ts) and the checks
 * on what it reads (measure.ts):
 *   - `ethereum`: Ethereum and the OP Stack. `NUMBER` is the simulated block's, `BLOCKHASH(NUMBER - 1)` the base
 *     block's hash, `PREVRANDAO` the randomness sent, `BLOBBASEFEE` readable;
 *   - `arbitrum`: Arbitrum's Nitro. `NUMBER` is the L1 block number (the base block's `l1BlockNumber`), and the L2
 *     block's number and hashes come from the ArbSys precompile (`arbBlockNumber()`, `arbBlockHash(n)`); `PREVRANDAO`
 *     is the constant 1, on the chain and in a simulation (an override is ignored); `BLOBBASEFEE` fails the call; the
 *     L1 data fee is charged as extra gas, taken from each call's gas limit before it runs.
 */
export type ChainFamily = 'ethereum' | 'arbitrum';

/** A chain the engine may run on: its block time, the most gas one transaction may ask for there, its family. */
export interface PreviewChain {
  /** The chain's block time: the simulated block's timestamp is the base block's plus this. */
  readonly blockSeconds: number;
  /** MAX_TX_GAS's value for the chain. */
  readonly maxTxGas: bigint;
  /** How its simulated block looks from inside the EVM. */
  readonly family: ChainFamily;
}

const chain = (blockSeconds: number, id: number, family: ChainFamily = 'ethereum'): PreviewChain => {
  const maxTxGas = Object.hasOwn(MAX_TX_GAS, id) ? MAX_TX_GAS[id] : undefined;
  if (maxTxGas === undefined) throw new TypeError(`evm-preview: chain ${id} has no MAX_TX_GAS`);
  return Object.freeze({ blockSeconds, maxTxGas, family });
};

/**
 * The only chains the engine runs on: test networks (decision 1 of D976: test networks only, decided again before
 * any mainnet), each with its block time and its MAX_TX_GAS.
 */
export const PREVIEW_CHAINS: Readonly<Record<number, PreviewChain>> = Object.freeze({
  11155111: chain(12, 11155111), // Ethereum Sepolia
  84532: chain(2, 84532), // Base Sepolia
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
  11155420: chain(2, 11155420), // OP Sepolia
  // Arbitrum Sepolia: about 0.33 s a block, timestamps in whole seconds (the next block's is the base block's or one
  // more), so 1 s; Nitro's family.
  421614: chain(1, 421614, 'arbitrum'),
});

/** Whether the probe may try this chain before the preview runs there. */
export const isPreviewCandidateChain = (chainId: number): boolean => Object.hasOwn(PREVIEW_CANDIDATE_CHAINS, chainId);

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
 * Gas one read may use (a token's `balanceOf`, an `allowance`, `isApprovedForAll`, Permit2's `allowance`, an item's
 * `ownerOf`, `balanceOf(user, id)` or `getApproved`). A read that needs more fails (an item left out: the run partial).
 */
export const READ_GAS = 100_000;
/** The reader call's gas: its own work plus one read per query (a balance, a permission or an item). */
export const readerGas = (queries: number): bigint => BigInt(100_000 + queries * (READ_GAS + 10_000));
/** The reader call's gas at every cap full: 6.7 million, what each of a round's two reads may ask for at most (13.4 million together). */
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
/** MAX_READER_GAS on a chain of `family`: 6.7 million, 8.8 million on Arbitrum. */
export const maxReaderGas = (family: ChainFamily): bigint => readerGasOn(family, MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS);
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
 * Each reader call's sender is funded (a state override) with its own call's gas at the base fee plus this much, in
 * wei: room for a charge the engine doesn't model (an OP Stack chain's L1 data fee, if a provider charges it in a
 * simulation: not verified against op-geth until the probe is run). Both senders get the same, so a token that reads
 * BALANCE(ORIGIN) sees the same number in both reads.
 */
export const READER_FUNDING_HEADROOM = 10n ** 17n;
/** A contract's revert reason is cut to this many characters. */
export const MAX_REASON_CHARS = 120;
