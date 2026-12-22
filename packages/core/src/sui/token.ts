// Sui phase 3a: the token send (a `Coin<T>` other than SUI), the second shape the vault signs on Sui. Pure, beside
// phase 1's plain SUI send (codec.ts suiPlainSend), and run in the vault before any popup, in the window on its own
// decode and in the signer on the key's own address, all through one entry (suiTransaction).
//
// The one shape: Sui's own framework function `0x2::pay::split_and_transfer<T>(c: &mut Coin<T>, amount: u64,
// recipient: address, ctx)`, which carries the token's type in the signed bytes (a Move call's type argument), so the
// token, the amount and the recipient are all read from what is signed and the chain itself fails the send if the coin
// isn't a `Coin<T>`. Exactly these commands:
//   1. MergeCoins(Input(coin 0), [Input(coin 1) … Input(coin k)])   only, and always, when there are 2 or more coins
//   2. MoveCall 0x2::pay::split_and_transfer<T>(Input(coin 0), Input(amount), Input(recipient))   always, last
// and these inputs, each used exactly once: 1 to SUI_MAX_TOKEN_COINS owned coin objects, an 8-byte pure amount (u64)
// and a 32-byte pure recipient. `T` is a struct with no type parameters of its own, never `0x2::sui::SUI` (a plain SUI
// send exists). The gas coin is used nowhere.
//
// The shape Sui libraries build by default (SplitCoins of a coin object, then TransferObjects) is refused: it names no
// type, so the token would have to come from a provider. So are a whole coin moved with no amount, a token held in the
// address balance (any FundsWithdrawal input, or a coin input that is a coin reservation), and any other Move call. Each refusal has its own reason. Everything
// phase 1 refuses about the sender, the sponsor, the gas and the network stays refused, first (codec.ts suiGasRule); the
// one change: a token send may name no gas payment at all (the fee from the user's SUI address balance, as Sui's
// builder does it for a token send when that balance covers the budget) when its expiration names testnet's chain in
// the signed bytes.
//
// The recipient: not the user, not an object in the request (a coin or gas coin id), not `T`'s own package and not
// below 0x10000 (Sui's framework and system objects). On Sui an object id and a wallet address look the same, and
// tokens sent to an object's id can't be got back.
//
// What this rule can't see is whether the coins really are `Coin<T>` and hold enough (the chain fails the send if
// not): that, and whether the send would do exactly what the window says, is the two-provider check of phase 3b;
// without it a token send is refused (`sui_token_check_off`, vault/signing.ts SubjectRules.suiTokenSends).
//
// The network (M3c): every rule here takes it, required (the approved request's), and passes it to the gas rule. A
// coin type that only the other network's token list names is refused offline as `sui_other_network` (the twin of
// Solana's `solana_other_network`): a testnet request naming mainnet USDC, or the reverse. A type both list passes on
// each. Defence in depth only: it says nothing about SUI or an unlisted type.
import { SODAX_SUI, type SodaxDepositReading, type SodaxReceivers, type SodaxSuiReadOptions, type SodaxSuiWholeCoin, type SodaxUnread, readSodaxSuiDeposit } from '../sodax-deposit.ts';
import { toHex } from '../bytes.ts';
import { KNOWN_TOKENS, type KnownTokenList, knownToken } from '../known-tokens.ts';
import {
  SUI_OTHER_NETWORK,
  SUI_REFUSALS,
  type SuiArgument,
  type SuiCheckNetwork,
  type SuiCoinReservation,
  type SuiCommand,
  type SuiObjectRef,
  type SuiPlainSend,
  type SuiRefusalReason,
  type SuiTransactionData,
  type SuiTypeTag,
  checkSuiNetwork,
  isSuiCoinReservation,
  suiGasRule,
  suiPlainSend,
  suiRefusal,
  suiTypeText,
} from './codec.ts';

/** The Sui framework's package address (`0x2`), as the decoder prints addresses. */
export const SUI_FRAMEWORK = `0x${'0'.repeat(63)}2`;
/** SUI's own type: never a token send's (a plain SUI send exists). */
export const SUI_COIN_TYPE = `${SUI_FRAMEWORK}::sui::SUI`;
/** The most coins a token send may merge and spend (each is checked on the request's network before any popup). */
export const SUI_MAX_TOKEN_COINS = 32;
/** Addresses below this are Sui's framework and system objects (0x1, 0x2, 0x3, 0x5, 0x6, 0x8, 0x403, 0xacc, …). */
const FIRST_ORDINARY_ADDRESS = 0x10000n;

