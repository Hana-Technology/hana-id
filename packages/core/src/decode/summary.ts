// The approval window's plain-language summary (D808–D812): one headline ("{App} wants to send 0.1 NEAR to
// bob.testnet"), a few plain lines, the network fee, and the warnings for requests that let someone spend the user's
// tokens, built only from the request the popup decoded itself (decode/request.ts). Never from text the partner page
// supplies: the app's name is a placeholder part (`{ kind: 'app' }`) the page fills with the vault's app name, and every
// other value comes from the signed bytes. Values a partner chose (addresses, account ids, method names, token ids) are
// `code` parts, shown as text in mono; a string that isn't display-safe is never put in a summary.
//
// `explainable` is false when Journear can't say in plain words what the request does (an unknown contract function,
// raw bytes, typed data it can't summarise, a Soroban call that isn't a token transfer or approval, more steps than it
// lists): the summary then states the risk in plain words, red where the unreadable part could move value or control
// with no visible bound, amber otherwise (D810). The popup's technical details always start folded (the Tech Lead's
// decision, D810); the user can always open them. Nothing here replaces a fact, it only says it plainly first.
//
// Token amounts: only a token on Journear's reviewed list (known-tokens.ts, D860: Circle's USDC and EURC where Circle
// lists them, wrapped NEAR, the Stellar asset contracts) gets a symbol and decimals, with a line saying it is the real
// one. Any other token's amount is "N units of an unlisted token" with a line saying Journear can't tell what that is
// worth: a contract's own symbol() or decimals() is the contract's claim, never read.
//
// Journear's reviewed NEAR calls (reviewed-near-calls.ts, D885): a request that is exactly one of them (the build's
// account for a reviewed contract, its method, the reviewed argument shape) reads in plain words, the contract named
// as checked by Journear, as the EVM demo check-in does (D854). Anything else reads as before.
import { isDisplaySafeLine } from '../display-safe.ts';
import { toHex } from '../bytes.ts';
import { KNOWN_TOKENS, type KnownTokenList, type SolanaTokenNetwork, type SuiTokenNetwork, type TokenNetwork, imitatedSymbolOn, knownToken } from '../known-tokens.ts';
import type { SolanaTokenSend } from '../solana/token.ts';
import { EVM_NATIVE_DECIMALS, STELLAR_MAINNET_PASSPHRASE, evmChainInfo } from '../networks.ts';
import type { NearAction } from '../near/codec.ts';
import { isNearAccountId } from '../addresses.ts';
import { type ContractChain, DEMO_CHECK_IN_NAME, STELLAR_TESTNET_PASSPHRASE, verifiedContract } from '../verified-contracts.ts';
import { isDemoCheckInCall } from '../demo-check-in.ts';
import { solanaSignInLines } from '../solana/message.ts';
import { suiSignInDomain } from '../sui/message.ts';
import type { SuiTokenSend } from '../sui/token.ts';
import { type ReviewedNearAccounts, type ReviewedNearCall, REVIEWED_NEAR_CONTRACTS, REVIEWED_STAMP_TITLES, reviewedNearCall, reviewedNearMessage } from '../reviewed-near-calls.ts';
import type { AbiValue } from './abi.ts';
import type { DecodedApproval } from './request.ts';
import type { NearNetwork } from '../approval.ts';
import type { DecodedEvmCall, DecodedEvmCallSite, DecodedEvmTx } from './evm.ts';
import { JsonNumber, type StrictJsonObject, parseStrictJson } from './json.ts';
import { isHashDecodedMessage, isSolanaSuiHashText, isStellarHashDecodedMessage } from './message.ts';
import { nearCodeHash, nearHash58, nearKeyText, nearMethodName } from './near.ts';
import { MuxedAccount } from '@stellar/stellar-base';
import type { StellarContractCall, StellarInvocation, StellarOperation, StellarScVal } from './stellar.ts';
import type { TypedDataStruct, TypedDataValue } from '../typed-data.ts';
import type { OwnAddresses } from '../protocol.ts';
import { type ReviewedProgramCall, type SodaxReviewedReading, sodaxReviewedReading } from '../reviewed-programs.ts';
import { sodaxNetworkById } from '../sodax-deposit.ts';

/**
 * One piece of a summary's text: plain words, the requesting app's name (filled in by the page from the vault's app
 * name), a value shown as code (an address, an account id, a contract), a value in bold (a verified contract's name),
 * or a user's own words quoted as they are stored (a reviewed call's message: one display-safe line, its length
 * bounded; the page sets it as text, isolated from the sentence's direction).
 */
export type SummaryPart =
  | string
  | { readonly kind: 'app' }
  | { readonly kind: 'code'; readonly text: string; readonly role?: IdRole }
  | { readonly kind: 'strong'; readonly text: string }
  | { readonly kind: 'quote'; readonly text: string };

/**
 * What an address, key or id in a sentence is: the page shows a long one by its short form in the sentence and
 * in full once, in its own labelled row ("To", "Who gets the permission", "Key", …). A code part without a role (a
 * method name, a token id, a sign-in domain, a network passphrase) is shown whole in the sentence, as before.
 */
export type IdRole = 'to' | 'from' | 'token' | 'collection' | 'spender' | 'permission' | 'owner' | 'key' | 'program' | 'account' | 'pool' | 'payer';
export type SummaryText = readonly SummaryPart[];

/** Why a warning is shown (stable, for tests and the page's classes). */
export type SummaryWarningCode =
  /** Journear can't explain the request in plain words. */
  | 'cannot_explain'
  /** A permission for someone else to spend a bounded amount of the user's tokens. */
  | 'spend_permission'
  /** A permission with no limit, or one so large it has no practical limit. */
  | 'unlimited_spend'
  /** A permission to move every item of an NFT collection (setApprovalForAll(true)). */
  | 'collection_operator'
  /** Typed data that calls itself Permit2 but isn't Permit2's contract. */
  | 'permit_lookalike'
  /** A new contract from code Journear can't read. */
  | 'contract_creation'
  /** A sign-in message for another site than the requesting page. */
  | 'sign_in_mismatch'
  /** Building the summary failed: the request is shown as unreadable. */
  | 'summary_failed'
  /** More steps than the summary lists, none of the left-out ones moving value. */
  | 'steps_not_listed'
  /** A control change, an approval or value to someone else that isn't in a line: named in its own red bullet. */
  | 'step_left_out'
  /** A NEAR call Journear doesn't recognise whose method name says it may move tokens (`transfer`, `withdraw`, …). */
  | 'may_move_tokens'
  /** Raw signing: Journear can't read what is signed at all. */
  | 'raw_signing'
  /** A sponsored EVM action that also sets the account up (its EIP-7702 authorization): the one-time setup note. */
  | 'account_setup'
  /** A relayed NEAR action that calls another account's contract: it acts as the user there. */
  | 'acts_as_you'
  /** A Stellar asset whose code is a listed token's (USDC) but whose issuer isn't the listed one: it may be a copy. */
  | 'token_lookalike'
  /** A reviewed Sodax call whose money goes to someone else (red). */
  | 'pays_someone_else'
  /** A reviewed Sodax call that pays out on a chain Journear has no reading for (red). */
  | 'receiver_unchecked'
  /** A reviewed Sodax swap whose partner fee is above 1% of what the user sends (amber, W9). */
  | 'high_fee';

export interface SummaryWarning {
  /** `danger`: red, the popup's strongest style; `warning`: amber. Both always visible, never folded. */
  readonly level: 'danger' | 'warning';
  readonly code: SummaryWarningCode;
  readonly text: SummaryText;
  /** One short line for this warning when it isn't the box's lead: its bullet. The full text otherwise. */
  readonly short?: SummaryText;
  /**
   * Why Journear can't check the request, in its own plain words ("it asks for an action Journear doesn't know"): the
   * page shows it in the fold, under "More details" (it was the bracket in the visible line). Never a risk of its own:
   * `lead` states the risk.
   */
  readonly reason?: SummaryText;
  /** With `reason`: `text` without the bracketed reason, the line the page shows. */
  readonly lead?: SummaryText;
  /**
   * What a screen reader reads for the bullet (`short`) instead, when the bullet names a value the page shows by a
   * short form it hides from screen readers: a whole sentence without the value, which is read in full in its own row
   * ("Journear doesn't know this program. It could take your money or tokens.").
   */
  readonly spoken?: SummaryText;
}

/**
 * One thing the request moves or allows, read exactly from the signed bytes (never an estimate). The
 * page shows it in its "What changes" card. Only a request whose movement Journear reads in full gets one; anything
 * else has none and reads as before.
 */
export interface SummaryMovement {
  /**
   * `out`: leaves the user's account; `in`: reaches it; `allow`: a permission for someone else to take it; `arrive`:
   * what reaches someone else in another asset than the user sends (a Stellar path payment to another account); `fee`:
   * a reviewed swap's partner fee, part of an `out` row's amount (not on top of it), to `counterparty`.
   */
  readonly direction: 'out' | 'in' | 'allow' | 'arrive' | 'fee';
  /** A bound rather than an exact amount: a Stellar path payment's "at most" (out) or "at least" (in). */
  readonly bound?: 'at_most' | 'at_least';
  /** The network family of the request. */
  readonly chain: 'evm' | 'stellar' | 'near' | 'solana' | 'sui';
  /**
   * What moves: the network's own coin (`symbol` "ETH", "XLM", "NEAR"), a token on Journear's reviewed list (its
   * symbol and its id), or a token that isn't (its id only: never a symbol the token claims).
   */
  readonly token:
    | { readonly kind: 'native'; readonly symbol: string }
    | { readonly kind: 'listed'; readonly symbol: string; readonly id: string }
    | { readonly kind: 'unlisted'; readonly id: string }
    /** A collectible (an NFT) of the collection `id`: the item `item`, or every item the user holds there (null). */
    | { readonly kind: 'collectible'; readonly id: string; readonly item: string | null };
  /**
   * The amount as the summary shows it ("25", "about 0.1", "5,000,000"; how many of a collectible item, "1" for a
   * single one); null for a permission with no limit, or for every collectible of a collection.
   */
  readonly amount: string | null;
  /** What follows the amount: the symbol, "units"/"unit" for an unlisted token, "item"/"items" for a collectible. */
  readonly unit: string;
  /** Who it goes to, or who may take it: the address, as in the signed request. */
  readonly counterparty: string;
  /** Always `exact` here: from the signed bytes. (An estimate would be another kind; none is built.) */
  readonly basis: 'exact';
  /** The request may take more than this (a program call that also sends coin: what else it does is unknown). */
  readonly maybeMore?: true;
  /** A permission with no (practical) limit. */
  readonly noLimit?: true;
  /** A permission that adds `amount` to what the spender may already take (`increaseAllowance`): "a further". */
  readonly further?: true;
  /**
   * `counterparty` is a program the request calls, not just an account: it gets the coin attached to a call, or tokens
   * or a collectible together with instructions (`ft_transfer_call`, `nft_transfer_call`). Its row says "Program".
   */
  readonly program?: true;
  /** A permission that can be used once (a Permit2 one-time transfer signature), not "now or later". */
  readonly once?: true;
  /**
   * A reviewed call: the network what reaches the user arrives on, when it isn't the request's own
   * ("Stellar" for a swap signed on Base). Its row says "On Stellar", and its "To" row shows the user's account whole.
   */
  readonly network?: string;
  /** A reviewed call: Journear's own name for the program `counterparty` is, from its verified list (never the request's). */
  readonly counterpartyName?: string;
  /**
   * A `fee` row: the `out` amount it is part of, as that row shows it with its unit ("10 USDC"), or null when that
   * amount is shown in words ("about …"), so the row says "Part of what you send".
   */
  readonly partOf?: string | null;
  /**
   * The row names no counterparty: a Sodax call in the mainnet demo, whose title names Sodax. A receiver that isn't the
   * user's own wallet, or that the window can't tell, is never left out this way: a warning names it.
   */
  readonly noWho?: true;
}

export interface ApprovalSummary {
  /** "{App} wants to …": the first thing the popup shows. */
  readonly headline: SummaryText;
  /** More plain lines (an amount in smallest units, what else a call sends, what a list of actions does). */
  readonly lines: readonly SummaryText[];
  /**
   * The network fee, as a row's value that starts with a capital: the most it can be ("Up to 0.000042 ETH"), or
   * that the user pays none (FREE_FEE: "Free. Sponsored by {App}."); null when the request costs no fee itself.
   */
  readonly fee: SummaryText | null;
  /**
   * The user pays no network fee: a sponsored action (this build's own relayer, checked by the decoder) or a relayed
   * NEAR action (whoever sends it pays, never the user). The page shows such a fee only in the folded details; a fee
   * row in the main view means the user pays it.
   */
  // D884.
  readonly freeFee?: true;
  /** The network the request is bound to, as a value ("Sepolia (test network)"), when the request names one. NEAR's line is the page's. */
  readonly network: SummaryText | null;
  /**
   * A relayed NEAR action that takes none of the user's NEAR and that Journear sees
   * moving none of their tokens: the page then drops the "NEAR leaving your account: None of your NEAR…" row, which
   * only repeated the fee row. It says nothing about what a call does with what the user keeps at the contract (the
   * amber acts-as-you line does); the window never says such a request costs nothing.
   */
  readonly noNearLeaves?: true;
  /**
   * The request is exactly one of Journear's reviewed NEAR calls: its headline and lines are the reviewed reading, and
   * the page leaves out the warnings that reading answers (a signed message's "proves to" lines).
   */
  readonly reviewed?: true;
  /**
   * The program a lone call uses, when the title is "use an unknown program" and so no sentence names it. The
   * page writes it out whole in a "Program" row under the title's boxes: the user can always see which program it is.
   */
  readonly programRow?: string;
  readonly warnings: readonly SummaryWarning[];
  /** False when Journear can't say what the request does: a risk warning says so (the details still start folded). */
  readonly explainable: boolean;
  /**
   * The steps (operations or actions, by index) whose own line is in view: the headline of a single-step request, or
   * a visible grouped line. A bullet repeating such a step's control change is dropped by the page.
   */
  readonly shownSteps?: readonly number[];
  /** What the request moves or allows, exactly; absent when Journear can't read it in full. */
  readonly movements?: readonly SummaryMovement[];
  // The signer is the Tech Lead.
  /**
   * What a Sodax call in the mainnet demo takes from the user, as raw values (DemoSodaxView `sends`): the silent test
   * run is compared with it (its `cardPromises`).
   */
  readonly takes?: readonly { readonly token: string | null; readonly units: bigint }[];
  /**
   * The request is exactly one of Journear's reviewed program calls, its review signed (a
   * Sodax swap or bridge read completely): what the window's details add about it. Absent otherwise.
   */
  readonly reviewedCall?: { readonly id: ReviewedProgramCall['id']; readonly hubWallet: string; readonly intentId?: bigint; readonly deadline?: bigint };
}

export interface SummaryContext {
  /** The user's own address on the request's chain (the vault's: EIP-55, G… StrKey or the NEAR implicit account id). */
  readonly address: string;
  /** The partner page's origin, as the vault pinned it (a sign-in message's domain is compared with its host). */
  readonly parentOrigin?: string;
  /** The build's accounts of Journear's reviewed NEAR contracts (none: no NEAR request reads as reviewed). */
  readonly reviewedNear?: ReviewedNearAccounts;
  /**
   * The page's clock (ms since 1970). Without it a Permit2 signature has no movement rows: whether it has already
   * expired can't be told.
   */
  readonly nowMs?: number;
  // `ownAddresses`: plan piece B; the signer is the Tech Lead.
  /**
   * Only with the build's switch on (`HanaEnv.reviewedPrograms`): read a request against Journear's
   * reviewed program calls (reviewed-programs.ts), with the user's own addresses as the vault sent them
   * (`ownAddresses`, null when it sent none). Needs `nowMs`. Absent: exactly as before. An entry whose review isn't
   * signed, or that waits on an open question, is absent (reviewed-programs.ts).
   */
  readonly reviewedPrograms?: { readonly own: OwnAddresses | null; readonly list?: readonly ReviewedProgramCall[]; readonly notes?: Readonly<Record<string, string>> };
  /**
   * A spender of the signer's own that the caller has worked out itself, never from the request (the staff demo on
   * Sonic: the user's own Sodax router wallet, mainnet-demo.ts sonicOwnRouterWalletSpender). Only an EVM transaction
   * on `chainId` whose call is an `approve` or `increaseAllowance` of one of `tokens` to exactly `address` names it, as
   * a verified contract is named: "{name} ({address}, checked by Journear)". Anything else reads as before.
   */
  readonly ownSpender?: OwnSpender;
  /** The request's Sodax call, as the staff mainnet demo's own assessment read it (mainnet-demo.ts demoSodaxView). */
  readonly demoSodax?: DemoSodaxView;
  /**
   * Accounts of Sodax's a limited permission to is part of an ordinary swap or bridge in the mainnet demo: such a
   * permission says it is Sodax's in its title, has its "You allow" row and no warning. One without a limit keeps its warning.
   */
  readonly demoSodaxSpenders?: readonly string[];
}

/** One amount of a listed token (its address or asset id) or of the network's coin (`token` null). */
export interface DemoSodaxAmount {
  readonly symbol: string;
  readonly decimals: number;
  readonly token: string | null;
  readonly amount: bigint;
}
/** A Sodax swap or bridge as the window shows it (SummaryContext.demoSodax). */
export interface DemoSodaxView {
  readonly chain: 'evm' | 'stellar';
  readonly sends: readonly DemoSodaxAmount[];
  /** What it does with it; null when Journear can't read that. */
  readonly route: {
    readonly title: string;
    /** The network it arrives on: its family, and its name when it isn't the request's own. */
    readonly chain: 'evm' | 'stellar' | 'solana' | 'sui';
    readonly network: string | null;
    readonly gets: DemoSodaxAmount & { readonly atLeast: boolean };
    readonly receiver: string;
    readonly receiverIs: 'user' | 'someone_else' | 'unknown';
    /** The partner fee, part of what is sent. */
    readonly fee: bigint | null;
  } | null;
  /** The first address the call names as paid or credited that isn't the user's own; null when there is none to name. */
  readonly paysOther: string | null;
}

/** A spender of the signer's own (SummaryContext.ownSpender). */
export interface OwnSpender {
  readonly chainId: number;
  readonly address: string;
  readonly name: string;
  /** The tokens (EVM addresses, any case) whose approval to `address` names it. */
  readonly tokens: readonly string[];
}

const APP = { kind: 'app' } as const;
const code = (text: string, role?: IdRole): SummaryPart => (role ? { kind: 'code', text, role } : { kind: 'code', text });
const strong = (text: string): SummaryPart => ({ kind: 'strong', text });

/**
 * A key, address or account id cut for a bullet, recognisably: a prefixed key keeps its prefix and the first and
 * last 4 characters ("ed25519:cGfH…izuN"); anything else longer than 16 characters its first 6 and last 4. The full
 * value is in the box's lead or in the details.
 */
export function shortId(text: string): string {
  const colon = text.indexOf(':');
  if (colon > 0 && colon < 12 && text.length - colon - 1 > 10) return `${text.slice(0, colon + 1)}${text.slice(colon + 1, colon + 5)}…${text.slice(-4)}`;
  return text.length > 16 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
}

/** A readable NEAR account name (`stamps.testnet`): shown whole in a sentence, never cut. */
const NEAR_NAMED = /^(?=.{2,64}$)(?!0x)[a-z0-9]+(?:[-_][a-z0-9]+)*(?:\.[a-z0-9]+(?:[-_][a-z0-9]+)*)+$/u;

/**
 * Whether a value in a sentence is shown by its short form, with the whole value in its own row: a long address,
 * key or id (what shortId cuts), never a readable NEAR name, which is shown whole as it is.
 */
export const isLongId = (text: string): boolean => shortId(text) !== text && !NEAR_NAMED.test(text);

/** Who a spender is, in a bullet: its whole address, after its name when verified, else marked "(not checked)". */
const spenderShort = (t: SummaryText): SummaryText => {
  const named = t.find((p) => typeof p !== 'string' && p.kind === 'strong');
  const c = t.find((p) => typeof p !== 'string' && p.kind === 'code');
  if (named && c) return [named, ' (', c, ')'];
  return c ? [c, ' (not checked)'] : t;
};

/** How strong a risk line is: red where the unreadable part could move value or control with no visible bound. */
export type RiskLevel = 'danger' | 'warning';

/**
 * The one shape of every "Journear can't check" line: what Journear can't do, an
 * optional short plain reason in brackets, the risk, and one ending. Red: "If you’re not sure, reject it."; amber:
 * "Approve only if you expected this from {App}." `reason` is Journear's own words, or parts with code values.
 */
export const RISK_END: Readonly<Record<RiskLevel, SummaryText>> = Object.freeze({ danger: ['If you’re not sure, reject it.'], warning: ['Approve only if you expected this from ', APP, '.'] });
const because = (reason?: string | SummaryText): SummaryText => (reason === undefined ? [] : [' (', ...(typeof reason === 'string' ? [reason] : reason), ')']);
const cannotCheck = (level: RiskLevel, code: SummaryWarningCode, reason: string | SummaryText | undefined, risk: string | null, short: SummaryText, what = 'Journear can’t check what this does', end: SummaryText = RISK_END[level]): SummaryWarning => ({
  level,
  code,
  text: [what, ...because(reason), '.', ...(risk ? [` ${risk}`] : []), ' ', ...end],
  short,
});

/** The risk line of a request Journear can't explain, written for someone who doesn't know Web3. */
export const cannotTell = (level: RiskLevel, reason?: string): SummaryWarning => {
  const w = cannotCheck(level, 'cannot_explain', reason, 'It could take your money or tokens.', ['Journear can’t check what it does', ...because(reason)]);
  // D974 (amends D810): the page shows the line without its bracketed reason, and the reason in the fold.
  return reason === undefined ? w : { ...w, reason: [reason], lead: cannotCheck(level, 'cannot_explain', undefined, 'It could take your money or tokens.', []).text };
};

/**
 * D978: the "can't check" line of a call Journear reads by its name on a program whose code it doesn't know (the
 * Tech Lead's wording, 2026-12-08, re-review of PR 234). As its box's lead it says the title is only what the program
 * claims. As a bullet (a red grant with no limit leads then) it is in full and names the program: a grant line can
 * name a reassuring spender ("… (checked by Journear)"), and the box must still say the program could take anything.
 */
const unknownProgramLine = (program: string): SummaryWarning => ({
  ...cannotCheck('danger', 'cannot_explain', undefined, 'The title is only what the program says it does. It could take your money or tokens.', ['Journear doesn’t know the program ', code(program, 'program'), '. It could take your money or tokens.']),
  // The bullet read aloud: the page hides the program's short form from screen readers (its row reads it in full), so
  // the sentence would have a gap ("the program . It could …").
  spoken: ['Journear doesn’t know this program. It could take your money or tokens.'],
});

/**
 * A message Journear can't read (not plain text): it can't say what signing it does. One amber box above the message
 * says it and where the raw form is (the Tech Lead's decision 2026-11-23, D886's note: it replaced this line's earlier
 * "Journear can’t check what this does (the message isn’t readable text). …" and the window's own line under it).
 */
