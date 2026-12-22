// The approval popup's single entry point: decode a request's bytes itself (never trusting a summary from the vault)
// and check them against the request's network context. A request that doesn't decode is refused before display.
// `raw` is never decoded, even when its bytes happen to be a valid transaction or hash.
import { isNearImplicitAccountId, isSolanaAddress, isSuiAddress, nearImplicitPublicKey } from '../addresses.ts';
import { type ApprovalSubject, type NearNetwork, type SolanaNetwork, type SuiNetwork, validateApprovalSubject } from '../approval.ts';
import { type SolanaMessage, type SolanaPlainTransfer, decodeSolanaMessage } from '../solana/codec.ts';
import type { SolanaTokenSend } from '../solana/token.ts';
import { SOLANA_SODAX_NEEDS_DATA, type SolanaSodaxDeposit, type SolanaSodaxOptions, solanaSodaxTransaction } from '../solana/sodax-transaction.ts';
import { type SolanaSignableMessage, classifySolanaMessage } from '../solana/message.ts';
import { type SuiPlainSend, type SuiTransactionData, decodeSuiTransactionData, suiTransactionDigest } from '../sui/codec.ts';
import { type SuiSodaxOptions, type SuiSodaxDeposit, type SuiTokenSend, suiTransaction } from '../sui/token.ts';
import type { SodaxSuiWholeCoinAmount, SodaxUnread } from '../sodax-deposit.ts';
import { classifySuiMessage } from '../sui/message.ts';
import { bytesEqual } from '../bytes.ts';
import { type NearPublicKey, decodeNearDelegateAction, decodeNearTransaction, decodeNep413Message, nearRelaysDelegate, nearTransactionHashString } from '../near/codec.ts';
import { type DecodedNearDelegate, type DecodedNearMessage, type DecodedNearTx, nearMessageView } from './near.ts';
import { type NormalizedTypedData, normalizeTypedData, typedDataChainId } from '../typed-data.ts';
import { type TypedDataView, typedDataView } from './eip712.ts';
import { DecodeError, fail } from './errors.ts';
import { type DecodedEvmTx, decodeEvmTransaction } from './evm.ts';
import { type DecodedSponsoredAction, type SponsorChains, decodeSponsoredAction } from './evm-sponsored.ts';
import { isSponsorDomain } from '../evm-sponsor/guard.ts';
import { toHex0x } from './hex.ts';
import { type DecodedMessage, decodeMessage } from './message.ts';
import {
  type DecodedStellarAuthPreimage,
  type DecodedStellarEnvelope,
  decodeStellarAuthPreimage,
  decodeStellarTransaction,
} from './stellar.ts';

