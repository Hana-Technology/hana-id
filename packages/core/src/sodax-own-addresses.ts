// When the vault tells the approval window the user's own addresses (for the Sodax rows of the approval window):
// `ownAddresses` on hana:approve-request (protocol.ts OwnAddresses, isOwnAddresses). The vault sends them
// only beside a request it reads itself, with the shared reader's full checking entry point (sodax-deposit.ts
// readSodaxDeposit, never its display-only mode or a per-chain helper), as a Sodax deposit with hub calls: a swap or
// the bridge, read completely and delivered to the user's own wallets. A swap may carry one partner fee entry (the
// reader's `fees: 'read'`, piece D): the fee goes to the partner, never to the user, so it changes nothing here; the
// window shows it in its "Fee" row only when its review covers the fee, or stays red. Every other request (a plain deposit with no
// hub calls, a Sodax call the reader doesn't vouch for, anything else at all) carries no field, so its message is
// exactly the one older windows take.
//
// SECURITY: the addresses are the session's own, never anything from the request or the partner page; and the signing
// chain's address must be the request's `address` (the one the approval digest binds), in the form the window's
// validator takes, or nothing is sent. Nothing here decides whether the request is signed: it never throws, and a
// request it can't read just carries no field.
import type { ApprovalSubject } from './approval.ts';
import { decodeApprovalRequest } from './decode/request.ts';
import { type OwnAddresses, isOwnAddresses } from './protocol.ts';
import { SODAX_SUI, type SodaxAssetListing, type SodaxSuiWholeCoinAmount, type SodaxWallets, readSodaxDeposit } from './sodax-deposit.ts';
import { SODAX_NETWORKS } from './sodax-networks.ts';

export interface SodaxOwnAddressesOptions {
  /** The assets the reader may read (the vault passes REVIEWED_SODAX_LISTING, every Sodax network with reviewed entries). */
  readonly listing: SodaxAssetListing;
  /** The vault's server-corrected time, which a swap's deadline is checked against. */
  readonly nowMs: number;
  // Plan piece M5g.
  /** A Sui deposit of whole coins, the amount the vault read for exactly its coins (both mainnet providers). */
  readonly suiWholeCoin?: SodaxSuiWholeCoinAmount;
  /**
   * A Sodax deposit from Solana: the details the request carried (its `sodaxData`, converted once by the vault), checked
   * against the hash its bytes hold. Without them a Solana transaction carries no field.
   */
  readonly solanaSodaxData?: Uint8Array;
}

/** The kind of the network a read bridge or swap pays out on, by its name. */
const payoutKind = (name: string): string | undefined => SODAX_NETWORKS.find((n) => n.name === name)?.kind;

/**
 * The session's own addresses to send beside `subject`, or null to send none. Non-null only for an EVM, Stellar, Sui or Solana
 * mainnet transaction signed by the session's own address on that chain that the shared reader reads, with `wallets`
 * as the receivers, as a Sodax swap or bridge. The answer is `{evm, stellar}`, with `sui` only for a request signed on
 * Sui or paying out there and `solana` only for one signed on Solana (with its details) or paying out there (the wide form, which only a window that
 * said it takes it is sent). Given only `{evm, stellar}`, the answer is exactly what it was before the wide form.
 * A Sui transaction is read with the full-checking Sodax option (never the display-only mode). Never throws.
 */
export function sodaxOwnAddresses(subject: ApprovalSubject, wallets: SodaxWallets, options: SodaxOwnAddressesOptions): OwnAddresses | null {
  try {
    const sui = subject.kind === 'sui_tx' && subject.chain === 'sui';
    // A Solana transaction only with its details (a deposit is read whole only with them).
    const solana = subject.kind === 'solana_tx' && subject.chain === 'solana' && options.solanaSodaxData !== undefined;
    if (!((subject.kind === 'evm_tx' && subject.chain === 'evm') || (subject.kind === 'stellar_tx' && subject.chain === 'stellar') || sui || solana)) return null;
    const signing = subject.chain === 'evm' ? wallets.evm : subject.chain === 'stellar' ? wallets.stellar : subject.chain === 'solana' ? wallets.solana : wallets.sui;
    if (signing === undefined || subject.address !== signing) return null;
    // The session's own, copied: never a field the caller's object might carry beyond these.
    const own: SodaxWallets = {
      evm: wallets.evm,
      stellar: wallets.stellar,
      ...(wallets.sui !== undefined ? { sui: wallets.sui } : {}),
      ...(wallets.solana !== undefined ? { solana: wallets.solana } : {}),
    };
    const receivers = { wallets: own };
    const decoded = sui
      ? decodeApprovalRequest(subject, { sodaxSui: { chainIdentifier: SODAX_SUI.chainIdentifier, listing: options.listing, receivers, nowMs: options.nowMs, ...(options.suiWholeCoin ? { wholeCoin: options.suiWholeCoin } : {}) } })
      : solana
        ? decodeApprovalRequest(subject, { sodaxSolana: { listing: options.listing, receivers, nowMs: options.nowMs, ...(options.solanaSodaxData !== undefined ? { data: options.solanaSodaxData } : {}) } })
        : decodeApprovalRequest(subject);
    const reading = readSodaxDeposit(decoded, subject.address, { listing: options.listing, receivers, nowMs: options.nowMs, fees: 'read' });
    if (reading.kind !== 'swap' && reading.kind !== 'bridge') return null;
    const to = payoutKind(reading.kind === 'swap' ? reading.swap.toChain : reading.bridge.toChain);
    const answer: OwnAddresses = {
      evm: own.evm,
      stellar: own.stellar,
      ...((sui || to === 'sui') && own.sui !== undefined ? { sui: own.sui } : {}),
      ...((solana || to === 'solana') && own.solana !== undefined ? { solana: own.solana } : {}),
    };
    // Only what the window's validator takes: a field it would refuse would drop the whole request there.
    return isOwnAddresses(answer, subject.kind, subject.chain, subject.address) ? answer : null;
  } catch {
    // A request that doesn't decode is the window's to show as unreadable; it carries no field.
    return null;
  }
}
