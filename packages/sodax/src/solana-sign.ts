// The Solana sign path shared by `@hana-id/sodax/solana`'s wallet-list entry (solana-wallet.ts) and its direct provider
// (solana-provider.ts):
//
//   1. the exact bytes that would be signed;
//   2. core's own rule on them, the one the vault runs (solanaTransaction for a transaction, classifySolanaMessage for
//      a message). A refusal throws 4100 with the rule's own `reason` and words, before any request, so no window opens;
//   3. otherwise `hana.solana`, where the vault decides again, shows its window and signs.
//
// Step 2 can only refuse earlier: it never lets through what the vault would refuse, and the add-on never signs or
// holds a key. Bytes that don't decode as a transaction go on to the vault, which refuses them in its own words. What
// the rule can't see from here (whether this env's token-send check is on) stays the vault's to refuse.
//
// Networks are named once, in SODAX_SOLANA_CHAINS and SOLANA_GENESIS_HASHES, so another network is one entry in each
// when `hana.solana` signs for it.
import { ErrorCode, SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, SOLANA_REFUSALS, classifySolanaMessage, decodeSolanaTransaction, solanaSodaxDataAllowed, solanaTransaction } from '@hana-id/core';
import type { HanaClient, SolanaSignTransactionParams, SolanaSignTransactionResult } from '@hana-id/web';
import { HanaError } from '@hana-id/web';

/**
 * The Solana networks the entry takes: `'devnet'`, and `'mainnet'` for Journear's staff mainnet demo. The add-on is
 * never the gate: the vault signs mainnet only for a test app with the staff switch on, in a build with that rule, and
 * refuses every other app's mainnet request (4100 `mainnet_not_allowed`) before any window.
 */
export type SodaxSolanaNetwork = SolanaSignTransactionParams['network'];

/** Each network's Wallet Standard chain id, as a Solana wallet list matches it. */
export const SODAX_SOLANA_CHAINS: { readonly [N in SodaxSolanaNetwork]: `solana:${N}` } = Object.freeze({ devnet: 'solana:devnet', mainnet: 'solana:mainnet' });

/** Each network's genesis hash (base58), as its RPC nodes answer getGenesisHash. */
export const SOLANA_GENESIS_HASHES: Readonly<Record<SodaxSolanaNetwork, string>> = Object.freeze({ devnet: SOLANA_DEVNET_GENESIS_HASH, mainnet: SOLANA_MAINNET_GENESIS_HASH });

/** What the Solana entry needs from the client (createHana). */
export type SodaxSolanaHana = Pick<HanaClient, 'solana' | 'addresses' | 'login' | 'on' | 'removeListener'> & Partial<Pick<HanaClient, 'mainnetDemo' | 'mainnetDemoKnown'>>;


/** `hana.solana`'s own words while logged out or where Solana is off (web client/solana.ts). */
export const SOLANA_OFF_MESSAGE = 'Not logged in, or Solana isn’t on in this Journear Passport environment';

/** The words for a chain other than the entry's own (`network must be 'devnet'`): a wallet entry signs for one network. */
export const networkMessage = (network: SodaxSolanaNetwork): string => `network must be '${network}'`;

/** The words `hana.solana` uses for a network it doesn't take (web client/solana.ts). */
export const NETWORKS_MESSAGE = "network must be 'devnet' or 'mainnet'";

const isNetwork = (v: unknown): v is SodaxSolanaNetwork => typeof v === 'string' && Object.hasOwn(SODAX_SOLANA_CHAINS, v);

/** `network` checked to be one Journear signs for, or a TypeError in `hana.solana`'s words. */
export function solanaNetwork(v: unknown): SodaxSolanaNetwork {
  if (!isNetwork(v)) throw new TypeError(NETWORKS_MESSAGE);
  return v;
}

/** The user's Solana address, or 4100 in `hana.solana`'s words (logged out, or Solana off). */
export function solanaAddress(hana: Pick<SodaxSolanaHana, 'solana'>): string {
  const address = hana.solana.address;
  if (address === null) throw new HanaError(ErrorCode.unauthorized, SOLANA_OFF_MESSAGE);
  return address;
}