/** Why a token send is refused (stable, the vault's error `reason`). */
export type SuiTokenRefusalReason =
  | 'sui_token_no_type'
  | 'sui_token_no_amount'
  | 'sui_token_address_balance'
  | 'sui_token_is_sui'
  | 'sui_not_a_token_send'
  | 'sui_token_too_many_coins'
  | 'sui_token_bad_recipient'
  | 'sui_token_send_to_self'
  | 'sui_token_zero_amount'
  | 'sui_token_check_off';

// The Tech Lead's approved wording (Sui phase 3, question 13).
/** The words of each token refusal: one line, never a value. */
export const SUI_TOKEN_REFUSALS: Readonly<Record<SuiTokenRefusalReason, string>> = Object.freeze({
  sui_token_no_type: 'This token send doesn’t name its token',
  sui_token_no_amount: 'This token send doesn’t state its amount',
  sui_token_address_balance: 'Journear doesn’t send tokens from an address balance yet',
  sui_token_is_sui: 'Journear sends SUI only as a plain SUI send',
  sui_not_a_token_send: 'Journear signs only a plain SUI or token send on Sui for now',
  sui_token_too_many_coins: `Journear signs only Sui token sends that use at most ${SUI_MAX_TOKEN_COINS} coins`,
  sui_token_bad_recipient: 'This recipient isn’t a wallet address',
  sui_token_send_to_self: 'This Sui transaction sends tokens to your own address',
  sui_token_zero_amount: 'This Sui transaction sends no tokens',
  sui_token_check_off: 'Token sends aren’t on in this Journear Passport environment',
});

/** What a token send is: everything from the signed bytes. */
export interface SuiTokenSend {
  /** The user's address (the sender, gas owner and only signer). */
  readonly from: string;
  /** The recipient's address (a pure input, in the signed bytes). */
  readonly to: string;
  /** The token: `T` as Sui prints it, "0x" and 64 hex characters, then `::module::NAME` (the list's key). */
  readonly coinType: string;
  /** `T`'s package address ("0x" and 64 hex characters). */
  readonly coinPackage: string;
  /** `T`'s own name (its last part): what a copy of a listed token imitates. */
  readonly coinName: string;
  /** The amount in the token's smallest units, over 0. */
  readonly amount: bigint;
  /** The coins spent from, in the bytes' order: coin 0 (split from) first, then each one merged into it. */
  readonly coins: readonly SuiObjectRef[];
  /** The most the fee can be: the gas budget, in MIST. */
  readonly gasBudget: bigint;
  readonly gasPrice: bigint;
  /** The SUI coins the fee is paid from (each checked on the request's network before any popup); none when a balance pays. */
  readonly gasCoins: readonly SuiObjectRef[];
  /** The user's SUI address balance reserved for the fee (on the request's network, checked offline), or null. */
  readonly reservation: SuiCoinReservation | null;
  /** True when the bytes name no gas payment at all: the fee comes from the user's SUI address balance. */
  readonly feeFromBalance: boolean;
}

type Refusal<R> = { readonly ok: false; readonly reason: R; readonly message: string };

/** Every reason the vault refuses a Sui transaction. */
export type SuiTransactionRefusalReason = SuiRefusalReason | SuiTokenRefusalReason | 'sui_sodax_changed' | 'sui_reload';

/** The words of every Sui transaction refusal, by reason. */
export const SUI_TRANSACTION_REFUSALS: Readonly<Record<SuiTransactionRefusalReason, string>> = Object.freeze({
  ...SUI_REFUSALS,
  ...SUI_TOKEN_REFUSALS,
  sui_sodax_changed: 'Sodax changed this program since Journear checked it.',
  sui_reload: 'Reload this page and try again.',
});

export type SuiTokenSendResult = { readonly ok: true; readonly send: SuiTokenSend } | Refusal<SuiTransactionRefusalReason>;

const refuse = (reason: SuiTokenRefusalReason): Refusal<SuiTokenRefusalReason> => ({ ok: false, reason, message: SUI_TOKEN_REFUSALS[reason] });
const refusePhase1 = (reason: SuiRefusalReason): Refusal<SuiRefusalReason> => ({ ok: false, reason, message: SUI_REFUSALS[reason] });

type MoveCall = Extract<SuiCommand, { kind: 'MoveCall' }>;

