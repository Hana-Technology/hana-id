// The vault's network check of a Solana transaction, by the network it is checked for (M2d, D1166), kept out of
// vault.ts so it can be tested without opening the port. Sui's twin (checkSuiNetwork) joins it in M2e.
//
// In M2 only `devnet` ever reaches it: the port takes no other Solana network (core isSolanaNetwork), the request's
// type names devnet alone, and the mainnet view exists only in a demo build with the manifest's `solana.mainnet`
// (none has it). The mainnet branch is here so the check is written, and tested, once.
import { ErrorCode, decodeSolanaMessage } from '@hana-id/core';
import { base58 } from '@scure/base';
import { VaultError } from './errors.ts';
import { SolanaRpcUnavailable, type SolanaView } from './solana.ts';

/** A network a Solana transaction can be checked for (core's SolanaCheckNetwork, by name here). */
export type SolanaNetworkName = 'devnet' | 'mainnet';

/** The views the vault holds: the build's devnet providers and, only in a demo build with `solana.mainnet`, mainnet's pair. */
export interface SolanaViews {
  readonly devnet: SolanaView | null;
  readonly mainnet: SolanaView | null;
}

/**
 * Whether a Solana transaction may go on to the popup for `network`. Its message names no network, so its recent
 * blockhash must be current on that network's providers (SolanaView: each first proved on the network by its genesis
 * hash; on mainnet both of two, agreeing). Throws:
 * - `unsupportedMethod` when the build has no view for the network (nothing is fetched);
 * - `api_unavailable`, reason `solana_rpc_unavailable`, when any provider fails (fail closed);
 * - 4100, reason `solana_blockhash_unknown`, when a provider doesn't vouch for the blockhash (another network's, or a
 *   stale one).
 * The devnet words and data are phase 1's, as they were; mainnet's name the network and carry `network: 'mainnet'`.
 */
export async function checkSolanaNetwork(views: SolanaViews, messageBytes: Uint8Array, network: SolanaNetworkName): Promise<void> {
  const mainnet = network === 'mainnet';
  if (!mainnet && network !== 'devnet') throw new VaultError(ErrorCode.unsupportedMethod, 'Solana is off in this Journear Passport environment');
  const view = mainnet ? views.mainnet : views.devnet;
  if (!view) throw new VaultError(ErrorCode.unsupportedMethod, mainnet ? 'Solana mainnet is off in this Journear Passport environment' : 'Solana is off in this Journear Passport environment');
  const name = mainnet ? 'Solana mainnet' : 'Solana devnet';
  const extra = mainnet ? { network } : {};
  const blockhash = base58.encode(decodeSolanaMessage(messageBytes).recentBlockhash);
  let answer: 'valid' | 'not_valid';
  try {
    answer = await view.currentBlockhash(blockhash);
  } catch (e) {
    if (!(e instanceof SolanaRpcUnavailable)) throw e;
    throw new VaultError('api_unavailable', `Journear couldn’t check this transaction on ${name}, try again`, { reason: 'solana_rpc_unavailable', ...extra });
  }
  if (answer !== 'valid') {
    throw new VaultError(ErrorCode.unauthorized, `This transaction’s recent blockhash is not a current ${name} one: use a fresh one from a ${mainnet ? 'mainnet' : 'devnet'} RPC`, {
      reason: 'solana_blockhash_unknown',
      chain: 'solana',
      blockhash,
      ...extra,
    });
  }
}
