// Journear's reviewed program calls (simpler approvals piece 6, piece C; D1078; the procedure in
// docs/program-review.md). A reviewed call is one function of a program on Journear's verified list
// (verified-contracts.ts), on one network, with the exact reading Journear does of it. It is the only kind of entry
// that takes the red "Journear can't check what this does" box off a program's own function (D1007): a program entry
// never does.
//
// The entries are Sodax's deposit into its spoke asset manager, one per source network and reading (Base, 8453,
// Stellar's public network, Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56 (a swap only), Avalanche 43114 and
// Ethereum 1 today; sodax-networks.ts), each read as a swap or as the USDC bridge by the shared reader
// (sodax-deposit.ts readSodaxDeposit). An entry covers what its network sends to any other network whose own entry of
// the same reading is live too (destinationCovered), so both ends of a route are reviewed. Pinned data built into the
// popup's bundle: a code release changes it, never D1, the API or a chain (no remote list, D44).
//
// SECURITY: an entry counts only once its review is recorded and signed (`review`: signed by PROGRAM_SIGNER, the Tech
// Lead, the only signer; the date, the note and its sha256; docs/program-review.md step 3) and nothing it waits on is
// open (`waitsOn`: the swap entries wait on Sodax's written answer S1). Until then the entry is treated as absent, by
// every caller, here: `liveReviewedCall` is the only way to an entry, and an unsigned or waiting one matches nothing,
// so the request reads exactly as it does today (red). At merge every entry is unsigned. A note can't change without
// test/reviewed-programs.test.ts failing (its sha256), and the window never reads the note itself.
//
// What a match gives is decided in sodaxReviewedReading below: a card only when the shared reader reads the deposit
// completely with the user's own wallets as the only receivers (ownAddresses, piece B: the vault's, with the signing
// chain's equal to the request's address), the amounts add up exactly, and the destination network's entry for that
// reading is live too; a red line (W7, W8) when the reading finds the money going to someone else; otherwise nothing.
//
// A swap with a partner fee (piece D, D1089) gets the card, with its "Fee" row, only when the entry's own review also
// covers the fee: its `fees` names exactly the intents implementation and code hash Journear read the fee lines from
// (SODAX_FEE_READING), which test/reviewed-programs.test.ts holds equal to the upgrade watch's record. Without that, or
// for any fee the reader doesn't read whole, the swap reads as today (red).
import type { OwnAddresses } from './protocol.ts';
import type { DecodedApproval } from './decode/request.ts';
import { SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS, type SodaxBridge, type SodaxDepositFacts, type SodaxNetwork, type SodaxNetworkId, type SodaxSwap, readSodaxDeposit, sodaxNetworkById, sodaxNetworkNamed } from './sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING, type ReviewedSodaxAsset, SODAX_HUB_ASSETS, type SodaxHubAsset } from './sodax-hub-assets.ts';
import type { ContractChain } from './verified-contracts.ts';

/**
 * The one person who signs a program review (the review procedure's "Who"): the Tech Lead. No one else signs, and an
 * agent never does.
 */
export const PROGRAM_SIGNER = 'Ting Tze Chuen' as const;
export type ProgramSigner = typeof PROGRAM_SIGNER;

/** The signed record of one reviewed call (the review procedure's step 3). */
export interface ProgramReview {
  /** Gathered or checked the evidence, read every source from its link, wrote or approved the note, and signs. */
  readonly signer: ProgramSigner;
  /**
   * An independent agent's re-read of the sources, in a few words (what it re-read and where its report is): an extra
   * check, never a signature. Optional; when present, a non-empty string. A record never names a second person.
   */
  readonly agentRecheck?: string;
  /** ISO date of the reads. */
  readonly date: string;
  /** The review note's path in Journear's repository (under its program-reviews folder, per partner and date). */
  readonly note: string;
  /** sha256 of the note's bytes, lowercase hex (test/reviewed-programs.test.ts checks it against the file). */
  readonly noteSha256: string;
  /** The decision file naming the entry and its signer (a "D" and its number). */
  readonly decision: string;
  /** What was reviewed, which must be the entry itself: its id, its program and its upgrade-watch records. */
  readonly entry: string;
  readonly program: string;
  readonly code: readonly string[];
  /**
   * A swap entry's review of the partner fee (piece D): the intents implementation and its runtime code hash the signer
   * read the fee lines from. The "Fee" row shows only when this is exactly SODAX_FEE_READING's; absent, or
   * different (Journear re-read another implementation since), and a swap with a fee stays red.
   */
  readonly fees?: { readonly implementation: string; readonly implementationCodeHash: string };
}

