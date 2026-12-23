// Which logo and which name the approval windows give a coin or a network: a fixed table by exact network and token id.
//
// SECURITY: a logo or a name here must never make a fake token look real.
// - Everything is found by the network and the token's id (its contract address), never by a symbol or a name: no
//   function here takes one to look by, and none can return an address of a picture (only a name from MarkName).
// - Asked only for a token the decoder found on Journear's reviewed list (core known-tokens.ts). A token with no row here
//   gets nothing: it shows its letter. test/auth/marks.test.ts asks for a row, with its kind, for every listed token, and
//   for a listed token for every row.
// - Display only: core decodes and sums up the request as before, and nothing here is signed, compared or sent.
//
// `official`: made by the coin's own issuer on that network. `bridged`: a copy a bridge made of a coin that stays
// locked on another network. `wrapped`: a network's own coin in token form, on that network. The last two say so in
// their name; Sonic's WETH is a bridge's copy that keeps the name it is known by there, "Wrapped ETH".
import { STELLAR_MAINNET_PASSPHRASE, STELLAR_TESTNET_PASSPHRASE, type TokenNetwork, evmChainInfo } from '@hana-id/core';
import { type DecodedApproval, SODAX_HUB_DESTINATION, SODAX_NETWORKS, type SummaryMovement } from '@hana-id/core/decode';
import type { MarkName } from './marks-register.ts';

export type TokenOrigin = 'official' | 'bridged' | 'wrapped';

/** How a listed token is shown. The logo and the name are apart: a logo switched off never changes the name. */
export interface TokenFace {
  readonly origin: TokenOrigin;
  /** Null: its letter. */
  readonly mark: MarkName | null;
  /** The coin it is, or is a copy or a form of: "USDC", "USDT", "ETH". */
  readonly coin: string;
  /** A copy's name in a row: "Bridged USDT", "Wrapped ETH". An official coin has its symbol. */
  readonly name: string;
}

const face = (origin: TokenOrigin, mark: MarkName, coin: string, name = origin === 'official' ? coin : `${origin === 'bridged' ? 'Bridged' : 'Wrapped'} ${coin}`): TokenFace => Object.freeze({ origin, mark, coin, name });
const USDC = face('official', 'usdc', 'USDC');
const EURC = face('official', 'eurc', 'EURC');
const XLM = face('official', 'stellar', 'XLM');
const BRIDGED_USDT = face('bridged', 'usdt', 'USDT');
const WRAPPED_NEAR = face('wrapped', 'near', 'NEAR');

/** A network as this file's tables write it: "evm:8453", "stellar:public", "near:testnet"; null for one it doesn't know. */
function networkKey(net: TokenNetwork): string | null {
  if (net.kind === 'evm') return `evm:${net.chainId}`;
  if (net.kind !== 'stellar') return `${net.kind}:${net.network}`;
  return net.networkPassphrase === STELLAR_MAINNET_PASSPHRASE ? 'stellar:public' : net.networkPassphrase === STELLAR_TESTNET_PASSPHRASE ? 'stellar:testnet' : null;
}

// Every USDC and EURC id below is on Circle's own list (developers.circle.com, read again 2026-12-23), but for the four
// Stellar contracts, which are those assets' own contracts (core's test derives each from the asset).
/**
 * The listed tokens, by network then id (an EVM address in lower case, any other id exactly). Not here: the tokens of the
 * test networks the pages' source doesn't name (test/auth/approval-double-check.test.ts); they keep their letter.
 */
export const TOKEN_FACES: Readonly<Record<string, Readonly<Record<string, TokenFace>>>> = {
  'evm:1': { '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': USDC, '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c': EURC },
  'evm:10': { '0x0b2c639c533813f4aa9d7837caf62653d097ff85': USDC },
  'evm:137': { '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': USDC },
  'evm:146': {
    '0x29219dd400f2bf60e5a23d13be72b486d4038894': USDC,
    '0x6047828dc181963ba44974801ff68e538da5eaf9': BRIDGED_USDT,
    // Minted by Sonic's Gateway bridge (core known-tokens.ts), not made on Sonic from its own coin.
    '0x50c42deacd8fc9773493ed674b675be577f2634b': face('bridged', 'ethereum', 'ETH', 'Wrapped ETH'),
    '0x039e2fb66102314ce7b64ce5ce3e5183bc94ad38': face('wrapped', 'sonic', 'S'),
  },
  'evm:8453': {
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': USDC,
    '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42': EURC,
    '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': BRIDGED_USDT,
  },
  'evm:42161': { '0xaf88d065e77c8cc2239327c5edb3a432268e5831': USDC, '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': BRIDGED_USDT },
  'evm:43114': { '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': USDC },
  'evm:11155111': { '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238': USDC, '0x08210f9170f89ab7658f0b5e3ff39b0e03c594d4': EURC },
  'evm:84532': { '0x036cbd53842c5426634e7929541ec2318f3dcf7e': USDC, '0x808456652fdb597867f38412077a9182bf77359f': EURC },
  'evm:80002': { '0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582': USDC },
  'stellar:public': {
    'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN': USDC,
    'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2': EURC,
    CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: USDC,
    CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV: EURC,
    CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: XLM,
  },
  'stellar:testnet': {
    'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5': USDC,
    'EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO': EURC,
    CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: USDC,
    CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ: EURC,
    CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: XLM,
  },
  'near:mainnet': { '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1': USDC, 'wrap.near': WRAPPED_NEAR },
  'near:testnet': { '3e2210e1184b45b64c8a434c0a7e7b23cc04ea7eb7a6c3c32520d03d4afcb8af': USDC, 'wrap.testnet': WRAPPED_NEAR },
  'solana:devnet': { '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': USDC, HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: EURC },
  'solana:mainnet': { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: USDC },
  'sui:testnet': { '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC': USDC },
  'sui:mainnet': { '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC': USDC },
};

