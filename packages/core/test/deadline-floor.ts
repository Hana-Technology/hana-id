// A swap's deadline gained a lower bound after the frozen readers the differential tests compare with: today's reader
// refuses a swap whose deadline is at or before its `nowMs` (`unknown_call`, DEADLINE_WHY) in every receivers mode but
// 'shown', where the frozen readers read it, and that refusal's words name the past deadline. These helpers turn a frozen reader's result into today's for exactly that
// case and leave every other result as it is, so each differential still pins that nothing else changed.
import type { ApprovalSubject } from '../src/approval.ts';
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import type { DemoAssessment } from '../src/mainnet-demo.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { type SodaxAssetListing, type SodaxReceivers, readSodaxDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';

/** The words of a swap's deadline refusal: no deadline, one at or before now, or one more than an hour away. */
export const DEADLINE_WHY = 'a swap with no deadline, a past one, or one more than an hour away';
/** The frozen readers' words for the same refusal (no deadline, or one more than an hour away). */
export const DEADLINE_WHY_BEFORE = 'a swap with no deadline, or one more than an hour away';
export const DEADLINE_REFUSED = { kind: 'unread', reason: 'unknown_call', why: DEADLINE_WHY } as const;

/**
 * Whether today's reader reads `decoded` as a swap whose deadline is at or before `nowMs`, with the receivers only shown
 * (which applies neither limit), on the demo's listing or the reviewed one.
 */
export function expiredSwap(decoded: DecodedApproval, signer: string, nowMs: number): boolean {
  const now = BigInt(Math.floor(nowMs / 1000));
  const listings: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING];
  return listings.some((listing) => {
    const r = readSodaxDeposit(decoded, signer, { listing, receivers: 'shown', nowMs, fees: 'read' });
    return r.kind === 'swap' && r.swap.deadline !== 0n && r.swap.deadline <= now;
  });
}

/** expiredSwap for a whole request; one that doesn't decode is not a swap. */
export function expiredRequest(s: ApprovalSubject, nowMs: number): boolean {
  let decoded: DecodedApproval;
  try {
    decoded = decodeApprovalRequest(s);
  } catch {
    return false;
  }
  return expiredSwap(decoded, s.address, nowMs);
}

/** A frozen reader's reading, as today's reader gives it: an expired swap read with wallets is the deadline refusal. */
export function flooredReading<R>(before: R, expired: boolean, receivers: SodaxReceivers | undefined): R | typeof DEADLINE_REFUSED {
  const b = before as { kind?: unknown; why?: unknown };
  // The deadline refusal the frozen reader already made (no deadline, or over the hour), in today's words.
  if (b.kind === 'unread' && b.why === DEADLINE_WHY_BEFORE) return DEADLINE_REFUSED;
  return expired && receivers !== undefined && receivers !== 'shown' && b.kind === 'swap' ? DEADLINE_REFUSED : before;
}

/** A frozen demo's assessment, as today's demo gives it: an expired swap it signed with wallets is refused for its deadline. */
export function flooredAssessment(before: DemoAssessment, expired: boolean, receivers: SodaxReceivers | undefined): DemoAssessment {
  if (!before.ok && before.message.includes(`(${DEADLINE_WHY_BEFORE})`)) return { ...before, message: before.message.replace(DEADLINE_WHY_BEFORE, DEADLINE_WHY) };
  if (!expired || receivers === undefined || receivers === 'shown' || !before.ok || before.swap === undefined) return before;
  return { ok: false, reason: 'mainnet_demo_unknown_call', network: before.network, message: `Journear can’t tell how much this moves (${DEADLINE_WHY}), so the mainnet demo won’t sign it` };
}