/**
 * The code Journear read the partner fee from: Sodax's intents contract on
 * Sonic, the implementation behind its proxy, read from its source as verified on Sonicscan (exact match). What the
 * reading found, by line of that source (Intents.sol, IntentDataLib.sol):
 * - `createIntent` pulls `inputAmount + fee` of the input token from the caller, the user's hub wallet (Intents.sol 145);
 * - `fillIntent` pays the solver `inputAmount` and, only on the fill that completes the intent, exactly `fee` to the
 *   fee entry's `receiver`, in the input token (242 to 251); all of the output goes to `dstAddress` (229); no cap, no
 *   fee of Sodax's or the solver's own, and nothing compares the fee with anything;
 * - `cancelIntent` pays the receiver its share for a part already filled and refunds the rest, fee included, to the
 *   intent's source address (184 to 196): with partial fills refused (the reader), nothing is filled before a cancel;
 * - in an array envelope (type 0) a fee entry is taken while the fee taken so far is fee 0 to the zero address
 *   (IntentDataLib.sol 93): the first entry that isn't all zero counts, so `[fee(0, 0), fee(x, r)]` pays `x` to `r`,
 *   and any later entry is ignored. The reader refuses every array;
 *   an unknown type byte is ignored by the contract (getData returns no fee, 84): the reader refuses it.
 * Any change of the implementation or its code (the upgrade watch, scripts/check-reviewed-programs.ts) means this no
 * longer describes what runs: the record and this pin must change together, and a review's `fees` must name the new
 * pin, so the row stays off until the Tech Lead has read the new code.
 */
export const SODAX_FEE_READING = Object.freeze({
  /** The upgrade watch's record of the program (scripts/lib/reviewed-programs-record.ts). */
  code: 'sodax-intents',
  proxy: '0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef',
  implementation: '0x6695855f185e917b593d29b49fffeca02df6b512',
  /** keccak256 of the implementation's runtime code, as read from two public Sonic providers on 2026-12-16. */
  implementationCodeHash: '0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd',
  /** The verified source (solc v0.8.33+commit.64118f21, optimizer 200 runs, EVM prague, no via-IR). */
  source: 'https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code',
  /** sha256 of the two source files read, as Sonicscan serves them (contracts/intents/). */
  sourceSha256: Object.freeze({
    'Intents.sol': '438bed5e4060c5ccab6f10adf66e3181eed83de4e323474a4609254b26d21539',
    'IntentDataLib.sol': 'cb90a33a4a4c8ba67ca344a98f8a60678baeb3dfdb5d5013812635ee9dfc2fb3',
  }),
  /** The day of the reads. */
  date: '2026-12-16',
});

/**
 * The checked-in review notes: each note's path in Journear's repository and the sha256 of its bytes. A review counts
 * only when its note is here with the same hash. The core tests check that this table is exactly the files under the
 * repository's program-reviews folder, read from disk. Empty: no note yet, so no review counts.
 */
export const PROGRAM_REVIEW_NOTES: Readonly<Record<string, string>> = Object.freeze({});

// S5 is docs/security.md open issue (u). Every route to a network needs that network's own entry live too
// (`destinationCovered`), so S5 on Ethereum's entries holds every route to Ethereum as well.
/**
 * An open question an entry waits on: S1, what happens to a swap that expires unfilled; S5, Ethereum's own asset
 * manager build, whose delivery calls a receiving contract's `hook(token, amount, data)` when the delivery carries data.
 */
export type ReviewedCallWait = 'S1' | 'S5';
/** The questions a network's entries wait on, besides S1 for every swap. */
const NETWORK_WAITS: Readonly<Partial<Record<SodaxNetworkId, readonly ReviewedCallWait[]>>> = Object.freeze({ ethereum: Object.freeze(['S5'] as const) });

