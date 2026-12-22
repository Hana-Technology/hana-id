// The JSON-RPC requests the engine sends. They carry only the user's address, the transaction's own fields, the
// reader's code and calldata (the user's address, and the token, spender and operator addresses it reads), block
// numbers and the simulated block's values. Nothing else: no app, session, user id or Support ID.
//
// One simulation round is ONE `eth_simulateV1` request with ONE simulated block on top of the base block N, holding
// three calls: the reader (balances and permissions before), the user's transaction, the reader again (after). Before
// and after are read in one consistent state, so each difference is exact; the two reads write nothing (STATICCALL).
//
// Realistic values, so a contract that behaves well only under a simulator ("red pill") shows its real behaviour as
// far as the engine can tell: validation on (nonce, fees, balance and gas are checked as for a real transaction);
// the transaction's own gas limit, fees and nonce; the simulated block is N + 1 with N's fee recipient and gas limit,
// N's timestamp plus the chain's block time, N's base fee (capped at what the transaction may pay, so a transaction
// that could be sent now isn't refused for a base fee it can't know) and a fresh random `prevRandao`. The user's
// balance is never overridden: only their nonce is set to the transaction's (the SDK fills the pending nonce).
//
// On an Arbitrum chain (limits.ts `ChainFamily`) two of those differ, as the chain itself has them: the fee recipient
// is always the sequencer (ARBITRUM_SEQUENCER: Nitro charges the L1 data fee only in a block it made, as a user's
// transaction is), and no `prevRandao` is sent (Nitro ignores it; PREVRANDAO is the constant 1 there, on the chain as
// in a run). The reader is the Arbitrum program, with ARBITRUM_READER_EXTRA_GAS more gas.
//
// On a Sonic chain one differs: no `time` is sent. Sonic ignores it and always makes the simulated block the base
// block's time plus SONIC_SIMULATED_BLOCK_SECONDS; the engine still requires exactly that time (measure.ts), so a
// provider that one day honours an override, or answers another time, fails closed. The rest is as on Ethereum.
// That fixed + 12 s is a tell: Sonic mainnet's real blocks come far faster, so a contract that records
// `block.timestamp` each time it is touched sees a gap of 12 s or more only in a test run, and can behave one way there
// and another in the real send. No override can hide it (Sonic ignores `time`); limits.ts `ChainFamily`.
import type { DecodedEvmTx } from '../decode/evm.ts';
import { ARBITRUM_SEQUENCER, type ChainFamily, READER_FUNDING_HEADROOM, SONIC_SIMULATED_BLOCK_SECONDS, readerGasOn } from './limits.ts';
import { type ReadQuery, SLOT_READER_CODE, readerCode, readerInput } from './reader.ts';
import type { BlockHeader } from './parse.ts';
import type { HarmlessNote } from './harmless-notes.ts';

const q = (n: bigint | number): string => `0x${BigInt(n).toString(16)}`;

/** Everything one round's request is built from. */
export interface RoundPlan {
  readonly chainId: number;
  /** The chain's family (limits.ts): which reader, and which simulated block. */
  readonly family: ChainFamily;
  /** D1101: the chain's pinned harmless notes (harmless-notes.ts; none when absent). */
  readonly notes?: readonly HarmlessNote[];
  /** The user, lowercase. */
  readonly user: string;
  readonly tx: DecodedEvmTx & { readonly to: string };
  /** The base block N, as both providers reported it. */
  readonly base: BlockHeader;
  readonly blockSeconds: number;
  /** Whether the simulated block must have the next slot's number (limits.ts `PreviewChain.slotNumbers`). */
  readonly slotNumbers?: boolean;
  /** `0x` + 64 hex, chosen at random once per run and sent to both providers (not sent on Arbitrum). */
  readonly prevRandao: string;
  /**
   * Fresh random addresses (lowercase), once per run: the before read's sender, the after read's sender (two, so a
   * token reading its caller's origin sees two strangers in the same state, never a nonce or a balance that tells the
   * reads apart), and the reader's code.
   */
  readonly readers: readonly [string, string];
  readonly helper: string;
  /**
   * One more fresh random address, for the contract that reads SLOTNUM (reader.ts SLOT_READER_CODE): there exactly when
   * the slot number is checked (a chain marked `slotNumbers`, its base block with one). Without it the request holds
   * nothing about slots.
   */
  readonly slotReader?: string;
}

/** The most the transaction pays per gas: its max fee (EIP-1559) or its gas price (legacy). */
export const feeCap = (tx: DecodedEvmTx): bigint => (tx.type === 'eip1559' ? tx.maxFeePerGas : tx.gasPrice);

/** The simulated block's base fee: N's, capped at the transaction's fee cap. */
export const simulatedBaseFee = (tx: DecodedEvmTx, base: BlockHeader): bigint => (base.baseFee < feeCap(tx) ? base.baseFee : feeCap(tx));

/** What the transaction pays per gas in a block with `baseFee` (at most its cap). */
export function effectiveGasPrice(tx: DecodedEvmTx, baseFee: bigint): bigint {
  if (tx.type === 'legacy') return tx.gasPrice;
  const tip = baseFee + tx.maxPriorityFeePerGas;
  return tip < tx.maxFeePerGas ? tip : tx.maxFeePerGas;
}