export type DecodedApproval =
  | { readonly kind: 'stellar_tx'; readonly networkPassphrase: string; readonly envelope: DecodedStellarEnvelope }
  | {
      readonly kind: 'stellar_auth_entry';
      readonly networkPassphrase: string;
      readonly preimage: DecodedStellarAuthPreimage;
    }
  | { readonly kind: 'stellar_message'; readonly message: DecodedMessage }
  | { readonly kind: 'evm_tx'; readonly chainId: number; readonly tx: DecodedEvmTx }
  | { readonly kind: 'personal_sign'; readonly message: DecodedMessage }
  | {
      readonly kind: 'eip712';
      /** The domain's chainId, or null when the domain declares none (the request itself names no network). */
      readonly chainId: number | null;
      readonly typedData: NormalizedTypedData;
      readonly view: TypedDataView;
    }
  | { readonly kind: 'raw'; readonly chain: 'stellar' | 'evm'; readonly hex: string }
  | ({ readonly kind: 'near_tx' } & DecodedNearTx)
  | ({ readonly kind: 'near_delegate' } & DecodedNearDelegate)
  | ({ readonly kind: 'near_message' } & DecodedNearMessage)
  | ({ readonly kind: 'evm_sponsored' } & DecodedSponsoredAction)
  // `transfer`: phase 1; `tokenSend`: phase 3.
  /**
   * The two Solana transactions the popup shows, told apart by `send`: a plain SOL send from the user's address
   * (`transfer`), or a token send in the one shape (`tokenSend`: solana/token.ts). A reader of one
   * must never read the other (a plain send's test run does not check a token send). A third, `sodax`, only with the
   * `sodaxSolana` option on mainnet: a Sodax swap or bridge read whole, with the details it was read from.
   */
  | { readonly kind: 'solana_tx'; readonly send: 'sodax'; readonly network: 'mainnet'; readonly deposit: SolanaSodaxDeposit; readonly sodaxData: Uint8Array; readonly message: SolanaMessage }
  | { readonly kind: 'solana_tx'; readonly send: 'sol'; readonly network: SolanaNetwork; readonly transfer: SolanaPlainTransfer; readonly message: SolanaMessage }
  | { readonly kind: 'solana_tx'; readonly send: 'token'; readonly network: SolanaNetwork; readonly tokenSend: SolanaTokenSend; readonly message: SolanaMessage }
  /**
   * A Solana message the message rule accepts: `message` as every message shows (its text is never null: anything
   * else was refused), `signable` its form (text, or an off-chain message and its fields).
   */
  | { readonly kind: 'solana_message'; readonly message: DecodedMessage; readonly signable: SolanaSignableMessage }
  /**
   * The plain send, token send and opt-in mainnet deposit have different approval and signing rules.
   */
  | {
      readonly kind: 'sui_tx';
      readonly send: 'sodax';
      readonly network: 'mainnet';
      readonly deposit: SuiSodaxDeposit;
      readonly tx: SuiTransactionData;
      readonly digest: string;
      // Plan piece M5g.
      /**
       * A deposit of whole coins, the amount it was read with (the option's `wholeCoin`, bound to exactly its coins),
       * so a later reading of the same request (readSodaxDeposit) reads it alike. The demo never takes it from here.
       */
      readonly wholeCoin?: SodaxSuiWholeCoinAmount;
    }
  | { readonly kind: 'sui_tx'; readonly send: 'sui'; readonly network: SuiNetwork; readonly transfer: SuiPlainSend; readonly tx: SuiTransactionData; readonly digest: string }
  | { readonly kind: 'sui_tx'; readonly send: 'token'; readonly network: SuiNetwork; readonly tokenSend: SuiTokenSend; readonly tx: SuiTransactionData; readonly digest: string }
  /** A Sui personal message the message rule accepts: always readable text (anything else was refused). */
  | { readonly kind: 'sui_message'; readonly message: DecodedMessage };

// Preserve the reader's reason for the demo without accepting an unread call as a decoded approval.
export class UnreadSuiDeposit extends DecodeError {
  constructor(readonly unread: SodaxUnread, message: string) {
    super('unsupported', message);
  }
}

// The same for a Solana deposit; `needsData` when only the details were missing (the Tech Lead's words, not a reading).
export class UnreadSolanaDeposit extends DecodeError {
  constructor(readonly unread: SodaxUnread | null, message: string) {
    super('unsupported', message);
  }
}

/** What the popup knows besides the request: the build's own settings. */
export interface DecodeOptions {
  readonly sodaxSui?: SuiSodaxOptions;
  /** Trusted build and session data only (the staff demo's): reads a Sodax deposit on Solana mainnet. */
  readonly sodaxSolana?: SolanaSodaxOptions;
  /**
   * The chains this build sponsors (HanaEnv.evmSponsor): an `evm_sponsored` request is refused unless its chain is
   * here and its delegate and relayer are these (and the delegate the pinned one). Absent: every one is refused.
   */
  readonly sponsorChains?: SponsorChains;
  /** The popup's clock (ms): a sponsored action's deadline is checked against it; without it, refused. */
  readonly nowMs?: number;
}

