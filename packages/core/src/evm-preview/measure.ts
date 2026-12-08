// One provider's answer to one round, checked and turned into balances. Every value the simulated block must have is
// checked twice: in the block the provider returns, and from inside the EVM by the reader (before and after the
// user's call). A provider that didn't apply an override, simulated another chain or another base block is refused.
import { checksumAddress, parseHex0x } from '../decode/hex.ts';
import { nominateTokens, revertReason } from './discover.ts';
import { Malformed, type RpcError, type SimBlock } from './parse.ts';
import { type Reading, parseReading } from './reader.ts';
import { effectiveGasPrice, type RoundPlan, simulatedBlock } from './request.ts';
import type { AssetDelta, PreviewFailWhy, PreviewUnavailableWhy } from './types.ts';

/** One provider's reading of one round. */
export type RoundOutcome =
  | {
      readonly kind: 'ok';
      readonly gasUsed: bigint;
      readonly feePaidWei: bigint;
      /** Tokens (lowercase) the user's call's logs nominate, in first-seen order. */
      readonly nominated: readonly string[];
      /** The coin, then each token asked, in the order asked. */
      readonly deltas: readonly AssetDelta[];
    }
  | { readonly kind: 'failed'; readonly why: PreviewFailWhy; readonly reason?: string }
  | { readonly kind: 'unavailable'; readonly why: PreviewUnavailableWhy };

const malformed = (what: string): never => {
  throw new Malformed(what);
};

/** Throws Malformed unless the reading is of exactly the block the engine asked for; `'chain'` for another chain. */
function checkReading(r: Reading, plan: RoundPlan): 'chain' | null {
  const b = simulatedBlock(plan);
  if (r.chainId !== BigInt(plan.chainId)) return 'chain';
  if (r.parentHash !== plan.base.hash) malformed('reader: base block');
  if (r.number !== b.number || r.timestamp !== b.timestamp || r.gasLimit !== b.gasLimit) malformed('reader: block');
  if (r.baseFee !== b.baseFee) malformed('reader: base fee');
  if (r.coinbase !== b.feeRecipient) malformed('reader: fee recipient');
  if (r.prevRandao !== b.prevRandao) malformed('reader: prevRandao');
  return null;
}

/**
 * Checks a provider's simulated block for a round that read `tokens` and reads it. Throws Malformed when the answer
 * breaks a rule.
 */
export function readRound(sim: SimBlock, plan: RoundPlan, tokens: readonly string[]): RoundOutcome {
  const b = simulatedBlock(plan);
  if (sim.number !== b.number || sim.timestamp !== b.timestamp || sim.gasLimit !== b.gasLimit || sim.baseFee !== b.baseFee || sim.miner !== b.feeRecipient) {
    malformed('simulated block');
  }
  const [first, user, last] = sim.calls;
  if (!first || !user || !last) return malformed('calls');
  // The reads can't fail, log or be refused: they are ours.
  if (!first.ok || !last.ok || first.logs.length > 0 || last.logs.length > 0) malformed('reader call');
  const before = parseReading(first.returnData, tokens.length);
  const after = parseReading(last.returnData, tokens.length);
  if (!before || !after) return malformed('reader output');
  if (checkReading(before, plan) === 'chain' || checkReading(after, plan) === 'chain') return { kind: 'unavailable', why: 'chain' };

  if (!user.ok) {
    const outOfGas = /out of gas/iu.test(user.errorMessage ?? '') || (user.gasUsed === plan.tx.gasLimit && user.returnData === '0x');
    const reason = outOfGas ? undefined : revertReason(user.returnData);
    return { kind: 'failed', why: outOfGas ? 'out_of_gas' : 'revert', ...(reason === undefined ? {} : { reason }) };
  }
  // A token we can't read is a movement we can't measure: nothing is shown rather than a partial list.
  if (before.tokens.some((t) => t === null) || after.tokens.some((t) => t === null)) return { kind: 'unavailable', why: 'unsupported' };
  const deltas: AssetDelta[] = [{ asset: { kind: 'native' }, before: before.native, after: after.native }];
  tokens.forEach((t, i) => {
    deltas.push({ asset: { kind: 'erc20', token: checksumAddress(parseHex0x(t, 20)) }, before: before.tokens[i] as bigint, after: after.tokens[i] as bigint });
  });
  return {
    kind: 'ok',
    gasUsed: user.gasUsed,
    feePaidWei: user.gasUsed * effectiveGasPrice(plan.tx, b.baseFee),
    nominated: nominateTokens(user.logs, plan.user),
    deltas,
  };
}

/**
 * A JSON-RPC error to a round. Validation errors that can only be the user's transaction's (the reads are funded and
 * have ample gas) mean it would fail; everything else means nothing can be said.
 */
export function classifyError(e: RpcError): RoundOutcome {
  const m = e.message;
  if (e.code === -38014 || ((e.code === -32000 || e.code === -32003) && /insufficient funds/iu.test(m))) return { kind: 'failed', why: 'insufficient_funds' };
  if (e.code === -38013 || ((e.code === -32000 || e.code === -32003) && /intrinsic gas/iu.test(m))) return { kind: 'failed', why: 'out_of_gas' };
  if (e.code === -32601 || e.code === -32602) return { kind: 'unavailable', why: 'unsupported' };
  return { kind: 'unavailable', why: 'refused' };
}