export interface ReviewedProgramCall {
  /** `sodax-{network}-{reading}`: one entry per source network and reading. */
  readonly id: `sodax-${SodaxNetworkId}-${'swap' | 'bridge'}`;
  readonly partner: 'Sodax';
  /** The Sodax network the deposit is made on (sodax-networks.ts): `chain` is that network's. */
  readonly network: SodaxNetworkId;
  /** The one network the entry holds on: the same address elsewhere is not this entry. */
  readonly chain: ContractChain;
  /** The program, as verified-contracts.ts lists it on `chain` (test). */
  readonly program: string;
  /** The function, as its ABI or contract spec names it at the pinned SDK version. */
  readonly function: string;
  /**
   * How the shared reader must read the call for this entry to apply. What comes out may arrive on another network
   * only when that network's own entry of the same reading is live too (destinationCovered).
   */
  readonly reading: 'swap' | 'bridge';
  /** Where the address, role and call shape come from (https; packages at an exact version). */
  readonly sources: readonly string[];
  /**
   * The upgrade watch's records (scripts/lib/reviewed-programs-record.ts ids) of every contract the entry relies on: the
   * programs the reading names, the hub wallet's code, the hub assets and the vault it runs through, the asset manager
   * that delivers on the other chain, and the owner Safes.
   */
  readonly code: readonly string[];
  /** Questions still open: while any is, the entry is absent. */
  readonly waitsOn: readonly ReviewedCallWait[];
  /** The signed review, or null: unsigned, so absent. */
  readonly review: ProgramReview | null;
}

/**
 * A network that has entries: EVM and Stellar. Sui became a Sodax network in piece M5b (its deposit reader), with no
 * entry, no records and no place in any entry's destinations: those come with piece M5d (its entries, `ContractChain`
 * and records) after M5c (the upgrade watch's Sui records). Until then an entry on Sui is a build that doesn't load.
 */
type EntryNetwork = Exclude<SodaxNetwork, { readonly kind: 'sui' }>;
const entryNetwork = (id: SodaxNetworkId): EntryNetwork => {
  const n = sodaxNetworkById(id) as SodaxNetwork;
  if (n.kind === 'sui') throw new Error('Sodax entries: Sui has none yet (piece M5d)');
  return n;
};
/** Whether a network may be an entry's destination: not Sui until its records and entries exist (piece M5d). */
const hasEntries = (n: SodaxNetwork): n is EntryNetwork => n.kind !== 'sui';

/** A network's chain as the verified list keys it. */
const chainOfNetwork = (id: SodaxNetworkId): ContractChain => {
  const n = entryNetwork(id);
  return Object.freeze(n.kind === 'evm' ? { kind: 'evm', chainId: n.chainId } : { kind: 'stellar', networkPassphrase: n.networkPassphrase });
};
const programOf = (id: SodaxNetworkId): string => entryNetwork(id).assetManager;
const SODAX_TYPES = 'https://unpkg.com/@sodax/types@2.2.0/dist';
const SODAX_SDK = 'https://unpkg.com/@sodax/sdk@2.2.0/dist';
const SODAX_DEPLOYMENTS = 'https://docs.sodax.com/developers/deployments/mainnet';
const SODAX_INTENTS_DOC = 'https://docs.sodax.com/developers/technical-overview/intents';
// Every upgrade-watch record a reading relies on (scripts/lib/reviewed-programs-record.ts), so a change in any of them
// names the entry as affected: the asset manager the user's transaction goes to, the hub programs and the hub wallet's
// own code (which the factory names; added 2026-12-16 after a draft review), the hub asset tokens it may
// spend or pay out, the vault a bridge runs on, the asset manager that delivers on each other network, the message
// layer and its validators on each EVM network, the hub asset manager's settings (relay modes, token map), and who can
// change each (the owner Safe on each EVM network; the Stellar asset manager's record holds its own admin). The lists
// are built per destination from the network table, the hub-asset table and the vault's members, never by hand: a
// network added to them is in every entry that can deliver to it.
const HUB = [
  'sodax-hub-asset-manager',
  'sodax-hub-asset-manager-settings',
  'sodax-hub-wallet-factory',
  'sodax-hub-wallet',
  'sodax-message-layer-sonic',
  'sodax-message-validators-sonic',
  'sodax-owner-safe-sonic',
] as const;
const EVM_DEPOSIT = 'transfer(address,bytes,uint256,bytes)';
const STELLAR_DEPOSIT = 'transfer(from: address, token: address, amount: u128, to: bytes, data: bytes)';

/**
 * A network's own records: its asset manager, and on an EVM network the asset manager's own settings (its message
 * layer and rate limit, which the Safe re-points with no upgrade; PR 509's review), its rate-limit contract, its message
 * layer, its validators and its owner Safe.
 */
const spokeCode = (id: SodaxNetworkId): readonly string[] =>
  entryNetwork(id).kind === 'evm'
    ? [`sodax-asset-manager-${id}`, `sodax-asset-manager-settings-${id}`, `sodax-rate-limit-${id}`, `sodax-message-layer-${id}`, `sodax-message-validators-${id}`, `sodax-owner-safe-${id}`]
    : [`sodax-asset-manager-${id}`];
