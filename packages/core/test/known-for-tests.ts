// D978: a call's plain reading, without the red "can't check" line, and its card rows need a contract whose code
// Journear knows (a token on its reviewed list or a verified contract). No collection is on the list and no verified
// contract is a test token, so the tests of those readings' mechanics (grouping, rows, wording) mock the two lookups
// with the test entries below (`vi.mock` in the test file, with these factories). Their readings stay an unlisted
// token's ("units") or a collection's, as before. The window for a contract Journear doesn't know is tested without
// them (approval-unknown-contract.test.ts).
import type { KnownTokenEntry, KnownTokenList, TokenNetwork } from '../src/known-tokens.ts';
import type { ContractChain, VerifiedContract } from '../src/verified-contracts.ts';

/** An EVM contract treated as verified on Base Sepolia (84532) and Ethereum Sepolia (11155111): known code, not a listed token. */
export const KNOWN_EVM = '0x5555555555555555555555555555555555555555';
/** The sponsored fixtures' token (chain 31337), treated as verified there. */
export const KNOWN_SPONSOR_TOKEN = '0x1111111111111111111111111111111111111111';
/** A NEAR collection treated as on the testnet list (a collectible entry: no symbol for its items). */
export const KNOWN_NEAR_COLLECTION = 'nft.testnet';

const VERIFIED = new Set([`evm:84532|${KNOWN_EVM}`, `evm:11155111|${KNOWN_EVM}`, `evm:31337|${KNOWN_SPONSOR_TOKEN}`]);

type VerifiedModule = typeof import('../src/verified-contracts.ts');
type KnownTokensModule = typeof import('../src/known-tokens.ts');

/** The verified-contracts module with the test entries added. */
export async function withTestVerified(importOriginal: () => Promise<VerifiedModule>): Promise<VerifiedModule> {
  const m = await importOriginal();
  const verifiedContract = (chain: ContractChain, address: string): VerifiedContract | null =>
    chain.kind === 'evm' && VERIFIED.has(`evm:${chain.chainId}|${address.toLowerCase()}`) ? { chain, address, name: 'Test contract', protocol: 'Test', sources: ['https://example.com/test'], added: '2026-12-08' } : m.verifiedContract(chain, address);
  return { ...m, verifiedContract };
}

/** The known-tokens module with the test NEAR collection added. */
export async function withTestCollection(importOriginal: () => Promise<KnownTokensModule>): Promise<KnownTokensModule> {
  const m = await importOriginal();
  const entry: KnownTokenEntry = { symbol: 'NFT', name: 'Test collection', decimals: 0, kind: 'collectible', sources: ['https://example.com/test'], read: '2026-12-08' };
  const knownToken = (net: TokenNetwork, id: string, list?: KnownTokenList): KnownTokenEntry | null =>
    net.kind === 'near' && net.network === 'testnet' && id === KNOWN_NEAR_COLLECTION ? entry : m.knownToken(net, id, list);
  return { ...m, knownToken };
}