/** The NEAR request's account and key must be the vault's: its implicit account id and the key it is the hex of. */
function checkNearSigner(address: string, account: string, key: NearPublicKey, what: string): void {
  if (!isNearImplicitAccountId(address)) fail('malformed', 'The NEAR address is not an implicit account id');
  if (account !== address) fail('invalid_value', `The ${what} is not from this account`);
  if (key.type !== 'ed25519' || !bytesEqual(key.bytes, nearImplicitPublicKey(address))) fail('invalid_value', `The ${what} is not for this account's key`);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** UTF-8 bytes of typed-data JSON → its normalized form. Throws DecodeError. */
export function typedDataFromBytes(bytes: Uint8Array): NormalizedTypedData {
  let json: string;
  try {
    json = utf8Decoder.decode(bytes);
  } catch {
    fail('malformed', 'Typed data is not valid UTF-8');
  }
  return normalizeTypedData(json);
}

/**
 * Decodes a request for display (and for the auto-approve matcher). Throws DecodeError when the bytes are malformed
 * or name another network than `context` (an EVM transaction's chain ID, an authorization's network ID). Messages,
 * typed data and raw requests carry no context (approval.ts); typed data shows its domain's chain. A NEAR transaction
 * or delegate action must be signed by the subject's account with its key (`invalid_value` otherwise); NEAR bytes
 * name no network, so the context is the request's claim (the vault checks a test app's transaction's block hash).
 * A sponsored EVM action is refused unless `options.sponsorChains` has its chain (decode/evm-sponsored.ts). A Solana
 * message must be a plain SOL send or a token send from the subject's address (solana/token.ts solanaTransaction;
 * `unsupported` with the rule's words otherwise) on the context's network (its token list and the offline
 * other-network refusal); its bytes name no network either, so the context is devnet, the only one the vault signs for
 * (it checks the blockhash there).
 * A Solana message must be one the message rule accepts for the subject's address (`unsupported` with the rule's
 * words otherwise): readable text, or an off-chain message whose only signer is that address.
 * A Sui transaction must pass the rule for its own network. Only an explicit sodaxSui option allows a
 * mainnet swap or bridge beside the two ordinary sends. A Sui personal
 * message must be readable text by Solana's strict rule (sui/message.ts; `unsupported` with the rule's words otherwise).
 */
export function decodeApprovalRequest(s: ApprovalSubject, options: DecodeOptions = {}): DecodedApproval {
  try {
    validateApprovalSubject(s);
  } catch (e) {
    fail('malformed', (e as Error).message);
  }
  const ctx = s.context as { networkPassphrase?: string; chainId?: number; nearNetwork?: NearNetwork; solanaNetwork?: SolanaNetwork; suiNetwork?: SuiNetwork };
  switch (s.kind) {
    case 'stellar_tx':
      return {
        kind: s.kind,
        networkPassphrase: ctx.networkPassphrase as string,
        envelope: decodeStellarTransaction(s.bytes),
      };
    case 'stellar_auth_entry':
      return {
        kind: s.kind,
        networkPassphrase: ctx.networkPassphrase as string,
        preimage: decodeStellarAuthPreimage(s.bytes, ctx.networkPassphrase as string),
      };
    case 'stellar_message':
      return { kind: s.kind, message: decodeMessage(s.bytes) };
    case 'evm_tx': {
      const tx = decodeEvmTransaction(s.bytes);
      if (tx.chainId !== BigInt(ctx.chainId as number)) fail('network_mismatch', 'Transaction is for another chain');
      return { kind: s.kind, chainId: ctx.chainId as number, tx };
    }
    case 'personal_sign':
      return { kind: s.kind, message: decodeMessage(s.bytes) };
    case 'eip712': {
      const typedData = typedDataFromBytes(s.bytes);
      // Never offered on the generic path (D833): an Execute in a pinned delegate's domain runs calls as a delegated
      // account; sponsored actions have their own request kind. The vault refuses it first; this is the popup's own check.
      if (isSponsorDomain(typedData)) fail('unsupported', 'Journear doesn’t sign typed data for its account helper’s domain here');
      return { kind: s.kind, chainId: typedDataChainId(typedData), typedData, view: typedDataView(typedData) };
    }
    case 'raw':
      if (s.chain === 'near' || s.chain === 'solana' || s.chain === 'sui') fail('malformed', 'A raw request is on Stellar or EVM');
      return { kind: s.kind, chain: s.chain, hex: toHex0x(s.bytes) };
    case 'near_tx': {
      const tx = decodeNearTransaction(s.bytes);
      checkNearSigner(s.address, tx.signerId, tx.publicKey, 'transaction');
      // Its signer would prepay every deposit of the delegate it relays: never shown, never signed.
      if (nearRelaysDelegate(tx)) fail('unsupported', 'Journear doesn’t sign a NEAR transaction that relays a delegate action: its signer pays the delegate’s deposits');
      return { kind: s.kind, network: ctx.nearNetwork as NearNetwork, tx, hash: nearTransactionHashString(s.bytes) };
    }
    case 'near_delegate': {
      const delegate = decodeNearDelegateAction(s.bytes);
      checkNearSigner(s.address, delegate.senderId, delegate.publicKey, 'delegate action');
      return { kind: s.kind, network: ctx.nearNetwork as NearNetwork, delegate };
    }
    case 'near_message':
      return { kind: s.kind, ...nearMessageView(decodeNep413Message(s.bytes)) };
    case 'evm_sponsored':
      return { kind: s.kind, ...decodeSponsoredAction(s.bytes, ctx.chainId as number, s.address, options.sponsorChains, options.nowMs) };
    case 'solana_tx': {
      if (!isSolanaAddress(s.address)) fail('malformed', 'The Solana address is not canonical');
      const message = decodeSolanaMessage(s.bytes);
      const network = ctx.solanaNetwork as SolanaNetwork;
      const checked = solanaSodaxTransaction(message, s.address, network, Object.hasOwn(options, 'sodaxSolana') ? { sodax: options.sodaxSolana } : {});
      if (!checked.ok) {
        if (checked.unread || checked.reason === 'solana_sodax_needs_data') throw new UnreadSolanaDeposit(checked.unread ?? null, checked.message);
        fail('unsupported', checked.message);
      }
      if (checked.send === 'sodax') {
        // The decoder hands the details on only beside the reading they were checked for.
        const data = options.sodaxSolana?.data;
        if (network !== 'mainnet' || data === undefined) fail('unsupported', SOLANA_SODAX_NEEDS_DATA);
        return { kind: s.kind, send: 'sodax', network: 'mainnet', deposit: checked.deposit, sodaxData: Uint8Array.from(data as Uint8Array), message };
      }
      return checked.send === 'sol' ? { kind: s.kind, send: 'sol', network, transfer: checked.transfer, message } : { kind: s.kind, send: 'token', network, tokenSend: checked.tokenSend, message };
    }
    case 'solana_message': {
      if (!isSolanaAddress(s.address)) fail('malformed', 'The Solana address is not canonical');
      const checked = classifySolanaMessage(s.bytes, s.address);
      if (!checked.ok) fail('unsupported', checked.message);
      const signable = checked.message;
      return { kind: s.kind, message: Object.freeze({ text: signable.text, hex: toHex0x(s.bytes), length: s.bytes.length }), signable };
    }
    case 'sui_tx': {
      if (!isSuiAddress(s.address)) fail('malformed', 'The Sui address is not canonical');
      const tx = decodeSuiTransactionData(s.bytes);
      const network = ctx.suiNetwork as SuiNetwork;
      const checked = suiTransaction(tx, s.address, network, Object.hasOwn(options, 'sodaxSui') ? { sodax: options.sodaxSui } : {});
      if (!checked.ok) {
        if (checked.unread) throw new UnreadSuiDeposit(checked.unread, checked.message);
        fail('unsupported', checked.message);
      }
      const digest = suiTransactionDigest(s.bytes);
      if (checked.send === 'sodax') {
        const whole = options.sodaxSui?.wholeCoin;
        // Only when the deposit is a whole coin's (no split): a split's amount is its own bytes'.
        const wholeCoin = whole && !tx.commands.some((c) => c.kind === 'SplitCoins') ? { wholeCoin: whole } : {};
        return { kind: s.kind, send: 'sodax', network: 'mainnet', deposit: checked.deposit, tx, digest, ...wholeCoin };
      }
      return checked.send === 'sui' ? { kind: s.kind, send: 'sui', network, transfer: checked.transfer, tx, digest } : { kind: s.kind, send: 'token', network, tokenSend: checked.tokenSend, tx, digest };
    }
    case 'sui_message': {
      if (!isSuiAddress(s.address)) fail('malformed', 'The Sui address is not canonical');
      const checked = classifySuiMessage(s.bytes, s.address);
      if (!checked.ok) fail('unsupported', checked.message);
      return { kind: s.kind, message: Object.freeze({ text: checked.message.text, hex: toHex0x(s.bytes), length: s.bytes.length }) };
    }
    default:
      throw new DecodeError('unsupported', 'Unknown approval kind');
  }
}