/** A hub asset token's record: `sodax-hub-asset-{network}-{symbol}`. */
const hubAssetCode = (h: SodaxHubAsset): string => `sodax-hub-asset-${h.network}-${h.symbol.toLowerCase()}`;
const hubAssetsOn = (id: SodaxNetworkId): readonly string[] => SODAX_HUB_ASSETS.filter((h) => h.network === id).map(hubAssetCode);
/**
 * The networks a reading from `from` may deliver to, in the table's order: for a swap every other network the
 * hub-asset table has a token on (the reviewed listing's), for the bridge every other network with a vault member.
 * Sui is left out until its entries exist (hasEntries; the reviewed listing doesn't have it either).
 */
const destinationsOf = (from: SodaxNetworkId, reading: 'swap' | 'bridge'): readonly SodaxNetworkId[] =>
  SODAX_NETWORKS.filter(hasEntries)
    .filter((n) => n.id !== from && (reading === 'swap' ? SODAX_HUB_ASSETS.some((h) => h.network === n.id) : SODAX_USDC_VAULT_MEMBERS.some((m) => m.network === n.id)))
    .map((n) => n.id);
/** An entry's upgrade-watch records: its own network's, the hub's, what it may spend or pay out, and each destination's. */
function codeOf(from: SodaxNetworkId, reading: 'swap' | 'bridge'): readonly string[] {
  const to = destinationsOf(from, reading);
  if (reading === 'swap') return [...spokeCode(from), 'sodax-intents', ...HUB, ...hubAssetsOn(from), ...to.flatMap(hubAssetsOn), ...to.flatMap(spokeCode)];
  const members = SODAX_USDC_VAULT_MEMBERS.filter((m) => hasEntries(sodaxNetworkById(m.network) as SodaxNetwork)).map((m) => SODAX_HUB_ASSETS.find((h) => h.network === m.network && h.hubAsset.toLowerCase() === m.hubAsset.toLowerCase()) as SodaxHubAsset);
  return [...spokeCode(from), ...HUB, 'sodax-usdc-vault', ...members.map(hubAssetCode), ...to.flatMap(spokeCode)];
}
/** One network's entry for one reading, unsigned (`review: null`); a swap waits on S1, Ethereum's entries on S5 too. */
function entryOf(network: SodaxNetworkId, reading: 'swap' | 'bridge'): ReviewedProgramCall {
  const evm = entryNetwork(network).kind === 'evm';
  return Object.freeze({
    id: `sodax-${network}-${reading}` as const,
    partner: 'Sodax' as const,
    network,
    chain: chainOfNetwork(network),
    program: programOf(network),
    function: evm ? EVM_DEPOSIT : STELLAR_DEPOSIT,
    reading,
    sources: Object.freeze(reading === 'swap' ? [SODAX_TYPES, SODAX_DEPLOYMENTS, SODAX_SDK, SODAX_INTENTS_DOC] : [SODAX_TYPES, SODAX_DEPLOYMENTS, SODAX_SDK]),
    code: Object.freeze([...codeOf(network, reading)]),
    waitsOn: Object.freeze([...(reading === 'swap' ? (['S1'] as const) : []), ...(NETWORK_WAITS[network] ?? [])]),
    review: null,
  });
}

/**
 * The entries, one per source network and reading. All are unsigned at merge (`review: null`), and the swaps also wait on S1: nothing here takes a
 * red box off until the Tech Lead has signed an entry in a later code release.
 */
