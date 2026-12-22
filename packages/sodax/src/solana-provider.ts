// createSodaxSolanaProvider: a Sodax `ISolanaWalletProvider` (@sodax/types 2.4.0) over `hana.solana`, for apps that
// call @sodax/sdk themselves (an app on Sodax's wallet kit lists the wallet with registerSodaxSolanaWallet instead):
//
//   const solana = createSodaxSolanaProvider(hana, { network: 'devnet', rpcUrl });
//
// | Member | Behaviour |
// |---|---|
// | chainType | 'SOLANA' |
// | getWalletAddress() | `hana.login()` in the call (so from a click the sign-in window opens in it; at once if signed in), then the user's Solana address; 4100 where Solana is off |
// | getWalletBase58PublicKey() | the user's Solana address, or 4100 (synchronous: it can't sign in) |
// | buildV0Txn(instructions) | in Sodax's interface this one **signs**: a v0 message of the instructions, the user paying, no lookup table. Core's rule runs on it first, with a placeholder blockhash, so a refusal needs no network call and no window. Then the approval window opens, `rpcUrl`'s check, a fresh blockhash, the message compiled again, `hana.solana.signTransaction`. Returns the signed transaction |
// | sendTransaction(bytes) | broadcast only (`sendTransaction` on `rpcUrl`); the signature, which must be the transaction's first. Nothing is signed. A failure names the transaction's signature (`data.signature`) |
// | signAndSendTransaction({ from, data }) | `from` must be the user's (4100 otherwise); the rule on `data` (base64 of the transaction), then as buildV0Txn from the window on, then broadcast |
// | signAndSendSodaxDeposit({ tx, relayData }) | Sodax's raw-mode result for a deposit from Solana (mainnet only, -32602 otherwise): `tx.from` must be the user's (4100 otherwise) and `relayData.address` that user's Sodax hub wallet (-32602 otherwise); `relayData.payload`, the details, must be `0x` hex of at most 8 KiB (-32602) and is passed lowercased as `sodaxData`; details beside anything but a call to Sodax's asset manager are refused (4100 `solana_other_program`). Then as signAndSendTransaction from the window on; Journear Passport reads the deposit whole against the details before signing. Returns `{ signature, relayData }`; the app hands the relay data to Sodax's relay |
// | waitForConfirmation(signature, commitment) | polls `getSignatureStatuses` every 2 s for 60 s; `{ context, value: { err } }` once the commitment is reached; `receipt_timeout` after |
// | getAssociatedTokenAddress(mint) | the user's token account for the mint under the classic Token program (core's solanaTokenAccount): no network |
// | getBalance(address), getTokenAccountBalance(account) | read from `rpcUrl` (commitment `confirmed`), passed through |
// | dispose() | from then on every member refuses (4900). A request still running ends at once while it is being built, broadcast or read; one waiting on the approval window waits for the user's answer, which is then dropped (4900): nothing it signed is returned or broadcast |
//
// `rpcUrl` must be the network's: its getGenesisHash is checked once against the network's genesis hash before the
// first signature, broadcast or read; another network stays refused, a fault is asked again on the next call. Every
// RPC call has its own 20 s limit. HTTP goes through http.ts; there is no Solana library: messages are compiled by
// core's compileSolanaMessage and checked by core's rule (solana-sign.ts), which the vault runs again.
//
// buildV0Txn and signAndSendTransaction sign only a plain SOL send or a token send: every Sodax action on Solana (a
// deposit, a message to the hub) is several instructions and is refused by the rule before any window
// (`solana_not_one_instruction`). A deposit is refused there in words that name signAndSendSodaxDeposit: Sodax's kit
// path (`buildV0Txn`) never sees the details a deposit needs, which only Sodax's raw mode hands over.
//
// After every await the request is checked again: not disposed, and the same user as when it started. So a signature
// never reaches the caller after dispose, a sign-out or another user's sign-in; and every signed transaction is
// checked to be exactly the message asked for, signed by the user's key (core's solanaSignedBy). A request that fails
// at any step lets the approval window prepared for it go. A failure after the signature names it (`data.signature`),
// since the transaction may still land.
import { ErrorCode, SODAX_DATA_MAX_BYTES, base64Decode, sodaxHubWallet, base64Encode, compileSolanaMessage, decodeSolanaMessage, decodeSolanaTransaction, encodeSolanaTransaction, parseSolanaAddress, solanaSignedBy, solanaTokenAccount, solanaTransactionId, type SolanaCompileInstruction } from '@hana-id/core';
import type { ApprovalTicket, HanaClient } from '@hana-id/web';
import { HanaError, RpcCode } from '@hana-id/web';
import type { Commitment, ISolanaWalletProvider, SolanaRawTransaction, SolanaRawTransactionInstruction, SolanaRpcResponseAndContext, SolanaSignatureResult } from '@sodax/types';
import { httpUrl, invalid, isObject, jsonRpc, sleep, unlessAborted } from './http.ts';
import { SOLANA_GENESIS_HASHES, type SodaxSolanaNetwork, checkSodaxSolanaDeposit, checkSolanaTransaction, signSolanaTransaction, solanaAddress, solanaNetwork } from './solana-sign.ts';