const UNREADABLE_MESSAGE_LEAD = 'Journear can’t read this message, so it’s shown below in its raw form';
const unreadableMessage = (): SummaryWarning => cannotCheck('warning', 'cannot_explain', undefined, null, ['Journear can’t read the message'], UNREADABLE_MESSAGE_LEAD);

/**
 * Steps the summary's lines leave out: red when any of them moves or grants value or changes control, amber
 * otherwise. `n` is how many steps the request has; `hidden` how many aren't in a line.
 */
const stepsNotListed = (n: number, hidden: number, level: RiskLevel): SummaryWarning =>
  cannotCheck(
    level,
    'steps_not_listed',
    `it does ${n} things at once and not all are listed here`,
    level === 'danger' ? 'Some of the steps left out move money or tokens, or change who controls your account.' : null,
    [`${hidden} other ${hidden === 1 ? 'step isn’t' : 'steps aren’t'} listed here${level === 'danger' ? ' (some move money or tokens)' : ''}`],
    'Journear can’t check everything this does',
  );

/** The worse of two levels. */
const worse = (a: RiskLevel | null, b: RiskLevel): RiskLevel => (a === 'danger' || b === 'danger' ? 'danger' : 'warning');

/**
 * Allowances at or above this, of a token Journear doesn't know, have no practical limit: 10^27 of its smallest units is
 * a billion whole tokens even at 18 decimals, and below 2^96 (the max of a 96-bit balance, which some tokens use as
 * "unlimited"). For a pinned token the line is a trillion whole tokens (PINNED_UNLIMITED_WHOLE), more than its supply.
 */
export const PRACTICALLY_UNLIMITED = 10n ** 27n;
/** A pinned token's allowance above this many whole tokens has no practical limit. */
export const PINNED_UNLIMITED_WHOLE = 10n ** 12n;
/** Extra lines (what an authorization also allows) listed before "…and N more". */
export const MAX_SUMMARY_STEPS = 5;
/** At most this many lines say what a request with several steps does, grouped. */
export const MAX_GROUP_LINES = 4;

/** Permit2's canonical contract (the same address on every chain). */
export const PERMIT2_ADDRESS = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

const ZERO_ADDRESS = /^0x0{40}$/iu;
const UINT256_MAX = 2n ** 256n - 1n;
const UINT160_MAX = 2n ** 160n - 1n;
const I128_MAX = 2n ** 127n - 1n;

/** A decimal string with its whole part grouped by thousands: "1234567.5" → "1,234,567.5". */
export const groupDigits = (n: string): string => n.replace(/^(-?)(\d+)/u, (_, sign: string, whole: string) => sign + whole.replace(/\B(?=(\d{3})+$)/gu, ','));

/** Whether an amount leaves the user (shown rounded up) or reaches them (shown rounded down). */
export type AmountDirection = 'out' | 'in';
/** Amounts are shown with at most this many decimals; the exact figure is in the details. */
export const SHOWN_DECIMALS = 6;

/**
 * An amount as the summary shows it: exact when it has at most SHOWN_DECIMALS decimals; "less than 0.000001"
 * below that (never 0 for a non-zero amount); otherwise "about N", rounded up when it leaves the user and down when it
 * reaches them, so the shown figure never understates what goes or overstates what comes. Grouped by thousands.
 */
export function displayUnits(value: bigint, decimals: number, dir: AmountDirection = 'out'): string {
  if (value <= 0n || decimals <= SHOWN_DECIMALS) return groupDigits(formatTokenUnits(value, decimals));
  const step = 10n ** BigInt(decimals - SHOWN_DECIMALS);
  if (value < step) return dir === 'out' ? `less than ${formatTokenUnits(1n, SHOWN_DECIMALS)}` : `a tiny amount (less than ${formatTokenUnits(1n, SHOWN_DECIMALS)})`;
  const rem = value % step;
  if (rem === 0n) return groupDigits(formatTokenUnits(value, decimals));
  return `about ${groupDigits(formatTokenUnits(dir === 'out' ? value - rem + step : value - rem, decimals))}`;
}

/**
 * "up to {amount}" for a bound, read plainly: an amount below the shown precision is "less than 0.000001 …" (never "up to
 * less than"), and one rounded up ("about N", out) is "up to N" (the rounded-up figure is still an upper bound). `shown`
 * is displayUnits' text, with its unit after it.
 */
export function upTo(shown: string): SummaryText {
  if (shown.startsWith('less than ')) return [strong(shown)];
  return ['up to ', strong(shown.startsWith('about ') ? shown.slice('about '.length) : shown)];
}

/** A text as a row's value: its first letter a capital ("up to 0.1 ETH" → "Up to 0.1 ETH"). */
export function rowValue(t: SummaryText): SummaryText {
  const [first, ...rest] = t;
  if (first === undefined) return t;
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  if (typeof first === 'string') return [cap(first), ...rest];
  return first.kind === 'strong' ? [strong(cap(first.text)), ...rest] : t;
}

/** A text as a sentence: one full stop at its end, never two (a line that already ends with one keeps it). */
const sentence = (t: SummaryText): SummaryText => {
  const last = t[t.length - 1];
  return typeof last === 'string' && /[.!?]$/u.test(last) ? t : [...t, '.'];
};

/** A SOL amount (lamports, 9 decimals) as the summary shows it. */
export const solDisplay = (lamports: bigint, dir: AmountDirection = 'out'): string => `${displayUnits(lamports, 9, dir)} SOL`;

// Solana phase 1.
/** The Solana network as the window names it: devnet. */
export const SOLANA_DEVNET_LABEL = 'Solana (test network)';

// The Tech Lead's words, 2026-12-18.
/** Solana mainnet as the window names it. */
export const SOLANA_MAINNET_LABEL = 'Solana mainnet';

/** The window's network row for a Solana transaction, by the network its approval context names. */
export const solanaNetworkLabel = (network: SolanaTokenNetwork): string => (network === 'mainnet' ? SOLANA_MAINNET_LABEL : SOLANA_DEVNET_LABEL);

/** A SUI amount (MIST, 9 decimals) as the summary shows it. */
export const suiDisplay = (mist: bigint, dir: AmountDirection = 'out'): string => `${displayUnits(mist, 9, dir)} SUI`;

// Sui phase 1.
/** The Sui network as the window names it: testnet. */
export const SUI_TESTNET_LABEL = 'Sui (test network)';

// The Tech Lead's words, 2026-12-18.
/** Sui mainnet as the window names it. */
export const SUI_MAINNET_LABEL = 'Sui mainnet';

/** The window's network row for a Sui transaction, by the network its approval context names. */
export const suiNetworkLabel = (network: SuiTokenNetwork): string => (network === 'mainnet' ? SUI_MAINNET_LABEL : SUI_TESTNET_LABEL);

/** A NEAR amount as the summary shows it. */
export const nearDisplay = (yocto: bigint, dir: AmountDirection = 'out'): string => `${displayUnits(yocto, 24, dir)} NEAR`;

