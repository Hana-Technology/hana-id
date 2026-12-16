// FROZEN (test only): the approval summary's reading of a reviewed Sodax call (packages/core/src/decode/summary.ts
// `reviewedSummary`, lines 2739 to 2811) exactly as it was at 0d601a63 (origin/next, before Sodax piece F1), with the
// two one-line helpers it used (APP, code) copied beside it and its imports re-pointed. For sodax-f1-differential.test.ts:
// summarizeApproval after F1 must give the same summary as this applied to the frozen reviewed reading. Never edit it.
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, type IdRole, PAYS_SOMEONE_ELSE_TEXT, RECEIVER_UNCHECKED_TEXT, type SummaryMovement, type SummaryPart, type SummaryWarning, displayUnits, feePercent, highFeeText } from '../../src/decode/summary.ts';
import { verifiedContract } from '../../src/verified-contracts.ts';
import type { SodaxReviewedReading } from './reviewed-programs.ts';

const APP = { kind: 'app' } as const;
const code = (text: string, role?: IdRole): SummaryPart => (role ? { kind: 'code', text, role } : { kind: 'code', text });

/**
 * A request read by a live reviewed call (reviewed-programs.ts sodaxReviewedReading). A card: Journear's own title
 * (the entry's, approved by the Tech Lead), no lines, the "What changes" card from the reading (the whole deposit to
 * the program, by Journear's name for it; what comes out, at least or exactly, on its chain, to the user's own account
 * whole; piece D: a swap's partner fee in its own "Fee" row, part of what is sent, to its receiver whole, with the amber
 * W9 above 1%), and every warning the generic reading had except its "can't check" line (which the reading answers). A red
 * line: the generic reading with W7 or W8 in place of its "can't check" line, still not explainable, no card. The
 * network, the fee and the account are the generic reading's.
 */
export function reviewedSummaryBefore(r: SodaxReviewedReading, generic: ApprovalSummary, decoded: DecodedApproval): ApprovalSummary {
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
  const family = decoded.kind === 'stellar_tx' ? 'stellar' : 'evm';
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
  const get: SummaryMovement = {
    direction: 'in',
    chain: r.get.chain === 'Stellar' ? 'stellar' : 'evm',
    ...(r.get.atLeast ? { bound: 'at_least' as const } : {}),
    token: tokenOf(r.get),
    amount: displayUnits(r.get.amount, r.get.decimals, 'in'),
    unit: r.get.symbol,
    counterparty: r.receiver,
    basis: 'exact',
    network: r.get.chain,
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
  const title = r.entry.title;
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