/** A network's own logo; a test network has its main network's (the words beside it say it is a test network). */
const NETWORK_MARKS: Readonly<Record<string, MarkName>> = {
  'evm:1': 'ethereum',
  'evm:11155111': 'ethereum',
  'evm:17000': 'ethereum',
  'evm:560048': 'ethereum',
  'evm:8453': 'base',
  'evm:84532': 'base',
  'evm:42161': 'arbitrum',
  'evm:146': 'sonic',
  'stellar:public': 'stellar',
  'stellar:testnet': 'stellar',
  'near:mainnet': 'near',
  'near:testnet': 'near',
};

/** The networks' own coins that have a logo, with the symbol the window must be showing for it: ETH, S, XLM, NEAR. */
const COIN_MARKS: Readonly<Record<string, readonly [MarkName, string]>> = {
  'evm:1': ['ethereum', 'ETH'],
  'evm:10': ['ethereum', 'ETH'],
  'evm:8453': ['ethereum', 'ETH'],
  'evm:42161': ['ethereum', 'ETH'],
  'evm:11155111': ['ethereum', 'ETH'],
  'evm:17000': ['ethereum', 'ETH'],
  'evm:560048': ['ethereum', 'ETH'],
  'evm:84532': ['ethereum', 'ETH'],
  'evm:146': ['sonic', 'S'],
  'stellar:public': ['stellar', 'XLM'],
  'stellar:testnet': ['stellar', 'XLM'],
  'near:mainnet': ['near', 'NEAR'],
  'near:testnet': ['near', 'NEAR'],
};

const own = <T>(table: Readonly<Record<string, T>>, key: string | null): T | null => (key !== null && Object.hasOwn(table, key) ? (table[key] as T) : null);

/** How the listed token with exactly this id on exactly this network is shown, or null: any other token. */
export function tokenFace(net: TokenNetwork | null, id: string): TokenFace | null {
  const on = net === null ? null : own(TOKEN_FACES, networkKey(net));
  return on === null ? null : own(on, net?.kind === 'evm' ? id.toLowerCase() : id);
}

/** The logo of a network, or null. */
export const networkMark = (net: TokenNetwork | null): MarkName | null => (net === null ? null : own(NETWORK_MARKS, networkKey(net)));

/** The logo of a network's own coin, or null: only when the window shows it by the symbol that network's coin has. */
export function coinMark(net: TokenNetwork | null, shownSymbol: string): MarkName | null {
  const coin = net === null ? null : own(COIN_MARKS, networkKey(net));
  return coin !== null && coin[1] === shownSymbol ? coin[0] : null;
}

/** A token's name in a row: "USDC", "Bridged USDT", "Wrapped ETH". `symbol` (the list's own) for a token with no row here. */
export const faceName = (f: TokenFace | null, symbol: string): string => (f === null || f.origin === 'official' ? symbol : f.name);

/** Whether the token is a bridge's copy or a wrapped coin: it never reads "Real". */
export const isCopy = (f: TokenFace | null): boolean => f !== null && f.origin !== 'official';

/** What a copy is, for the folded details, up to its address: "This is USDT brought to Base by a bridge (", or null for any other token. */
export function copyLine(net: TokenNetwork, f: TokenFace | null): string | null {
  if (f === null || f.origin === 'official') return null;
  if (f.origin === 'wrapped') return `This is ${f.coin} in token form (`;
  const name = net.kind === 'evm' ? evmChainInfo(net.chainId)?.name : undefined;
  return `This is ${f.coin} brought ${name === undefined ? 'here' : `to ${name}`} by a bridge (`;
}

/** The one network a request is for, from its decoded content; null for one that names none, or that no list here has. */
export function requestNetwork(decoded: DecodedApproval): TokenNetwork | null {
  switch (decoded.kind) {
    case 'evm_tx':
    case 'evm_sponsored':
      return { kind: 'evm', chainId: decoded.chainId };
    case 'eip712':
      return decoded.chainId === null ? null : { kind: 'evm', chainId: decoded.chainId };
    case 'stellar_tx':
    case 'stellar_auth_entry':
      return { kind: 'stellar', networkPassphrase: decoded.networkPassphrase };
    case 'near_tx':
    case 'near_delegate':
      return { kind: 'near', network: decoded.network };
    case 'solana_tx':
      return { kind: 'solana', network: decoded.network };
    case 'sui_tx':
      return { kind: 'sui', network: decoded.network };
    default:
      return null;
  }
}

/**
 * The network a movement's token is on: the request's own, or, where the movement says it arrives on another
 * (`network`), that one. That name is one of core's own networks (the summary's writer takes it from the same table),
 * found here by exactly that name and only with the movement's family. Null when either doesn't fit: letters.
 */
export function movementNetwork(request: TokenNetwork | null, m: Pick<SummaryMovement, 'chain' | 'network'>): TokenNetwork | null {
  if (m.network === undefined) return request?.kind === m.chain ? request : null;
  // Sodax's hub is Sonic itself, named by its chain id (core's note on SODAX_HUB_DESTINATION).
  if (m.network === SODAX_HUB_DESTINATION.name) return m.chain === 'evm' ? { kind: 'evm', chainId: SODAX_HUB_DESTINATION.relayChainId } : null;
  const to = SODAX_NETWORKS.find((n) => n.name === m.network);
  if (to === undefined || to.kind !== m.chain) return null;
  if (to.kind === 'evm') return { kind: 'evm', chainId: to.chainId };
  if (to.kind === 'stellar') return { kind: 'stellar', networkPassphrase: to.networkPassphrase };
  return { kind: to.kind, network: 'mainnet' };
}