export const SOLANA_CONFIRM_POLL_MS = 2_000;
export const SOLANA_CONFIRM_TIMEOUT_MS = 60_000;
/** Each RPC call's own limit: a node that never answers fails the call, and the next call tries again. */
export const SOLANA_RPC_TIMEOUT_MS = 20_000;

export interface SodaxSolanaProviderConfig {
  /**
   * The network the provider signs for: `'devnet'`, or `'mainnet'` for Journear's staff mainnet demo (Journear Passport's
   * vault refuses a mainnet request from any other app, 4100 `mainnet_not_allowed`).
   */
  network: SodaxSolanaNetwork;
  /** A Solana JSON-RPC node of that network (blockhashes, broadcasts, confirmations, balances). Checked to be that network. */
  rpcUrl: string;
}

/** What the provider needs from the client (createHana). */
export type SodaxSolanaProviderHana = Pick<HanaClient, 'solana' | 'login'> & Partial<Pick<HanaClient, 'prepareApproval' | 'testApp'>>;

/**
 * What Sodax's SDK returns for a deposit from Solana in raw mode (`createIntent` or `createBridgeIntent` with
 * `raw: true`): the unsigned transaction, and the relay data (the hub wallet and the details whose keccak256 the
 * deposit carries). Passed to signAndSendSodaxDeposit as it is.
 */
export interface SodaxSolanaRawDeposit {
  readonly tx: { readonly from: string; readonly to?: string; readonly value?: bigint; readonly data: string };
  readonly relayData: { readonly address: string; readonly payload: string };
}

/** A deposit signed and broadcast: its signature, and the relay data to hand to Sodax's relay, as given. */
export interface SodaxSolanaDepositSent {
  readonly signature: string;
  readonly relayData: { readonly address: string; readonly payload: string };
}

/** `ISolanaWalletProvider` with its optional `signAndSendTransaction`, signAndSendSodaxDeposit, and `dispose`. */
export type SodaxSolanaProvider = ISolanaWalletProvider &
  Required<Pick<ISolanaWalletProvider, 'signAndSendTransaction'>> & {
    /**
     * Signs and broadcasts a Sodax deposit from Solana built in Sodax's raw mode (mainnet only): the deposit's own
     * checks, then the approval window with the details passed to Journear Passport, which reads the deposit whole
     * against them before signing; then the broadcast. Returns the signature and the relay data; handing them to
     * Sodax's relay is the app's (this never calls it).
     */
    signAndSendSodaxDeposit(deposit: SodaxSolanaRawDeposit): Promise<SodaxSolanaDepositSent>;
    /** Ends the provider: from then on every member refuses (4900). A request still running ends at once, but one waiting on the approval window gets the user's answer first, then refuses (4900) without returning or sending anything signed. Calling it again does nothing. */
    dispose(): void;
  };

type TokenBalance = Awaited<ReturnType<ISolanaWalletProvider['getTokenAccountBalance']>>;