/** `value` with `decimals` decimal places, trailing zeros trimmed: formatTokenUnits(1500000n, 6) = "1.5". */
export function formatTokenUnits(value: bigint, decimals: number): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = decimals === 0 ? '' : (abs % base).toString().padStart(decimals, '0').replace(/0+$/u, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

// ---- tokens and spenders ----

interface KnownToken {
  readonly symbol: string;
  readonly decimals: number;
}

/** A token (never a collectible) on Journear's reviewed list (known-tokens.ts) for exactly this id there, or null. */
const listedToken = (net: TokenNetwork, id: string, list: KnownTokenList = KNOWN_TOKENS): KnownToken | null => {
  const t = knownToken(net, id, list);
  return t && t.kind === 'token' ? t : null;
};

/** A token on the reviewed list for this EVM chain, by address (any case), or null: never a collectible. `list` is for tests. */
export const knownEvmToken = (chainId: number, address: string, list: KnownTokenList = KNOWN_TOKENS): KnownToken | null => listedToken({ kind: 'evm', chainId }, address, list);

/** A Stellar asset (`CODE:ISSUER`) or asset contract (C…) on the reviewed list for this network, exactly, or null. */
export const knownStellarToken = (networkPassphrase: string, id: string): KnownToken | null => listedToken({ kind: 'stellar', networkPassphrase }, id);

/** A NEAR token contract on the reviewed list for this network, exactly, or null. */
export const knownNearToken = (network: 'testnet' | 'mainnet', account: string): KnownToken | null => listedToken({ kind: 'near', network }, account);

// Solana phase 3.
/** A Solana mint on the reviewed list for this cluster, exactly, or null (devnet: USDC and EURC). `list` is for tests. */
export const knownSolanaToken = (network: SolanaTokenNetwork, mint: string, list: KnownTokenList = KNOWN_TOKENS): KnownToken | null => listedToken({ kind: 'solana', network }, mint, list);

// Sui phase 3.
/** A Sui coin type (as Sui prints it) on the reviewed list for this network, exactly, or null (testnet: USDC). `list` is for tests. */
export const knownSuiToken = (network: SuiTokenNetwork, coinType: string, list: KnownTokenList = KNOWN_TOKENS): KnownToken | null => listedToken({ kind: 'sui', network }, coinType, list);

/**
 * D978: whether Journear knows the code at this contract on this network: an entry of its reviewed token list (D860)
 * or of its verified contracts (verified-contracts.ts), for exactly this id there. Any other contract's code is
 * unknown, so a function name a call uses there (an ERC-20 `transfer`, a NEP-141 `ft_transfer`, a SEP-41 `transfer`)
 * is only what the contract claims: it can do anything an unknown call can, and its window is never quieter than an
 * unknown call's.
 */
const knownContract = (net: TokenNetwork, id: string): boolean => knownToken(net, id) !== null || ((net.kind === 'evm' || net.kind === 'stellar') && verifiedContract(net, id) !== null);

/**
 * The line beside an amount of a listed token, with the token's id (whole in its row): the symbol is
 * Journear's, from its reviewed list, never the token's own claim.
 */
// It speaks about the token only, never the request (a reviewer's point: under a red permission warning, "checked by
// Journear" read as if the request was checked).
export const realTokenLine = (id: string, token: KnownToken): SummaryText => [`This is the real ${token.symbol} token (`, code(id, 'token'), ').'];

/**
 * A Stellar asset whose code is a listed token's on this network but whose issuer isn't the listed one. The code
 * is the asset's own (in the signed request, as every wallet shows it), not something read from a contract.
 */
const lookalikeToken = (symbol: string, asset: string): SummaryWarning => ({
  level: 'warning',
  code: 'token_lookalike',
  text: [`This is not the ${symbol} Journear knows (`, code(asset, 'token'), '). It may be a copy.'],
  short: [`Not the ${symbol} Journear knows: it may be a copy`],
});

/** The token lines and warnings of the Stellar request being summarised (set by stellarTx and stellarAuth). */
interface TokenNotes {
  readonly passphrase: string;
  readonly lines: SummaryText[];
  readonly warnings: SummaryWarning[];
}
let tokenNotes: TokenNotes | null = null;
const noteOnce = (into: SummaryText[], line: SummaryText): void => {
  const k = JSON.stringify(line);
  if (!into.some((x) => JSON.stringify(x) === k)) into.push(line);
};
/** Runs `f` with `notes` as the request's token notes (summaries are built synchronously, so one at a time). */
function withTokenNotes<T>(notes: TokenNotes, f: () => T): T {
  const before = tokenNotes;
  tokenNotes = notes;
  try {
    return f();
  } finally {
    tokenNotes = before;
  }
}

/** "5 USDC", or "1,000 units of an unlisted token" when the token isn't on the pinned list. */
function amountOf(amount: bigint, token: KnownToken | null, dir: AmountDirection = 'out'): SummaryText {
  return token ? [strong(`${displayUnits(amount, token.decimals, dir)} ${token.symbol}`)] : [strong(groupDigits(amount.toString())), ` ${units(amount)} of an unlisted token`];
}

/** "unit" or "units". */
const units = (n: bigint): string => (n === 1n ? 'unit' : 'units');

/**
 * The line under an amount of a token Journear doesn't know: it can't say what the units are worth, and what
 * to do. The token's address stays in view here.
 */
const unlistedLine = (amount: bigint | null, contract: string, nft = false): SummaryText => [
  'Journear doesn’t know this token (',
  code(contract, 'token'),
  amount === null ? '), so it can’t tell what these units are worth.' : `), so it can’t tell what ${groupDigits(amount.toString())} ${units(amount)} ${amount === 1n ? 'is' : 'are'} worth.`,
  ...(nft && amount !== null ? [` If it’s a collectible, this moves item no. ${amount} instead.`] : []),
  ' Check the amount in ',
  APP,
  ' first.',
];

/** Whether an allowance has no practical limit (see PRACTICALLY_UNLIMITED). */
const unlimited = (amount: bigint, token: KnownToken | null): boolean => amount >= PRACTICALLY_UNLIMITED || (token !== null && amount > PINNED_UNLIMITED_WHOLE * 10n ** BigInt(token.decimals));

/** "USDC", or "tokens from 0x… (an unlisted token)". */
function tokenName(contract: string, token: KnownToken | null): SummaryText {
  return token ? [token.symbol] : ['tokens from ', code(contract, 'token'), ' (an unlisted token)'];
}

/** For a listed token named by its symbol: which contract that is, so the contract is always in view. */
const tokenContractLine = (contract: string, token: KnownToken): SummaryText => realTokenLine(contract, token);

/**
 * Who would be allowed to take: a verified contract by name, else its address, said to be unchecked. `approved`: for
 * an `approve` or `increaseAllowance` (the only calls that may name it), its token and the signer's own spender
 * (SummaryContext.ownSpender), named only on its own chain, for its own address and one of its tokens.
 */
function spenderOf(chain: ContractChain | null, address: string, approved?: { readonly token: string; readonly own: OwnSpender | undefined }): SummaryText {
  const own = approved?.own;
  if (own && approved && chain?.kind === 'evm' && chain.chainId === own.chainId && sameEvm(address, own.address) && own.tokens.some((t) => sameEvm(t, approved.token))) return [strong(own.name), ' (', code(address, 'spender'), ', checked by Journear)'];
  const v = chain ? verifiedContract(chain, address) : null;
  if (v) return [strong(v.name), ' (', code(address, 'spender'), ', checked by Journear)'];
  if (ZERO_ADDRESS.test(address)) return [code(address, 'spender'), ' (an address no one controls)'];
  return [code(address, 'spender'), ' (not checked by Journear)'];
}

/**
 * A spender that starts a sentence: a name with its first letter as a capital (the signer's own spender's name begins
 * "your"; every verified contract's name already begins with a capital). Mid-sentence ("Lets …") it is as it is.
 */
const sentenceStart = (t: SummaryText): SummaryText => {
  const [first, ...rest] = t;
  return first !== undefined && typeof first !== 'string' && first.kind === 'strong' ? [strong(first.text.charAt(0).toUpperCase() + first.text.slice(1)), ...rest] : t;
};

/**
 * The warning for a permission to spend the user's tokens (ERC-20 approve and increaseAllowance, EIP-2612 and Permit2
 * signatures, a Soroban token's approve). The caller handles 0 (a revoke: no warning). At or above
 * PRACTICALLY_UNLIMITED (or the type's max): the red "no limit" warning; below it, the amber one with the amount.
 * `nftToo`: ERC-20's and ERC-721's approve share one selector, so for a token Journear doesn't know the amount may be
 * an NFT's item number.
 */
function spendWarning(spender: SummaryText, contract: string, token: KnownToken | null, amount: bigint, typeMax: bigint, opts: { more?: boolean; nftToo?: boolean; via?: string; once?: boolean; owner?: string } = {}): SummaryWarning {
  const lead = sentenceStart(spender);
  const via = opts.via ? ` ${opts.via}` : '';
  // `owner`: the tokens are someone else's (a Soroban approve `from` another account): never "your".
  const yours: SummaryText = opts.owner ? ['the ', ...tokenName(contract, token), ' held by ', code(opts.owner, 'owner')] : token ? [`your ${token.symbol}`] : ['your ', ...tokenName(contract, token)];
  if (unlimited(amount, token)) {
    // D974's second pass (it was "This lets {spender} take all your {token}, now or later, with no limit. Approve only
    // if you trust them completely."): the limit first, as the box's bold lead, then who, what and when, and the advice.
    const how = amount >= typeMax ? 'No limit.' : 'No real limit.';
    return {
      level: 'danger',
      code: 'unlimited_spend',
      text: [how, ' ', ...lead, ' could take all ', ...yours, via, opts.once ? '.' : ', now or later.', ' Approve only if you trust them completely.'],
      short: ['Lets ', ...spenderShort(spender), ' take all ', ...yours, via],
    };
  }
  const much: SummaryText = token && !opts.owner ? [strong(`${displayUnits(amount, token.decimals)} ${token.symbol}`), ' from your account'] : [strong(token ? displayUnits(amount, token.decimals) : groupDigits(amount.toString())), token ? ' of ' : ` ${units(amount)} of `, ...yours];
  const nft = opts.nftToo && !token ? [` If it’s a collectible, it lets them take your item no. ${amount} instead.`] : [];
  const bound: SummaryText = opts.more ? [' take a further ', ...much] : much[0] && typeof much[0] !== 'string' && much[0].kind === 'strong' ? [' take ', ...upTo(much[0].text), ...much.slice(1)] : [' take up to ', ...much];
  // D974's second pass: one sentence (it was "This lets {spender} take up to {amount} from your account. The permission
  // lasts until they've used it all or you cancel it elsewhere.").
  const lasts: SummaryText = opts.once ? ['.'] : [', until they’ve used it all or you cancel it elsewhere.'];
  return { level: 'warning', code: 'spend_permission', text: [...lead, ' can', ...bound, via, ...lasts, ...nft], short: ['Lets ', ...spenderShort(spender), ` take ${opts.more ? 'a further ' : 'up to '}`, ...much, via] };
}

// ---- EVM ----

const abiAddr = (v: AbiValue | undefined): string | null => (v?.kind === 'address' ? v.value : null);
const abiUint = (v: AbiValue | undefined): bigint | null => (v?.kind === 'uint' ? v.value : null);
const abiBool = (v: AbiValue | undefined): boolean | null => (v?.kind === 'bool' ? v.value : null);
const sameEvm = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function evmNative(chainId: number, wei: bigint): string {
  const info = evmChainInfo(chainId);
  return info ? `${displayUnits(wei, EVM_NATIVE_DECIMALS)} ${info.nativeSymbol}` : `${displayUnits(wei, EVM_NATIVE_DECIMALS)} of this network’s coin`;
}

/** The network by its plain name ("Base Sepolia (test network)"); its number is in the details only. */
function evmNetwork(chainId: number): SummaryText {
  const info = evmChainInfo(chainId);
  // An unknown network keeps its number in view, so two of them never look the same.
  return info ? [info.label] : [`A network Journear doesn’t know (no. ${chainId})`];
}

/** "your account" when `address` is the user's, else the address as code. */
const evmWho = (address: string, me: string, role: IdRole = 'to'): SummaryText => (sameEvm(address, me) ? ['your account'] : [code(address, role)]);

interface Draft {
  headline: SummaryText;
  lines: SummaryText[];
  warnings: SummaryWarning[];
  explainable: boolean;
  /** D978: a call Journear reads by its function's name, to a contract whose code it doesn't know (not explainable). */
  unknownCode?: true;
  /**
   * D1011: set on a call to a program Journear doesn't know whose line says only "use the program …" (what it sends
   * with the call, for the title). Alone in a request, its title is "use an unknown program" (aloneCall).
   */
  plainUse?: SummaryText;
}

/** What evmCall reads of a call: an EVM transaction's (DecodedEvmTx) or a sponsored batch's (DecodedEvmCallSite). */
type EvmCallInput = { readonly to: string | null; readonly value: bigint; readonly data: string; readonly selector: string | null; readonly call: DecodedEvmCall | null };

/**
 * Journear's demo check-in (D854), in plain words: only for exactly the pinned contract on this chain, exactly
 * `checkIn()` and no value (isDemoCheckInCall); its name and address stay in view, as a verified contract's do.
 */
const demoCheckIn = (to: string, inBatch = false): Draft => ({
  headline: [APP, ' wants to check you in'],
  // In a batch the reassurance is about the check-in alone: the other steps say what they do.
  lines: [[inBatch ? 'This is Journear’s demo check-in. The check-in itself doesn’t move any money or tokens.' : 'This is Journear’s demo check-in. It doesn’t move any money or tokens.'], ['It uses ', strong(DEMO_CHECK_IN_NAME), ' (', code(to, 'program'), ', checked by Journear).']],
  warnings: [],
  explainable: true,
});

/**
 * D978: a call Journear reads by its function name (decodeCall) to a contract whose code it doesn't know
 * (knownContract) gets what a call it can't read gets: the red "can't check" line first, not explainable. Its reading
 * (title, lines, spend and collection warnings) stays, as what the call says it does; its card is an unknown call's
 * (exactMovement). The same name on a listed token or a verified contract reads as before.
 */
function evmCall(chainId: number, tx: EvmCallInput, me: string, own?: OwnSpender): Draft {
  const d = evmCallReading(chainId, tx, me, own);
  // A reading that is already not explainable already has its red line (multicall, a long batch).
  if (tx.call === null || tx.to === null || !d.explainable || knownContract({ kind: 'evm', chainId }, tx.to)) return d;
  // D1011: a function read only by its name ("use the program …") claims nothing in its title or line, so its red
  // line is the plain one, as a function Journear doesn't know gets: nothing about the title.
  return { ...d, warnings: withClaimLine(d.warnings, d.plainUse === undefined ? unknownProgramLine(tx.to) : cannotTell('danger')), explainable: false, unknownCode: true };
}

/**
 * D1011: a call that is the whole request. To a program Journear doesn't know, with nothing Journear can say but
 * "use the program …", the title is "use an unknown program": no address and no function name (a name is whatever
 * the program's author chose; it is in the details). No sentence names the program then, so the summary carries it
 * (`programRow`) and the page writes it out whole in its "Program" row, where the title's row was.
 * In a batch the line keeps the program's short address (two programs must be told apart).
 */
function aloneCall(draft: Draft, to: string | null): Draft & { programRow?: string } {
  const { plainUse, ...d } = draft;
  if (plainUse === undefined || to === null) return d;
  return { ...d, headline: [APP, ' wants to use an unknown program', ...plainUse], programRow: to };
}

/** The red grants that lead a box over a contract Journear doesn't know (review of PR 234). */
const RED_GRANTS: ReadonlySet<SummaryWarningCode> = new Set(['unlimited_spend', 'collection_operator']);

/**
 * D978: a request's warnings with the "can't check" line of a contract whose code Journear doesn't know. After the
 * review of PR 234 (the Tech Lead's decision, 2026-12-08): a red grant the request makes ("No limit. … now or later.")
 * comes first and leads the red box in full; the can't-check line follows as its bullet, in full and naming the
 * program (unknownProgramLine; the page ranks the two alike and keeps this order). Without a red grant the line comes
 * first, as an unknown call's.
 */
function withClaimLine(warnings: readonly SummaryWarning[], line: SummaryWarning): SummaryWarning[] {
  const grants = warnings.filter((w) => w.level === 'danger' && RED_GRANTS.has(w.code));
  return [...grants, line, ...warnings.filter((w) => !grants.includes(w))];
}

function evmCallReading(chainId: number, tx: EvmCallInput, me: string, own?: OwnSpender): Draft {
  const to = tx.to as string;
  const chain: ContractChain = { kind: 'evm', chainId };
  const lines: SummaryText[] = [];
  const warnings: SummaryWarning[] = [];
  const contract = code(to, 'program');
  // The same contract as a token or a collection: its row says so.
  const tokenCode = code(to, 'token');
  const collection = code(to, 'collection');
  // What the call sends with it: in the headline of a generic call, a line of its own otherwise.
  const sending: SummaryText = tx.value > 0n ? [', sending it ', strong(evmNative(chainId, tx.value))] : [];
  const valueLine: SummaryText | null = tx.value > 0n ? ['It also sends ', strong(evmNative(chainId, tx.value)), ' to the program.'] : null;
  const withoutValueLine = () => lines.filter((l) => l !== valueLine);
  // D1011: a program Journear doesn't know. Its function's name (the author's own word) is never in a title or a line.
  const plainUse = knownContract(chain, to) ? {} : { plainUse: sending };
  const unknown = (reason: string): Draft => ({ headline: [APP, ' wants to use the program ', contract, ...sending], lines: withoutValueLine(), warnings: [cannotTell('danger', reason), ...warnings], explainable: false, ...plainUse });
  if (valueLine) lines.push(valueLine);
  if (isDemoCheckInCall(chainId, to, tx.data, tx.value)) return demoCheckIn(to);
  const call = tx.call;
  if (!call) return unknown(tx.selector ? 'it asks for an action Journear doesn’t know' : 'it sends information Journear can’t read');
  const a = call.args;
  const token = knownEvmToken(chainId, to);
  if (token) lines.push(tokenContractLine(to, token));
  switch (call.signature) {
    case 'transfer(address,uint256)': {
      const recipient = abiAddr(a[0]) as string;
      const amount = abiUint(a[1]) as bigint;
      return {
        headline: [APP, ' wants to send ', ...amountOf(amount, token), ' to ', ...evmWho(recipient, me)],
        lines: token ? lines : [unlistedLine(amount, to), ...lines],
        warnings,
        explainable: true,
      };
    }
    case 'transferFrom(address,address,uint256)': {
      const from = abiAddr(a[0]) as string;
      const recipient = abiAddr(a[1]) as string;
      const amount = abiUint(a[2]) as bigint;
      return {
        // Rounded against the user: down when it reaches them from someone else, up otherwise.
        headline: [APP, ' wants to move ', ...amountOf(amount, token, !sameEvm(from, me) && sameEvm(recipient, me) ? 'in' : 'out'), ' from ', ...evmWho(from, me, 'from'), ' to ', ...evmWho(recipient, me)],
        lines: token ? lines : [unlistedLine(amount, to, true), ...lines],
        warnings,
        explainable: true,
      };
    }
    case 'approve(address,uint256)': {
      const spender = abiAddr(a[0]) as string;
      const amount = abiUint(a[1]) as bigint;
      if (amount === 0n) {
        // ERC-721 shares this selector and item 0 exists: for a contract Journear doesn't know, 0 may be an item, not a revoke.
        if (!token && !ZERO_ADDRESS.test(spender)) {
          warnings.push({ level: 'warning', code: 'spend_permission', short: ['May let ', code(spender, 'spender'), ' take your item no. 0 from ', tokenCode], text: ['If ', tokenCode, ' is a token, this cancels ', code(spender, 'spender'), '’s permission to take it. If it’s a collectible, this lets ', ...spenderOf(chain, spender), ' take your item no. 0.'] });
          return { headline: [APP, ' wants to change ', code(spender, 'spender'), '’s permission for ', tokenCode], lines, warnings, explainable: true };
        }
        return { headline: [APP, ' wants to cancel ', code(spender, 'permission'), '’s permission to take your ', ...tokenName(to, token)], lines, warnings, explainable: true };
      }
      warnings.push(spendWarning(spenderOf(chain, spender, { token: to, own }), to, token, amount, UINT256_MAX, { nftToo: true }));
      return { headline: [APP, ' wants you to let someone else spend your ', ...tokenName(to, token)], lines, warnings, explainable: true };
    }
    case 'increaseAllowance(address,uint256)': {
      const spender = abiAddr(a[0]) as string;
      const amount = abiUint(a[1]) as bigint;
      if (amount > 0n) warnings.push(spendWarning(spenderOf(chain, spender, { token: to, own }), to, token, amount, UINT256_MAX, { more: true }));
      return { headline: [APP, ' wants you to let someone else spend more of your ', ...tokenName(to, token)], lines, warnings, explainable: true };
    }
    case 'decreaseAllowance(address,uint256)': {
      const spender = abiAddr(a[0]) as string;
      return { headline: [APP, ' wants to lower ', code(spender, 'permission'), '’s permission to take your ', ...tokenName(to, token)], lines, warnings, explainable: true };
    }
    case 'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)': {
      const owner = abiAddr(a[0]) as string;
      const spender = abiAddr(a[1]) as string;
      const amount = abiUint(a[2]) as bigint;
      if (sameEvm(owner, me) && amount > 0n) warnings.push(spendWarning(spenderOf(chain, spender), to, token, amount, UINT256_MAX));
      return { headline: [APP, ' wants to use a signed permission to take ', ...tokenName(to, token), ' held by ', ...evmWho(owner, me, 'owner')], lines, warnings, explainable: true };
    }
    case 'setApprovalForAll(address,bool)': {
      const operator = abiAddr(a[0]) as string;
      if (abiBool(a[1]) === false) return { headline: [APP, ' wants to cancel ', code(operator, 'permission'), '’s permission to take your collectibles from ', collection], lines, warnings, explainable: true };
      warnings.push({ level: 'danger', code: 'collection_operator', text: ['No limit. ', ...spenderOf(chain, operator), ' could take all your collectibles from ', collection, ', now or later. Approve only if you trust them completely.'], short: ['Lets ', ...spenderShort(spenderOf(chain, operator)), ' take all your collectibles from ', collection] });
      return { headline: [APP, ' wants you to let someone else take all your collectibles from ', collection], lines, warnings, explainable: true };
    }
    case 'safeTransferFrom(address,address,uint256)':
    case 'safeTransferFrom(address,address,uint256,bytes)':
      return { headline: [APP, ' wants to send collectible no. ', strong((abiUint(a[2]) as bigint).toString()), ' from ', collection, ' from ', ...evmWho(abiAddr(a[0]) as string, me, 'from'), ' to ', ...evmWho(abiAddr(a[1]) as string, me)], lines, warnings, explainable: true };
    case 'safeTransferFrom(address,address,uint256,uint256,bytes)':
      return {
        headline: [APP, ' wants to send ', strong((abiUint(a[3]) as bigint).toString()), ' of collectible no. ', strong((abiUint(a[2]) as bigint).toString()), ' from ', collection, ' from ', ...evmWho(abiAddr(a[0]) as string, me, 'from'), ' to ', ...evmWho(abiAddr(a[1]) as string, me)],
        lines,
        warnings,
        explainable: true,
      };
    case 'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)': {
      const ids = a[2]?.kind === 'array' ? a[2].items.map(abiUint) : [];
      const amounts = a[3]?.kind === 'array' ? a[3].items.map(abiUint) : [];
      const headline: SummaryText = [APP, ` wants to send ${ids.length === 1 ? '1 kind' : `${ids.length} kinds`} of collectible from `, collection, ' from ', ...evmWho(abiAddr(a[0]) as string, me, 'from'), ' to ', ...evmWho(abiAddr(a[1]) as string, me)];
      // Each item and how many: in view up to five kinds (item ids as written, amounts grouped); more can't be listed.
      if (ids.length > MAX_SUMMARY_STEPS || ids.length !== amounts.length || ids.some((x) => x === null) || amounts.some((x) => x === null)) {
        return { headline, lines, warnings: [cannotTell('danger', 'it sends more kinds of collectible than Journear can list'), ...warnings], explainable: false };
      }
      const items: SummaryText[] = ids.map((id, i) => ['Collectible no. ', strong((id as bigint).toString()), ': ', strong(groupDigits((amounts[i] as bigint).toString()))]);
      return { headline, lines: [...items, ...lines], warnings, explainable: true };
    }
    case 'multicall(bytes[])':
    case 'multicall(uint256,bytes[])':
      return unknown('it bundles several actions Journear can’t read');
    case 'withdraw(uint256)':
      return { headline: [APP, ' wants to withdraw ', strong(groupDigits((abiUint(a[0]) as bigint).toString())), ` ${units(abiUint(a[0]) as bigint)} from the program `, contract, ...sending], lines: withoutValueLine(), warnings, explainable: true };
    default:
      // deposit(): named by the standard, but the contract decides what it does; what it sends is in the headline.
      return { headline: [APP, ' wants to use the program ', contract, ...(plainUse.plainUse ? [] : [' (', code(call.name), ')']), ...sending], lines: withoutValueLine(), warnings, explainable: true, ...plainUse };
  }
}

function evmTx(chainId: number, tx: DecodedEvmTx, me: string, own?: OwnSpender): ApprovalSummary {
  const base = { fee: rowValue(upTo(evmNative(chainId, tx.maxFeeWei))), network: evmNetwork(chainId) };
  if (tx.to === null) {
    return { ...base, headline: [APP, ' wants to create a new program'], lines: tx.value > 0n ? [['It also sends ', strong(evmNative(chainId, tx.value)), ' to the new program.']] : [], warnings: [{ ...cannotTell('warning', 'it creates a new program Journear can’t read'), code: 'contract_creation' }], explainable: false };
  }
  if (tx.data === '0x') return { ...base, headline: [APP, ' wants to send ', strong(evmNative(chainId, tx.value)), ' to ', ...evmWho(tx.to, me)], lines: [], warnings: [], explainable: true };
  return { ...base, ...aloneCall(evmCall(chainId, tx, me, own), tx.to) };
}

// ---- sponsored EVM actions (D831, D850) ----
//
// A batch of calls Journear's relayer sends for the user (its wallet pays the network fee on chain, recorded against
// the app, D852), through the pinned EIP-7702 delegate. Each call is summarised by evmCall, exactly as the same call in
// an ordinary transaction, with all of its warnings: a sponsored `approve(spender, unlimited)` is as alarming as an
// unsponsored one. What differs is said in plain words: the fee line (in the details, D884), and the one-time setup
// note when the approval also signs the account's authorization.
// The calls carry no value (the subject decoder refuses any), so nothing is said about ETH leaving.

// D884 (amends D858, D877): the app named as an attribution; Journear's relayers record the cost against the app (D852,
// D863); never a claim that the request costs nothing (D858).
/**
 * A network fee the user doesn't pay: "Free. Sponsored by {App}.", the app's name as the window's header shows it.
 * The same words for both kinds of free fee, a sponsored EVM action and a relayed NEAR action. "Free." is the row's
 * first word, in bold. The window can't see who pays in the end, only that the user doesn't: naming the app is an
 * attribution (the app asked for the action; an app that relays a NEAR action itself pays for it). It never says the
 * request costs nothing. The page shows it only in the folded details.
 */
export const FREE_FEE: SummaryText = Object.freeze([strong('Free.'), ' Sponsored by ', APP, '.']) as SummaryText;

// D884: it was "Free. Journear pays it for you." (D877).
/**
 * The fee of a sponsored action: FREE_FEE. True for every sponsored action: the decoder takes only this build's own
 * relayer (its sponsor chains), so the user never pays it.
 */
export const SPONSORED_FEE: SummaryText = FREE_FEE;

/** A network's own name for a sentence ("Base Sepolia"), without the network line's "(test network)". */
const chainName = (chainId: number): string => evmChainInfo(chainId)?.name ?? 'this network';

/**
 * The one-time setup note (amber): only when the approval also signs the account's EIP-7702 authorization.
 * Never the words "upgrade" or "smart account": what it does for the user, in their terms.
 */
export const accountSetupNote = (chainId: number): SummaryWarning => ({
  level: 'warning',
  code: 'account_setup',
  text: [`One-time setup: this also turns on free network fees for your account on ${chainName(chainId)}. Your address stays the same and you still approve every action.`],
  short: [`One-time setup: it also turns on free network fees for your account on ${chainName(chainId)} (your address stays the same)`],
});

/** "{App} wants to X…" (a call's headline) → "X…", its line in a batch. Any other shape throws (summarizeApproval's catch). */
function callLine(headline: SummaryText): SummaryText {
  const [app, first, ...rest] = headline;
  const lead = ' wants to ';
  if (app !== APP || typeof first !== 'string' || !first.startsWith(lead)) throw new Error('A call headline is "{App} wants to …"');
  const word = first.slice(lead.length);
  return word === '' ? rest : [word, ...rest];
}


const GRANTS: ReadonlySet<SummaryWarningCode> = new Set(['spend_permission', 'unlimited_spend', 'collection_operator']);

/**
 * One call of a batch as a step (D814's grouping): its line says everything its own summary says (the headline, or
 * for a grant its warning's bullet, which names the spender and the amount; then its extra lines, such as an amount in
 * smallest units), and two calls group only when their target and calldata are equal too. Order: value to others,
 * grants, contract calls (and every call Journear can't read), other value, moves to the user's own account, revokes.
 */
function sponsoredStep(chainId: number, c: DecodedEvmCallSite, d: Draft, me: string): Step {
  // A call to a contract whose code Journear doesn't know keeps its reading's place (D978: not explainable, read as
  // what it says it does, under the batch's red line): a left-out transfer or grant is still named in its own bullet.
  const read = d.explainable || d.unknownCode === true;
  const grant = read ? d.warnings.find((w) => GRANTS.has(w.code)) : undefined;
  const head = grant?.short ?? callLine(d.headline);
  const text: SummaryText = d.lines.length === 0 ? head : [...sentence(head), ' ', ...d.lines.flatMap((l, i) => [...(i > 0 ? [' '] : []), ...sentence(l)])];
  const key = `${JSON.stringify(text)}|${c.to.toLowerCase()}|${c.data}`;
  const step = (order: number, value = true): Step => ({ text, value, order, key });
  if (isDemoCheckInCall(chainId, c.to, c.data, c.value)) return step(3, false);
  if (!read || !c.call) return step(3);
  if (grant) return step(2);
  const order = knownStepOrder(c.call, me);
  // D978 (review of PR 234): on a contract whose code Journear doesn't know, what the function says it does can't lower
  // its place: a send to someone else stays first, anything else takes an unknown call's place, and moves value.
  if (d.unknownCode === true) return step(order[0] === 1 ? 1 : 3);
  return step(...order);
}

/** A recognised call's place among a batch's steps, and whether it moves value, by what its function says it does. */
function knownStepOrder(call: NonNullable<DecodedEvmCallSite['call']>, me: string): [order: number, value?: boolean] {
  const a = call.args;
  const toMe = (i: number) => {
    const who = abiAddr(a[i]);
    return who !== null && sameEvm(who, me);
  };
  switch (call.signature) {
    case 'transfer(address,uint256)':
      return [toMe(0) ? 5 : 1];
    case 'transferFrom(address,address,uint256)':
    case 'safeTransferFrom(address,address,uint256)':
    case 'safeTransferFrom(address,address,uint256,bytes)':
    case 'safeTransferFrom(address,address,uint256,uint256,bytes)':
    case 'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)':
      return [toMe(1) ? 5 : 1];
    case 'withdraw(uint256)':
      return [4];
    case 'approve(address,uint256)':
    case 'decreaseAllowance(address,uint256)':
    case 'setApprovalForAll(address,bool)':
      // Here only as a take-back (a grant has its warning above): moves nothing.
      return [6, false];
    default:
      return [3];
  }
}

/** Calls whose line already says what they move: an amount in the headline or a line. */
const MOVES_SHOWN: ReadonlySet<string> = new Set([
  'transfer(address,uint256)',
  'transferFrom(address,address,uint256)',
  'safeTransferFrom(address,address,uint256)',
  'safeTransferFrom(address,address,uint256,bytes)',
  'safeTransferFrom(address,address,uint256,uint256,bytes)',
  'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)',
  'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)',
]);

// D884 (as amended by its review): a free fee is only in the details, so a sponsored call Journear can read that moves
// nothing it can see would say nothing about cost. It gets "None of your ETH is used." (the chain's coin): true, as
// the subject decoder refuses any value on a sponsored call and only the build's relayer can submit the batch. Never
// "tokens it moves are yours": a contract that already holds a permission from the user can move tokens Journear can't
// see.
/** "None of your ETH is used." for the chain's coin. */
export const noCoinUsed = (chainId: number): SummaryText => [`None of your ${evmChainInfo(chainId)?.nativeSymbol ?? 'coin on this network'} is used.`];

/**
 * Whether a sponsored action's main view would otherwise say nothing about cost: every call read, no warning but the
 * setup note, no call whose line shows an amount or a grant, and at least one call that isn't the demo check-in (whose
 * own line says it moves no money).
 */
function quietSponsored(chainId: number, calls: readonly DecodedEvmCallSite[], drafts: readonly Draft[], warnings: readonly SummaryWarning[], explainable: boolean): boolean {
  if (!explainable || warnings.some((w) => w.code !== 'account_setup')) return false;
  let quiet = false;
  for (const [i, c] of calls.entries()) {
    if (isDemoCheckInCall(chainId, c.to, c.data, c.value)) continue;
    const d = drafts[i] as Draft;
    if (!c.call || !d.explainable || d.warnings.length > 0 || MOVES_SHOWN.has(c.call.signature)) return false;
    quiet = true;
  }
  return quiet;
}

function sponsoredAction(decoded: Extract<DecodedApproval, { kind: 'evm_sponsored' }>, me: string): ApprovalSummary {
  const { chainId, calls } = decoded;
  const drafts = calls.map((c) => (calls.length > 1 && isDemoCheckInCall(chainId, c.to, c.data, c.value) ? demoCheckIn(c.to, true) : evmCall(chainId, c, me)));
  const warnings: SummaryWarning[] = [];
  let explainable = drafts.every((d) => d.explainable);
  let headline: SummaryText;
  const lines: SummaryText[] = [];
  let shownSteps: number[];
  let programRow: string | undefined;
  if (drafts.length === 1) {
    // One call: exactly its own summary, as an ordinary transaction with that call gets.
    const d = aloneCall(drafts[0] as Draft, (calls[0] as DecodedEvmCallSite).to);
    headline = d.headline;
    programRow = d.programRow;
    lines.push(...d.lines);
    warnings.push(...d.warnings);
    shownSteps = [0];
  } else {
    headline = [APP, ` wants to do ${drafts.length} things at once`];
    // The calls Journear can't read: one red line for the batch (D810), the call's own when it is the only kind.
    // A recognised call on an unknown program counts as the plain line: a batch's title isn't any one call's claim.
    const tells = drafts.flatMap((d) => d.warnings.filter((w) => w.code === 'cannot_explain').map((w) => (d.unknownCode === true ? cannotTell(w.level) : w)));
    const distinct = new Set(tells.map((w) => JSON.stringify(w.text)));
    if (tells.length > 0) warnings.push(distinct.size === 1 ? (tells[0] as SummaryWarning) : cannotTell(tells.reduce<RiskLevel | null>((l, w) => worse(l, w.level), null) as RiskLevel, 'Journear can’t read part of it'));
    warnings.push(...drafts.flatMap((d) => d.warnings.filter((w) => w.code !== 'cannot_explain')));
    const g = groupSteps(calls.map((c, i) => sponsoredStep(chainId, c, drafts[i] as Draft, me)));
    shownSteps = g.shown;
    lines.push(...g.lines);
    warnings.push(...g.leftOut);
    if (g.hiddenRisk) {
      explainable = false;
      warnings.push(stepsNotListed(drafts.length, g.hidden, g.hiddenRisk));
    }
  }
  if (quietSponsored(chainId, calls, drafts, warnings, explainable)) lines.push(noCoinUsed(chainId));
  if (decoded.setup) warnings.push(accountSetupNote(chainId));
  return { headline, lines, fee: SPONSORED_FEE, freeFee: true, network: evmNetwork(chainId), warnings, explainable, shownSteps, ...(programRow === undefined ? {} : { programRow }) };
}

// ---- EIP-712 typed data ----

type Fields = readonly { readonly name: string; readonly type: string }[];

const sameFields = (have: Fields | undefined, want: Fields): boolean => have !== undefined && have.length === want.length && have.every((f, i) => f.name === want[i]?.name && f.type === want[i]?.type);

const EIP2612_PERMIT: Fields = [
  { name: 'owner', type: 'address' },
  { name: 'spender', type: 'address' },
  { name: 'value', type: 'uint256' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
];
const DAI_PERMIT: Fields = [
  { name: 'holder', type: 'address' },
  { name: 'spender', type: 'address' },
  { name: 'nonce', type: 'uint256' },
  { name: 'expiry', type: 'uint256' },
  { name: 'allowed', type: 'bool' },
];
const PERMIT2_DETAILS: Fields = [
  { name: 'token', type: 'address' },
  { name: 'amount', type: 'uint160' },
  { name: 'expiration', type: 'uint48' },
  { name: 'nonce', type: 'uint48' },
];
const PERMIT2_TOKEN_PERMISSIONS: Fields = [
  { name: 'token', type: 'address' },
  { name: 'amount', type: 'uint256' },
];
const PERMIT2_SHAPES: Readonly<Record<string, { readonly fields: Fields; readonly sub: readonly [string, Fields] }>> = {
  PermitSingle: { fields: [{ name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' }, { name: 'sigDeadline', type: 'uint256' }], sub: ['PermitDetails', PERMIT2_DETAILS] },
  PermitBatch: { fields: [{ name: 'details', type: 'PermitDetails[]' }, { name: 'spender', type: 'address' }, { name: 'sigDeadline', type: 'uint256' }], sub: ['PermitDetails', PERMIT2_DETAILS] },
  PermitTransferFrom: { fields: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], sub: ['TokenPermissions', PERMIT2_TOKEN_PERMISSIONS] },
  PermitBatchTransferFrom: { fields: [{ name: 'permitted', type: 'TokenPermissions[]' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], sub: ['TokenPermissions', PERMIT2_TOKEN_PERMISSIONS] },
};

/** Permit2's witness transfers: the first four fields of each, then one `witness` field of the app's own type. */
const PERMIT2_WITNESS: Readonly<Record<string, Fields>> = {
  PermitWitnessTransferFrom: PERMIT2_SHAPES.PermitTransferFrom!.fields,
  PermitBatchWitnessTransferFrom: PERMIT2_SHAPES.PermitBatchTransferFrom!.fields,
};

const struct = (v: TypedDataValue | undefined): TypedDataStruct | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as TypedDataStruct) : null);
const str = (v: TypedDataValue | undefined): string | null => (typeof v === 'string' ? v : null);
const big = (v: TypedDataValue | undefined): bigint | null => (typeof v === 'bigint' ? v : null);

/**
 * Typed data that may grant spending without being a shape Journear checks: a permit-like name, or any struct with an
 * address field called `spender` or `operator`. Wide on purpose: it only adds a "may be" warning.
 */
function mayGrantSpending(types: Readonly<Record<string, Fields>>, primaryType: string, domainName: string | null): boolean {
  const named = /permit|allowance|approv/iu;
  if (named.test(primaryType) || named.test(domainName ?? '')) return true;
  return Object.entries(types).some(([name, fields]) => name !== 'EIP712Domain' && fields.some((f) => f.type === 'address' && /^(spender|operator)$/iu.test(f.name)));
}

function typedData(decoded: Extract<DecodedApproval, { kind: 'eip712' }>, me: string): ApprovalSummary {
  const { typedData: td, chainId } = decoded;
  const network: SummaryText | null = chainId === null ? null : evmNetwork(chainId);
  const chain: ContractChain | null = chainId === null ? null : { kind: 'evm', chainId };
  const domain = td.domain;
  const verifying = str(domain.verifyingContract);
  const base = { fee: null, network };
  const pt = td.primaryType;
  const warnings: SummaryWarning[] = [];
  const lines: SummaryText[] = [];
  const ownerLine = (owner: string) => {
    if (!sameEvm(owner, me)) lines.push(['The tokens it names belong to ', code(owner, 'owner'), ', not to your account.']);
  };
  // D978: a token's own permit is read by the contract it names (verifyingContract); one whose code Journear doesn't
  // know (or on no named network) can read the signature as it likes: an unknown signature's red line first.
  const permitOf = (s: ApprovalSummary): ApprovalSummary =>
    chainId !== null && verifying !== null && knownContract({ kind: 'evm', chainId }, verifying) ? s : { ...s, warnings: withClaimLine(s.warnings, verifying === null ? cannotTell('danger') : unknownProgramLine(verifying)), explainable: false };

  // EIP-2612: the token's own Permit, signed for its contract (the domain's verifyingContract).
  const typeCount = Object.keys(td.types).length;
  if (pt === 'Permit' && verifying && typeCount === 2 && sameFields(td.types.Permit, EIP2612_PERMIT)) {
    const m = td.message;
    const spender = str(m.spender) as string;
    const value = big(m.value) as bigint;
    ownerLine(str(m.owner) as string);
    const token = chainId === null ? null : knownEvmToken(chainId, verifying);
    if (token) lines.push(tokenContractLine(verifying, token));
    if (value === 0n) return permitOf({ ...base, headline: [APP, ' wants you to cancel ', code(spender, 'permission'), '’s permission to take your ', ...tokenName(verifying, token)], lines, warnings, explainable: true });
    warnings.push(spendWarning(spenderOf(chain, spender), verifying, token, value, UINT256_MAX));
    return permitOf({ ...base, headline: [APP, ' wants you to let someone else spend your ', ...tokenName(verifying, token)], lines, warnings, explainable: true });
  }
  // DAI's permit: all or nothing.
  if (pt === 'Permit' && verifying && typeCount === 2 && sameFields(td.types.Permit, DAI_PERMIT)) {
    const m = td.message;
    const spender = str(m.spender) as string;
    ownerLine(str(m.holder) as string);
    const token = chainId === null ? null : knownEvmToken(chainId, verifying);
    if (token) lines.push(tokenContractLine(verifying, token));
    if (m.allowed !== true) return permitOf({ ...base, headline: [APP, ' wants you to cancel ', code(spender, 'permission'), '’s permission to take your ', ...tokenName(verifying, token)], lines, warnings, explainable: true });
    warnings.push(spendWarning(spenderOf(chain, spender), verifying, token, UINT256_MAX, UINT256_MAX));
    return permitOf({ ...base, headline: [APP, ' wants you to let someone else spend your ', ...tokenName(verifying, token)], lines, warnings, explainable: true });
  }
  // Permit2: its own domain (name "Permit2", Permit2's contract, no version), one of its four message shapes.
  const shape = Object.hasOwn(PERMIT2_SHAPES, pt) ? PERMIT2_SHAPES[pt] : undefined;
  const isPermit2Domain = domain.name === 'Permit2' && verifying !== null && sameEvm(verifying, PERMIT2_ADDRESS) && domain.version === undefined;
  if (shape && isPermit2Domain && sameFields(td.types[pt], shape.fields) && sameFields(td.types[shape.sub[0]], shape.sub[1]) && Object.keys(td.types).length === 3) {
    const m = td.message;
    const spender = spenderOf(chain, str(m.spender) as string);
    const allowance = pt === 'PermitSingle' || pt === 'PermitBatch';
    const entries = (allowance ? m.details : m.permitted) as TypedDataValue;
    const list = Array.isArray(entries) ? (entries as readonly TypedDataValue[]) : [entries];
    for (const e of list) {
      const s = struct(e) as TypedDataStruct;
      const tokenAddr = str(s.token) as string;
      const amount = big(s.amount) as bigint;
      const token = chainId === null ? null : knownEvmToken(chainId, tokenAddr);
      if (token) lines.push(tokenContractLine(tokenAddr, token));
      if (amount === 0n) lines.push(['It cancels the permission of ', ...spender, ' to take ', ...tokenName(tokenAddr, token), '.']);
      else warnings.push(spendWarning(spender, tokenAddr, token, amount, allowance ? UINT160_MAX : UINT256_MAX, allowance ? { via: 'through a shared permission service (Permit2)' } : { via: 'through a shared permission service (Permit2), once', once: true }));
    }
    return { ...base, headline: [APP, ' wants you to let someone else spend your tokens through a shared permission service (Permit2)'], lines, warnings, explainable: true };
  }
  // Permit2's witness transfers: a certain one-time spend (said, with its tokens and amounts), plus a witness Journear
  // can't read, so the request stays unexplained and its details start open.
  const witness = Object.hasOwn(PERMIT2_WITNESS, pt) ? PERMIT2_WITNESS[pt] : undefined;
  const witnessFields = td.types[pt];
  if (witness && isPermit2Domain && witnessFields?.length === 5 && sameFields(witnessFields.slice(0, 4), witness) && sameFields(td.types.TokenPermissions, PERMIT2_TOKEN_PERMISSIONS)) {
    const m = td.message;
    const spender = spenderOf(chain, str(m.spender) as string);
    const entries = m.permitted as TypedDataValue;
    for (const e of Array.isArray(entries) ? (entries as readonly TypedDataValue[]) : [entries]) {
      const s = struct(e) as TypedDataStruct;
      const tokenAddr = str(s.token) as string;
      const amount = big(s.amount) as bigint;
      const token = chainId === null ? null : knownEvmToken(chainId, tokenAddr);
      if (amount > 0n) warnings.push(spendWarning(spender, tokenAddr, token, amount, UINT256_MAX, { via: 'through a shared permission service (Permit2), once', once: true }));
    }
    return { ...base, headline: [APP, ' wants you to let someone else spend your tokens through a shared permission service (Permit2), with extra information Journear can’t read'], lines, warnings: [cannotTell('warning', 'it carries extra information Journear can’t read'), ...warnings], explainable: false };
  }
  // Anything else: Journear can't explain it. Say so louder when it imitates a permit.
  if (domain.name === 'Permit2' && !isPermit2Domain) {
    warnings.push(
      cannotCheck('danger', 'permit_lookalike', undefined, 'It says it’s Permit2, a well-known way to let others take your tokens, but it isn’t the real one. It may be a scam.', ['Pretends to be Permit2: it may be a scam'], undefined, ['Reject it unless you know exactly why ', APP, ' needs it.']),
    );
  } else if (mayGrantSpending(td.types, pt, str(domain.name))) {
    warnings.push(cannotCheck('warning', 'spend_permission', 'it may be a permission for someone else to take your tokens', null, ['May let someone take your tokens']));
  }
  return { ...base, headline: [APP, ' wants you to sign something Journear can’t check'], lines, warnings: [cannotTell('danger'), ...warnings], explainable: false };
}

// ---- messages ----

/** EIP-4361's first line: `${scheme?}${domain} wants you to sign in with your Ethereum account:`. */
const SIWE_FIRST_LINE = /^(?:(https?):\/\/)?([A-Za-z0-9.-]+(?::[0-9]{1,5})?) wants you to sign in with your Ethereum account:$/u;
/**
 * The domain a Solana sign-in message signs in to (solana/message.ts solanaSignInLines: any first line ending
 * " wants you to sign in with your Solana account:", so no spelling of the domain can skip the warning), or null.
 */
function solanaSignIn(text: string): string | null {
  const domain = solanaSignInLines(text)?.domain ?? '';
  return domain === '' ? null : domain;
}

/** The domain a Sui sign-in message signs in to (sui/message.ts suiSignInDomain, the exact header), or null. */
function suiSignIn(text: string): string | null {
  const domain = suiSignInDomain(text) ?? '';
  return domain === '' ? null : domain;
}

function hostOf(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/** The sign-in's amber line: the message signs in to `domain`, the page is at `host`. */
const signInMismatch = (domain: string, host: string): SummaryWarning => ({
  level: 'warning',
  code: 'sign_in_mismatch',
  short: ['Signs you in to ', code(domain), ', not ', code(host)],
  text: ['This app is at ', code(host), ', but the message signs you in to ', code(domain), '. Sign only if you mean to sign in to ', code(domain), '.'],
});

function message(kind: 'personal_sign' | 'stellar_message' | 'solana_message' | 'sui_message', text: string | null, ctx: SummaryContext): ApprovalSummary {
  const base = { fee: null, network: null, lines: [] as SummaryText[] };
  if (text === null) return { ...base, headline: [APP, ' wants you to sign a message Journear can’t read'], warnings: [unreadableMessage()], explainable: false };
  // A sign-in message (EIP-4361 on EVM, Sign In With Solana on Solana, the cross-chain template's Sui line on Sui,
  // D1112): the same headline and domain warning.
  if (kind === 'solana_message' || kind === 'sui_message') {
    const domain = kind === 'solana_message' ? solanaSignIn(text) : suiSignIn(text);
    if (domain === null) return { ...base, headline: [APP, ' wants you to sign a message'], warnings: [], explainable: true };
    const host = hostOf(ctx.parentOrigin);
    // Exactly the page's host (its port included), or the warning: no case folding, no look-alike allowance.
    const warnings: SummaryWarning[] = host !== null && host !== domain ? [signInMismatch(domain, host)] : [];
    return { ...base, headline: [APP, ' wants you to sign in to ', code(domain)], warnings, explainable: true };
  }
  const firstLine = text.split('\n', 1)[0] ?? '';
  const siwe = kind === 'personal_sign' ? SIWE_FIRST_LINE.exec(firstLine) : null;
  if (siwe) {
    const domain = siwe[2] as string;
    const host = hostOf(ctx.parentOrigin);
    const warnings: SummaryWarning[] = [];
    if (host !== null && host.toLowerCase() !== domain.toLowerCase()) {
      warnings.push(signInMismatch(domain, host));
    }
    return { ...base, headline: [APP, ' wants you to sign in to ', code(domain)], warnings, explainable: true };
  }
  return { ...base, headline: [APP, ' wants you to sign a message'], warnings: [], explainable: true };
}

// ---- Stellar ----

/** Stellar's network: its name, or the passphrase (a request may name any), as hex when it isn't display-safe, cut short. */
function stellarNetwork(passphrase: string): SummaryText {
  if (passphrase === STELLAR_MAINNET_PASSPHRASE) return ['Stellar (mainnet)'];
  if (passphrase === STELLAR_TESTNET_PASSPHRASE) return ['Stellar (test network)'];
  const shown = isDisplaySafeLine(passphrase) ? passphrase : `(shown as hex) ${toHex(new TextEncoder().encode(passphrase))}`;
  return ['A Stellar network Journear doesn’t know: ', code(shown.length > 64 ? `${shown.slice(0, 63)}…` : shown)];
}

const xlm = (stroops: string | bigint, dir: AmountDirection = 'out'): string => `${displayUnits(BigInt(stroops), 7, dir)} XLM`;

/**
 * A Stellar asset named in a sentence: XLM; a listed asset by its symbol, with the real-token line; anything
 * else as "the asset CODE:ISSUER" (a code is its issuer's choice), with the look-alike warning when its code is a listed
 * token's symbol on this network.
 */
function stellarAsset(asset: string): { readonly listed: KnownToken | null } {
  if (asset === 'native' || !tokenNotes) return { listed: null };
  const listed = knownStellarToken(tokenNotes.passphrase, asset);
  if (listed) noteOnce(tokenNotes.lines, realTokenLine(asset, listed));
  else {
    // The exact listed code from another issuer, or one that only looks like it (letter case, trailing digits, 0/O-style
    // characters: codeShape): never a listed asset itself, which is handled above.
    const symbol = imitatedSymbolOn({ kind: 'stellar', networkPassphrase: tokenNotes.passphrase }, asset.slice(0, asset.indexOf(':')));
    if (symbol && !tokenNotes.warnings.some((w) => w.code === 'token_lookalike' && JSON.stringify(w.text).includes(asset))) tokenNotes.warnings.push(lookalikeToken(symbol, asset));
  }
  return { listed };
}

/** An amount of a Stellar asset (`native` or `CODE:ISSUER`): "1.5 XLM", "5 USDC" (listed), or "2 of the asset X:G…". */
function stellarAmount(stroops: string | bigint, asset: string, dir: AmountDirection = 'out'): SummaryText {
  if (asset === 'native') return [strong(xlm(stroops, dir))];
  const { listed } = stellarAsset(asset);
  return listed ? [strong(`${displayUnits(BigInt(stroops), listed.decimals, dir)} ${listed.symbol}`)] : [strong(displayUnits(BigInt(stroops), 7, dir)), ' of the asset ', code(asset, 'token')];
}
const assetName = (asset: string): SummaryText => {
  if (asset === 'native') return ['XLM'];
  const { listed } = stellarAsset(asset);
  return listed ? [listed.symbol] : ['the asset ', code(asset, 'token')];
};
/**
 * A Stellar account's base account and muxed id: a muxed address (M…) is its base account (G…) with an id for the
 * account's own bookkeeping, and moves that base account's funds. Anything else is its own base.
 */
export function stellarBaseAccount(address: string): { readonly base: string; readonly muxedId: string | null } {
  if (!address.startsWith('M')) return { base: address, muxedId: null };
  try {
    const m = MuxedAccount.fromAddress(address, '0');
    return { base: m.baseAccount().accountId(), muxedId: m.id() };
  } catch {
    return { base: address, muxedId: null };
  }
}

/** Whether a Stellar address is the user's account, written plainly or muxed. Every comparison with the user's uses it. */
const isMeStellar = (address: string, me: string): boolean => address === me || stellarBaseAccount(address).base === me;

const stellarWho = (account: string, me: string, role: IdRole = 'to'): SummaryText => {
  if (account === me) return ['your account'];
  const { base, muxedId } = stellarBaseAccount(account);
  return base === me && muxedId !== null ? [`your account (extra id ${muxedId})`] : [code(account, role)];
};
/** "A, B or C". */
const either = (parts: readonly SummaryText[]): SummaryText => parts.flatMap((p, i) => [...(i === 0 ? [] : i === parts.length - 1 ? [' or '] : [', ']), ...p]);

const scAddr = (v: StellarScVal | undefined): string | null => (v?.type === 'address' ? v.address : null);
const scInt = (v: StellarScVal | undefined): bigint | null => (v?.type === 'i128' || v?.type === 'u128' ? BigInt(v.value) : null);

/** How a Soroban token call is phrased: the call itself, what an authorization entry signs, or a call nested under another. */
type TokenCallMode = 'send' | 'authorize' | 'nested';

/**
 * A Soroban token call (SEP-41, which every Stellar asset contract implements): `transfer(from, to, amount)` and
 * `approve(from, spender, amount, expiration_ledger)`, recognised only with exactly those argument types. Anything else
 * is a call Journear can't summarise (null). `nested` phrases it as a whole line ("It also authorizes sending …").
 */
function sorobanTokenCall(passphrase: string, c: StellarContractCall, me: string, warnings: SummaryWarning[], mode: TokenCallMode): SummaryText | null {
  const token = knownStellarToken(passphrase, c.contract);
  const a = c.args;
  const end: SummaryText = mode === 'nested' ? ['.'] : [];
  if (c.function === 'transfer' && a.length === 3 && scAddr(a[0]) && scAddr(a[1]) && a[2]?.type === 'i128') {
    const amount = scInt(a[2]) as bigint;
    const from = scAddr(a[0]) as string;
    const verb = { send: 'send ', authorize: 'approve sending ', nested: 'It also approves sending ' }[mode];
    const toMe = isMeStellar(scAddr(a[1]) as string, me) && !isMeStellar(from, me);
    if (tokenNotes) noteOnce(tokenNotes.lines, token ? realTokenLine(c.contract, token) : unlistedLine(null, c.contract));
    const what: SummaryText = token ? amountOf(amount, token, toMe ? 'in' : 'out') : [strong(groupDigits(amount.toString())), ` ${units(amount)} of the unlisted token `, code(c.contract, 'token')];
    return [verb, ...what, ...(from === me ? [] : [' from ', ...stellarWho(from, me, 'from')]), ' to ', ...stellarWho(scAddr(a[1]) as string, me), ...end];
  }
  if (c.function === 'approve' && a.length === 4 && scAddr(a[0]) && scAddr(a[1]) && a[2]?.type === 'i128' && a[3]?.type === 'u32') {
    const amount = scInt(a[2]) as bigint;
    const from = scAddr(a[0]) as string;
    const spender = scAddr(a[1]) as string;
    const whose: SummaryText = isMeStellar(from, me) ? ['your ', ...tokenName(c.contract, token)] : [...tokenName(c.contract, token), ' held by ', code(from, 'owner')];
    if (amount === 0n) return [{ send: 'cancel ', authorize: 'approve cancelling ', nested: 'It also cancels ' }[mode], code(spender, 'permission'), '’s permission to take ', ...whose, ...end];
    warnings.push(spendWarning(spenderOf({ kind: 'stellar', networkPassphrase: passphrase }, spender), c.contract, token, amount, I128_MAX, isMeStellar(from, me) ? {} : { owner: from }));
    return [{ send: 'let ', authorize: 'approve letting ', nested: 'It also lets ' }[mode], code(spender, 'spender'), ' take ', ...whose, ...end];
  }
  return null;
}

/**
 * D1011 (Stellar follow-up): " (swap)" after a program Journear knows (on its reviewed list or verified: its code is
 * known, so its function's name can be trusted); nothing after a program it doesn't know, whose function's name is
 * whatever its author wrote. The details name the function either way.
 */
const sorobanFunctionName = (passphrase: string, f: StellarContractCall): SummaryText => (knownContract({ kind: 'stellar', networkPassphrase: passphrase }, f.contract) ? [' (', code(f.function), ')'] : []);

/** Two contract calls are the same call: same contract, function and arguments. */
const sameCall = (a: StellarContractCall, b: StellarContractCall): boolean => a.contract === b.contract && a.function === b.function && JSON.stringify(a.args) === JSON.stringify(b.args);

/**
 * Every call an authorization tree holds besides the one being made: each said in a line of its own (a token move or
 * approval in plain words, any other call by contract and function), approvals also warned about. Any such call makes
 * the request unexplainable (the caller), since the summary's headline describes only the call itself.
 */
function otherAuthorizations(passphrase: string, inv: StellarInvocation, me: string, warnings: SummaryWarning[], lines: SummaryText[]): void {
  const f = inv.function;
  const said = f.type === 'contractFn' ? sorobanTokenCall(passphrase, f, me, warnings, 'nested') : null;
  // D1011 (Stellar follow-up): the function's name (the program author's word) only for a program Journear knows.
  lines.push(said ?? (f.type === 'contractFn' ? ['It also approves using the program ', code(f.contract, 'program'), ...sorobanFunctionName(passphrase, f), '.'] : ['It also approves creating a program.']));
  for (const s of inv.subInvocations) otherAuthorizations(passphrase, s, me, warnings, lines);
}

/** Offers: the price is `n / d` of `buying` per unit of `selling` (a sell offer) or of `selling` per unit bought (a buy offer). */
const times = (amount: string, n: number, d: number, round: 'down' | 'up'): bigint | null => {
  // A price whose parts aren't positive integers is malformed: never divided by, and the offer isn't explained.
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) return null;
  const num = BigInt(amount) * BigInt(n);
  const den = BigInt(d);
  return round === 'down' ? num / den : (num + den - 1n) / den;
};
const badPrice = (what: SummaryText): OpSummary => ({ text: [...what, ' at a price Journear can’t read'], explainable: false });
const changes = (offerId: string): SummaryText => (offerId === '0' ? [] : [` (it changes your offer ${offerId})`]);

interface OpSummary {
  readonly text: SummaryText;
  readonly explainable: boolean;
  /** When not explainable: how strong its risk line is (amber unless said). */
  readonly risk?: RiskLevel;
  /** D978: not explainable only because its token call's contract (this one) is one whose code Journear doesn't know. */
  readonly unknownCode?: string;
  /**
   * D1011 (Stellar follow-up): a call to a program Journear doesn't know (this one) that Journear can only call "use
   * the program …". Alone in a request its title is "use an unknown program" and the program has its row.
   */
  readonly plainProgram?: string;
}

/**
 * What one Stellar operation does, in a few words (no "{App} wants to"), with every term that decides what the user
 * gives or gets, and whether Journear can say that. Lines for what it also authorizes go to `extra`.
 */
function stellarOp(passphrase: string, op: StellarOperation, me: string, warnings: SummaryWarning[], extra: SummaryText[]): OpSummary {
  const ok = (text: SummaryText): OpSummary => ({ text, explainable: true });
  switch (op.type) {
    case 'payment':
      return ok(['send ', ...stellarAmount(op.amount, op.asset), ' to ', ...stellarWho(op.destination, me)]);
    case 'createAccount':
      return ok(['create the account ', code(op.destination, 'to'), ' and send it ', strong(xlm(op.startingBalance))]);
    case 'pathPaymentStrictReceive':
      return ok(['pay at most ', ...stellarAmount(op.sendMax, op.sendAsset), ' so that ', ...stellarWho(op.destination, me), ' receives exactly ', ...stellarAmount(op.destAmount, op.destAsset, 'in')]);
    case 'pathPaymentStrictSend':
      return ok(['pay exactly ', ...stellarAmount(op.sendAmount, op.sendAsset), ' so that ', ...stellarWho(op.destination, me), ' receives at least ', ...stellarAmount(op.destMin, op.destAsset, 'in')]);
    case 'manageSellOffer':
    case 'createPassiveSellOffer':
      if (op.amount === '0') return ok(['cancel your offer ', code(op.offerId), ' to sell ', ...assetName(op.selling)]);
      {
        const least = times(op.amount, op.price.n, op.price.d, 'down');
        if (least === null) return badPrice(['offer to sell ', ...stellarAmount(op.amount, op.selling), ' for ', ...assetName(op.buying)]);
        return ok(['offer to sell ', ...stellarAmount(op.amount, op.selling), ' for at least ', ...stellarAmount(least, op.buying, 'in'), ...changes(op.offerId)]);
      }
    case 'manageBuyOffer':
      if (op.buyAmount === '0') return ok(['cancel your offer ', code(op.offerId), ' to buy ', ...assetName(op.buying)]);
      {
        const most = times(op.buyAmount, op.price.n, op.price.d, 'up');
        if (most === null) return badPrice(['offer to buy ', ...stellarAmount(op.buyAmount, op.buying, 'in'), ' with ', ...assetName(op.selling)]);
        return ok(['offer to buy ', ...stellarAmount(op.buyAmount, op.buying, 'in'), ', paying at most ', ...stellarAmount(most, op.selling), ...changes(op.offerId)]);
      }
    case 'changeTrust':
      return ok(op.limit === '0' ? ['stop holding ', ...assetName(op.asset)] : ['let your account hold ', ...assetName(op.asset)]);
    case 'setOptions': {
      if (op.signer || op.masterWeight !== null || op.lowThreshold !== null || op.medThreshold !== null || op.highThreshold !== null) {
        // Who can sign: named, so two changes never read the same (D814).
        const parts: SummaryText[] = [];
        if (op.signer) parts.push(op.signer.weight === 0 ? ['stop the key ', code(op.signer.key, 'key'), ' acting for the account'] : ['let the key ', code(op.signer.key, 'key'), ` act for the account (strength ${op.signer.weight})`]);
        if (op.masterWeight !== null) parts.push([`set your own key’s strength to ${op.masterWeight}`]);
        if (op.lowThreshold !== null || op.medThreshold !== null || op.highThreshold !== null) parts.push(['change how many approvals the account needs']);
        return ok(parts.flatMap((p, i) => [...(i > 0 ? [' and '] : []), ...p]));
      }
      const what = [op.setFlags !== null || op.clearFlags !== null ? 'its options' : null, op.homeDomain ? 'its website name' : null, op.inflationDest !== null ? 'an old setting that no longer does anything' : null].filter((x): x is string => x !== null);
      return ok([what.length === 0 ? 'change nothing on the account' : `change the account’s settings (${what.join(', ')})`]);
    }
    case 'accountMerge':
      return ok(['close the account and send all its XLM to ', code(op.destination, 'to')]);
    case 'allowTrust':
      return ok([op.authorize === 0 ? 'stop ' : 'allow ', code(op.trustor, 'account'), op.authorize === 0 ? ' from using your asset ' : ' to hold your asset ', code(op.assetCode)]);
    case 'setTrustLineFlags':
      return ok(['change what ', code(op.trustor, 'account'), ' may do with your asset ', code(op.asset, 'token')]);
    case 'manageData':
      return ok([op.value === null ? 'delete a note on the account' : 'save a note on the account']);
    case 'bumpSequence':
      return ok(['move the account’s request counter forward']);
    case 'createClaimableBalance': {
      // Who can claim it decides who gets it; a claimant's conditions (time windows) are in the details, open then.
      const conditional = op.claimants.some((c) => !c.unconditional);
      return { text: ['set aside ', ...stellarAmount(op.amount, op.asset), ' that ', ...either(op.claimants.map((c) => stellarWho(c.destination, me))), ' can claim', ...(conditional ? [' (with conditions)'] : [])], explainable: !conditional };
    }
    case 'claimClaimableBalance':
      return ok(['claim a balance set aside for you']);
    case 'clawbackClaimableBalance':
      return ok(['take back a balance set aside for others']);
    case 'clawback':
      return ok(['take back ', ...stellarAmount(op.amount, op.asset, 'in'), ' from ', code(op.from, 'from')]);
    case 'beginSponsoringFutureReserves':
      return ok(['pay the minimum balances of ', code(op.sponsored, 'account')]);
    case 'endSponsoringFutureReserves':
      return ok(['stop paying someone else’s minimum balance']);
    case 'revokeSponsorship':
      return ok(op.target.type === 'signer' ? ['stop paying the minimum balance for a key of ', code(op.target.account, 'account')] : ['stop paying someone else’s minimum balance']);
    case 'liquidityPoolDeposit':
      // The pool's two assets aren't in the request (only its id): the amounts can't be named, so it isn't explained.
      return { text: ['deposit at most ', strong(displayUnits(BigInt(op.maxAmountA), 7)), ' of the pool’s first asset and ', strong(displayUnits(BigInt(op.maxAmountB), 7)), ' of its second into the liquidity pool ', code(op.poolId, 'pool')], explainable: false };
    case 'liquidityPoolWithdraw':
      return { text: ['withdraw ', strong(displayUnits(BigInt(op.amount), 7)), ' pool shares from the liquidity pool ', code(op.poolId, 'pool'), ' for at least ', strong(displayUnits(BigInt(op.minAmountA), 7, 'in')), ' of the pool’s first asset and ', strong(displayUnits(BigInt(op.minAmountB), 7, 'in')), ' of its second'], explainable: false };
    case 'inflation':
      return ok(['run an old Stellar action that no longer does anything']);
    case 'extendFootprintTtl':
      return ok(['keep a program’s stored information for longer']);
    case 'restoreFootprint':
      return ok(['bring back a program’s archived information']);
    case 'invokeHostFunction': {
      const f = op.hostFunction;
      if (f.type !== 'invokeContract') {
        // Creating a contract: every call its authorizations hold is listed (an authorization of the creation itself is
        // the operation; what sits under it is listed). Red when it authorizes anything or runs a constructor (V2),
        // which acts with the authorities given; amber for creating without either, or uploading code.
        for (const auth of op.auth) {
          const root = auth.rootInvocation;
          for (const inv of root.function.type === 'contractFn' ? [root] : root.subInvocations) otherAuthorizations(passphrase, inv, me, warnings, extra);
        }
        const red = op.auth.length > 0 || f.type === 'createContractV2';
        return { text: [f.type === 'uploadContractWasm' ? 'upload a program' : f.type === 'createContractV2' ? 'create a program and run its setup' : 'create a program'], explainable: false, risk: red ? 'danger' : 'warning' };
      }
      const token = sorobanTokenCall(passphrase, f, me, warnings, 'send');
      // D978: a token call to a contract whose code Journear doesn't know is read, but not explained (red, as an
      // unknown call): its name is only the contract's claim.
      const knownCode = knownContract({ kind: 'stellar', networkPassphrase: passphrase }, f.contract);
      let explainable = token !== null && knownCode;
      let moreAuth = false;
      // The call is explained only when its authorizations hold exactly that call and nothing else: any other node is
      // said in a line of its own, and the request is then not explainable (its details start open).
      for (const auth of op.auth) {
        const root = auth.rootInvocation;
        const isCall = root.function.type === 'contractFn' && sameCall(root.function, f);
        for (const inv of isCall ? root.subInvocations : [root]) {
          otherAuthorizations(passphrase, inv, me, warnings, extra);
          explainable = false;
          moreAuth = true;
        }
      }
      // A contract call Journear can't summarise, or one that authorizes more: it could move value with no visible bound.
      return {
        text: token ?? ['use the program ', code(f.contract, 'program'), ...sorobanFunctionName(passphrase, f)],
        explainable,
        ...(explainable ? {} : { risk: 'danger' as const }),
        ...(token !== null && !knownCode && !moreAuth ? { unknownCode: f.contract } : {}),
        ...(token === null && !knownCode ? { plainProgram: f.contract } : {}),
      };
    }
  }
}

const capitalised = (t: SummaryText): SummaryText => {
  const [first, ...rest] = t;
  return typeof first === 'string' ? [first.charAt(0).toUpperCase() + first.slice(1), ...rest] : t;
};

/**
 * One step of a request with several. Steps group only when their keys are equal, and a key holds everything a
 * line says about a step except an amount that is summed: never two recipients, assets, contracts or methods in one
 * group. `order`: 0 control changes, 1 value to others, 2 approvals and grants, 3 contract calls, 4 other value, 5 moves
 * to the user's own account, 6 the rest.
 */
interface Step {
  readonly text: SummaryText;
  readonly value: boolean;
  readonly key: string;
  readonly order: number;
  /** A summable amount of this step, in smallest units, and whether it is the chain's own coin. */
  readonly sum?: bigint;
  readonly native?: boolean;
  /** The group's line for several such steps, from the count and the summed amount. */
  readonly many?: (count: number, sum: bigint) => SummaryText;
  /** What names this step when its line isn't shown (its key, spender or recipient), when its line doesn't. */
  readonly label?: SummaryText;
}

/** A step grouped only with steps whose line would read the same (no summed amount). */
const sameText = (text: SummaryText, value: boolean, order: number): Step => ({ text, value, order, key: JSON.stringify(text) });

interface StepGroup {
  readonly first: Step;
  readonly index: number;
  /** The steps in this group, by index. */
  readonly members: number[];
  count: number;
  sum: bigint;
}

/**
 * At most MAX_GROUP_LINES lines for a request with several steps, grouped by `Step.key`, in order: control
 * changes, value to others (the chain's coin first, then the largest total first), approvals and grants, contract calls,
 * other value, moves to the user's own account, the rest. With more groups, the last line is "…and N other steps" and
 * the caller says so in a warning (red when a left-out group moves or grants value or changes control). The largest
 * amount to others is never left out: a control group gives way to it (control changes are always in the red box).
 */
export function groupSteps(items: readonly Step[]): { lines: SummaryText[]; hidden: number; hiddenRisk: RiskLevel | null; leftOut: SummaryWarning[]; shown: number[] } {
  const byKey = new Map<string, StepGroup>();
  items.forEach((x, index) => {
    const k = `${x.order}|${x.key}`;
    const g = byKey.get(k);
    if (g) {
      g.count++;
      g.sum += x.sum ?? 0n;
      g.members.push(index);
    } else byKey.set(k, { first: x, index, members: [index], count: 1, sum: x.sum ?? 0n });
  });
  const outRank = (a: StepGroup, b: StepGroup): number => (a.first.native === b.first.native ? (a.sum === b.sum ? a.index - b.index : a.sum > b.sum ? -1 : 1) : a.first.native ? -1 : 1);
  const sorted = [...byKey.values()].sort((a, b) => a.first.order - b.first.order || (a.first.order === 1 ? outRank(a, b) : a.index - b.index));
  const slots = sorted.length <= MAX_GROUP_LINES ? sorted.length : MAX_GROUP_LINES - 1;
  const visible = sorted.slice(0, slots);
  const hidden = sorted.slice(slots);
  // The largest amount to someone else is always in a line. Room for it comes from the lowest-priority visible group
  // that isn't a control change or a grant (the rest, then moves to the user's own account, then calls); only when
  // every visible line is a control change does the last one give way, and then it is named in its own red bullet
  // (below), as every left-out control change, grant and value to someone else is.
  const topOut = sorted.find((g) => g.first.order === 1);
  if (topOut && hidden.includes(topOut)) {
    const protectedOrder = (o: number) => o === 0 || o === 2;
    let at = -1;
    for (let i = visible.length - 1; i >= 0 && at < 0; i--) if (!protectedOrder((visible[i] as StepGroup).first.order)) at = i;
    if (at < 0) for (let i = visible.length - 1; i >= 0 && at < 0; i--) if ((visible[i] as StepGroup).first.order === 0) at = i;
    if (at >= 0) {
      hidden.splice(hidden.indexOf(topOut), 1, visible[at] as StepGroup);
      visible[at] = topOut;
      visible.sort((a, b) => sorted.indexOf(a) - sorted.indexOf(b));
    }
  }
  const line = (g: StepGroup): SummaryText => capitalised(g.count === 1 ? g.first.text : g.first.many ? g.first.many(g.count, g.sum) : [`${g.count} times: `, ...g.first.text]);
  const lines = visible.map(line);
  // A grouped line says of its steps everything their own lines would, so they count as shown. For most steps the
  // group's key is exactly what the line says. D1011: plain NEAR calls group by their program alone (`call|receiver`):
  // the line names the program and the count, not each method (the details do). The page drops a red per-step
  // bullet when its step is shown (renderApproval); only control changes have one (keys, delete, programs put on an
  // account), never a function call, so no red line is lost by this grouping (tested in the web package, "D1011").
  const shown = visible.flatMap((g) => g.members);
  if (hidden.length === 0) return { lines, hidden: 0, hiddenRisk: null, leftOut: [], shown };
  const n = hidden.reduce((t, g) => t + g.count, 0);
  lines.push([`…and ${n} more ${n === 1 ? 'step' : 'steps'} (in the details).`]);
  // Each left-out control change, grant and value to someone else: its own red bullet, naming who or what.
  const leftOut: SummaryWarning[] = hidden
    .filter((g) => g.first.order <= 2)
    .map((g) => {
      const named = g.first.label ? (g.count > 1 ? [...capitalised(g.first.label), ` (${g.count} times)`] : capitalised(g.first.label)) : line(g);
      // In full: a key, signer or recipient is never cut where nothing else on the screen shows it.
      return { level: 'danger', code: 'step_left_out', text: sentence(['Not listed above: ', ...named]), short: named };
    });
  return { lines, hidden: n, hiddenRisk: hidden.some((g) => g.first.order <= 4 && g.first.value) ? 'danger' : 'warning', leftOut, shown };
}

/** The grouping of one Stellar operation. `suffix`: what the line says about another source account. */
function stellarStep(op: StellarOperation, text: SummaryText, me: string, txSource: string, suffix: SummaryText): Step {
  const value = stellarMovesValue(op);
  // Grouped only with identical operations (the same XDR, its source included): the same line, nothing hidden.
  const by = (order: number): Step => ({ ...sameText(text, value, order), key: op.xdr });
  const coin = (amount: bigint): Step => ({ ...by(1), sum: amount, native: true });
  switch (op.type) {
    case 'payment': {
      const src = op.source ?? txSource;
      return {
        text,
        value,
        key: `pay|${src}|${op.destination}|${op.asset}`,
        order: isMeStellar(op.destination, me) ? 5 : 1,
        sum: BigInt(op.amount),
        native: op.asset === 'native',
        many: (n, sum) => ['send ', ...stellarAmount(sum, op.asset), ' to ', ...stellarWho(op.destination, me), ` in ${n} payments`, ...suffix],
      };
    }
    case 'accountMerge':
      return by(0);
    case 'setOptions':
      return by(value ? 0 : 6);
    // Value to others carries its native-coin amount, so the largest of them ranks first (identical operations
    // group, so the group's sum is the count times it).
    case 'createAccount':
      return coin(BigInt(op.startingBalance));
    case 'pathPaymentStrictReceive':
      return op.sendAsset === 'native' ? coin(BigInt(op.sendMax)) : by(1);
    case 'pathPaymentStrictSend':
      return op.sendAsset === 'native' ? coin(BigInt(op.sendAmount)) : by(1);
    case 'createClaimableBalance':
      return op.asset === 'native' ? coin(BigInt(op.amount)) : by(1);
    case 'liquidityPoolDeposit':
      return by(1);
    case 'manageSellOffer':
    case 'createPassiveSellOffer':
      return !value ? by(6) : op.selling === 'native' ? coin(BigInt(op.amount)) : by(1);
    case 'manageBuyOffer': {
      if (!value) return by(6);
      const most = op.selling === 'native' ? times(op.buyAmount, op.price.n, op.price.d, 'up') : null;
      return most !== null ? coin(most) : by(1);
    }
    case 'invokeHostFunction': {
      const f = op.hostFunction;
      if (f.type === 'invokeContract' && f.function === 'approve') return by(2);
      if (f.type === 'invokeContract' && f.function === 'transfer') return by(1);
      return by(3);
    }
    default:
      return by(value ? 4 : 6);
  }
}

/** At most MAX_SUMMARY_STEPS extra lines, then "…and N more". */
function capped(lines: readonly SummaryText[]): { lines: SummaryText[]; capped: boolean } {
  if (lines.length <= MAX_SUMMARY_STEPS) return { lines: [...lines], capped: false };
  return { lines: [...lines.slice(0, MAX_SUMMARY_STEPS), [`…and ${lines.length - MAX_SUMMARY_STEPS} more (in the details).`]], capped: true };
}

/** Whether a Stellar operation moves or grants value, or changes who controls an account: always listed. */
function stellarMovesValue(op: StellarOperation): boolean {
  switch (op.type) {
    case 'payment':
    case 'createAccount':
    case 'pathPaymentStrictReceive':
    case 'pathPaymentStrictSend':
    case 'accountMerge':
    case 'createClaimableBalance':
    case 'clawback':
    case 'liquidityPoolDeposit':
    case 'liquidityPoolWithdraw':
    case 'invokeHostFunction':
    case 'beginSponsoringFutureReserves':
    case 'revokeSponsorship':
    case 'changeTrust':
    case 'claimClaimableBalance':
    case 'clawbackClaimableBalance':
      return true;
    case 'manageSellOffer':
    case 'createPassiveSellOffer':
      return op.amount !== '0';
    case 'manageBuyOffer':
      return op.buyAmount !== '0';
    case 'setOptions':
      return op.signer !== null || op.masterWeight !== null || op.lowThreshold !== null || op.medThreshold !== null || op.highThreshold !== null;
    // Deliberately neutral (D813): none moves or grants the user's value. A sequence bump, a data entry (its small
    // reserve aside), inflation (a no-op), keeping or restoring contract data (their cost is the network fee), ending
    // a sponsorship begun in the same transaction (its begin is listed), and an issuer's trust-line authorization of
    // someone else's holding.
    case 'bumpSequence':
    case 'manageData':
    case 'inflation':
    case 'extendFootprintTtl':
    case 'restoreFootprint':
    case 'endSponsoringFutureReserves':
    case 'allowTrust':
    case 'setTrustLineFlags':
      return false;
  }
}

/**
 * The XLM a transaction can take from the user's account, as NEAR's total does: payments, account creation, a path
 * payment's most paid, an offer selling XLM (a buy offer's most paid), a claimable balance; a merge takes all of it.
 * Contract calls and pool deposits can take more, which the line says. Null when no step on the user's account moves
 * value.
 */
function xlmLeaving(tx: { readonly source: string; readonly operations: readonly StellarOperation[] }, me: string): SummaryText | null {
  let total = 0n;
  let any = false;
  let more = false;
  let all = false;
  for (const op of tx.operations) {
    if (!isMeStellar(op.source ?? tx.source, me) || !stellarMovesValue(op)) continue;
    any = true;
    switch (op.type) {
      case 'payment':
        if (op.asset === 'native') total += BigInt(op.amount);
        break;
      case 'createAccount':
        total += BigInt(op.startingBalance);
        break;
      case 'pathPaymentStrictReceive':
        if (op.sendAsset === 'native') total += BigInt(op.sendMax);
        break;
      case 'pathPaymentStrictSend':
        if (op.sendAsset === 'native') total += BigInt(op.sendAmount);
        break;
      case 'manageSellOffer':
      case 'createPassiveSellOffer':
        if (op.selling === 'native') total += BigInt(op.amount);
        break;
      case 'manageBuyOffer': {
        if (op.selling !== 'native') break;
        const most = times(op.buyAmount, op.price.n, op.price.d, 'up');
        if (most === null) more = true;
        else total += most;
        break;
      }
      case 'createClaimableBalance':
        if (op.asset === 'native') total += BigInt(op.amount);
        break;
      case 'accountMerge':
        all = true;
        break;
      case 'invokeHostFunction':
      case 'liquidityPoolDeposit':
        more = true;
        break;
      default:
        break;
    }
  }
  if (!any || (total === 0n && !all)) return null;
  if (all) return ['XLM leaving your account: ', strong('all of it (the account is closed)'), '.'];
  return ['XLM leaving your account: ', ...upTo(xlm(total)), more ? ', plus what its programs or pool deposits take' : '', ', plus the network fee.'];
}

function stellarTx(decoded: Extract<DecodedApproval, { kind: 'stellar_tx' }>, me: string): ApprovalSummary {
  const warnings: SummaryWarning[] = [];
  const notes: TokenNotes = { passphrase: decoded.networkPassphrase, lines: [], warnings };
  const s = withTokenNotes(notes, () => stellarTxWith(decoded, me, warnings));
  // The token lines (D860) after the request's own lines.
  return notes.lines.length === 0 ? s : { ...s, lines: [...s.lines, ...notes.lines] };
}

function stellarTxWith(decoded: Extract<DecodedApproval, { kind: 'stellar_tx' }>, me: string, warnings: SummaryWarning[]): ApprovalSummary {
  const env = decoded.envelope;
  const tx = env.tx;
  const extra: SummaryText[] = [];
  const ops = tx.operations.map((op) => {
    const o = stellarOp(decoded.networkPassphrase, op, me, warnings, extra);
    // An operation on another account than the transaction's says so in its own line.
    const suffix: SummaryText = op.source === null || op.source === tx.source ? [] : [' (on ', ...(isMeStellar(op.source, me) ? stellarWho(op.source, me) : ['the account ', code(op.source, 'account')]), ')'];
    const text: SummaryText = [...o.text, ...suffix];
    // D1011: a call Journear can't read keeps its own step (grouped only with the identical operation), as NEAR's
    // unreadable calls do, though its line no longer names its function: it is red, and never merged with another.
    return { ...o, text, step: stellarStep(op, text, me, tx.source, suffix) };
  });
  let explainable = ops.every((o) => o.explainable);
  let risk: RiskLevel | null = null;
  for (const o of ops) if (!o.explainable) risk = worse(risk, o.risk ?? 'warning');
  let hidden: { n: number; risk: RiskLevel } | null = null;
  const lines: SummaryText[] = [];
  let headline: SummaryText;
  // The steps whose own line is in view (the headline of a single step counts as its line).
  let shownSteps: number[] = [];
  // D1011: the program of a lone "use an unknown program" (no sentence names it then): the page gives it its row.
  let programRow: string | undefined;
  if (ops.length === 1) {
    const only = ops[0] as OpSummary;
    programRow = only.plainProgram;
    const op = tx.operations[0] as StellarOperation;
    const suffix: SummaryText = op.source === null || op.source === tx.source ? [] : only.text.slice(only.text.findIndex((p) => p === ' (on '));
    headline = [APP, ' wants to ', ...(programRow === undefined ? only.text : ['use an unknown program', ...suffix])];
    shownSteps = [0];
  } else {
    headline = [APP, ` wants to do ${ops.length} things at once on Stellar`];
    const g = groupSteps(ops.map((o) => o.step));
    shownSteps = g.shown;
    lines.push(...g.lines);
    warnings.push(...g.leftOut);
    if (g.hiddenRisk) {
      explainable = false;
      hidden = { n: g.hidden, risk: g.hiddenRisk };
    }
  }
  // One plain payment says its exact amount above. Anything else keeps the total: several operations, a path payment, a
  // new account, a closed one, an offer, a call.
  const leaving = tx.operations.length === 1 && tx.operations[0]?.type === 'payment' ? null : xlmLeaving(tx, me);
  if (leaving) lines.unshift(leaving);
  const more = capped(extra);
  lines.push(...more.lines);
  if (more.capped) {
    explainable = false;
    risk = 'danger';
  }
  if (tx.source !== me) lines.push(isMeStellar(tx.source, me) ? ['It is sent from ', ...stellarWho(tx.source, me, 'from'), '.'] : ['It is sent from the account ', code(tx.source, 'from'), '.']);
  if (env.envelope === 'fee_bump') lines.push(isMeStellar(env.feeSource, me) ? ['Your account pays the network fee for something sent from ', ...stellarWho(tx.source, me, 'from'), '.'] : ['The network fee is paid by ', code(env.feeSource, 'payer'), ', not your account.']);
  if (risk) {
    // D978: one token call whose only unknown is its contract: the line of a call on an unknown program, after its
    // own red grant (if any), as on EVM.
    const program = ops.length === 1 && !more.capped ? ops[0]?.unknownCode : undefined;
    if (program !== undefined) warnings.splice(0, warnings.length, ...withClaimLine(warnings, unknownProgramLine(program)));
    else warnings.unshift(cannotTell(risk, ops.length > 1 ? 'Journear can’t read part of it' : undefined));
  }
  if (hidden) warnings.push(stepsNotListed(ops.length, hidden.n, hidden.risk));
  const feeStroops = env.envelope === 'fee_bump' ? env.fee : tx.fee;
  return {
    headline,
    lines,
    fee: env.envelope === 'fee_bump' && !isMeStellar(env.feeSource, me) ? null : rowValue(upTo(xlm(feeStroops))),
    network: stellarNetwork(decoded.networkPassphrase),
    warnings,
    explainable,
    shownSteps,
    ...(programRow === undefined ? {} : { programRow }),
  };
}

function stellarAuth(decoded: Extract<DecodedApproval, { kind: 'stellar_auth_entry' }>, me: string): ApprovalSummary {
  const warnings: SummaryWarning[] = [];
  const notes: TokenNotes = { passphrase: decoded.networkPassphrase, lines: [], warnings };
  const s = withTokenNotes(notes, () => stellarAuthWith(decoded, me, warnings));
  return notes.lines.length === 0 ? s : { ...s, lines: [...s.lines, ...notes.lines] };
}

function stellarAuthWith(decoded: Extract<DecodedApproval, { kind: 'stellar_auth_entry' }>, me: string, warnings: SummaryWarning[]): ApprovalSummary {
  const extra: SummaryText[] = [];
  const inv = decoded.preimage.invocation;
  const f = inv.function;
  const root = f.type === 'contractFn' ? sorobanTokenCall(decoded.networkPassphrase, f, me, warnings, 'authorize') : null;
  // Explained only when the entry authorizes one token call and nothing under it, on a contract whose code Journear
  // knows (D978: elsewhere the call's name is only the contract's claim).
  const knownCode = f.type === 'contractFn' && knownContract({ kind: 'stellar', networkPassphrase: decoded.networkPassphrase }, f.contract);
  let explainable = root !== null && inv.subInvocations.length === 0 && knownCode;
  for (const s of inv.subInvocations) otherAuthorizations(decoded.networkPassphrase, s, me, warnings, extra);
  const more = capped(extra);
  if (more.capped) explainable = false;
  // D1011 (Stellar follow-up): a program Journear doesn't know, an action it can't read: no address and no function
  // name in the title; the program has its row.
  const programRow = root === null && f.type === 'contractFn' && !knownCode ? f.contract : undefined;
  const what: SummaryText = root ?? (f.type === 'contractFn' ? (programRow === undefined ? ['approve using the program ', code(f.contract, 'program'), ' (', code(f.function), ')'] : ['approve using an unknown program']) : ['approve creating a program']);
  if (!explainable) {
    const line = cannotTell('danger', 'it approves an action Journear can’t read');
    // D978: one token call whose only unknown is its contract: its own red grant (if any) leads, as on EVM, with the
    // bullet that names the program. Without a grant the line keeps its reason (D978's follow-up D: it is not quite
    // right for a call Journear did read).
    if (root !== null && f.type === 'contractFn' && inv.subInvocations.length === 0 && !knownCode && !more.capped) {
      const grant = warnings.some((w) => w.level === 'danger' && RED_GRANTS.has(w.code));
      warnings.splice(0, warnings.length, ...withClaimLine(warnings, grant ? unknownProgramLine(f.contract) : line));
    } else warnings.unshift(line);
  }
  return { headline: [APP, ' wants to ', ...what], lines: more.lines, fee: null, network: stellarNetwork(decoded.networkPassphrase), warnings, explainable, ...(programRow === undefined ? {} : { programRow }) };
}

// ---- NEAR ----

/** Strict JSON object arguments, or null. */
function jsonArgs(args: Uint8Array): Record<string, unknown> | null {
  try {
    const v = parseStrictJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(args));
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isAmount = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,77})$/u.test(v);
const isTokenId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128 && isDisplaySafeLine(v);
const nearWho = (account: string, me: string, role: IdRole = 'to'): SummaryText => (account === me ? ['your account'] : [code(account, role)]);

/** The NEAR token standards' value-moving methods the summary reads (NEP-141, NEP-171, NEP-178). */
const NEAR_STANDARD_METHODS: ReadonlySet<string> = new Set(['ft_transfer', 'ft_transfer_call', 'nft_transfer', 'nft_transfer_call', 'nft_approve']);

const hasOnly = (args: StrictJsonObject, keys: readonly string[]): boolean => Object.keys(args).every((k) => keys.includes(k));
const optText = (args: StrictJsonObject, k: string): boolean => !Object.hasOwn(args, k) || args[k] === null || typeof args[k] === 'string';
const isNearAccount = (v: unknown): v is string => typeof v === 'string' && isNearAccountId(v);
const isU64 = (v: unknown): boolean => v instanceof JsonNumber && /^(0|[1-9][0-9]{0,19})$/u.test(v.raw) && BigInt(v.raw) < 2n ** 64n;

/**
 * Whether a standard method's arguments have exactly the standard's shape: its keys and no others, each of its type
 * (an amount a canonical decimal string, an account a valid account id, a memo or message a string). Anything else is
 * read by the contract in a way the summary can't vouch for (a number amount, leading zeros or spaces, another key):
 * the request isn't explained, so its line can never be a plain one without the amount.
 */
function nearStandardShape(method: string, args: StrictJsonObject): boolean {
  switch (method) {
    case 'ft_transfer':
    case 'ft_transfer_call':
      return (
        hasOnly(args, method === 'ft_transfer' ? ['receiver_id', 'amount', 'memo'] : ['receiver_id', 'amount', 'memo', 'msg']) &&
        isNearAccount(args.receiver_id) &&
        isAmount(args.amount) &&
        optText(args, 'memo') &&
        (method === 'ft_transfer' || typeof args.msg === 'string')
      );
    case 'nft_transfer':
    case 'nft_transfer_call':
      return (
        hasOnly(args, method === 'nft_transfer' ? ['receiver_id', 'token_id', 'approval_id', 'memo'] : ['receiver_id', 'token_id', 'approval_id', 'memo', 'msg']) &&
        isNearAccount(args.receiver_id) &&
        isTokenId(args.token_id) &&
        (!Object.hasOwn(args, 'approval_id') || args.approval_id === null || isU64(args.approval_id)) &&
        optText(args, 'memo') &&
        (method === 'nft_transfer' || typeof args.msg === 'string')
      );
    case 'nft_approve':
      return hasOnly(args, ['token_id', 'account_id', 'msg']) && isNearAccount(args.account_id) && isTokenId(args.token_id) && optText(args, 'msg');
    default:
      return false;
  }
}

/**
 * A method name that says the call may move what the user holds with the contract: transfer, withdraw (so
 * `storage_withdraw`), approve, send, swap, execute, burn, remove_liquidity, unwrap, claim, redeem or stake (so
 * `unstake`) anywhere in it, and the multi-token standard's `mt_*` methods.
 */
export const NEAR_VALUE_METHOD = /transfer|withdraw|approve|send|swap|execute|burn|remove_liquidity|unwrap|claim|redeem|stake|^mt_/iu;
/** Read-style names (`get_stake`, `view_claimable`, `is_approved`): a view call, never warned about. */
const NEAR_READ_METHOD = /^(get|view|is|has)_/iu;

/** Whether a NEAR call Journear doesn't recognise gets the amber "may move tokens" line. */
export const nearMayMoveValue = (method: string): boolean => NEAR_VALUE_METHOD.test(method) && !NEAR_READ_METHOD.test(method);

/** The amber line of a NEAR call whose method may move what the user keeps with the contract (D810). */
const mayMoveTokens = (receiver: string): SummaryWarning => ({
  level: 'warning',
  code: 'may_move_tokens',
  text: ['This may move tokens or NEAR you keep with ', code(receiver, 'program'), '. ', ...RISK_END.warning],
  short: ['May move tokens you keep with ', code(receiver, 'program')],
});

const pushOnce = (warnings: SummaryWarning[], w: SummaryWarning): void => {
  const key = JSON.stringify(w.text);
  if (!warnings.some((x) => JSON.stringify(x.text) === key)) warnings.push(w);
};

/** What one NEAR action does, in a few words, whether Journear can say that, and how it groups with others. */
function nearAction(a: NearAction, receiver: string, me: string, warnings: SummaryWarning[], network: 'testnet' | 'mainnet', notes: SummaryText[], transfersOf: (token: string) => number): { text: SummaryText; explainable: boolean; step: Step } {
  // The account the actions run on: a program for a call, a recipient for a transfer, the account for key changes.
  const where = nearWho(receiver, me, a.type === 'transfer' ? 'to' : a.type === 'functionCall' ? 'program' : 'account');
  const value = nearMovesValue(a);
  // Grouped only with actions whose line reads the same and whose `extra` (what the line doesn't show) is equal too.
  const same = (text: SummaryText, order: number, explainable = true, extra = '', label?: SummaryText) => ({ text, explainable, step: { ...sameText(text, value, order), key: `${JSON.stringify(text)}|${extra}`, ...(label ? { label } : {}) } });
  switch (a.type) {
    case 'transfer': {
      const text: SummaryText = ['send ', strong(nearDisplay(a.deposit)), ' to ', ...where];
      return { text, explainable: true, step: { text, value, key: `transfer|${receiver}`, order: receiver === me ? 5 : 1, sum: a.deposit, native: true, many: (n, sum) => ['send NEAR to ', ...where, `, ${n} times (`, strong(nearDisplay(sum)), ' in total)'] } };
    }
    case 'functionCall': {
      const m = nearMethodName(a.methodName);
      if (m.text === null) return same(['use ', ...where, ' in a way Journear can’t show'], 3, false, m.hex);
      const method = m.text;
      const args = a.args.length === 0 ? {} : jsonArgs(a.args);
      if (args === null) return same(['use ', ...where, ' with information Journear can’t read'], 3, false, `${method}|${toHex(a.args)}`);
      // A standard value-moving method whose arguments aren't exactly the standard's: the contract may read them
      // leniently and move tokens, so it is never a plain "use …" line: red, named, not explained.
      if (NEAR_STANDARD_METHODS.has(method) && !nearStandardShape(method, args as StrictJsonObject)) {
        pushOnce(warnings, cannotCheck('danger', 'cannot_explain', ['it uses ', code(method), ' on ', code(receiver, 'program'), ' in a non-standard way'], 'It could take your money or tokens.', ['Journear can’t check ', code(method), ' on ', code(receiver, 'program')]));
        return same(['use ', ...where, ' in a non-standard way'], 3, false, `${method}|${toHex(a.args)}`);
      }
      // NEP-141 fungible tokens and NEP-171/178 NFTs: their methods' meaning is the standard's (the contract can still lie).
      // D978: on a contract whose code Journear doesn't know (not on its reviewed list), the call is read as the
      // standard says, under the amber line a call it doesn't recognise gets for such a name (D810): never quieter.
      const unknownCode = NEAR_STANDARD_METHODS.has(method) && !knownContract({ kind: 'near', network }, receiver);
      if (unknownCode) pushOnce(warnings, mayMoveTokens(receiver));
      // And (review of PR 234) a send to yourself there takes an unknown call's place (3), not a refund's (5).
      const mineAt = unknownCode ? 3 : 5;
      if ((method === 'ft_transfer' || method === 'ft_transfer_call') && typeof args.receiver_id === 'string' && isNearAccountId(args.receiver_id) && isAmount(args.amount)) {
        const to = args.receiver_id;
        // D860: a listed token by its symbol and decimals (Journear's list, never the contract's own metadata).
        const token = knownNearToken(network, receiver);
        const sent = (n: bigint): SummaryText => (token ? amountOf(n, token, to === me ? 'in' : 'out') : [strong(groupDigits(n.toString())), ` ${units(n)} of the unlisted token `, code(receiver, 'token')]);
        // One line per token: with its amount when the request moves it once, "these units" when more often.
        noteOnce(notes, token ? realTokenLine(receiver, token) : unlistedLine(transfersOf(receiver) > 1 ? null : BigInt(args.amount), receiver));
        const text: SummaryText = ['send ', ...sent(BigInt(args.amount)), ' to ', ...nearWho(to, me)];
        return {
          text,
          explainable: true,
          step: { text, value, key: `ft|${receiver}|${method}|${to}`, order: to === me ? mineAt : 1, sum: BigInt(args.amount), many: (n, sum) => ['send ', ...sent(sum), ' to ', ...nearWho(to, me), ` in ${n} transfers`] },
        };
      }
      if ((method === 'nft_transfer' || method === 'nft_transfer_call') && typeof args.receiver_id === 'string' && isNearAccountId(args.receiver_id) && isTokenId(args.token_id)) {
        return same(['send the collectible ', code(args.token_id), ' from ', code(receiver, 'collection'), ' to ', ...nearWho(args.receiver_id, me)], args.receiver_id === me ? mineAt : 1);
      }
      if (method === 'nft_approve' && typeof args.account_id === 'string' && isNearAccountId(args.account_id) && isTokenId(args.token_id)) {
        warnings.push({ level: 'warning', code: 'spend_permission', text: [code(args.account_id, 'spender'), ' can take your collectible ', code(args.token_id), ' from ', code(receiver, 'collection'), ', until they’ve used it or you cancel it elsewhere.'], short: ['Lets ', code(args.account_id, 'spender'), ' take your collectible ', code(args.token_id)] });
        return same(['let ', code(args.account_id, 'spender'), ' take your collectible ', code(args.token_id), ' from ', code(receiver, 'collection')], 2, true, args.account_id);
      }
      // D1011: the method's name is the program's own word, so it is in no title or line: the details show it
      // ("Calls … on …"). Calls to one program read the same, so they are one line with their count.
      const text: SummaryText = ['use ', ...where];
      // A call Journear doesn't recognise stays explained (D810: it names the contract; the details name the method),
      // but one whose name says it may move value gets an amber line: the contract may move what the user holds with it.
      if (nearMayMoveValue(method)) pushOnce(warnings, mayMoveTokens(receiver));
      return {
        text,
        explainable: true,
        step: { text, value, key: `call|${receiver}`, order: 3, sum: a.deposit, many: (n, sum) => ['use ', ...where, `, ${n} times`, ...(sum > 0n ? [' (attaching ', strong(nearDisplay(sum)), ' in total)'] : [])] },
      };
    }
    case 'createAccount':
      return same(['create the account ', code(receiver, 'account')], 6);
    case 'deployContract':
      return same(['put a program on ', ...where], 0, true, nearCodeHash(a.code));
    case 'stake':
      return same(['lock up ', strong(nearDisplay(a.stake)), ' for staking'], 4, true, nearKeyText(a.publicKey));
    case 'addKey':
      // The whole key, in the line: a cut key could be ground to look like one the user expects.
      if (a.accessKey.permission.type === 'fullAccess') return same(['give full control of ', ...where, ' to another key, ', code(nearKeyText(a.publicKey), 'key')], 0, true);
      // A function-call key spends the account's NEAR on its calls' fees, up to its allowance: said in view.
      return same(
        ['let another device or app act for ', ...(receiver === me ? ['you'] : where), ' on ', code(a.accessKey.permission.receiverId, 'program'), ' without asking (key ', code(nearKeyText(a.publicKey), 'key'), ')', ...(a.accessKey.permission.allowance === null ? [', with no limit on the NEAR it spends on fees'] : [', spending up to ', strong(nearDisplay(a.accessKey.permission.allowance)), ' on fees'])],
        0,
        true,
        a.accessKey.permission.methodNames.join(','),
      );
    case 'deleteKey':
      return same(['remove the key ', code(nearKeyText(a.publicKey), 'key'), ' from ', ...where], 0, true);
    case 'deleteAccount':
      return same(['delete ', ...where, ' and send all its NEAR to ', code(a.beneficiaryId, 'to')], 0);
    case 'deployGlobalContract':
      return same(['publish a shared program'], 1, true, nearCodeHash(a.code));
    case 'useGlobalContract':
      return same(['put the shared program ', code(a.contract.type === 'codeHash' ? nearHash58(a.contract.hash) : a.contract.accountId, 'program'), ' on ', ...where], 0, true);
    case 'delegate':
      // Never shown: decodeApprovalRequest refuses a transaction that relays a delegate action.
      return same(['send someone else’s request'], 3, false);
  }
}

/** Whether a NEAR action moves or grants value, or changes who controls the account: always listed. */
function nearMovesValue(a: NearAction): boolean {
  switch (a.type) {
    case 'transfer':
    case 'stake':
    case 'addKey':
    case 'deleteKey':
    case 'deleteAccount':
    case 'deployContract':
    case 'deployGlobalContract':
    case 'useGlobalContract':
    case 'delegate':
      return true;
    case 'functionCall':
      // Any call: one with no deposit can still move tokens the account holds in that contract.
      return true;
    case 'createAccount':
      return false;
  }
}

// D884: it was "Free for you. Someone else pays it." (D858, D877).
/**
 * The fee of a relayed NEAR action: FREE_FEE. It speaks about the fee only, never about what the action costs. Never
 * "Journear pays": a partner may relay it itself; the app is named as the sponsor, an attribution, not something the
 * window checked.
 */
export const RELAYED_FEE: SummaryText = FREE_FEE;

/**
 * The risk that a relayed call acts as the user (it was half of the blue relayer note): the contract it calls can
 * use anything the user keeps with it. Amber, named by the receiver (an account id the decoder checked).
 * It was "This acts as you: {contract} can use anything you keep with it." and
 * "Acts as you with {contract}". The same fact and the same colour; only the first words changed.
 */
export const actsAsYou = (receiver: string): SummaryWarning => ({
  level: 'warning',
  code: 'acts_as_you',
  text: ['This is done in your name. ', code(receiver, 'program'), ' can use anything you keep with it.'],
  short: ['Done in your name with ', code(receiver, 'program')],
});

// ---- Journear's reviewed NEAR calls (D885) ----

const quote = (text: string): SummaryPart => ({ kind: 'quote', text });

/** "It uses {name} ({account}, checked by Journear).": the same form as the EVM demo check-in's line. */
const reviewedUses = (r: ReviewedNearCall, verb: 'It uses ' | 'It’s for ' = 'It uses '): SummaryText => [verb, strong(REVIEWED_NEAR_CONTRACTS[r.contract].name), ' (', code(r.account, 'program'), ', checked by Journear).'];

/** Said of a note or message a reviewed call stores: true whoever wrote the words (the app chose them). */
const POSTED = 'It’s posted under your account. Anyone can see it, and you can’t delete it.';

/**
 * A reviewed call's headline and lines. Every fact in them comes from the contract's reviewed source (no deposit, no
 * call to anything else, nothing it holds of the user's to use) and from the request's values in their reviewed slots:
 * the stamp from the contract's six (by its site's title), a note or message as quoted words (a line of a label and
 * one `quote` part, which the page shows in a box of its own, apart from Journear's sentences). Only a relayed
 * call says it moves no money; the user's own transaction pays its fee, so it says the stamp or message itself moves none.
 */
function reviewedNearReading(r: ReviewedNearCall, relayed: boolean): { headline: SummaryText; lines: SummaryText[] } {
  switch (r.kind) {
    case 'signature_message':
      return { headline: [APP, ' wants you to sign a message for your Signature stamp'], lines: [['Signing it doesn’t move any money or tokens. The stamp uses it to check that this account is yours.'], reviewedUses(r, 'It’s for ')] };
    case 'collect': {
      const lines: SummaryText[] = [];
      // The app chose the note (entries are per contract): "The note", never "your note".
      if (r.note !== undefined) lines.push(['The note', quote(r.note)], [POSTED]);
      if (r.stamp === 'signature') lines.push(['It includes the message you signed for this stamp.']);
      lines.push(relayed ? ['Collecting a stamp doesn’t move any money or tokens.'] : ['The stamp itself doesn’t move any money or tokens.'], reviewedUses(r));
      return { headline: [APP, ` wants to collect the ${REVIEWED_STAMP_TITLES[r.stamp]} stamp for you`], lines };
    }
    case 'add_message':
      return {
        headline: [APP, ' wants to add a message to the demo guestbook'],
        lines: [['The message', quote(r.text)], [POSTED], relayed ? ['Adding it doesn’t move any money or tokens.'] : ['The message itself doesn’t move any money or tokens.'], reviewedUses(r)],
      };
  }
}

/**
 * The summary of a request that is exactly a reviewed call: the generic one with the reviewed headline and lines.
 * The fee, the network and the total rows stay the generic summary's. The amber acts-as-you line goes: the reviewed
 * method can't use anything of the user's (D885's review notes). Any other warning means it isn't the reviewed call
 * after all: then the generic summary, unchanged.
 */
function reviewedNearSummary(r: ReviewedNearCall | null, relayed: boolean, generic: ApprovalSummary): ApprovalSummary {
  if (r === null || !generic.explainable || generic.warnings.some((w) => w.code !== 'acts_as_you')) return generic;
  const { headline, lines } = reviewedNearReading(r, relayed);
  return { ...generic, headline, lines, warnings: [], reviewed: true, shownSteps: [0] };
}

function nearActions(actions: readonly NearAction[], receiver: string, me: string, relayed: boolean, network: 'testnet' | 'mainnet', reviewed?: ReviewedNearAccounts): ApprovalSummary {
  const generic = nearActionsGeneric(actions, receiver, me, relayed, network);
  return reviewedNearSummary(reviewedNearCall({ network, sender: me, receiver, actions, relayed }, reviewed), relayed, generic);
}

function nearActionsGeneric(actions: readonly NearAction[], receiver: string, me: string, relayed: boolean, network: 'testnet' | 'mainnet'): ApprovalSummary {
  const warnings: SummaryWarning[] = [];
  const notes: SummaryText[] = [];
  // How many token transfers the request makes (a NEAR transaction has one receiver: the token, for ft_transfer).
  const ftCount = actions.filter((a) => a.type === 'functionCall' && (a.methodName === 'ft_transfer' || a.methodName === 'ft_transfer_call')).length;
  const done = actions.map((a) => nearAction(a, receiver, me, warnings, network, notes, () => ftCount));
  let explainable = done.every((x) => x.explainable);
  const unreadable = !explainable;
  let hidden: { n: number; risk: RiskLevel } | null = null;
  const lines: SummaryText[] = [];
  let headline: SummaryText;
  const transfers = actions.length > 0 && actions.every((a) => a.type === 'transfer');
  // The steps whose own line is in view (the headline of a single action counts as its line).
  let shownSteps: number[] = done.length === 1 ? [0] : [];
  if (transfers && actions.length > 1) {
    headline = [APP, ' wants to send ', strong(nearDisplay(actions.reduce((n, a) => n + (a.type === 'transfer' ? a.deposit : 0n), 0n))), ' to ', ...nearWho(receiver, me, 'to'), ` in ${actions.length} transfers`];
  } else if (done.length === 1) headline = [APP, ' wants to ', ...(done[0] as { text: SummaryText }).text];
  else {
    headline = [APP, ` wants to do ${done.length} things with `, ...nearWho(receiver, me, 'account'), ' at once'];
    const g = groupSteps(done.map((x) => x.step));
    shownSteps = g.shown;
    lines.push(...g.lines);
    warnings.push(...g.leftOut);
    if (g.hiddenRisk) {
      explainable = false;
      hidden = { n: g.hidden, risk: g.hiddenRisk };
    }
  }
  // A call Journear can't read (its arguments or its name) could move tokens with no visible bound.
  // The generic red line, unless an action already said in red what Journear can't read (a malformed standard call).
  if (unreadable && !warnings.some((w) => w.code === 'cannot_explain')) warnings.unshift(cannotTell('danger'));
  if (hidden) warnings.push(stepsNotListed(done.length, hidden.n, hidden.risk));
  // D858: no NEAR of the user's leaves, and no token move Journear can see, when every action is a transfer (the
  // relayer's NEAR, nearcore) or a plain call Journear reads as "use {contract}" on another account, every
  // step is in a line, and no line warns of anything. Then the page drops only the repeated "None of your NEAR" row;
  // anything else keeps the "NEAR leaving your account" row as decided (D723, D729). Never a claim that it costs
  // nothing: a call can still use what the user keeps with the contract (the amber acts-as-you line).
  const noNearLeaves =
    relayed &&
    receiver !== me &&
    warnings.length === 0 &&
    explainable &&
    actions.every((a, i) => a.type === 'transfer' || (a.type === 'functionCall' && (done[i] as { step: Step }).step.order === 3));
  if (relayed && receiver !== me && actions.some((a) => a.type === 'functionCall')) warnings.push(actsAsYou(receiver));
  return {
    headline,
    // The token lines (D860) after the grouped lines.
    lines: [...lines, ...notes],
    fee: relayed ? RELAYED_FEE : ['A small amount of NEAR, from your account'],
    ...(relayed ? { freeFee: true as const } : {}),
    network: null,
    ...(noNearLeaves ? { noNearLeaves: true as const } : {}),
    warnings,
    explainable,
    shownSteps,
  };
}

// ---- the entry point ----

/** What a request gets when building its summary fails: Journear can't explain it, and its details start open. */
export const UNEXPLAINED_SUMMARY: ApprovalSummary = Object.freeze({
  headline: [APP, ' wants you to approve something Journear can’t read'],
  lines: [],
  fee: null,
  network: null,
  warnings: [{ ...cannotCheck('danger', 'summary_failed', 'it couldn’t read this request', 'It could take your money or tokens.', ['Journear couldn’t read this request']), reason: ['it couldn’t read this request'], lead: cannotCheck('danger', 'summary_failed', undefined, 'It could take your money or tokens.', []).text }],
  explainable: false,
}) as ApprovalSummary;

/**
 * The plain summary of a request the popup decoded itself. Pure and total: any error while building it (a value no
 * decoder should let through) gives UNEXPLAINED_SUMMARY, never a throw.
 */
export function summarizeApproval(decoded: DecodedApproval, ctx: SummaryContext): ApprovalSummary {
  try {
    const generic = summarize(decoded, ctx);
    const reviewed = ctx.reviewedPrograms && ctx.nowMs !== undefined ? sodaxReviewedReading(decoded, ctx.address, { own: ctx.reviewedPrograms.own, nowMs: ctx.nowMs, ...(ctx.reviewedPrograms.list ? { list: ctx.reviewedPrograms.list } : {}), ...(ctx.reviewedPrograms.notes ? { notes: ctx.reviewedPrograms.notes } : {}) }) : null;
    const card = reviewed ? reviewedSummary(reviewed, generic) : null;
    if (card) return card;
    if (ctx.demoSodax) return demoSodaxSummary(ctx.demoSodax, generic);
    return withoutSodaxPermission(withMovements(generic, decoded, ctx), ctx.demoSodaxSpenders);
  } catch {
    return UNEXPLAINED_SUMMARY;
  }
}

/**
 * A summary's headline as the window's short title: the app is named in the window's header, so "{App} wants
 * to send 25 USDC to …" reads "Send 25 USDC to …" and "{App} wants you to sign a message" "Sign a message". Every
 * other part (the values, their roles) is kept as it is. A headline of another shape is returned unchanged.
 */
export function summaryTitle(headline: SummaryText): SummaryText {
  const [app, first, ...rest] = headline;
  if (app === undefined || typeof app === 'string' || app.kind !== 'app' || typeof first !== 'string') return headline;
  const lead = [' wants you to ', ' wants to '].find((l) => first.startsWith(l));
  if (lead === undefined) return headline;
  let word = first.slice(lead.length);
  if (lead === ' wants to ' && word.startsWith('check you in')) word = `check in${word.slice('check you in'.length)}`;
  if (word === '') {
    const [next, ...after] = rest;
    if (typeof next !== 'string') return headline;
    word = next;
    rest.splice(0, rest.length, ...after);
  }
  return [word.charAt(0).toUpperCase() + word.slice(1), ...rest];
}

/**
 * "This is the real {SYMBOL} token ({id})." exactly, for the listed token `id`: the page shows it in the fold when a
 * movement row names that token as checked.
 */
export const isRealTokenLine = (line: SummaryText, id: string): boolean =>
  line.length === 3 && typeof line[0] === 'string' && line[0].startsWith('This is the real ') && typeof line[1] !== 'string' && line[1]?.kind === 'code' && line[1].role === 'token' && line[1].text === id && line[2] === ').';

/**
 * D974 (phase 0 and its second pass): what a request moves or allows, read exactly from the decoded bytes. The rule:
 * the rows are the complete set of what the request moves or allows, or their incompleteness is stated ("and maybe
 * more") under the red or amber line that says Journear can't check the call; otherwise there are none and the window
 * reads as before. What is modelled is in `exactMovement` and its helpers (`evmCallMovements`, `typedDataMovements`,
 * `stellarOpMovements`, `nearMovements`): each returns null for anything it doesn't model exactly, and one null step
 * drops the whole card. The summary's text is unchanged: the movements are beside it.
 */
function withMovements(s: ApprovalSummary, decoded: DecodedApproval, ctx: SummaryContext): ApprovalSummary {
  const movements = exactMovement(decoded, ctx.address, ctx.nowMs);
  if (movements === null || movements.length === 0) return s;
  // Coin sent with a call: only where the summary says Journear can't check that call (its red or amber line states
  // what the card can't). A call it reads may move something the card doesn't model: then no card at all.
  if (movements.some((m) => m.maybeMore) && !s.warnings.some((w) => w.code === 'cannot_explain')) return s;
  return { ...s, movements };
}

function exactMovement(decoded: DecodedApproval, me: string, nowMs?: number): readonly SummaryMovement[] | null {
  switch (decoded.kind) {
    case 'evm_tx': {
      const { tx, chainId } = decoded;
      const info = evmChainInfo(chainId);
      if (tx.to === null || !info) return null;
      const native = (maybeMore: boolean): SummaryMovement => ({ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: info.nativeSymbol }, amount: displayUnits(tx.value, EVM_NATIVE_DECIMALS), unit: info.nativeSymbol, counterparty: tx.to as string, basis: 'exact', ...(maybeMore ? { maybeMore: true as const, program: true as const } : {}) });
      if (tx.data === '0x') return tx.value > 0n && !sameEvm(tx.to, me) ? [native(false)] : null;
      if (tx.value === 0n) return evmCallMovements(chainId, tx.to, tx.data, tx.call, me);
      // A program call that also sends coin: that coin leaves, and maybe more (kept only for a call Journear can't read:
      // withMovements).
      const sig = tx.call?.signature;
      // D978: a contract whose code Journear doesn't know gets an unknown call's card, whatever the function's name.
      return (sig !== 'transfer(address,uint256)' && sig !== 'approve(address,uint256)') || !knownContract({ kind: 'evm', chainId }, tx.to) ? [native(true)] : null;
    }
    case 'evm_sponsored': {
      // Every call modelled, or none; never with the account's one-time setup (a change of what controls it).
      if (decoded.setup) return null;
      const all: SummaryMovement[] = [];
      for (const c of decoded.calls) {
        if (c.value !== 0n) return null;
        const rows = evmCallMovements(decoded.chainId, c.to, c.data, c.call, me);
        if (rows === null) return null;
        all.push(...rows);
      }
      return all;
    }
    case 'eip712':
      return typedDataMovements(decoded, me, nowMs);
    case 'near_tx':
      return nearMovements(decoded.tx.actions, decoded.tx.receiverId, decoded.tx.signerId, decoded.network);
    case 'solana_tx': {
      // Phase 1's plain SOL send, or phase 3's token send, exactly from the bytes (the decoder refused anything else).
      // A token send's row goes to the recipient's wallet (in the signed bytes), never its token account. The setup
      // fee an opened account locks is not in the bytes: phase 3b's check adds its row.
      if (decoded.send === 'sodax') return null; // Only a reviewed card supplies the two sides.
      if (decoded.send === 'token') {
        const t = decoded.tokenSend;
        return [{ direction: 'out', chain: 'solana', ...tokenAmount(knownSolanaToken(decoded.network, t.mint), t.mint, t.amount), counterparty: t.to, basis: 'exact' }];
      }
      const t = decoded.transfer;
      return [{ direction: 'out', chain: 'solana', token: { kind: 'native', symbol: 'SOL' }, amount: displayUnits(t.lamports, 9), unit: 'SOL', counterparty: t.to, basis: 'exact' }];
    }
    case 'sui_tx': {
      if (decoded.send === 'sodax') return null; // Only a reviewed card supplies the two sides.
      // A token send's token is its type in the signed bytes; its decimals come only from the list.
      if (decoded.send === 'token') {
        const t = decoded.tokenSend;
        return [{ direction: 'out', chain: 'sui', ...tokenAmount(knownSuiToken(decoded.network, t.coinType), t.coinType, t.amount), counterparty: t.to, basis: 'exact' }];
      }
      const t = decoded.transfer;
      return [{ direction: 'out', chain: 'sui', token: { kind: 'native', symbol: 'SUI' }, amount: displayUnits(t.mist, 9), unit: 'SUI', counterparty: t.to, basis: 'exact' }];
    }
    case 'stellar_tx': {
      const env = decoded.envelope;
      const tx = env.tx;
      // Operations from the user's own account, the user paying the fee: each one modelled, or none.
      if (env.envelope === 'fee_bump' || tx.operations.length === 0) return null;
      const all: SummaryMovement[] = [];
      for (const op of tx.operations) {
        if (!isMeStellar(op.source ?? tx.source, me)) return null;
        const rows = stellarOpMovements(decoded.networkPassphrase, op, me);
        if (rows === null) return null;
        all.push(...rows);
      }
      return all;
    }
    default:
      return null;
  }
}

/** A token amount as a row has it: a listed token by its symbol and decimals, any other in units. */
function tokenAmount(token: KnownToken | null, id: string, n: bigint, dir: AmountDirection = 'out'): Pick<SummaryMovement, 'token' | 'amount' | 'unit'> {
  return token ? { token: { kind: 'listed', symbol: token.symbol, id }, amount: displayUnits(n, token.decimals, dir), unit: token.symbol } : { token: { kind: 'unlisted', id }, amount: groupDigits(n.toString()), unit: units(n) };
}

/** A collectible row's token and count. */
const collectible = (collection: string, item: string | null, n: bigint | null): Pick<SummaryMovement, 'token' | 'amount' | 'unit'> => ({
  token: { kind: 'collectible', id: collection, item },
  amount: n === null ? null : groupDigits(n.toString()),
  unit: n === 1n ? 'item' : 'items',
});

/**
 * One EVM call's movements, sent with no coin (an ordinary transaction's, or one call of a sponsored batch): `[]` for a
 * call that moves nothing (Journear's demo check-in), null for one the card doesn't model. Modelled, only on a
 * contract Journear knows (D978: a listed token or a verified contract): an ERC-20 `transfer`; `transferFrom` from the
 * user's own account; `approve` and `increaseAllowance`; `setApprovalForAll(…, true)`; a collectible's
 * `safeTransferFrom` (ERC-721 and ERC-1155) and `safeBatchTransferFrom` from the user's own account. (Before D978 an
 * unlisted token's `transfer` and any collection's calls had rows too.)
 */
function evmCallMovements(chainId: number, to: string, data: string, call: DecodedEvmCall | null, me: string): SummaryMovement[] | null {
  if (isDemoCheckInCall(chainId, to, data, 0n)) return [];
  // D978: on a contract whose code Journear doesn't know, a function's name is only its claim: no rows, as for a call
  // Journear can't read.
  if (!call || !knownContract({ kind: 'evm', chainId }, to)) return null;
  const a = call.args;
  const token = knownEvmToken(chainId, to);
  const row = (direction: SummaryMovement['direction'], what: Pick<SummaryMovement, 'token' | 'amount' | 'unit'>, counterparty: string, extra: Partial<SummaryMovement> = {}): SummaryMovement => ({ direction, chain: 'evm', ...what, counterparty, basis: 'exact', ...extra });
  const allow = (spender: string, amount: bigint, further: boolean): SummaryMovement[] | null => {
    if (!token || amount === 0n) return null;
    const more = further ? { further: true as const } : {};
    return [unlimited(amount, token) ? row('allow', { ...tokenAmount(token, to, amount), amount: null }, spender, { noLimit: true, ...more }) : row('allow', tokenAmount(token, to, amount), spender, more)];
  };
  switch (call.signature) {
    case 'transfer(address,uint256)': {
      const recipient = abiAddr(a[0]);
      const amount = abiUint(a[1]);
      if (recipient === null || amount === null || amount === 0n || sameEvm(recipient, me)) return null;
      return [row('out', tokenAmount(token, to, amount), recipient)];
    }
    case 'transferFrom(address,address,uint256)': {
      const from = abiAddr(a[0]);
      const recipient = abiAddr(a[1]);
      const amount = abiUint(a[2]);
      if (!token || from === null || recipient === null || amount === null || amount === 0n || !sameEvm(from, me) || sameEvm(recipient, me)) return null;
      return [row('out', tokenAmount(token, to, amount), recipient)];
    }
    case 'approve(address,uint256)':
    case 'increaseAllowance(address,uint256)': {
      const spender = abiAddr(a[0]);
      const amount = abiUint(a[1]);
      return spender === null || amount === null ? null : allow(spender, amount, call.signature.startsWith('increase'));
    }
    case 'setApprovalForAll(address,bool)': {
      const operator = abiAddr(a[0]);
      return operator === null || abiBool(a[1]) !== true ? null : [row('allow', collectible(to, null, null), operator, { noLimit: true })];
    }
    case 'safeTransferFrom(address,address,uint256)':
    case 'safeTransferFrom(address,address,uint256,bytes)':
    case 'safeTransferFrom(address,address,uint256,uint256,bytes)': {
      const from = abiAddr(a[0]);
      const recipient = abiAddr(a[1]);
      const id = abiUint(a[2]);
      const n = call.signature.includes('uint256,uint256') ? abiUint(a[3]) : 1n;
      if (from === null || recipient === null || id === null || n === null || n === 0n || !sameEvm(from, me) || sameEvm(recipient, me)) return null;
      return [row('out', collectible(to, id.toString(), n), recipient)];
    }
    case 'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)': {
      const from = abiAddr(a[0]);
      const recipient = abiAddr(a[1]);
      const ids = a[2]?.kind === 'array' ? a[2].items.map(abiUint) : [];
      const amounts = a[3]?.kind === 'array' ? a[3].items.map(abiUint) : [];
      if (from === null || recipient === null || !sameEvm(from, me) || sameEvm(recipient, me)) return null;
      if (ids.length === 0 || ids.length > MAX_SUMMARY_STEPS || ids.length !== amounts.length || ids.some((x) => x === null) || amounts.some((x) => x === null || x === 0n)) return null;
      return ids.map((id, i) => row('out', collectible(to, (id as bigint).toString(), amounts[i] as bigint), recipient));
    }
    default:
      return null;
  }
}

/**
 * The permissions a typed-data signature grants, for a network it names and tokens on Journear's list only: an
 * EIP-2612 or DAI permit of the user's own tokens, and Permit2's allowances and one-time transfers (its own domain;
 * the witness forms carry what Journear can't read: none). A cancel (an amount of 0) is no row; anything else: none.
 */
function typedDataMovements(decoded: Extract<DecodedApproval, { kind: 'eip712' }>, me: string, nowMs?: number): SummaryMovement[] | null {
  const { typedData: td, chainId } = decoded;
  if (chainId === null) return null;
  const verifying = str(td.domain.verifyingContract);
  const pt = td.primaryType;
  const m = td.message;
  const typeCount = Object.keys(td.types).length;
  const allow = (tokenAddr: string, spender: string, amount: bigint): SummaryMovement | null => {
    const token = knownEvmToken(chainId, tokenAddr);
    if (!token) return null;
    const what = tokenAmount(token, tokenAddr, amount);
    return unlimited(amount, token) ? { direction: 'allow', chain: 'evm', ...what, amount: null, counterparty: spender, basis: 'exact', noLimit: true } : { direction: 'allow', chain: 'evm', ...what, counterparty: spender, basis: 'exact' };
  };
  if (pt === 'Permit' && verifying && typeCount === 2 && sameFields(td.types.Permit, EIP2612_PERMIT)) {
    const owner = str(m.owner);
    const spender = str(m.spender);
    const value = big(m.value);
    if (owner === null || spender === null || value === null || value === 0n || !sameEvm(owner, me)) return null;
    const r = allow(verifying, spender, value);
    return r ? [r] : null;
  }
  if (pt === 'Permit' && verifying && typeCount === 2 && sameFields(td.types.Permit, DAI_PERMIT)) {
    const holder = str(m.holder);
    const spender = str(m.spender);
    if (holder === null || spender === null || m.allowed !== true || !sameEvm(holder, me)) return null;
    const r = allow(verifying, spender, UINT256_MAX);
    return r ? [r] : null;
  }
  const shape = Object.hasOwn(PERMIT2_SHAPES, pt) ? PERMIT2_SHAPES[pt] : undefined;
  const isPermit2Domain = td.domain.name === 'Permit2' && verifying !== null && sameEvm(verifying, PERMIT2_ADDRESS) && td.domain.version === undefined;
  if (shape && isPermit2Domain && sameFields(td.types[pt], shape.fields) && sameFields(td.types[shape.sub[0]], shape.sub[1]) && typeCount === 3) {
    const spender = str(m.spender);
    if (spender === null || nowMs === undefined) return null;
    // An expired signature or allowance: no rows (it moves nothing now, and "now or later" would be wrong).
    const now = BigInt(Math.floor(nowMs / 1000));
    const allowance = pt === 'PermitSingle' || pt === 'PermitBatch';
    const deadline = big(allowance ? m.sigDeadline : m.deadline);
    if (deadline === null || deadline < now) return null;
    const entries = (allowance ? m.details : m.permitted) as TypedDataValue;
    const rows: SummaryMovement[] = [];
    for (const e of Array.isArray(entries) ? (entries as readonly TypedDataValue[]) : [entries]) {
      const s = struct(e);
      const tokenAddr = s ? str(s.token) : null;
      const amount = s ? big(s.amount) : null;
      if (tokenAddr === null || amount === null) return null;
      if (allowance) {
        // Permit2 reads an expiration of 0 as "this block": not expired yet.
        const expiration = s ? big(s.expiration) : null;
        if (expiration === null || (expiration !== 0n && expiration < now)) return null;
      }
      if (amount === 0n) continue;
      const r = allow(tokenAddr, spender, amount);
      if (r === null) return null;
      rows.push(allowance ? r : { ...r, once: true });
    }
    return rows;
  }
  return null;
}

/**
 * One Stellar operation's movements (from the user's own account): a payment to someone else, an account creation, a
 * path payment (to the user's own account: what leaves and what arrives; to someone else: what leaves and what reaches
 * them), and a Soroban token's `transfer` from the user or `approve`, when its authorizations hold exactly that call,
 * only on a contract Journear knows (D978: a listed token or a verified contract). Anything else: null.
 */
function stellarOpMovements(pass: string, op: StellarOperation, me: string): SummaryMovement[] | null {
  const asset = (a: string, stroops: string, dir: AmountDirection): Pick<SummaryMovement, 'token' | 'amount' | 'unit'> => {
    if (a === 'native') return { token: { kind: 'native', symbol: 'XLM' }, amount: displayUnits(BigInt(stroops), 7, dir), unit: 'XLM' };
    const listed = knownStellarToken(pass, a);
    if (listed) return { token: { kind: 'listed', symbol: listed.symbol, id: a }, amount: displayUnits(BigInt(stroops), listed.decimals, dir), unit: listed.symbol };
    const amount = displayUnits(BigInt(stroops), 7, dir);
    return { token: { kind: 'unlisted', id: a }, amount, unit: amount === '1' ? 'unit' : 'units' };
  };
  const row = (direction: SummaryMovement['direction'], a: string, stroops: string, counterparty: string, bound?: 'at_most' | 'at_least'): SummaryMovement => ({ direction, chain: 'stellar', ...asset(a, stroops, direction === 'out' ? 'out' : 'in'), counterparty, basis: 'exact', ...(bound ? { bound } : {}) });
  switch (op.type) {
    case 'payment':
      return isMeStellar(op.destination, me) || BigInt(op.amount) <= 0n ? null : [row('out', op.asset, op.amount, op.destination)];
    case 'createAccount':
      return BigInt(op.startingBalance) <= 0n ? null : [row('out', 'native', op.startingBalance, op.destination)];
    case 'pathPaymentStrictReceive':
      return isMeStellar(op.destination, me) ? [row('out', op.sendAsset, op.sendMax, op.destination, 'at_most'), row('in', op.destAsset, op.destAmount, op.destination)] : [row('out', op.sendAsset, op.sendMax, op.destination, 'at_most'), row('arrive', op.destAsset, op.destAmount, op.destination)];
    case 'pathPaymentStrictSend':
      return isMeStellar(op.destination, me) ? [row('out', op.sendAsset, op.sendAmount, op.destination), row('in', op.destAsset, op.destMin, op.destination, 'at_least')] : [row('out', op.sendAsset, op.sendAmount, op.destination), row('arrive', op.destAsset, op.destMin, op.destination, 'at_least')];
    case 'invokeHostFunction': {
      const f = op.hostFunction;
      if (f.type !== 'invokeContract') return null;
      // Its authorizations hold exactly this call and nothing under it (else it may do more than the call says).
      if (!op.auth.every((auth) => auth.rootInvocation.function.type === 'contractFn' && sameCall(auth.rootInvocation.function, f) && auth.rootInvocation.subInvocations.length === 0)) return null;
      const args = f.args;
      const token = knownStellarToken(pass, f.contract);
      // D978: only on a contract whose code Journear knows.
      if (!knownContract({ kind: 'stellar', networkPassphrase: pass }, f.contract)) return null;
      if (f.function === 'transfer' && args.length === 3 && args[2]?.type === 'i128') {
        const from = scAddr(args[0]);
        const to = scAddr(args[1]);
        const amount = scInt(args[2]);
        if (from === null || to === null || amount === null || amount <= 0n || !isMeStellar(from, me) || isMeStellar(to, me)) return null;
        return [{ direction: 'out', chain: 'stellar', ...tokenAmount(token, f.contract, amount), counterparty: to, basis: 'exact' }];
      }
      if (f.function === 'approve' && args.length === 4 && args[2]?.type === 'i128' && args[3]?.type === 'u32') {
        const from = scAddr(args[0]);
        const spender = scAddr(args[1]);
        const amount = scInt(args[2]);
        if (!token || from === null || spender === null || amount === null || amount <= 0n || !isMeStellar(from, me)) return null;
        const what = tokenAmount(token, f.contract, amount);
        return [unlimited(amount, token) ? { direction: 'allow', chain: 'stellar', ...what, amount: null, counterparty: spender, basis: 'exact', noLimit: true } : { direction: 'allow', chain: 'stellar', ...what, counterparty: spender, basis: 'exact' }];
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * A NEAR transaction's movements (D974): every action modelled, or none. A transfer (summed, to the receiver); a
 * standard `ft_transfer` or `ft_transfer_call` (the token by Journear's list), `nft_transfer` or `nft_transfer_call`
 * (the collectible), `nft_approve` (a permission for that one collectible), each with exactly the standard's arguments
 * and only on a contract on Journear's reviewed list (D978: elsewhere a call Journear doesn't model); the NEAR such a
 * call attaches beyond the standard's one-yoctoNEAR security deposit (to the
 * contract). One other call that attaches more than one yoctoNEAR: that NEAR, "and maybe more" (kept only for a call
 * Journear can't read: withMovements).
 */
function nearMovements(actions: readonly NearAction[], receiverId: string, signerId: string, network: NearNetwork): SummaryMovement[] | null {
  if (actions.length === 0 || receiverId === signerId) return null;
  // NEAR sent with a call goes to the program it calls (plain transfers only: to an account).
  const calls = actions.some((a) => a.type === 'functionCall');
  const native = (yocto: bigint, maybeMore: boolean): SummaryMovement => ({ direction: 'out', chain: 'near', token: { kind: 'native', symbol: 'NEAR' }, amount: displayUnits(yocto, 24), unit: 'NEAR', counterparty: receiverId, basis: 'exact', ...(maybeMore ? { maybeMore: true as const } : {}), ...(calls ? { program: true as const } : {}) });
  let attached = 0n;
  const rows: SummaryMovement[] = [];
  for (const a of actions) {
    if (a.type === 'transfer') {
      attached += a.deposit;
      continue;
    }
    if (a.type !== 'functionCall') return null;
    const m = nearMethodName(a.methodName);
    // D978: a standard method is modelled only on a contract whose code Journear knows (its reviewed list).
    const args = m.text !== null && NEAR_STANDARD_METHODS.has(m.text) && knownContract({ kind: 'near', network }, receiverId) ? jsonArgs(a.args) : null;
    if (m.text === null || args === null || !nearStandardShape(m.text, args as StrictJsonObject)) {
      // One call the card doesn't model: only its attached NEAR, "and maybe more", when Journear can't read it.
      return actions.length === 1 && a.deposit > 1n ? [native(a.deposit, true)] : null;
    }
    if (m.text === 'ft_transfer' || m.text === 'ft_transfer_call') {
      const to = args.receiver_id as string;
      const n = BigInt(args.amount as string);
      if (to === signerId || n === 0n) return null;
      rows.push({ direction: 'out', chain: 'near', ...tokenAmount(knownNearToken(network, receiverId), receiverId, n), counterparty: to, basis: 'exact', ...(m.text === 'ft_transfer_call' ? { program: true as const } : {}) });
    } else if (m.text === 'nft_transfer' || m.text === 'nft_transfer_call') {
      const to = args.receiver_id as string;
      if (to === signerId) return null;
      rows.push({ direction: 'out', chain: 'near', ...collectible(receiverId, args.token_id as string, 1n), counterparty: to, basis: 'exact', ...(m.text === 'nft_transfer_call' ? { program: true as const } : {}) });
    } else {
      // nft_approve: that one collectible, for the account it names.
      rows.push({ direction: 'allow', chain: 'near', ...collectible(receiverId, args.token_id as string, 1n), counterparty: args.account_id as string, basis: 'exact' });
    }
    // The standard's one-yoctoNEAR security deposit isn't a row; more is NEAR sent to the contract.
    if (a.deposit > 1n) attached += a.deposit;
  }
  return attached > 0n ? [...rows, native(attached, false)] : rows;
}

/** Raw signing's summary: the request's bytes can't be read, and signing them could do anything. Also a blind hash message's, on every chain the rule covers. */
function rawSigning(): ApprovalSummary {
  return {
    headline: [APP, ' wants you to sign something Journear can’t read'],
    lines: [],
    fee: null,
    network: null,
    warnings: [{ level: 'danger', code: 'raw_signing', short: ['Asks you to sign something Journear can’t read'], text: ['Signing this could hand over your whole account and everything in it. Reject it unless you know exactly why you’re signing.'] }],
    explainable: false,
  };
}

function summarize(decoded: DecodedApproval, ctx: SummaryContext): ApprovalSummary {
  switch (decoded.kind) {
    case 'evm_tx':
      // The signer's own spender is read for a single EVM transaction only (spenderOf checks its chain).
      return evmTx(decoded.chainId, decoded.tx, ctx.address, ctx.ownSpender);
    case 'evm_sponsored':
      return sponsoredAction(decoded, ctx.address);
    case 'eip712':
      return typedData(decoded, ctx.address);
    case 'personal_sign':
    case 'stellar_message':
      // A blind hash (32 bytes, or text that is only a 32-byte hash in hex) is said as raw signing is: Journear can't
      // tell what it authorises, and it is raw signing's rule that lets it through at all. Worked out from these bytes.
      // A Stellar message also when it is a 32-byte hash in canonical base64.
      if (decoded.kind === 'stellar_message' ? isStellarHashDecodedMessage(decoded.message) : isHashDecodedMessage(decoded.message)) return rawSigning();
      return message(decoded.kind, decoded.message.text, ctx);
    case 'solana_message':
    case 'sui_message':
      // Always readable (the message rule refused anything else); the text, or a Solana off-chain message's body. A
      // blind hash (that text is 32 bytes, only a 32-byte hash in hex, or 32 bytes in base58) is said as raw signing is.
      if (decoded.message.text !== null && isSolanaSuiHashText(decoded.message.text)) return rawSigning();
      return message(decoded.kind, decoded.message.text, ctx);
    case 'stellar_tx':
      return stellarTx(decoded, ctx.address);
    case 'stellar_auth_entry':
      return stellarAuth(decoded, ctx.address);
    case 'raw':
      return rawSigning();
    case 'near_tx':
      return nearActions(decoded.tx.actions, decoded.tx.receiverId, decoded.tx.signerId, false, decoded.network, ctx.reviewedNear);
    case 'near_delegate':
      return nearActions(decoded.delegate.actions, decoded.delegate.receiverId, decoded.delegate.senderId, true, decoded.network, ctx.reviewedNear);
    case 'near_message': {
      const readable = decoded.message.text !== null;
      const generic: ApprovalSummary = {
        headline: [APP, ' wants you to sign a message for ', code(decoded.payload.recipient)],
        lines: [],
        fee: null,
        network: null,
        warnings: readable ? [] : [unreadableMessage()],
        explainable: readable,
      };
      // The signature stamp's message, exactly (a readable one: the window shows it as text).
      const r = readable ? reviewedNearMessage({ message: decoded.payload.message, recipient: decoded.payload.recipient, callbackUrl: decoded.payload.callbackUrl }, ctx.address, ctx.reviewedNear) : null;
      if (r === null) return generic;
      const { headline, lines } = reviewedNearReading(r, false);
      return { ...generic, headline, lines, reviewed: true };
    }
    case 'solana_tx': {
      if (decoded.send === 'sodax') {
        // Today's red for a call it can't explain; a reviewed card replaces it only with live entries at both ends.
        return { ...UNEXPLAINED_SUMMARY, warnings: [cannotTell('danger')], network: [solanaNetworkLabel(decoded.network)], fee: rowValue(upTo(solDisplay(decoded.deposit.maxFee))) };
      }
      if (decoded.send === 'token') return solanaTokenSendSummary(decoded.tokenSend, decoded.network);
      // The EVM plain send's words (evmTx): the amount, the recipient whole in its row; the fee exact (one signature).
      const t = decoded.transfer;
      return {
        headline: [APP, ' wants to send ', strong(solDisplay(t.lamports)), ' to ', code(t.to, 'to')],
        lines: [],
        fee: [strong(solDisplay(t.feeLamports))],
        network: [solanaNetworkLabel(decoded.network)],
        warnings: [],
        explainable: true,
      };
    }
    case 'sui_tx': {
      if (decoded.send === 'sodax') {
        return { ...UNEXPLAINED_SUMMARY, warnings: [cannotTell('danger')], network: [suiNetworkLabel(decoded.network)], fee: rowValue(upTo(suiDisplay(decoded.tx.gas.budget))) };
      }
      if (decoded.send === 'token') return suiTokenSendSummary(decoded.tokenSend, decoded.network);
      // Solana's words; the fee in the EVM send's words, "Up to" the gas budget (what Sui charges is known only after
      // the transaction runs, and never more than the budget).
      const t = decoded.transfer;
      return {
        headline: [APP, ' wants to send ', strong(suiDisplay(t.mist)), ' to ', code(t.to, 'to')],
        lines: [],
        fee: rowValue(upTo(suiDisplay(t.gasBudget))),
        network: [suiNetworkLabel(decoded.network)],
        warnings: [],
        explainable: true,
      };
    }
  }
}

/**
 * Solana phase 3: a token send, in the EVM token transfer's words (evmTx `transfer`): "{App} wants to send 25 USDC to
 * {recipient}" and "This is the real USDC token ({mint})." for a listed mint; "… 25,000,000 units of an unlisted token
 * to {recipient}" and the unlisted line otherwise (D1113 point 3). The decimals come only from the list, never from the
 * bytes (a made-up token can state any). The recipient is the wallet in the signed bytes; the token accounts are in the
 * fold. The fee is the network fee, exact; the setup fee of an opened account is phase 3b's check's row.
 */
function solanaTokenSendSummary(t: SolanaTokenSend, network: SolanaTokenNetwork): ApprovalSummary {
  const token = knownSolanaToken(network, t.mint);
  return {
    headline: [APP, ' wants to send ', ...amountOf(t.amount, token), ' to ', code(t.to, 'to')],
    lines: [token ? realTokenLine(t.mint, token) : unlistedLine(t.amount, t.mint)],
    fee: [strong(solDisplay(t.feeLamports))],
    network: [solanaNetworkLabel(network)],
    warnings: [],
    explainable: true,
  };
}

/**
 * The listed symbol an unlisted Sui type imitates, or null: its module or its struct name, each read with every `_`
 * taken out (case is already folded by the shape), compared by shape with the network's listed symbols. So
 * `::usdc::USDC`, `::USDC::Coin`, `::x::USD_C` and `::x::_USDC_` all read as USDC.
 */
export function suiImitatedSymbol(network: SuiTokenNetwork, coinType: string, list: KnownTokenList = KNOWN_TOKENS): string | null {
  const parts = coinType.split('::');
  if (parts.length !== 3) return null;
  for (const part of [parts[1] as string, parts[2] as string]) {
    const symbol = imitatedSymbolOn({ kind: 'sui', network }, part.replaceAll('_', ''), list);
    if (symbol !== null) return symbol;
  }
  return null;
}

/**
 * Sui phase 3: a token send, in Solana's token send's words: "{App} wants to send 25 USDC to {recipient}" and "This is
 * the real USDC token ({type})." for a listed type; "… 25,000,000 units of an unlisted token to {recipient}" and the
 * unlisted line otherwise. The token is its type in the signed bytes, compared exactly with the list; decimals come
 * only from the list. On Sui a token's name is part of its type and anyone can publish `0x<their package>::usdc::USDC`:
 * an unlisted type whose module or name has a listed symbol's shape gets Stellar's copy warning (suiImitatedSymbol).
 * The fee is "Up to" the gas budget, as a plain SUI send's (the recipient's new coin's storage is inside it).
 */
function suiTokenSendSummary(t: SuiTokenSend, network: SuiTokenNetwork): ApprovalSummary {
  const token = knownSuiToken(network, t.coinType);
  const copied = token === null ? suiImitatedSymbol(network, t.coinType) : null;
  return {
    headline: [APP, ' wants to send ', ...amountOf(t.amount, token), ' to ', code(t.to, 'to')],
    lines: [token ? realTokenLine(t.coinType, token) : unlistedLine(t.amount, t.coinType)],
    fee: rowValue(upTo(suiDisplay(t.gasBudget))),
    network: [suiNetworkLabel(network)],
    warnings: copied ? [lookalikeToken(copied, t.coinType)] : [],
    explainable: true,
  };
}

// ---- piece 6: reviewed program calls (D1078) ----

/** W7: a reviewed Sodax call that pays out on a chain Journear has no reading for. */
export const RECEIVER_UNCHECKED_TEXT = 'Journear can’t check who gets paid.';
/** W8: a reviewed Sodax call whose money goes to someone else; then the receiver, whole, when it is known. */
export const PAYS_SOMEONE_ELSE_TEXT = 'This pays someone else, not you.';
// Plan piece D.
/** W9: a reviewed swap's partner fee above 1% of what the user sends. */
export const highFeeText = (percent: string): string => `The fee is ${percent}% of what you send.`;

/**
 * `fee` as a percentage of `sent`, for W9: rounded up to two decimals, so never less than it is, without trailing zeros
 * ("12", "1.5", "1.01"). Only for a fee that is part of `sent` (0 < fee < sent).
 */
export function feePercent(fee: bigint, sent: bigint): string {
  const hundredths = (fee * 10_000n + sent - 1n) / sent;
  const whole = hundredths / 100n;
  const cents = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/u, '');
  return cents ? `${whole}.${cents}` : `${whole}`;
}

/**
 * A request read by a live reviewed call (reviewed-programs.ts sodaxReviewedReading). A card: Journear's own title
 * (the entry's, approved by the Tech Lead), no lines, the "What changes" card from the reading (the whole deposit to
 * the program, by Journear's name for it; what comes out, at least or exactly, on its chain, to the user's own account
 * whole; piece D: a swap's partner fee in its own "Fee" row, part of what is sent, to its receiver whole, with the amber
 * W9 above 1%), and every warning the generic reading had except its "can't check" line (which the reading answers). A red
 * line: the generic reading with W7 or W8 in place of its "can't check" line, still not explainable, no card. The
 * network, the fee and the account are the generic reading's. Null (today's view) for a card whose payout is on a
 * network Sodax doesn't have, which the reading never gives.
 */
function reviewedSummary(r: SodaxReviewedReading, generic: ApprovalSummary): ApprovalSummary | null {
  const others = generic.warnings.filter((w) => w.code !== 'cannot_explain');
  if (r.kind === 'red') {
    const line: SummaryWarning =
      r.line === 'unchecked_chain'
        ? { level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT], short: [RECEIVER_UNCHECKED_TEXT] }
        : r.address !== undefined
          ? { level: 'danger', code: 'pays_someone_else', text: [PAYS_SOMEONE_ELSE_TEXT, ' It goes to ', code(r.address, 'to'), '.'], short: [PAYS_SOMEONE_ELSE_TEXT], spoken: [PAYS_SOMEONE_ELSE_TEXT] }
          : { level: 'danger', code: 'pays_someone_else', text: [PAYS_SOMEONE_ELSE_TEXT], short: [PAYS_SOMEONE_ELSE_TEXT] };
    const { movements: _m, ...rest } = generic;
    return { ...rest, warnings: [line, ...others], explainable: false };
  }
  const family = r.entry.chain.kind;
  const tokenOf = (side: { readonly token: string; readonly symbol: string }): SummaryMovement['token'] => (side.token === 'native' ? { kind: 'native', symbol: side.symbol } : { kind: 'listed', symbol: side.symbol, id: side.token });
  const name = verifiedContract(r.entry.chain, r.program)?.name;
  const send: SummaryMovement = {
    direction: 'out',
    chain: family,
    token: tokenOf(r.send),
    amount: displayUnits(r.send.amount, r.send.decimals, 'out'),
    unit: r.send.symbol,
    counterparty: r.program,
    basis: 'exact',
    program: true,
    ...(name ? { counterpartyName: name } : {}),
  };
  // What comes out, on its own network: that network's family and its name ("On Stellar").
  const to = sodaxNetworkById(r.get.network);
  if (!to) return null;
  const get: SummaryMovement = {
    direction: 'in',
    chain: to.kind,
    ...(r.get.atLeast ? { bound: 'at_least' as const } : {}),
    token: tokenOf(r.get),
    amount: displayUnits(r.get.amount, r.get.decimals, 'in'),
    unit: r.get.symbol,
    counterparty: r.receiver,
    basis: 'exact',
    network: to.name,
  };
  // Piece D: the partner fee, part of "You send", in the same token, to its receiver on Sodax's hub, whole.
  const fee: SummaryMovement | null = r.fee
    ? {
        direction: 'fee',
        chain: family,
        token: send.token,
        amount: displayUnits(r.fee.amount, r.send.decimals, 'out'),
        unit: r.send.symbol,
        counterparty: r.fee.receiver,
        basis: 'exact',
        partOf: /^(about |less than )/u.test(send.amount ?? '') ? null : `${send.amount} ${send.unit}`,
      }
    : null;
  const highFee: SummaryWarning[] = r.fee?.high ? [{ level: 'warning', code: 'high_fee', text: [highFeeText(feePercent(r.fee.amount, r.send.amount))] }] : [];
  const title = r.title;
  const { programRow: _p, movements: _mv, ...base } = generic;
  return {
    ...base,
    headline: [APP, ` wants to ${title.charAt(0).toLowerCase()}${title.slice(1)}`],
    lines: [],
    warnings: [...highFee, ...others],
    explainable: true,
    reviewed: true,
    movements: fee ? [send, get, fee] : [send, get],
    reviewedCall: { id: r.entry.id, hubWallet: r.hubWallet, ...(r.intentId !== undefined ? { intentId: r.intentId } : {}), ...(r.deadline !== undefined ? { deadline: r.deadline } : {}) },
  };
}

/**
 * A Sodax swap or bridge in the mainnet demo: what goes in, what comes out, and at most one warning. The receiver is
 * named only when it isn't the user's own wallet ("They get", and the red line with it whole) or when the window can't
 * tell. A call it can't read in full keeps the generic reading and its red "can't check" line, above what goes in;
 * when it still names someone else, the red line says that instead, with that address whole.
 */
function demoSodaxSummary(v: DemoSodaxView, generic: ApprovalSummary): ApprovalSummary {
  const row = (direction: SummaryMovement['direction'], chain: SummaryMovement['chain'], a: DemoSodaxAmount, extra: Partial<SummaryMovement> = {}): SummaryMovement => ({
    direction,
    chain,
    token: a.token === null ? { kind: 'native', symbol: a.symbol } : { kind: 'listed', symbol: a.symbol, id: a.token },
    amount: displayUnits(a.amount, a.decimals, direction === 'in' || direction === 'arrive' ? 'in' : 'out'),
    unit: a.symbol,
    counterparty: '',
    basis: 'exact',
    noWho: true,
    ...extra,
  });
  const sends = v.sends.map((a) => row('out', v.chain, a));
  const takes = v.sends.map((a) => ({ token: a.token, units: a.amount }));
  const { movements: _m, programRow, ...base } = generic;
  const r = v.route;
  const goes = (address: string): SummaryText => [' It goes to ', code(address, 'to'), '.'];
  const someoneElse = (address: string): SummaryWarning => ({ level: 'danger', code: 'pays_someone_else', text: [PAYS_SOMEONE_ELSE_TEXT, ...goes(address)], short: [PAYS_SOMEONE_ELSE_TEXT], spoken: [PAYS_SOMEONE_ELSE_TEXT] });
  if (!r) return { ...base, ...(programRow === undefined ? {} : { programRow }), ...(v.paysOther === null ? {} : { warnings: [someoneElse(v.paysOther)] }), movements: sends, takes };
  const mine = r.receiverIs === 'user';
  const [first] = v.sends;
  const high = first !== undefined && r.fee !== null && r.fee * 100n > first.amount && r.fee < first.amount ? feePercent(r.fee, first.amount) : null;
  const warnings: SummaryWarning[] = !mine
    ? r.receiverIs === 'someone_else'
      ? [someoneElse(r.receiver)]
      : [{ level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT, ...goes(r.receiver)], short: [RECEIVER_UNCHECKED_TEXT], spoken: [RECEIVER_UNCHECKED_TEXT] }]
    : high !== null
      ? [{ level: 'warning', code: 'high_fee', text: [highFeeText(high)] }]
      : [];
  const where = r.network === null ? {} : { network: r.network };
  // "They get" only when it is known to be someone else's: otherwise what comes out is left to the warning.
  const got = r.receiverIs === 'unknown' ? [] : [row(mine ? 'in' : 'arrive', r.chain, r.gets, { ...(r.gets.atLeast ? { bound: 'at_least' as const } : {}), ...where })];
  const send = sends[0];
  const fee = r.fee !== null && first && send ? [row('fee', v.chain, { ...first, amount: r.fee }, { partOf: /^(about |less than )/u.test(send.amount ?? '') ? null : `${send.amount} ${send.unit}` })] : [];
  return { ...base, headline: [APP, ` wants to ${r.title.charAt(0).toLowerCase()}${r.title.slice(1)}`], lines: [], warnings, explainable: mine, movements: [...sends, ...got, ...fee], takes };
}

/** A limited permission to one of Sodax's own accounts (`spenders`), without the amber line its card already says. */
function withoutSodaxPermission(s: ApprovalSummary, spenders: readonly string[] | undefined): ApprovalSummary {
  const [only, ...more] = s.movements ?? [];
  if (!spenders || !only || more.length > 0 || only.direction !== 'allow' || only.noLimit || !spenders.some((a) => sameEvm(a, only.counterparty))) return s;
  return { ...s, headline: [APP, ' wants you to let Sodax use your ', only.unit], warnings: s.warnings.filter((w) => w.code !== 'spend_permission'), movements: [{ ...only, noWho: true }] };
}

/** A summary text as one string, with `appName` in place of the app part (tests, logs of the page's own text). */
export const summaryString = (t: SummaryText, appName: string): string => t.map((p) => (typeof p === 'string' ? p : p.kind === 'app' ? appName : p.text)).join('');
