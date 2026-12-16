// The preview's fixed limits and the chains it may run on.

/**
 * The only chains the engine runs on: test networks (decision 1 of D976: test networks only, decided again before
 * any mainnet). `blockSeconds` is the chain's block time: the simulated block's timestamp is the base block's plus
 * this, as the next real block's would be.
 */
export const PREVIEW_CHAINS: Readonly<Record<number, { readonly blockSeconds: number }>> = Object.freeze({
  11155111: Object.freeze({ blockSeconds: 12 }), // Ethereum Sepolia
  84532: Object.freeze({ blockSeconds: 2 }), // Base Sepolia
});

/** Whether the engine runs on this chain. */
export const isPreviewChain = (chainId: number): boolean => Object.hasOwn(PREVIEW_CHAINS, chainId);

/**
 * D976 phase 6 (D1096: OP Sepolia first): test networks the provider probe may try before the preview can run there,
 * with their block time. The engine runs on one only for the probe (`previewSource`'s `probeCandidate`); the window,
 * the manifest's `evm.preview` (@hana-id/env `PREVIEW_TEST_EVM_CHAIN_IDS`) and the build refuse it. A chain moves to
 * PREVIEW_CHAINS (and the env's list) in a reviewed change only after a person's probe run passed on it and its
 * Permit2 code hash is pinned by two people (docs/operations.md "Adding a chain to the preview"). A chain without
 * Permit2 is left out altogether.
 */
export const PREVIEW_CANDIDATE_CHAINS: Readonly<Record<number, { readonly blockSeconds: number }>> = Object.freeze({
  11155420: Object.freeze({ blockSeconds: 2 }), // OP Sepolia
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
/**
 * Each reader call's sender is funded (a state override) with its own call's gas at the base fee plus this much, in
 * wei: room for a charge the engine doesn't model (an OP Stack chain's L1 data fee, if a provider charges it in a
 * simulation: not verified against op-geth until the probe is run). Both senders get the same, so a token that reads
 * BALANCE(ORIGIN) sees the same number in both reads.
 */
export const READER_FUNDING_HEADROOM = 10n ** 17n;
/** A contract's revert reason is cut to this many characters. */
export const MAX_REASON_CHARS = 120;
