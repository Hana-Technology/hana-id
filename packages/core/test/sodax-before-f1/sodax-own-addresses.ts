// FROZEN (test only): packages/core/src/sodax-own-addresses.ts exactly as it was at 0d601a63 (origin/next, before Sodax piece F1 made
// the shared code general for many EVM networks), unchanged but for its imports of unchanged modules, re-pointed to
// ../../src/. For sodax-f1-differential.test.ts: the code before F1 and after it must agree on every fixture. Never
// edit it; a later, deliberate change to what Base or Stellar read deletes this folder and states its change in its tests.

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
import type { ApprovalSubject } from '../../src/approval.ts';
import { decodeApprovalRequest } from '../../src/decode/request.ts';
import { type OwnAddresses, isOwnAddresses } from '../../src/protocol.ts';
import { type SodaxAssetListing, readSodaxDeposit } from './sodax-deposit.ts';

export interface SodaxOwnAddressesOptions {
  /** The assets the reader may read (the vault passes MAINNET_DEMO, the reviewed list of Sodax's assets on Base and Stellar). */
  readonly listing: SodaxAssetListing;
  /** The vault's server-corrected time, which a swap's deadline is checked against. */
  readonly nowMs: number;
}

/**
 * The session's own addresses to send beside `subject`, or null to send none. Non-null only for an EVM or Stellar
 * transaction signed by the session's own address on that chain that the shared reader reads, with `wallets` as the
 * receivers, as a Sodax swap or bridge. Never throws.
 */
export function sodaxOwnAddresses(subject: ApprovalSubject, wallets: OwnAddresses, options: SodaxOwnAddressesOptions): OwnAddresses | null {
  try {
    if (!((subject.kind === 'evm_tx' && subject.chain === 'evm') || (subject.kind === 'stellar_tx' && subject.chain === 'stellar'))) return null;
    if (subject.address !== (subject.chain === 'evm' ? wallets.evm : wallets.stellar)) return null;
    const own: OwnAddresses = { evm: wallets.evm, stellar: wallets.stellar };
    // Only what the window's validator takes: a field it would refuse would drop the whole request there.
    if (!isOwnAddresses(own, subject.kind, subject.chain, subject.address)) return null;
    const reading = readSodaxDeposit(decodeApprovalRequest(subject), subject.address, { listing: options.listing, receivers: { wallets: own }, nowMs: options.nowMs, fees: 'read' });
    return reading.kind === 'swap' || reading.kind === 'bridge' ? own : null;
  } catch {
    // A request that doesn't decode is the window's to show as unreadable; it carries no field.
    return null;
  }
}
