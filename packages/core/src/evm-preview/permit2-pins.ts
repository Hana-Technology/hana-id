// Permit2's pinned code hashes (D976 phase 3). Here, beside PERMIT2_ADDRESS and PREVIEW_CHAINS, so that the probe
// (scripts/lib/evm-preview-probe.ts, which checks a provider's code against them) and the checks that refuse to build
// or deploy the switch without them (packages/web gen-envs, apps/api pages-wrangler, deploy:env's pre-flight, through
// @hana-id/env `evmPreviewPinProblems`) read one table.

/**
 * The keccak-256 of Permit2's runtime code at its address, per chain, once the Tech Lead has checked it.
 * Its code differs by chain (its EIP-712 domain is built in: the chain id and the domain separator are two 32-byte
 * immutables, the only bytes that differ), so each chain has its own. Read on 2026-12-15 from three public endpoints
 * per chain (all agreeing) and matched against Blockscout's verified Permit2 on each chain (D976's dated line of that
 * day); re-derived by the Tech Lead the same day with docs/operations.md "Permit2 code hash pins". A new
 * chain, or Permit2's code changing at its address (it can't: it has no upgrade path), needs the same again. A chain
 * an env's `evm.preview` names without a pin here is refused at build and deploy (D1076: the switch-on for
 * sandbox-dev).
 */
export const PERMIT2_CODE_HASHES: Readonly<Record<number, string>> = Object.freeze({
  11155111: '0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751', // Ethereum Sepolia
  84532: '0xdcde65555316946c298e4c60c6213eb5c3aeab4354d1f3fac5427236bcbb9ebe', // Base Sepolia
  // Arbitrum Sepolia, a candidate (probe only; no manifest can name it): read on 2026-12-16 from seven public endpoints
  // (all equal) and matched with Sourcify's verified Permit2 for chain 421614. Awaiting the Tech Lead's re-derive
  // (docs/operations.md "Permit2 code hash pins"); it can't reach a window before the chain moves to PREVIEW_CHAINS.
  421614: '0x055d90ff6146107f315c7c306b841138ec59c541a8e4e04df787c38ce400a1e4',
  // Sonic testnet, a candidate (probe only; no manifest can name it): the standard Permit2, deployed there on 2026-12-21
  // (block 20,544,169), read the same day from three public endpoints (all equal); Base Sepolia's pinned code but for
  // the two immutables (Sourcify had no verified copy on 14601 that day). Re-derived by the Tech Lead the same day
  // (docs/operations.md "Permit2 code hash pins"); it still reaches no window: the chain is not in PREVIEW_CHAINS.
  14601: '0x87480a3e373d1c2f4029c4a51f60206bd2113b2c18d437ce0a3047ca599cdfc7',
  // The staff mainnet demo's chains (limits.ts PREVIEW_MAINNET_DEMO_CHAINS), read with `eth_getCode` on 2026-12-21: 9,152
  // bytes on each, the two providers of each chain agreeing, and matched with Sourcify's verified Permit2 for each chain.
  // Awaiting the Tech Lead's re-derive (docs/operations.md "Permit2 code hash pins"): no build or deploy takes either
  // until then.
  8453: '0xa67739abc3ede9dbdc0491636c67d6a14ac07fab9030c3f509b1eb7b11dff8ed', // Base mainnet (Coinbase, PublicNode)
  146: '0x74b76c112eda0d9e10fa57d9d57f0fc726fab1819c778f10bc2253ed69b89a0c', // Sonic mainnet (Sonic Labs, PublicNode)
});

/**
 * The chains whose pin in PERMIT2_CODE_HASHES has been read (by an agent or a script) but not yet re-derived by the
 * Tech Lead, the only signer (docs/operations.md "Permit2 code hash pins"; an agent's read or re-check never counts as
 * the re-derive). The pages' build refuses to run while any chain the engine covers (PREVIEW_CHAINS) is on it, and the
 * build and deploy checks refuse an env's `evm.preview` naming one. A chain leaves it in the reviewed change that
 * records the Tech Lead's re-derive.
 */
export const PERMIT2_PINS_AWAITING_TECH_LEAD: readonly number[] = Object.freeze([
  421614, // Arbitrum Sepolia
  8453, // Base mainnet (the staff mainnet demo)
  146, // Sonic mainnet (the staff mainnet demo)
]);