/** Whether a command calls the framework's `module::fn` (package exactly 0x2). */
const isFramework = (c: SuiCommand, module: string, fn: string): c is MoveCall => c.kind === 'MoveCall' && c.package === SUI_FRAMEWORK && c.module === module && c.function === fn;
const isSplitAndTransfer = (c: SuiCommand): c is MoveCall => isFramework(c, 'pay', 'split_and_transfer');

function u64le(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i] as number);
  return v;
}

/** A transaction with no `split_and_transfer<T>` call: what it is instead, so the app sees the real fault. */
function notTheShape(tx: SuiTransactionData): Refusal<SuiTransactionRefusalReason> {
  const { inputs, commands } = tx;
  // The library's steps around its split (an exact amount's destroy_zero) and a send of whole coins name no amount;
  // any other Move call is phase 1's "another Move function".
  const named = (c: SuiCommand) => isFramework(c, 'pay', 'join_vec_and_transfer') || isFramework(c, 'coin', 'destroy_zero');
  if (commands.some((c) => c.kind === 'MoveCall' && !named(c))) return refusePhase1('sui_move_call');
  // The library's shape (1.1 of the plan): a coin other than the gas coin split, then transferred. No step names its type.
  if (commands.some((c) => c.kind === 'SplitCoins' && c.coin.kind !== 'GasCoin')) return refuse('sui_token_no_type');
  const objectInput = (a: SuiArgument) => a.kind === 'Input' && inputs[a.index]?.kind === 'ImmOrOwnedObject';
  if (commands.some((c) => isFramework(c, 'pay', 'join_vec_and_transfer') || (c.kind === 'TransferObjects' && c.objects.some(objectInput)))) return refuse('sui_token_no_amount');
  if (inputs.some((i) => i.kind !== 'Pure')) return refusePhase1('sui_other_inputs');
  return refusePhase1('sui_not_a_send');
}

/** `T` is exactly SUI's own type. */
const isSui = (t: SuiTypeTag | undefined): boolean => t !== undefined && t.kind === 'struct' && t.params.length === 0 && suiTypeText(t) === SUI_COIN_TYPE;

// Sui phase 3.
/**
 * The token rule: the transaction is exactly a token send from `me` (a canonical Sui address) in the one shape, or the
 * reason it isn't. The transaction must already have decoded (decodeSuiTransactionData). Pure: the same answer in the
 * vault, the approval window and the signer. The order of reasons: the plain-send rule's sender, sponsor, gas and network first,
 * then a token in the address balance, then the rest as the token reasons' list (an app sees the real fault), and last
 * a coin type only the other network lists (`sui_other_network`). `network` is required; `list` is for tests.
 */