// On the plan's list of developer-facing texts.
/** Developer-facing: a node of another network than `network`. */
export const rpcWrongNetwork = (network: SodaxSolanaNetwork): string => `rpcUrl is not a Solana ${network} node`;
/** Developer-facing: the provider was disposed. */
const DISPOSED = 'This Journear Passport provider was disposed';
/** The words hana.ethereum uses for an account that isn't the user's (as the wallet-list entry's). */
const NOT_OURS = 'The address is not the Journear Passport account';
/** Developer-facing (the plan's list): the node refused a broadcast (its code and message in `data`). */
const RPC_REFUSED = 'Solana RPC refused the transaction';
const BUILD_SHAPE = 'buildV0Txn takes Solana instructions ({ programId, keys: [{ pubkey, isSigner, isWritable }], data })';
const SIGN_AND_SEND_SHAPE = 'signAndSendTransaction takes { from, to, value, data } (data: the transaction, base64)';
const SEND_SHAPE = 'sendTransaction takes a signed transaction (bytes)';
const SIGNATURE_SHAPE = 'waitForConfirmation takes a transaction signature (base58)';
const DEPOSIT_SHAPE = "signAndSendSodaxDeposit takes Sodax's raw-mode result: { tx: { from, data }, relayData: { address, payload } } (data: the transaction, base64)";
/** Developer-facing: the details aren't hex the port can carry. */
export const SODAX_PAYLOAD_SHAPE = `relayData.payload must be 0x and hex of at most ${SODAX_DATA_MAX_BYTES} bytes`;
/** Developer-facing: a deposit asked of a provider for another network than Sodax's. */
export const sodaxDepositNetwork = (network: SodaxSolanaNetwork): string => `signAndSendSodaxDeposit is for Solana mainnet, where Sodax is; this provider is for ${network}`;
/** Developer-facing: relay data whose hub wallet isn't the user's own (Sodax's relay id 1 is Solana's). */
export const SODAX_RELAY_NOT_OURS = "relayData.address is not this account's Sodax hub wallet";
/** Sodax's relay id for Solana: the hub wallet a Solana user's deposits are credited to is derived under it. */
const SOLANA_RELAY_ID = 1;
/** Sodax's details as the SDK gives them: `0x`, then whole bytes of hex in either case (checksummed addresses inside). */
const PAYLOAD = /^0x(?:[0-9a-fA-F]{2})*$/u;

/** A transaction signature: 64 bytes in base58. */
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/u;
/** A message is at most this many instructions, and an instruction at most this many accounts (the size limit is far lower). */
const MAX_INSTRUCTIONS = 64;
const MAX_ACCOUNTS = 256;
/** What the rule is first run with in place of a blockhash: the rule doesn't read it, and the vault checks the real one. */
const PLACEHOLDER_BLOCKHASH = new Uint8Array(32);

/** How far each commitment is (web3.js's names, the deprecated ones included). */
const COMMITMENTS: Readonly<Record<Commitment, number>> = Object.freeze({ processed: 0, recent: 0, confirmed: 1, single: 1, singleGossip: 1, finalized: 2, root: 2, max: 2 });
const STATUSES: Readonly<Record<string, number>> = Object.freeze({ processed: 0, confirmed: 1, finalized: 2 });

const malformed = (method: string): HanaError => new HanaError(RpcCode.internal, `Solana RPC returned a malformed ${method}`);

/** `e` with `data[key] = value` added (a HanaError; anything else as it is). */
function naming(e: unknown, key: string, value: string): unknown {
  if (!(e instanceof HanaError)) return e;
  return new HanaError(e.code, e.message, { ...(isObject(e.data) ? e.data : {}), [key]: value });
}

/** A key given as base58, or -32602 with `message`. */
function key(text: unknown, message: string): Uint8Array {
  try {
    return parseSolanaAddress(text as string);
  } catch {
    throw invalid(message);
  }
}

/** Sodax's instructions, checked for shape, as core's compiler takes them. */
function instructionsOf(raw: unknown): SolanaCompileInstruction[] {
  if (!Array.isArray(raw) || raw.length > MAX_INSTRUCTIONS) throw invalid(BUILD_SHAPE);
  return raw.map((ix: unknown) => {
    if (!isObject(ix) || !Array.isArray(ix.keys) || ix.keys.length > MAX_ACCOUNTS || !(ix.data instanceof Uint8Array)) throw invalid(BUILD_SHAPE);
    const accounts = ix.keys.map((k: unknown) => {
      if (!isObject(k) || typeof k.isSigner !== 'boolean' || typeof k.isWritable !== 'boolean') throw invalid(BUILD_SHAPE);
      return { key: key(k.pubkey, BUILD_SHAPE), signer: k.isSigner, writable: k.isWritable };
    });
    return { program: key(ix.programId, BUILD_SHAPE), accounts, data: Uint8Array.from(ix.data) };
  });
}

