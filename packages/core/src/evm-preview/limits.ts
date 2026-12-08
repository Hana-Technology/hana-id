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

/** JSON-RPC calls to one endpoint in one run: its latest block, the common base block, and two simulation rounds. */
export const MAX_CALLS_PER_ENDPOINT = 4;
/** ERC-20 tokens read in one run: Journear's listed tokens for the chain plus those the run's logs nominate. */
export const MAX_TOKENS = 20;
/** The largest answer read from a provider, in bytes. */
export const MAX_ANSWER_BYTES = 512 * 1024;
/** The furthest apart the two providers' latest blocks may be (the lower one is used). */
export const MAX_BLOCK_GAP = 8n;
/** Gas one balance read may use (a token's `balanceOf`). */
export const READ_GAS = 100_000;
/** The reader call's gas: its own work plus one read per token. */
export const readerGas = (tokens: number): bigint => BigInt(100_000 + tokens * (READ_GAS + 10_000));
/** A contract's revert reason is cut to this many characters. */
export const MAX_REASON_CHARS = 120;