export const REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = Object.freeze([
  entryOf('base', 'swap'),
  entryOf('base', 'bridge'),
  entryOf('stellar', 'swap'),
  entryOf('stellar', 'bridge'),
  entryOf('arbitrum', 'swap'),
  entryOf('arbitrum', 'bridge'),
  // Piece F4: BNB Chain has no bridge entry (no USDC in the vault's members, D1131 point 3).
  entryOf('optimism', 'swap'),
  entryOf('optimism', 'bridge'),
  entryOf('polygon', 'swap'),
  entryOf('polygon', 'bridge'),
  entryOf('bnb', 'swap'),
  entryOf('avalanche', 'swap'),
  entryOf('avalanche', 'bridge'),
  entryOf('ethereum', 'swap'),
  entryOf('ethereum', 'bridge'),
]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const ZERO_SHA256 = '0'.repeat(64);
const DECISION = /^D\d+$/u;
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Every key a review record may have (ProgramReview's): any other key, a `second` or a `reviewer` included, is no review. */
const REVIEW_KEYS: ReadonlySet<string | symbol> = new Set(['signer', 'agentRecheck', 'date', 'note', 'noteSha256', 'decision', 'entry', 'program', 'code', 'fees'] satisfies (keyof ProgramReview)[]);

/** Where an entry's review note must be: the partner's folder, named by the review's date and the entry's id. */
export const reviewNotePath = (entry: Pick<ReviewedProgramCall, 'id' | 'partner'>, date: string): string => `docs/program-reviews/${entry.partner.toLowerCase()}/${date}-${entry.id}.md`;

/**
 * Whether `review` is a whole signed record of `entry`: signed by PROGRAM_SIGNER, with no key but ProgramReview's (so
 * it names no second person: a `second` or `reviewer` field is refused), any `agentRecheck` a non-empty string (it never signs), an ISO date, the entry's own id, program
 * and upgrade-watch records, its note at `reviewNotePath` with a non-zero sha256 that `notes` (the checked-in notes,
 * PROGRAM_REVIEW_NOTES) holds for that path, and a decision. Anything less (null included) is no review.
 */
export function isSignedReview(review: ProgramReview | null | undefined, entry: ReviewedProgramCall, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): review is ProgramReview {
  if (review === null || review === undefined || typeof review !== 'object') return false;
  const recheck: unknown = review.agentRecheck;
  return (
    review.signer === PROGRAM_SIGNER &&
    Reflect.ownKeys(review).every((k) => REVIEW_KEYS.has(k)) &&
    (recheck === undefined || (typeof recheck === 'string' && recheck.trim() !== '')) &&
    typeof review.date === 'string' &&
    ISO_DATE.test(review.date) &&
    review.entry === entry.id &&
    typeof review.program === 'string' &&
    sameProgram(entry.chain, review.program, entry.program) &&
    Array.isArray(review.code) &&
    review.code.length === entry.code.length &&
    review.code.every((c, i) => c === entry.code[i]) &&
    review.note === reviewNotePath(entry, review.date) &&
    typeof review.noteSha256 === 'string' &&
    SHA256_HEX.test(review.noteSha256) &&
    review.noteSha256 !== ZERO_SHA256 &&
    hasOwn(notes, review.note) &&
    notes[review.note] === review.noteSha256 &&
    typeof review.decision === 'string' &&
    DECISION.test(review.decision)
  );
}

/** An entry counts only when signed by the Tech Lead and waiting on nothing (SECURITY above). */
export const isLiveReviewedCall = (e: ReviewedProgramCall, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): boolean => isSignedReview(e.review, e, notes) && e.waitsOn.length === 0;

const sameChain = (a: ContractChain, b: ContractChain): boolean => (a.kind === 'evm' && b.kind === 'evm' ? a.chainId === b.chainId : a.kind === 'stellar' && b.kind === 'stellar' ? a.networkPassphrase === b.networkPassphrase : false);
const sameProgram = (chain: ContractChain, a: string, b: string): boolean => (chain.kind === 'evm' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The live entries for one network and program (unsigned or waiting ones are absent). */
export function liveReviewedCalls(chain: ContractChain, program: string, list: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): ReviewedProgramCall[] {
  return list.filter((e) => isLiveReviewedCall(e, notes) && sameChain(e.chain, chain) && sameProgram(chain, e.program, program));
}

/** One side of a read Sodax deposit, as the card shows it: the token on its own network, from the hub-asset table. */
export interface SodaxCardSide {
  /** The Sodax network the token is on (sodax-networks.ts). */
  readonly network: SodaxNetworkId;
  /** The table's token: `native` (the chain's coin) or its id there (ERC-20 address, `CODE:ISSUER`). */
  readonly token: SodaxHubAsset['spoke'];
  readonly symbol: string;
  readonly decimals: number;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** A swap's partner fee, as the card's "Fee" row shows it: in the input token, to an account on Sodax's hub. */
export interface SodaxCardFee {
  /** In the input token's smallest unit: part of `send.amount`, never on top of it. */
  readonly amount: bigint;
  /** The fee entry's receiver on Sonic, EIP-55, whole. */
  readonly receiver: string;
  /** Above 1% of the whole deposit (`send.amount`): the amber line W9. */
  readonly high: boolean;
}

/** A Sodax deposit read completely by a live entry, with the user's own wallet as its only receiver. */
export interface SodaxReviewedCard {
  readonly kind: 'card';
  readonly entry: ReviewedProgramCall;
  /** Journear's own words for the window's title (cardTitle). */
  readonly title: string;
  /** The program the user's transaction goes to (the asset manager). */
  readonly program: string;
  /** The whole deposit: what leaves the user's account. */
  readonly send: SodaxCardSide;
  /** What comes out: a swap's minimum (`atLeast`), or a bridge's exact amount. */
  readonly get: SodaxCardSide & { readonly atLeast: boolean };
  /** The user's own address on `get.network`, where it arrives (bound by the reader). */
  readonly receiver: string;
  /** The user's own hub wallet on Sonic, the deposit's first stop. */
  readonly hubWallet: string;
  /** A swap's intent id and deadline (unix seconds), for the details. */
  readonly intentId?: bigint;
  readonly deadline?: bigint;
  /** A swap's partner fee, only when the entry's review covers fees (reviewCoversFees). */
  readonly fee?: SodaxCardFee;
}

/**
 * A Sodax deposit a live entry's network and program cover, whose money goes to someone else. `unchecked_chain`
 * (W7): what it pays out arrives on a chain Journear has no reading for. `someone_else` (W8): the hub wallet, the
 * intent's creator or source, or the receiver isn't the user's; `address` is the receiver, whole, when it decodes
 * canonically and is known.
 */
export interface SodaxReviewedRed {
  readonly kind: 'red';
  readonly entry: ReviewedProgramCall;
  readonly line: 'unchecked_chain' | 'someone_else';
  readonly address?: string;
}

export type SodaxReviewedReading = SodaxReviewedCard | SodaxReviewedRed;

export interface SodaxReviewedOptions {
  /** The user's own addresses (piece B's `ownAddresses`, as the window took them), or null: no card. */
  readonly own: OwnAddresses | null;
  /**
   * The window's clock (the device's): a swap's deadline is also held to at most an hour from it. The check that
   * counts is the vault's, on its server-corrected clock: it sends `own` only for a swap whose deadline is at most an
   * hour away (sodax-own-addresses.ts), and without `own` there is no card. A device clock that is off can only take a
   * card away, never give one.
   */
  readonly nowMs: number;
  /** The reviewed list; the default is the build's own. Only tests pass another. */
  readonly list?: readonly ReviewedProgramCall[];
  /** The checked-in review notes; the default is the build's own (PROGRAM_REVIEW_NOTES). Only tests pass another. */
  readonly notes?: Readonly<Record<string, string>>;
}

/** The reader's `why` for a swap to a chain it has no reading for (sodax-deposit.ts checkSwapIntent). */
const UNCHECKED_CHAIN_WHY = 'a swap to a chain the demo doesn’t list';
/** The reader's `why` for a receiver that is canonical but not the user's (sodax-deposit.ts ownRecipient). */
const NOT_YOURS_WHY = 'a recipient that isn’t yours';

const chainOf = (decoded: DecodedApproval): { chain: ContractChain; program: string | null } | null => {
  if (decoded.kind === 'evm_tx') return { chain: { kind: 'evm', chainId: decoded.chainId }, program: decoded.tx.to };
  if (decoded.kind === 'stellar_tx') {
    const ops = decoded.envelope.tx.operations;
    const op = ops[0];
    const program = ops.length === 1 && op?.type === 'invokeHostFunction' && op.hostFunction.type === 'invokeContract' ? op.hostFunction.contract : null;
    return { chain: { kind: 'stellar', networkPassphrase: decoded.networkPassphrase }, program };
  }
  return null;
};

const sideOf = (a: ReviewedSodaxAsset, amount: bigint): SodaxCardSide => ({ network: a.network, token: a.token, symbol: a.symbol, decimals: a.decimals, amount });
/** The table's row for `hubAsset` on `network`: a token is found by its hub asset, never by its symbol (two may share one). */
const hubAssetOn = (network: SodaxNetworkId, hubAsset: string): SodaxHubAsset | undefined => SODAX_HUB_ASSETS.find((h) => h.network === network && h.hubAsset.toLowerCase() === hubAsset.toLowerCase());

/**
 * Whether a live `entry`'s reading may show as a card when what comes out arrives on `to`: only when `to` is another
 * network and that network's own entry of the same reading is live too (`live`: every live entry of the list), so both
 * ends of the route have been reviewed. A payout on the entry's own network matches no entry and reads as today. The
 * one place the entry model is decided: a model where each entry lists its destinations replaces this function only.
 */
export function destinationCovered(entry: ReviewedProgramCall, to: SodaxNetwork, live: readonly ReviewedProgramCall[]): boolean {
  return to.id !== entry.network && live.some((e) => e.partner === entry.partner && e.network === to.id && e.reading === entry.reading);
}

/**
 * The window's title for a card, in Journear's own words approved by the Tech Lead: "Swap on Sodax" for a swap, and
 * "Move USDC to {network}" for the bridge, naming the network the USDC arrives on.
 */
export const cardTitle = (reading: ReviewedProgramCall['reading'], to: SodaxNetwork): string => (reading === 'swap' ? 'Swap on Sodax' : `Move USDC to ${to.name}`);

/**
 * What a live reviewed call makes of a decoded request (never throws): a card, a red line, or null for "read it as
 * today". Null for anything that isn't an EVM or Stellar transaction to a program a live entry lists on that exact
 * network, for a deposit with no hub calls, for any Sodax call the shared reader doesn't read, and for a complete
 * reading when the window has no `own` addresses (the card needs the window's own proof of the receiver).
 */
export function sodaxReviewedReading(decoded: DecodedApproval, signer: string, options: SodaxReviewedOptions): SodaxReviewedReading | null {
  try {
    return reviewed(decoded, signer, options);
  } catch {
    return null;
  }
}

function reviewed(decoded: DecodedApproval, signer: string, options: SodaxReviewedOptions): SodaxReviewedReading | null {
  const at = chainOf(decoded);
  if (!at || at.program === null) return null;
  const list = options.list ?? REVIEWED_PROGRAMS;
  const notes = options.notes ?? PROGRAM_REVIEW_NOTES;
  const entries = liveReviewedCalls(at.chain, at.program, list, notes);
  if (entries.length === 0) return null;
  const signingFamily = at.chain.kind;
  // Piece B: the signing chain's own address must be the one the request (and its digest) names.
  const own = options.own && (signingFamily === 'evm' ? options.own.evm : options.own.stellar) === signer ? options.own : null;
  // A partner fee is read (one fee entry, whole); whether it may show is the entry's review's (swapCard).
  const reading = readSodaxDeposit(decoded, signer, { listing: REVIEWED_SODAX_LISTING, receivers: own ? { wallets: own } : 'shown', nowMs: options.nowMs, fees: 'read' });
  const anyEntry = entries[0] as ReviewedProgramCall;
  if (reading.kind === 'unread' && reading.reason === 'wrong_destination') {
    if (reading.why === UNCHECKED_CHAIN_WHY) return { kind: 'red', entry: anyEntry, line: 'unchecked_chain' };
    if (reading.why === NOT_YOURS_WHY) {
      // The receiver is canonical (the reader checked its form before its owner): read it again only to show it whole.
      const shown = readSodaxDeposit(decoded, signer, { listing: REVIEWED_SODAX_LISTING, receivers: 'shown', nowMs: options.nowMs, fees: 'read' });
      const address = shown.kind === 'swap' ? shown.swap.recipient : shown.kind === 'bridge' ? shown.bridge.recipient : undefined;
      return { kind: 'red', entry: anyEntry, line: 'someone_else', ...(address !== undefined ? { address } : {}) };
    }
    return { kind: 'red', entry: anyEntry, line: 'someone_else' };
  }
  if (!own || (reading.kind !== 'swap' && reading.kind !== 'bridge')) return null;
  const entry = entries.find((e) => e.reading === reading.kind);
  if (!entry) return null;
  const live = list.filter((e) => isLiveReviewedCall(e, notes));
  return reading.kind === 'swap' ? swapCard(entry, at.program, reading, reading.swap, live) : bridgeCard(entry, at.program, reading, reading.bridge, live);
}

/**
 * Whether `entry`'s review covers a partner fee: its `fees` names exactly the implementation and code hash Journear read
 * the fee from (SODAX_FEE_READING), and the entry's upgrade-watch records include that program's. Only a swap entry's
 * review can; an entry that isn't live never gets this far.
 */
export function reviewCoversFees(entry: ReviewedProgramCall): boolean {
  const f = entry.review?.fees;
  return (
    entry.reading === 'swap' &&
    entry.code.includes(SODAX_FEE_READING.code) &&
    typeof f === 'object' &&
    f !== null &&
    typeof f.implementation === 'string' &&
    typeof f.implementationCodeHash === 'string' &&
    f.implementation.toLowerCase() === SODAX_FEE_READING.implementation &&
    f.implementationCodeHash.toLowerCase() === SODAX_FEE_READING.implementationCodeHash
  );
}

/** W9's threshold: a fee above 1% of the whole deposit (what "You send" shows). */
const isHighFee = (fee: bigint, sent: bigint): boolean => fee * 100n > sent;

/**
 * The network a card's reading delivers on, when the entry covers it (destinationCovered) and the deposit is the
 * entry's own network's; otherwise null (no card).
 */
function coveredDestination(entry: ReviewedProgramCall, d: SodaxDepositFacts<ReviewedSodaxAsset>, toChain: string, live: readonly ReviewedProgramCall[]): SodaxNetwork | null {
  const to = sodaxNetworkNamed(toChain);
  if (!to || d.asset.network !== entry.network || !destinationCovered(entry, to, live)) return null;
  return to;
}

/**
 * A swap's card, only when its amounts add up exactly: the approval is the whole deposit, and the intent's input and
 * its fee (when the entry's review covers fees) are all of it.
 */
function swapCard(entry: ReviewedProgramCall, program: string, d: SodaxDepositFacts<ReviewedSodaxAsset>, s: SodaxSwap, live: readonly ReviewedProgramCall[]): SodaxReviewedCard | null {
  const to = coveredDestination(entry, d, s.toChain, live);
  if (!to || d.extraNativeValue !== 0n || d.amount <= 0n) return null;
  // A fee is shown only under a review of the code that pays it; otherwise the swap is today's red.
  if (s.fee && !reviewCoversFees(entry)) return null;
  const fee = s.fee?.amount ?? 0n;
  // "You send" is the whole deposit: nothing of it may stay behind in the hub wallet unsaid. The contract pulls exactly
  // inputAmount + fee, so with a fee the two must add up to it; the input must be something (the contract divides by it).
  if (s.approved !== d.amount || s.inputAmount + fee !== s.approved || s.inputAmount <= 0n) return null;
  // The output by its hub asset, the one the reader read the minimum in: its symbol and decimals are that row's.
  const out = hubAssetOn(to.id, s.outputHubAsset);
  if (!out || out.symbol !== s.outputSymbol) return null;
  return {
    kind: 'card',
    entry,
    title: cardTitle('swap', to),
    program,
    send: sideOf(d.asset, d.amount),
    get: { network: out.network, token: out.spoke, symbol: out.symbol, decimals: out.decimals, amount: s.minOutputAmount, atLeast: true },
    receiver: s.recipient,
    hubWallet: d.hubWallet,
    intentId: s.intentId,
    deadline: s.deadline,
    ...(s.fee ? { fee: { amount: s.fee.amount, receiver: s.fee.receiver, high: isHighFee(s.fee.amount, d.amount) } } : {}),
  };
}

/** The USDC bridge's card: exactly the deposit arrives, on the destination network. */
function bridgeCard(entry: ReviewedProgramCall, program: string, d: SodaxDepositFacts<ReviewedSodaxAsset>, b: SodaxBridge, live: readonly ReviewedProgramCall[]): SodaxReviewedCard | null {
  const to = coveredDestination(entry, d, b.toChain, live);
  if (!to || d.extraNativeValue !== 0n || d.amount <= 0n) return null;
  // The two vault members by their own network: the deposit's, and the destination's; what arrives is the destination
  // member's own row, found by its hub asset.
  const side = SODAX_USDC_VAULT_MEMBERS.find((u) => u.network === to.id);
  const from = SODAX_USDC_VAULT_MEMBERS.find((u) => u.network === d.asset.network);
  const out = side && hubAssetOn(to.id, side.hubAsset);
  if (!out || !side || !from || out.decimals !== side.decimals || out.symbol !== b.symbol || from.hubAsset.toLowerCase() !== d.asset.sodaxHubAsset.toLowerCase()) return null;
  // Exact: the reader already refused any amount that doesn't convert to whole units of the destination.
  const delivered = (d.amount * 10n ** BigInt(18 - from.decimals)) / 10n ** BigInt(18 - side.decimals);
  return {
    kind: 'card',
    entry,
    title: cardTitle('bridge', to),
    program,
    send: sideOf(d.asset, d.amount),
    get: { network: out.network, token: out.spoke, symbol: out.symbol, decimals: out.decimals, amount: delivered, atLeast: false },
    receiver: b.recipient,
    hubWallet: d.hubWallet,
  };
}