/** The unsigned v0 transaction (a zeroed slot per signer) of `instructions` paid by `payer`, and its message. */
function unsignedV0(payer: Uint8Array, instructions: readonly SolanaCompileInstruction[], blockhash: Uint8Array): { transaction: Uint8Array; message: Uint8Array } {
  try {
    const message = compileSolanaMessage(payer, instructions, blockhash, 0);
    const signers = decodeSolanaMessage(message).header.numRequiredSignatures;
    return { transaction: encodeSolanaTransaction(Array.from({ length: signers }, () => new Uint8Array(64)), message), message };
  } catch (e) {
    // Too large, too many accounts, or a message the network would refuse (core's words).
    throw invalid(e instanceof Error ? e.message : BUILD_SHAPE);
  }
}

/** The message bytes of a wire transaction, or null when it doesn't decode (the vault then refuses it in its own words). */
function messageOf(transaction: Uint8Array): Uint8Array | null {
  try {
    return decodeSolanaTransaction(transaction).messageBytes;
  } catch {
    return null;
  }
}

/** Sodax's details in the port's one spelling (`0x`, lowercase hex, at most SODAX_DATA_MAX_BYTES bytes), or -32602. */
function sodaxDataOf(payload: string): `0x${string}` {
  if (payload.length > 2 + 2 * SODAX_DATA_MAX_BYTES || !PAYLOAD.test(payload)) throw invalid(SODAX_PAYLOAD_SHAPE);
  return payload.toLowerCase() as `0x${string}`;
}

/** Bytes as Sodax passes a transaction (a Uint8Array, or an array of byte values), 1 to 1232 of them. */
function transactionBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) {
    if (raw.length === 0 || raw.length > 1232) throw invalid(SEND_SHAPE);
    return Uint8Array.from(raw);
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 1232 || !raw.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) throw invalid(SEND_SHAPE);
  return Uint8Array.from(raw as number[]);
}