/** PREVRANDAO on an Arbitrum chain: the constant 1, on the chain and in a simulation. */
export const ARBITRUM_PREVRANDAO = `0x${'0'.repeat(63)}1`;

/** The values the simulated block must show (the reader checks each from inside the EVM). */
export interface SimulatedBlock {
  readonly number: bigint;
  readonly timestamp: bigint;
  readonly gasLimit: bigint;
  readonly feeRecipient: string;
  readonly baseFee: bigint;
  readonly prevRandao: string;
}

export function simulatedBlock(plan: RoundPlan): SimulatedBlock {
  const arbitrum = plan.family === 'arbitrum';
  return {
    number: plan.base.number + 1n,
    // On Sonic the simulation's own fixed step (the chain's profile has the same, limits.ts), whatever the plan says.
    timestamp: plan.base.timestamp + BigInt(plan.family === 'sonic' ? SONIC_SIMULATED_BLOCK_SECONDS : plan.blockSeconds),
    gasLimit: plan.base.gasLimit,
    feeRecipient: arbitrum ? ARBITRUM_SEQUENCER : plan.base.miner,
    baseFee: simulatedBaseFee(plan.tx, plan.base),
    prevRandao: arbitrum ? ARBITRUM_PREVRANDAO : plan.prevRandao,
  };
}

/** A JSON-RPC request body. */
export const rpcBody = (id: number, method: string, params: readonly unknown[]): string => JSON.stringify({ jsonrpc: '2.0', id, method, params });

/** `eth_getBlockByNumber` for `latest` or a number, without transactions. */
export const blockBody = (id: number, which: 'latest' | bigint): string => rpcBody(id, 'eth_getBlockByNumber', [which === 'latest' ? 'latest' : q(which), false]);

/** The gas limit of each call in a round, in order: reader, user, reader. */
export const roundGasLimits = (plan: RoundPlan, queries: readonly ReadQuery[]): readonly bigint[] => [readerGasOn(plan.family, queries.length), plan.tx.gasLimit, readerGasOn(plan.family, queries.length)];

/** `eth_getBalance` of `address` at block `n` (the user's coin, when a round said "short of funds" without naming them). */
export const balanceBody = (id: number, address: string, n: bigint): string => rpcBody(id, 'eth_getBalance', [address, q(n)]);

/** The user's transaction as a simulated call: its own fields, nothing added. */
export function userCall(plan: RoundPlan): Record<string, unknown> {
  const tx = plan.tx;
  const common = { from: plan.user, to: tx.to.toLowerCase(), value: q(tx.value), input: tx.data.toLowerCase(), gas: q(tx.gasLimit), nonce: q(tx.nonce), chainId: q(tx.chainId) };
  return tx.type === 'eip1559'
    ? {
        ...common,
        maxFeePerGas: q(tx.maxFeePerGas),
        maxPriorityFeePerGas: q(tx.maxPriorityFeePerGas),
        accessList: tx.accessList.map((e) => ({ address: e.address.toLowerCase(), storageKeys: e.storageKeys.map((k) => k.toLowerCase()) })),
      }
    : { ...common, gasPrice: q(tx.gasPrice) };
}

/** One round: the reader for `queries`, the user's call, the reader again; in one simulated block on N. */
export function roundBody(id: number, plan: RoundPlan, queries: readonly ReadQuery[]): string {
  const block = simulatedBlock(plan);
  const gas = readerGasOn(plan.family, queries.length);
  const read = (from: string) => ({
    from,
    to: plan.helper,
    gas: q(gas),
    // Each read pays exactly the base fee (no tip): nothing goes to the fee recipient from it.
    maxFeePerGas: q(block.baseFee),
    maxPriorityFeePerGas: '0x0',
    nonce: '0x0',
    value: '0x0',
    input: readerInput(plan.user, queries),
  });
  // Each sender: its own call's gas at the base fee, plus the same headroom. While a contract runs, BALANCE(ORIGIN) is
  // the headroom in both reads (the gas is paid before execution).
  const funding = q(gas * block.baseFee + READER_FUNDING_HEADROOM);
  const [before, after] = plan.readers;
  const payload = {
    blockStateCalls: [
      {
        blockOverrides: {
          number: q(block.number),
          ...(plan.family === 'sonic' ? {} : { time: q(block.timestamp) }),
          gasLimit: q(block.gasLimit),
          feeRecipient: block.feeRecipient,
          ...(plan.family === 'arbitrum' ? {} : { prevRandao: block.prevRandao }),
          baseFeePerGas: q(block.baseFee),
        },
        stateOverrides: {
          [plan.user]: { nonce: q(plan.tx.nonce) },
          [before]: { balance: funding },
          [after]: { balance: funding },
          [plan.helper]: { code: readerCode(plan.family) },
          ...(plan.slotReader === undefined ? {} : { [plan.slotReader]: { code: SLOT_READER_CODE } }),
        },
        calls: [read(before), userCall(plan), read(after)],
      },
    ],
    traceTransfers: true,
    validation: true,
    returnFullTransactions: false,
  };
  return rpcBody(id, 'eth_simulateV1', [payload, q(plan.base.number)]);
}