export function suiTokenSend(tx: SuiTransactionData, me: string, network: SuiCheckNetwork, list: KnownTokenList = KNOWN_TOKENS): SuiTokenSendResult {
  const gas = suiGasRule(tx, me, 'coins_or_balance', network);
  if (!gas.ok) return gas;
  const { inputs, commands } = tx;
  // A token in the address balance (redeem_funds / send_funds): a second shape, for a later phase. Checked before the
  // shape, as it is the one fault an app can't fix by rebuilding the same send.
  if (inputs.some((i) => i.kind === 'FundsWithdrawal')) return refuse('sui_token_address_balance');
  // So is a coin input in the coin reservation form (the address balance as an object ref, its digest ending in the
  // reservation's marker): it is no coin object the vault's lookup could find, and spends the address balance.
  if (inputs.some((i) => i.kind === 'ImmOrOwnedObject' && isSuiCoinReservation(i.ref))) return refuse('sui_token_address_balance');
  const calls = commands.filter((c): c is MoveCall => c.kind === 'MoveCall');
  const sends = calls.filter(isSplitAndTransfer);
  if (sends.length === 0) return notTheShape(tx);
  if (sends.some((c) => c.typeArguments.length === 1 && isSui(c.typeArguments[0]))) return refuse('sui_token_is_sui');
  // Rule 2 and 3: one call, last; before it at most one MergeCoins; exactly three Input arguments.
  const call = sends[0] as MoveCall;
  if (sends.length !== 1 || calls.length !== 1 || commands[commands.length - 1] !== call || commands.length > 2) return refuse('sui_not_a_token_send');
  const merge = commands.length === 2 ? commands[0] : null;
  if (merge !== null && merge?.kind !== 'MergeCoins') return refuse('sui_not_a_token_send');
  // Rule 4: one type argument, a struct with no type parameters of its own.
  const t = call.typeArguments[0];
  if (call.typeArguments.length !== 1 || t?.kind !== 'struct' || t.params.length !== 0) return refuse('sui_not_a_token_send');
  if (call.arguments.length !== 3 || !call.arguments.every((a) => a.kind === 'Input')) return refuse('sui_not_a_token_send');
  const [coinArg, amountArg, toArg] = call.arguments as [Extract<SuiArgument, { kind: 'Input' }>, Extract<SuiArgument, { kind: 'Input' }>, Extract<SuiArgument, { kind: 'Input' }>];
  const coinIndexes = [coinArg.index];
  if (merge !== null) {
    // The merge's destination is the coin split from, every source a coin input: no gas coin, no result.
    if (merge.destination.kind !== 'Input' || merge.destination.index !== coinArg.index || merge.sources.length === 0) return refuse('sui_not_a_token_send');
    for (const s of merge.sources) {
      if (s.kind !== 'Input') return refuse('sui_not_a_token_send');
      coinIndexes.push(s.index);
    }
  }
  // Rule 5: 1 to SUI_MAX_TOKEN_COINS coins.
  if (coinIndexes.length > SUI_MAX_TOKEN_COINS) return refuse('sui_token_too_many_coins');
  // Every input used exactly once: the coins, the amount, the recipient, and nothing else.
  const used = [...coinIndexes, amountArg.index, toArg.index];
  if (new Set(used).size !== used.length || used.length !== inputs.length || used.some((i) => i >= inputs.length)) return refuse('sui_not_a_token_send');
  const coins: SuiObjectRef[] = [];
  for (const i of coinIndexes) {
    const input = inputs[i];
    if (input?.kind !== 'ImmOrOwnedObject') return refuse('sui_not_a_token_send');
    coins.push(input.ref);
  }
  const amountIn = inputs[amountArg.index];
  const toIn = inputs[toArg.index];
  if (amountIn?.kind !== 'Pure' || toIn?.kind !== 'Pure' || amountIn.bytes.length !== 8 || toIn.bytes.length !== 32) return refuse('sui_not_a_token_send');
  // Rule 5: no coin twice, none also a gas coin (the network refuses both; so does this rule, before any window).
  const coinIds = coins.map((c) => c.objectId);
  const gasIds = tx.gas.payment.map((p) => p.objectId);
  if (new Set(coinIds).size !== coinIds.length || coinIds.some((id) => gasIds.includes(id))) return refuse('sui_not_a_token_send');
  // Rule 7: the recipient is a wallet address as far as the bytes can tell.
  const to = `0x${toHex(toIn.bytes)}`;
  if (coinIds.includes(to) || gasIds.includes(to) || to === t.address || BigInt(to) < FIRST_ORDINARY_ADDRESS) return refuse('sui_token_bad_recipient');
  // Rule 6.
  if (to === me) return refuse('sui_token_send_to_self');
  const amount = u64le(amountIn.bytes);
  if (amount === 0n) return refuse('sui_token_zero_amount');
  // The offline network check: a coin type the other network lists and this one doesn't.
  const coinType = suiTypeText(t);
  if (knownToken({ kind: 'sui', network }, coinType, list) === null && knownToken({ kind: 'sui', network: SUI_OTHER_NETWORK[network] }, coinType, list) !== null) return suiRefusal('sui_other_network', network);
  return {
    ok: true,
    send: {
      from: me,
      to,
      coinType,
      coinPackage: t.address,
      coinName: t.name,
      amount,
      coins,
      gasBudget: tx.gas.budget,
      gasPrice: tx.gas.price,
      gasCoins: gas.gasCoins,
      reservation: gas.reservation,
      feeFromBalance: tx.gas.payment.length === 0,
    },
  };
}

// Plan piece M5g.
/** A whole-coin deposit's amount, bound to its coins (the vault reads it; the reader checks the binding). */
export type { SodaxSuiWholeCoinAmount } from '../sodax-deposit.ts';

export interface SuiSodaxOptions extends Omit<SodaxSuiReadOptions, 'fees' | 'receivers'> {
  readonly chainIdentifier: string;
  readonly receivers: SodaxReceivers;
}
export interface SuiTransactionOptions {
  /** Trusted build and session data only. Omit outside the staff demo. */
  readonly sodax?: SuiSodaxOptions;
}