/**
 * Developer-facing: a Sodax deposit given to a path that can't carry its details (a wallet's signTransaction, the
 * provider's buildV0Txn or signAndSendTransaction). Journear signs a deposit only with the details whose hash it
 * carries, which only Sodax's raw mode hands over.
 */
export const SODAX_DEPOSIT_NEEDS_RAW_MODE =
  "A Sodax deposit on Solana needs its details (relayData.payload), which this path can't carry: build it with Sodax's raw mode (raw: true) and sign it with createSodaxSolanaProvider(hana, { network: 'mainnet', rpcUrl }).signAndSendSodaxDeposit({ tx, relayData })";

/**
 * Developer-facing: a Sodax deposit given to a devnet entry or provider. Sodax isn't on devnet, and Journear signs
 * Sodax deposits only on Solana mainnet, through Sodax's raw mode.
 */
export const SODAX_DEPOSIT_NOT_ON_DEVNET = "Sodax deposits aren't signed on Solana devnet: Sodax isn't on devnet, and Journear signs its deposits only on Solana mainnet, through Sodax's raw mode";

/** The message of a wire transaction, or null when it doesn't decode (the vault then refuses it in its own words). */
function decodedMessage(bytes: Uint8Array): ReturnType<typeof decodeSolanaTransaction>['message'] | null {
  try {
    return decodeSolanaTransaction(bytes).message;
  } catch {
    return null;
  }
}

/**
 * Step 2 for a transaction: throws the vault's refusal (4100, its reason and words) for what the vault would refuse.
 * A call to Sodax's asset manager is refused with the same reason, in developer words: on mainnet they name the path
 * that carries its details, on devnet they say Sodax deposits are mainnet's only.
 */
export function checkSolanaTransaction(bytes: Uint8Array, address: string, network: SodaxSolanaNetwork): void {
  const message = decodedMessage(bytes);
  if (message === null) return; // Malformed: the vault refuses it in its own words.
  const checked = solanaTransaction(message, address, network);
  if (checked.ok) return;
  // A call to Sodax's asset manager is a deposit on any network; only mainnet's words point at the raw-mode path.
  const words = !solanaSodaxDataAllowed(message, 'mainnet') ? checked.message : network === 'mainnet' ? SODAX_DEPOSIT_NEEDS_RAW_MODE : SODAX_DEPOSIT_NOT_ON_DEVNET;
  throw new HanaError(ErrorCode.unauthorized, words, { reason: checked.reason, chain: 'solana' });
}

/**
 * Step 2 for a Sodax deposit with its details: details travel only beside a call to Sodax's asset manager on mainnet
 * (core's solanaSodaxDataAllowed, the vault's own first check), else the vault's refusal (`solana_other_program`).
 * Whether the deposit is one Journear signs (read whole, the hash, the receivers, the cap, the test run) is the vault's.
 */
export function checkSodaxSolanaDeposit(bytes: Uint8Array, network: SodaxSolanaNetwork): void {
  const message = decodedMessage(bytes);
  if (message === null) return;
  if (!solanaSodaxDataAllowed(message, network)) throw new HanaError(ErrorCode.unauthorized, SOLANA_REFUSALS.solana_other_program, { reason: 'solana_other_program', chain: 'solana' });
}

/** Step 2 for a message: throws the vault's refusal (4100, its reason and words) for what the vault would refuse. */
export function checkSolanaMessage(bytes: Uint8Array, address: string): void {
  const checked = classifySolanaMessage(bytes, address);
  if (!checked.ok) throw new HanaError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'solana' });
}

/**
 * Steps 2 and 3 for a serialized transaction from `address`: the rule, then `hana.solana.signTransaction`, called
 * synchronously so a call from a click opens the window in that click.
 */
export function signSolanaTransaction(hana: Pick<SodaxSolanaHana, 'solana'>, network: SodaxSolanaNetwork, address: string, bytes: Uint8Array): Promise<SolanaSignTransactionResult> {
  checkSolanaTransaction(bytes, address, network);
  return hana.solana.signTransaction({ network, transaction: bytes });
}
