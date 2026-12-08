// One provider's answer to one round, checked and turned into balances. Every value the simulated block must have is
// checked twice: in the block the provider returns, and from inside the EVM by the reader (before and after the
// user's call). A provider that didn't apply an override, simulated another chain or another base block is refused.
import { checksumAddress, parseHex0x } from '../decode/hex.ts';
import { nominateEmitters, nominateTokens, revertReason, unmeasuredChange } from './discover.ts';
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
      /** Tokens (lowercase) the user's call's ERC-20 Transfer logs nominate, in first-seen order. */
      readonly nominated: readonly string[];
      /**
       * Contracts (lowercase) whose other logs name the user (discover.ts `nominateEmitters`): read too, dropped if
       * their balance can't be read.
       */
      readonly emitters: readonly string[];
      /** The logs show a change the engine doesn't measure (discover.ts `unmeasuredChange`): the run is partial. */
      readonly unmeasured: boolean;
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
  // BLOBBASEFEE isn't overridden (anvil's eth_simulateV1 takes no override for it): at least it can't read zero, the
  // value a simulator that leaves it unset would give (and that a "red pill" could test for).
  if (r.blobBaseFee === 0n) malformed('reader: blob base fee');
  return null;
}

/**
 * Checks a provider's simulated block for a round that read `tokens` and reads it. Throws Malformed when the answer
 * breaks a rule. `soft`: tokens only an emitter's log nominated (not listed, no Transfer log): one whose balance can't be
 * read is left out (it may not be a token at all) instead of making the run unavailable.
 */
export function readRound(sim: SimBlock, plan: RoundPlan, tokens: readonly string[], soft: ReadonlySet<string> = new Set()): RoundOutcome {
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
  if (before.blobBaseFee !== after.blobBaseFee) malformed('reader: blob base fee changed');

  if (!user.ok) {
    const outOfGas = /out of gas/iu.test(user.errorMessage ?? '') || (user.gasUsed === plan.tx.gasLimit && user.returnData === '0x');
    const reason = outOfGas ? undefined : revertReason(user.returnData);
    return { kind: 'failed', why: outOfGas ? 'out_of_gas' : 'revert', ...(reason === undefined ? {} : { reason }) };
  }
  // A listed or Transfer-nominated token we can't read is a movement we can't measure: nothing is shown rather than a
  // partial list. An emitter we can't read is left out: the log that nominated it already makes the run partial.
  const unread = (i: number) => before.tokens[i] === null || after.tokens[i] === null;
  if (tokens.some((t, i) => unread(i) && !soft.has(t))) return { kind: 'unavailable', why: 'unsupported' };
  const deltas: AssetDelta[] = [{ asset: { kind: 'native' }, before: before.native, after: after.native }];
  tokens.forEach((t, i) => {
    if (unread(i)) return;
    deltas.push({ asset: { kind: 'erc20', token: checksumAddress(parseHex0x(t, 20)) }, before: before.tokens[i] as bigint, after: after.tokens[i] as bigint });
  });
  return {
    kind: 'ok',
    gasUsed: user.gasUsed,
    feePaidWei: user.gasUsed * effectiveGasPrice(plan.tx, b.baseFee),
    nominated: nominateTokens(user.logs, plan.user),
    emitters: nominateEmitters(user.logs, plan.user),
    unmeasured: unmeasuredChange(user.logs, plan.user),
    deltas,
  };
}

/**
 * A JSON-RPC error to a round, for `user` (lowercase). "Short of funds" only when the provider's message names the
 * user's address (geth does: "... address 0x… have … want …"): the error doesn't say which call failed, and a read
 * could be short too if a provider charged something the engine doesn't model (an L1 data fee). Intrinsic gas can only
 * be the user's call (the reads' gas is ample). Everything else means nothing can be said.
 */
export function classifyError(e: RpcError, user: string): RoundOutcome {
  const m = e.message;
  const isFunds = e.code === -38014 || ((e.code === -32000 || e.code === -32003) && /insufficient funds/iu.test(m));
  if (isFunds) return namesAddress(m, user) ? { kind: 'failed', why: 'insufficient_funds' } : { kind: 'unavailable', why: 'refused' };
  if (e.code === -38013 || ((e.code === -32000 || e.code === -32003) && /intrinsic gas/iu.test(m))) return { kind: 'failed', why: 'out_of_gas' };
  if (e.code === -32601 || e.code === -32602) return { kind: 'unavailable', why: 'unsupported' };
  return { kind: 'unavailable', why: 'refused' };
}

/** Whether `message` names `address` as a whole `0x` + 40 hex token, case aside. */
function namesAddress(message: string, address: string): boolean {
  const want = address.toLowerCase();
  return (message.match(/0x[0-9a-fA-F]+/gu) ?? []).some((h) => h.length === 42 && h.toLowerCase() === want);
}