export type SuiSodaxDeposit = Extract<SodaxDepositReading, { kind: 'swap' | 'bridge' }>;
export type SuiTransactionResult =
  | { readonly ok: true; readonly send: 'sodax'; readonly deposit: SuiSodaxDeposit }
  | { readonly ok: true; readonly send: 'sui'; readonly transfer: SuiPlainSend }
  | { readonly ok: true; readonly send: 'token'; readonly tokenSend: SuiTokenSend }
  | (Refusal<SuiTransactionRefusalReason> & { readonly unread?: SodaxUnread; readonly wholeCoin?: SodaxSuiWholeCoin });

// The plain-send rule is phase 1's.
/**
 * Only an explicit option on mainnet adds the Sodax reader. The demo and signer separately require a live
 * entry for the route it finds. Otherwise a transaction with a Move call, a coin object or an
 * address-balance withdrawal among its inputs is read by the token rule (which names what such a transaction is when
 * it isn't the one token shape); every other one by the plain-send rule, unchanged. `network` is required.
 */
export function suiTransaction(tx: SuiTransactionData, me: string, network: SuiCheckNetwork): Exclude<SuiTransactionResult, { send: 'sodax' }>;
export function suiTransaction(tx: SuiTransactionData, me: string, network: SuiCheckNetwork, options?: SuiTransactionOptions): SuiTransactionResult;
export function suiTransaction(tx: SuiTransactionData, me: string, network: SuiCheckNetwork, options: SuiTransactionOptions = {}): SuiTransactionResult {
  if (network === 'mainnet' && Object.hasOwn(options, 'sodax') && options.sodax) {
    // Keep the ordinary gas and replay checks. Never forward a caller's fee-reading switch to the signing rule.
    const { chainIdentifier, listing, receivers, nowMs, wholeCoin } = options.sodax;
    const deposit = readSodaxSuiDeposit(tx, chainIdentifier, me, { listing, receivers, nowMs, ...(wholeCoin !== undefined ? { wholeCoin } : {}) });
    // Another package given Sodax's own Config or connection State is Sodax's code after an upgrade (or before the
    // reviewed version): refused until that version is reviewed and pinned, never re-targeted or read as ours.
    if (deposit.kind === 'not_sodax' && chainIdentifier === SODAX_SUI.chainIdentifier && passesSodaxObjects(tx)) return { ok: false, reason: 'sui_sodax_changed', message: SUI_TRANSACTION_REFUSALS.sui_sodax_changed };
    if (deposit.kind !== 'not_sodax') {
      const gas = suiGasRule(tx, me, 'coins_or_balance', network);
      if (!gas.ok) return gas;
      if (deposit.kind === 'swap' || deposit.kind === 'bridge') return { ok: true, send: 'sodax', deposit };
      if (deposit.kind === 'unread') return { ...refusePhase1('sui_move_call'), unread: deposit };
      // A whole coin without its checked amount can't be signed: refused, naming its coins (the vault reads their
      // balances from both mainnet providers and reads the deposit again with them).
      if (deposit.kind === 'whole_coin') return { ...refusePhase1('sui_move_call'), wholeCoin: deposit };
      // Nor can a deposit without a route.
      return refusePhase1('sui_move_call');
    }
  }
  return suiSendTransaction(tx, me, network);
}

/** Whether a transaction with a Move call into another package passes Sodax's pinned Config or connection State. */
function passesSodaxObjects(tx: SuiTransactionData): boolean {
  const pinned = new Set([SODAX_SUI.config.objectId, SODAX_SUI.connection.objectId]);
  return tx.commands.some((c) => c.kind === 'MoveCall') && tx.inputs.some((i) => i.kind === 'SharedObject' && pinned.has(i.objectId));
}

/**
 * The default rule on its own, without the Sodax deposit reader: the rule the Sodax add-on's Sui pre-check runs on
 * testnet and mainnet alike, so the add-on's Sui entry leaves the reader out of its bundle.
 */
export function suiSendTransaction(tx: SuiTransactionData, me: string, network: SuiCheckNetwork): Exclude<SuiTransactionResult, { send: 'sodax' }> {
  checkSuiNetwork(network);
  const tokenish = tx.commands.some((c) => c.kind === 'MoveCall') || tx.inputs.some((i) => i.kind === 'ImmOrOwnedObject' || i.kind === 'FundsWithdrawal');
  if (tokenish) {
    const t = suiTokenSend(tx, me, network);
    return t.ok ? { ok: true, send: 'token', tokenSend: t.send } : t;
  }
  const p = suiPlainSend(tx, me, network);
  return p.ok ? { ok: true, send: 'sui', transfer: p.send } : p;
}