export function createSodaxSolanaProvider(hana: SodaxSolanaProviderHana, config: SodaxSolanaProviderConfig): SodaxSolanaProvider {
  if (!isObject(hana) || !isObject(hana.solana) || typeof hana.login !== 'function') throw new TypeError('createSodaxSolanaProvider takes the Journear Passport client (createHana)');
  if (!isObject(config)) throw new TypeError('createSodaxSolanaProvider takes { network, rpcUrl }');
  const network = solanaNetwork(config.network);
  const rpcUrl = httpUrl(config.rpcUrl, 'rpcUrl', hana);
  const wrong = rpcWrongNetwork(network);

  let live = true;
  const ended = new AbortController();
  const disposed = new HanaError(ErrorCode.disconnected, DISPOSED);

  const alive = (): void => {
    if (!live) throw disposed;
  };
  /** A wait that dispose() ends at once (every wait but the vault's: the window is the user's to answer). */
  const call = <T>(p: Promise<T>): Promise<T> => unlessAborted(p, ended.signal);
  /** After an await: not disposed, and the user who started the request. */
  const still = (address: string): void => {
    alive();
    if (solanaAddress(hana) !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
  };
  const prepare = (): ApprovalTicket | null => (typeof hana.prepareApproval === 'function' ? hana.prepareApproval() : null);

  // The node's network, checked once (see the header).
  let checked: Promise<void> | null = null;
  const checkRpc = (): Promise<void> => {
    checked ??= (async () => {
      const hash = await jsonRpc(rpcUrl, 'getGenesisHash', [], 'Solana RPC', SOLANA_RPC_TIMEOUT_MS);
      if (typeof hash !== 'string') throw malformed('getGenesisHash');
      if (hash !== SOLANA_GENESIS_HASHES[network]) throw new HanaError(RpcCode.internal, wrong);
    })();
    const attempt = checked;
    attempt.catch((e: unknown) => {
      if (checked === attempt && !(e instanceof HanaError && e.message === wrong)) checked = null;
    });
    return attempt;
  };
  const rpc = async (method: string, params: unknown, timeoutMs = SOLANA_RPC_TIMEOUT_MS): Promise<unknown> => {
    await checkRpc();
    return jsonRpc(rpcUrl, method, params, 'Solana RPC', timeoutMs);
  };

  const latestBlockhash = async (): Promise<Uint8Array> => {
    const r = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const hash = isObject(r) && isObject(r.value) ? r.value.blockhash : undefined;
    try {
      return parseSolanaAddress(hash as string);
    } catch {
      throw malformed('getLatestBlockhash');
    }
  };

  const broadcast = async (bytes: Uint8Array): Promise<string> => {
    await checkRpc();
    let r: unknown;
    try {
      r = await jsonRpc(rpcUrl, 'sendTransaction', [base64Encode(bytes), { encoding: 'base64', preflightCommitment: 'confirmed' }], 'Solana RPC', SOLANA_RPC_TIMEOUT_MS);
    } catch (e) {
      // The node's own answer (a failed preflight, a blockhash it doesn't know): its code and message, never a body dump.
      if (e instanceof HanaError && isObject(e.data) && 'rpcCode' in e.data) throw new HanaError(RpcCode.internal, RPC_REFUSED, e.data);
      throw e;
    }
    if (typeof r !== 'string' || !SIGNATURE.test(r)) throw malformed('sendTransaction result');
    return r;
  };

  /**
   * The vault's signature of `transaction` (whose message is `message`) from `address`: core's rule, then
   * `hana.solana.signTransaction`, then the checks after the await. The signed transaction must be exactly `message`,
   * signed by `address`'s key.
   */
  const signChecked = async (address: string, transaction: Uint8Array, message: Uint8Array | null, sodaxData?: `0x${string}`): Promise<{ bytes: Uint8Array; signature: string }> => {
    const signed = await (sodaxData === undefined ? signSolanaTransaction(hana, network, address, transaction) : hana.solana.signTransaction({ network, transaction, sodaxData }));
    still(address);
    const bytes = base64Decode(signed.signedTransaction);
    const signature = message === null ? null : solanaSignedBy(bytes, message, address);
    if (signature === null || signature !== signed.signature) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    return { bytes, signature };
  };

  const buildV0Txn = (instructions: SolanaRawTransactionInstruction[]): Promise<Uint8Array> => {
    let address: string;
    let payer: Uint8Array;
    let ixs: SolanaCompileInstruction[];
    try {
      alive();
      ixs = instructionsOf(instructions);
      address = solanaAddress(hana);
      payer = parseSolanaAddress(address);
      // The rule first, on the bytes as they will be signed but for the blockhash: a refusal needs no network and no window.
      checkSolanaTransaction(unsignedV0(payer, ixs, PLACEHOLDER_BLOCKHASH).transaction, address, network);
    } catch (e) {
      return Promise.reject(e);
    }
    // In the caller's click, before any await: the approval window opens now (the blockhash needs an await).
    const ticket = prepare();
    const run = (async () => {
      await call(checkRpc());
      still(address);
      const blockhash = await call(latestBlockhash());
      still(address);
      const { transaction, message } = unsignedV0(payer, ixs, blockhash);
      return (await signChecked(address, transaction, message)).bytes;
    })();
    run.catch(() => ticket?.cancel());
    return run;
  };

  /** Broadcasts what signChecked returned; a failure names the signature, since the transaction may still land. */
  const sendSigned = async (address: string, bytes: Uint8Array, signature: string): Promise<void> => {
    try {
      const sent = await call(broadcast(bytes));
      still(address);
      if (sent !== signature) throw new HanaError(RpcCode.internal, 'Solana RPC returned another signature');
    } catch (e) {
      throw naming(e, 'signature', signature);
    }
  };

  const signAndSendTransaction = (params: SolanaRawTransaction): Promise<string> => {
    let address: string;
    let transaction: Uint8Array;
    try {
      alive();
      if (!isObject(params) || typeof params.from !== 'string' || typeof params.data !== 'string' || params.data.length === 0) throw invalid(SIGN_AND_SEND_SHAPE);
      address = solanaAddress(hana);
      // The account the transaction was built for: another is refused before any window, as the Stellar provider does.
      if (params.from !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
      try {
        transaction = base64Decode(params.data);
      } catch {
        throw invalid(SIGN_AND_SEND_SHAPE);
      }
      checkSolanaTransaction(transaction, address, network);
    } catch (e) {
      return Promise.reject(e);
    }
    const ticket = prepare();
    const run = (async () => {
      await call(checkRpc());
      still(address);
      const { bytes, signature } = await signChecked(address, transaction, messageOf(transaction));
      await sendSigned(address, bytes, signature);
      return signature;
    })();
    run.catch(() => ticket?.cancel());
    return run;
  };

  const signAndSendSodaxDeposit = (deposit: SodaxSolanaRawDeposit): Promise<SodaxSolanaDepositSent> => {
    let address: string;
    let transaction: Uint8Array;
    let sodaxData: `0x${string}`;
    let relayData: SodaxSolanaDepositSent['relayData'];
    try {
      alive();
      const tx: unknown = isObject(deposit) ? deposit.tx : undefined;
      const relay: unknown = isObject(deposit) ? deposit.relayData : undefined;
      if (!isObject(tx) || typeof tx.from !== 'string' || typeof tx.data !== 'string' || tx.data.length === 0) throw invalid(DEPOSIT_SHAPE);
      if (!isObject(relay) || typeof relay.address !== 'string' || typeof relay.payload !== 'string') throw invalid(DEPOSIT_SHAPE);
      if (network !== 'mainnet') throw invalid(sodaxDepositNetwork(network));
      sodaxData = sodaxDataOf(relay.payload);
      relayData = Object.freeze({ address: relay.address, payload: relay.payload });
      address = solanaAddress(hana);
      // The account Sodax built the deposit for: its hub wallet is that account's, so another is refused before any window.
      if (tx.from !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
      // The relay data must name the user's own hub wallet (an early check for the app; the vault checks the deposit's
      // own `to` against the same wallet before it reads the details).
      if (relay.address.toLowerCase() !== sodaxHubWallet(SOLANA_RELAY_ID, parseSolanaAddress(address)).toLowerCase()) throw invalid(SODAX_RELAY_NOT_OURS);
      try {
        transaction = base64Decode(tx.data);
      } catch {
        throw invalid(DEPOSIT_SHAPE);
      }
      if (transaction.length > 1232) throw invalid(DEPOSIT_SHAPE);
      checkSodaxSolanaDeposit(transaction, network);
    } catch (e) {
      return Promise.reject(e);
    }
    const ticket = prepare();
    const run = (async () => {
      await call(checkRpc());
      still(address);
      const { bytes, signature } = await signChecked(address, transaction, messageOf(transaction), sodaxData);
      await sendSigned(address, bytes, signature);
      return Object.freeze({ signature, relayData });
    })();
    run.catch(() => ticket?.cancel());
    return run;
  };

  const sendTransaction = async (raw: Uint8Array | number[]): Promise<string> => {
    alive();
    const bytes = transactionBytes(raw);
    // The id the bytes land under, so a failure (a timeout, a fault) names it: the transaction may still land, and
    // the app can look it up before signing again.
    const id = solanaTransactionId(bytes);
    try {
      const sent = await call(broadcast(bytes));
      if (id !== null && sent !== id) throw new HanaError(RpcCode.internal, 'Solana RPC returned another signature');
      return sent;
    } catch (e) {
      throw id === null ? e : naming(e, 'signature', id);
    }
  };

  /** One getSignatureStatuses answer: how far the transaction is and its error, or null while the node doesn't know it. */
  const statusOf = (r: unknown): { slot: number; level: number; err: unknown } | null => {
    if (!isObject(r) || !isObject(r.context) || !Number.isSafeInteger(r.context.slot) || !Array.isArray(r.value) || r.value.length !== 1) throw malformed('getSignatureStatuses');
    const s: unknown = r.value[0];
    if (s === null) return null;
    if (!isObject(s) || !('err' in s)) throw malformed('getSignatureStatuses');
    // An older node leaves confirmationStatus out: `confirmations: null` then means finalized.
    const level = typeof s.confirmationStatus === 'string' ? STATUSES[s.confirmationStatus] : s.confirmations === null ? 2 : 0;
    if (level === undefined) throw malformed('getSignatureStatuses');
    return { slot: r.context.slot as number, level, err: s.err ?? null };
  };

  const waitForConfirmation = async (signature: string, commitment: Commitment = 'finalized'): Promise<SolanaRpcResponseAndContext<SolanaSignatureResult>> => {
    alive();
    if (typeof signature !== 'string' || !SIGNATURE.test(signature)) throw invalid(SIGNATURE_SHAPE);
    const wanted = Object.hasOwn(COMMITMENTS, commitment) ? COMMITMENTS[commitment] : undefined;
    if (wanted === undefined) throw invalid('commitment must be processed, confirmed or finalized');
    const deadline = Date.now() + SOLANA_CONFIRM_TIMEOUT_MS;
    // Every request gets at least one poll interval, the last one at the deadline too (so it may end that much late).
    const requestTimeout = () => Math.min(SOLANA_CONFIRM_POLL_MS * 5, Math.max(deadline - Date.now(), SOLANA_CONFIRM_POLL_MS));
    let lastError: string | null = null;
    for (;;) {
      try {
        const status = statusOf(await call(rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }], requestTimeout())));
        if (status !== null && status.level >= wanted) return { context: { slot: status.slot }, value: { err: status.err as SolanaSignatureResult['err'] } };
        lastError = null;
      } catch (e) {
        if (e === disposed || (e instanceof HanaError && e.message === wrong)) throw e;
        // A node or network fault says nothing about the transaction: keep polling until the deadline.
        lastError = e instanceof Error ? e.message : 'Solana RPC error';
      }
      if (Date.now() + SOLANA_CONFIRM_POLL_MS > deadline) break;
      await call(sleep(SOLANA_CONFIRM_POLL_MS));
    }
    throw new HanaError(RpcCode.internal, `Transaction ${signature} was not confirmed on Solana ${network} within ${SOLANA_CONFIRM_TIMEOUT_MS / 1000} s`, {
      reason: 'receipt_timeout',
      signature,
      ...(lastError === null ? {} : { lastError }),
    });
  };

  const getAssociatedTokenAddress = async (mint: string): Promise<string> => {
    alive();
    const address = solanaAddress(hana);
    key(mint, 'mint must be a Solana address');
    const account = solanaTokenAccount(address, mint);
    if (account === null) throw new HanaError(RpcCode.internal, 'No token account address for this mint');
    return account;
  };

  const getBalance = async (publicKey: string): Promise<number> => {
    alive();
    key(publicKey, 'getBalance takes a Solana address');
    const r = await call(rpc('getBalance', [publicKey, { commitment: 'confirmed' }]));
    const v = isObject(r) ? r.value : undefined;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw malformed('getBalance');
    return v;
  };

  const getTokenAccountBalance = async (publicKey: string): Promise<TokenBalance> => {
    alive();
    key(publicKey, 'getTokenAccountBalance takes a Solana address');
    const r = await call(rpc('getTokenAccountBalance', [publicKey, { commitment: 'confirmed' }]));
    const v = isObject(r) ? r.value : undefined;
    const ok =
      isObject(r) &&
      isObject(r.context) &&
      Number.isSafeInteger(r.context.slot) &&
      isObject(v) &&
      typeof v.amount === 'string' &&
      /^\d{1,20}$/u.test(v.amount) &&
      Number.isInteger(v.decimals) &&
      (v.decimals as number) >= 0 &&
      (v.decimals as number) <= 255 &&
      (v.uiAmount === null || typeof v.uiAmount === 'number') &&
      (v.uiAmountString === undefined || typeof v.uiAmountString === 'string');
    if (!ok) throw malformed('getTokenAccountBalance');
    return r as unknown as TokenBalance;
  };

  return Object.freeze({
    chainType: 'SOLANA' as const,
    // Not async up to hana.login(), so a call from a click keeps the browser's user activation.
    getWalletAddress: (): Promise<string> => {
      try {
        alive();
      } catch (e) {
        return Promise.reject(e);
      }
      return hana.login().then(() => {
        alive();
        return solanaAddress(hana);
      });
    },
    getWalletBase58PublicKey: (): string => {
      alive();
      return solanaAddress(hana);
    },
    buildV0Txn,
    sendTransaction,
    signAndSendTransaction,
    signAndSendSodaxDeposit,
    waitForConfirmation,
    getAssociatedTokenAddress,
    getBalance,
    getTokenAccountBalance,
    dispose: (): void => {
      if (!live) return;
      live = false;
      ended.abort(disposed);
    },
  });
}
